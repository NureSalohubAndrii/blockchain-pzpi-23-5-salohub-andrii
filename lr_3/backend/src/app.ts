import fs from "node:fs";
import path from "node:path";
import cors from "cors";
import express from "express";
import swaggerUi from "swagger-ui-express";
import { z } from "zod";
import { getCatalogWithIds, RISK_PRESETS, type FeatureVector } from "./catalog.js";
import { BlockchainClient } from "./chain.js";
import { evaluateDrift, OnnxInferenceEngine } from "./onnxEngine.js";
import { openApiSpec } from "./openapi.js";
import {
  DEFAULT_DATA_DIR,
  loadDecisionsIndex,
  loadEvidence,
  loadIncidentsIndex,
  ROOT_DIR,
  saveEvidence,
  saveIncidentRecord,
  savePendingProfile,
  verifyPayloadIntegrity,
} from "./storage.js";
import { getTotpInfo, signTotpProof, verifyTotpCode } from "./totpService.js";

// PSI на кількох заявках не має змісту
export const MIN_DRIFT_SAMPLE = 50;

const ARTIFACTS_DIR = path.join(ROOT_DIR, "ml", "artifacts");

const featureVectorSchema = z.object({
  RESOURCE: z.number().int().min(0),
  MGR_ID: z.number().int().min(0),
  ROLE_ROLLUP_1: z.number().int().min(0),
  ROLE_ROLLUP_2: z.number().int().min(0),
  ROLE_DEPTNAME: z.number().int().min(0),
  ROLE_TITLE: z.number().int().min(0),
  ROLE_FAMILY_DESC: z.number().int().min(0),
  ROLE_FAMILY: z.number().int().min(0),
  ROLE_CODE: z.number().int().min(0),
});

const profileSubmitSchema = z.object({
  applicant: z.string().min(1),
  resource_id: z.string().min(1),
  features: featureVectorSchema,
});

const integrityVerifySchema = z.object({
  request_id: z.number().int().optional().nullable(),
  incident_id: z.number().int().optional().nullable(),
  expected_hash: z.string().optional().nullable(),
  raw_json: z.string().optional().nullable(),
  evidence_hash: z.string().optional().nullable(),
});

const telemetryCheckSchema = z.object({
  user_address: z.string().min(1),
  hour: z.number().min(0).max(24),
  requests_per_hour: z.number().int().min(0).max(1000),
  unique_resources: z.number().int().min(0).max(500),
  failed_ratio: z.number().min(0).max(1),
  is_new_device: z.number().int().min(0).max(1),
  trigger_onchain: z.boolean().optional().default(true),
});

const totpVerifySchema = z.object({
  code: z.string(),
  incident_id: z.number().int(),
  user_address: z.string().min(1),
  admin_address: z.string().min(1),
  totp_timestamp: z.number().int().optional().nullable(),
});

export interface CreateAppOptions {
  chainClient?: BlockchainClient;
  dataDir?: string;
  oracleStateDir?: string;
  engine?: OnnxInferenceEngine;
}

export function createApp(options: CreateAppOptions = {}) {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: "2mb" }));

  const storageDir = options.dataDir || process.env.OFFCHAIN_DATA_DIR || DEFAULT_DATA_DIR;
  const stateDir = options.oracleStateDir || process.env.ORACLE_STATE_DIR || path.join(ROOT_DIR, "oracle", "state");
  const client = options.chainClient || new BlockchainClient();
  const engine = options.engine || new OnnxInferenceEngine(ARTIFACTS_DIR);

  app.get("/openapi.json", (_req, res) => {
    res.json(openApiSpec);
  });
  app.use("/docs", swaggerUi.serve, swaggerUi.setup(openApiSpec));

  app.get("/api/health", async (_req, res) => {
    const ready = await client.isReady();
    const blockNumber = ready ? await client.getBlockNumber() : null;
    res.json({
      status: "ok",
      runtime: "node-ts-onnx",
      blockchain_connected: ready,
      block_number: blockNumber,
      timestamp: new Date().toISOString(),
    });
  });

  app.get("/api/config", async (_req, res) => {
    const ready = await client.isReady();
    res.json({
      blockchain_connected: ready,
      rpc_url: process.env.PUBLIC_RPC_URL || "http://127.0.0.1:8545",
      deployment: ready ? client.deployment : null,
      resources: getCatalogWithIds(),
      risk_presets: RISK_PRESETS,
    });
  });

  app.get("/api/resources", (_req, res) => {
    res.json({ resources: getCatalogWithIds(), risk_presets: RISK_PRESETS });
  });

  app.post("/api/requests/profile", (req, res) => {
    const parsed = profileSubmitSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(422).json({ detail: parsed.error.issues });
    }
    const key = `${parsed.data.applicant.toLowerCase()}:${parsed.data.resource_id.toLowerCase()}`;
    savePendingProfile(key, parsed.data.features, storageDir);
    return res.json({ saved: true, key });
  });

  app.post("/api/predict", async (req, res) => {
    const parsed = featureVectorSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(422).json({ detail: parsed.error.issues });
    }
    try {
      const result = await engine.explainAccessPrediction(parsed.data);
      return res.json(result);
    } catch (err: any) {
      return res.status(503).json({ detail: String(err?.message || err) });
    }
  });

  app.get("/api/decisions", (_req, res) => {
    const idx = loadDecisionsIndex(storageDir);
    const items = Object.values(idx).sort((a, b) => Number(b.request_id || 0) - Number(a.request_id || 0));
    res.json({ decisions: items });
  });

  app.get("/api/decisions/:requestId", async (req, res) => {
    const requestId = Number(req.params.requestId);
    const idx = loadDecisionsIndex(storageDir);
    const record = idx[String(requestId)] ?? null;
    let onchain: any = null;
    if (await client.isReady()) {
      try {
        onchain = await client.getRequest(requestId);
      } catch {
        onchain = null;
      }
    }
    if (!record && !onchain) {
      return res.status(404).json({ detail: `Decision for request #${requestId} not found` });
    }
    const evHash = record?.input_data_hash || onchain?.input_data_hash;
    const evidence = evHash && evHash !== `0x${"0".repeat(64)}` ? loadEvidence(evHash, storageDir) : null;
    return res.json({
      request_id: requestId,
      offchain: record,
      onchain,
      evidence_raw: evidence?.raw ?? null,
    });
  });

  app.get("/api/evidence/:evidenceHash", (req, res) => {
    const ev = loadEvidence(req.params.evidenceHash, storageDir);
    if (!ev) {
      return res.status(404).json({ detail: "Evidence file not found" });
    }
    return res.json(ev);
  });

  app.post("/api/integrity/verify", async (req, res) => {
    const parsed = integrityVerifySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(422).json({ detail: parsed.error.issues });
    }
    const payload = parsed.data;
    let expected = payload.expected_hash ?? null;
    let rawText = payload.raw_json ?? null;

    if (!expected && payload.request_id !== undefined && payload.request_id !== null) {
      if (await client.isReady()) {
        try {
          expected = (await client.getRequest(payload.request_id)).input_data_hash;
        } catch (err: any) {
          return res.status(404).json({ detail: `Request not found on-chain: ${err?.message || err}` });
        }
      } else {
        const rec = loadDecisionsIndex(storageDir)[String(payload.request_id)];
        if (!rec) {
          return res.status(404).json({ detail: "Request record not found" });
        }
        expected = rec.input_data_hash;
      }
    }

    if (!expected && payload.incident_id !== undefined && payload.incident_id !== null) {
      if (await client.isReady()) {
        try {
          expected = (await client.getIncident(payload.incident_id)).input_data_hash;
        } catch (err: any) {
          return res.status(404).json({ detail: `Incident not found on-chain: ${err?.message || err}` });
        }
      } else {
        const rec = loadIncidentsIndex(storageDir)[String(payload.incident_id)];
        if (!rec) {
          return res.status(404).json({ detail: "Incident record not found" });
        }
        expected = rec.input_data_hash;
      }
    }

    if (!expected) {
      return res.status(400).json({ detail: "Provide expected_hash, request_id, or incident_id" });
    }

    if (!rawText) {
      const lookupHash = payload.evidence_hash || expected;
      const ev = loadEvidence(lookupHash, storageDir);
      if (!ev) {
        return res.status(404).json({ detail: "Off-chain evidence file not found" });
      }
      rawText = ev.raw;
    }

    const result = verifyPayloadIntegrity(rawText, expected);
    return res.json({
      ...result,
      status_label: result.valid ? "ЦІЛІСНІСТЬ ПІДТВЕРДЖЕНО" : "ВИЯВЛЕНО ПІДМІНУ ДАНИХ",
    });
  });

  app.post("/api/telemetry/check", async (req, res) => {
    const parsed = telemetryCheckSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(422).json({ detail: parsed.error.issues });
    }
    const payload = parsed.data;
    const session = {
      hour: payload.hour,
      requests_per_hour: payload.requests_per_hour,
      unique_resources: payload.unique_resources,
      failed_ratio: payload.failed_ratio,
      is_new_device: payload.is_new_device,
    };
    const result = await engine.predictSessionAnomaly(session);
    const modelVersion = engine.getModelHashes().anomaly_model?.keccak256 || `0x${"0".repeat(64)}`;

    const stored = saveEvidence(
      {
        user_address: payload.user_address,
        telemetry: session,
        model_version: modelVersion,
        anomaly_result: result,
        checked_at: new Date().toISOString(),
      },
      storageDir
    );

    let txHash: string | null = null;
    let incidentId: number | null = null;
    let onchainError: string | null = null;

    if (result.is_anomaly && payload.trigger_onchain) {
      if (!(await client.isReady())) {
        onchainError = "Blockchain not connected";
      } else {
        try {
          const sent = await client.sendRestrictUser({
            userAddress: payload.user_address,
            reasonCode: result.reason_code,
            anomalyBps: result.anomaly_score_bps,
            modelVersionHex: modelVersion,
            inputHashHex: stored.hash,
          });
          txHash = sent.txHash;
          incidentId = sent.incidentId;
          saveIncidentRecord(
            incidentId,
            {
              incident_id: incidentId,
              user: payload.user_address,
              tx_hash: txHash,
              input_data_hash: stored.hash,
              model_version: modelVersion,
              anomaly_result: result,
              telemetry: session,
            },
            storageDir
          );
        } catch (err: any) {
          onchainError = String(err?.message || err);
        }
      }
    }

    return res.json({
      ...result,
      model_version: modelVersion,
      input_data_hash: stored.hash,
      tx_hash: txHash,
      incident_id: incidentId,
      onchain_error: onchainError,
    });
  });

  app.get("/api/totp/info", (_req, res) => {
    res.json(getTotpInfo());
  });

  app.post("/api/totp/verify", async (req, res) => {
    const parsed = totpVerifySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(422).json({ detail: parsed.error.issues });
    }
    const payload = parsed.data;
    if (!verifyTotpCode(payload.code)) {
      return res.status(401).json({ detail: "Невірний 6-значний код 2FA TOTP" });
    }

    let chainId = 31337;
    let oracleAddr = "0x0000000000000000000000000000000000000001";
    let ts = payload.totp_timestamp ?? Math.floor(Date.now() / 1000);

    if (await client.isReady()) {
      chainId = await client.getChainId();
      oracleAddr = client.deployment!.contracts.auditAndRestrictionOracle;
      ts = payload.totp_timestamp ?? (await client.getLatestTimestamp());
    }

    try {
      const proof = await signTotpProof({
        chainId,
        oracleContractAddress: oracleAddr,
        incidentId: payload.incident_id,
        userAddress: payload.user_address,
        adminAddress: payload.admin_address,
        totpTimestamp: ts,
      });
      return res.json({ verified: true, ...proof });
    } catch (err: any) {
      return res.status(500).json({ detail: String(err?.message || err) });
    }
  });

  app.get("/api/audit", async (_req, res) => {
    const decisionsIdx = loadDecisionsIndex(storageDir);
    const incidentsIdx = loadIncidentsIndex(storageDir);
    if (!(await client.isReady())) {
      return res.json({
        blockchain_connected: false,
        requests: Object.values(decisionsIdx),
        incidents: Object.values(incidentsIdx),
        models: {},
      });
    }
    const requestsList = await client.getAllRequests();
    for (const item of requestsList as any[]) {
      const meta = decisionsIdx[String(item.request_id)] || {};
      item.tx_hash = meta.tx_hash ?? null;
      item.top_factors = meta.top_factors ?? [];
    }
    const incidentsList = await client.getAllIncidents();
    for (const item of incidentsList as any[]) {
      const meta = incidentsIdx[String(item.incident_id)] || {};
      item.tx_hash = meta.tx_hash ?? null;
      item.telemetry = meta.telemetry ?? null;
    }
    return res.json({
      blockchain_connected: true,
      requests: requestsList.reverse(),
      incidents: incidentsList.reverse(),
      models: await client.getRegisteredModels(),
    });
  });

  app.get("/api/tx/:hash", async (req, res) => {
    if (!/^0x[0-9a-fA-F]{64}$/.test(req.params.hash)) {
      return res.status(422).json({ detail: "Invalid transaction hash" });
    }
    if (!(await client.isReady())) {
      return res.status(503).json({ detail: "Blockchain not connected" });
    }
    const tx = await client.getTransactionInfo(req.params.hash as `0x${string}`);
    return tx ? res.json(tx) : res.status(404).json({ detail: "Transaction not found" });
  });

  app.get("/api/models", async (_req, res) => {
    const metricsPath = path.join(ARTIFACTS_DIR, "metrics_summary.json");
    const tuningPath = path.join(ARTIFACTS_DIR, "tuning_results.json");
    const cardPath = path.join(ROOT_DIR, "ml", "MODEL_CARD.md");
    const metrics = fs.existsSync(metricsPath) ? JSON.parse(fs.readFileSync(metricsPath, "utf-8")) : {};
    const tuning = fs.existsSync(tuningPath) ? JSON.parse(fs.readFileSync(tuningPath, "utf-8")) : [];
    const onchainModels = (await client.isReady()) ? await client.getRegisteredModels() : {};
    res.json({
      summary: metrics,
      tuning_count: Array.isArray(tuning) ? tuning.length : 0,
      onchain_registry: onchainModels,
      model_card_exists: fs.existsSync(cardPath),
    });
  });

  app.get("/api/monitor/status", async (_req, res) => {
    const stateFile = path.join(stateDir, "oracle_state.json");
    let oracleState: Record<string, any> = {};
    if (fs.existsSync(stateFile)) {
      try {
        oracleState = JSON.parse(fs.readFileSync(stateFile, "utf-8"));
      } catch {
        oracleState = {};
      }
    }
    let oracleAlive = false;
    if (oracleState.last_heartbeat) {
      const ageSec = (Date.now() - Date.parse(oracleState.last_heartbeat)) / 1000;
      oracleAlive = Number.isFinite(ageSec) && ageSec < 20;
    }
    const ready = await client.isReady();
    res.json({
      blockchain_connected: ready,
      block_number: ready ? await client.getBlockNumber() : null,
      oracle_alive: oracleAlive,
      oracle_state: oracleState,
    });
  });

  app.get("/api/monitor/events", async (_req, res) => {
    const chainEvents = (await client.isReady()) ? await client.getRecentEvents() : [];
    const oracleLogs: any[] = [];
    const logPath = path.join(stateDir, "oracle_events.jsonl");
    if (fs.existsSync(logPath)) {
      const lines = fs.readFileSync(logPath, "utf-8").trim().split("\n").filter(Boolean);
      for (const line of lines.slice(-40).reverse()) {
        try {
          oracleLogs.push(JSON.parse(line));
        } catch {
          continue;
        }
      }
    }
    res.json({ chain_events: chainEvents, oracle_logs: oracleLogs });
  });

  app.get("/api/drift", async (req, res) => {
    await engine.init();
    const meta = engine.getAccessMeta();
    const simulate = String(req.query.simulate_drift || "false").toLowerCase() === "true";

    const decisionsIdx = loadDecisionsIndex(storageDir);
    const liveRows = Object.values(decisionsIdx)
      .filter((d: any) => d && d.features)
      .map((d: any) => d.features as FeatureVector);

    let curMatrix: number[][];
    let curScores: number[];
    let source: string;

    if (simulate) {
      const simVecs: Float32Array[] = [];
      for (let i = 0; i < 120; i++) {
        const fake: FeatureVector = {
          RESOURCE: 900000 + ((i * 7919) % 99000),
          MGR_ID: 800000 + ((i * 6271) % 99000),
          ROLE_ROLLUP_1: 117900 + ((i * 31) % 600),
          ROLE_ROLLUP_2: 118000 + ((i * 53) % 900),
          ROLE_DEPTNAME: 117000 + ((i * 97) % 8000),
          ROLE_TITLE: 700000 + ((i * 113) % 10000),
          ROLE_FAMILY_DESC: 117000 + ((i * 257) % 170000),
          ROLE_FAMILY: 19000 + ((i * 401) % 290000),
          ROLE_CODE: 117000 + ((i * 73) % 3000),
        };
        simVecs.push(engine.encodeAccessFeatures(fake));
      }
      curScores = await engine.predictBatchProba(simVecs, meta.feature_names.length);
      curMatrix = simVecs.map((v) => Array.from(v));
      source = "simulated_drifted_batch";
    } else if (liveRows.length >= MIN_DRIFT_SAMPLE) {
      const vecs = liveRows.map((row) => engine.encodeAccessFeatures(row));
      curScores = await engine.predictBatchProba(vecs, meta.feature_names.length);
      curMatrix = vecs.map((v) => Array.from(v));
      source = `live_requests (n=${liveRows.length})`;
    } else {
      return res.json({
        source: "not_enough_requests",
        live_sample_count: liveRows.length,
        required_sample_count: MIN_DRIFT_SAMPLE,
        status: "NO_DATA",
        alert: `Замало заявок для оцінки дрейфу: ${liveRows.length} із ${MIN_DRIFT_SAMPLE}.`,
        score_psi: null,
        max_psi: null,
        ks_statistic: null,
        ks_pvalue: null,
        top_drifted_features: [],
      });
    }

    const drift = evaluateDrift(meta.reference_scores, curScores, meta.reference_matrix_sample, curMatrix, meta.feature_names);
    return res.json({ source, live_sample_count: liveRows.length, ...drift });
  });

  return app;
}
