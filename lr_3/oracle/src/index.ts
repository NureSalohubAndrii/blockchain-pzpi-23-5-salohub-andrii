import fs from "node:fs";
import path from "node:path";
import { findResourceById, type FeatureVector } from "../../backend/src/catalog.js";
import { BlockchainClient } from "../../backend/src/chain.js";
import { OnnxInferenceEngine } from "../../backend/src/onnxEngine.js";
import {
  DEFAULT_DATA_DIR,
  clearDeploymentRecords,
  deletePendingProfile,
  getPendingProfile,
  ROOT_DIR,
  saveDecisionRecord,
  saveEvidence,
} from "../../backend/src/storage.js";

const DEFAULT_FEATURES: FeatureVector = {
  RESOURCE: 39353,
  MGR_ID: 85475,
  ROLE_ROLLUP_1: 117961,
  ROLE_ROLLUP_2: 118300,
  ROLE_DEPTNAME: 123472,
  ROLE_TITLE: 117905,
  ROLE_FAMILY_DESC: 117906,
  ROLE_FAMILY: 290919,
  ROLE_CODE: 117908,
};

export async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  maxAttempts: number = 4,
  baseDelayMs: number = 500
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, baseDelayMs * 2 ** (attempt - 1)));
      }
    }
  }
  throw lastError;
}

function profileKey(applicant: string, resourceId: string): string {
  return `${applicant.toLowerCase()}:${resourceId.toLowerCase()}`;
}

export interface OracleState {
  last_processed_block: number;
  processed_requests: number[];
  started_at: string;
  last_heartbeat: string | null;
  total_processed: number;
  total_errors: number;
  model_version: string;
  deployment_id?: string;
}

export class OracleService {
  public readonly client: BlockchainClient;
  public readonly engine: OnnxInferenceEngine;
  public readonly stateDir: string;
  public readonly offchainDir: string;
  public readonly stateFile: string;
  public readonly eventsLogFile: string;
  public readonly modelVersion: string;
  public state: OracleState;

  private readonly retryDelayMs: number;

  constructor(
    options: { client?: BlockchainClient; stateDir?: string; offchainDir?: string; retryDelayMs?: number } = {}
  ) {
    this.retryDelayMs = options.retryDelayMs ?? 500;
    this.client = options.client || new BlockchainClient();
    this.engine = new OnnxInferenceEngine();
    this.stateDir = options.stateDir || process.env.ORACLE_STATE_DIR || path.join(ROOT_DIR, "oracle", "state");
    this.offchainDir = options.offchainDir || process.env.OFFCHAIN_DATA_DIR || DEFAULT_DATA_DIR;
    this.stateFile = path.join(this.stateDir, "oracle_state.json");
    this.eventsLogFile = path.join(this.stateDir, "oracle_events.jsonl");
    this.modelVersion = this.engine.getModelHashes().access_model?.keccak256 || `0x${"0".repeat(64)}`;
    this.state = this.loadState();
  }

  private loadState(): OracleState {
    if (fs.existsSync(this.stateFile)) {
      try {
        return JSON.parse(fs.readFileSync(this.stateFile, "utf-8")) as OracleState;
      } catch {
      }
    }
    return {
      last_processed_block: -1,
      processed_requests: [],
      started_at: new Date().toISOString(),
      last_heartbeat: null,
      total_processed: 0,
      total_errors: 0,
      model_version: this.modelVersion,
    };
  }

  private saveState(): void {
    fs.mkdirSync(this.stateDir, { recursive: true });
    this.state.last_heartbeat = new Date().toISOString();
    this.state.model_version = this.modelVersion;
    fs.writeFileSync(this.stateFile, JSON.stringify(this.state, null, 2), "utf-8");
  }

  private appendEventLog(entry: Record<string, any>): void {
    fs.mkdirSync(this.stateDir, { recursive: true });
    const payload = { timestamp: new Date().toISOString(), ...entry };
    fs.appendFileSync(this.eventsLogFile, `${JSON.stringify(payload)}\n`, "utf-8");
  }

  private resolveFeatures(applicant: string, resourceId: string): { features: FeatureVector; source: string } {
    const custom = getPendingProfile(profileKey(applicant, resourceId), this.offchainDir);
    if (custom) {
      return { features: custom as FeatureVector, source: "profile" };
    }
    const found = findResourceById(resourceId);
    return { features: { ...(found?.default_features ?? DEFAULT_FEATURES) }, source: "default" };
  }

  private markProcessed(requestId: number): void {
    this.state.processed_requests.push(requestId);
    this.saveState();
  }

  async processRequest(requestId: number, applicant: string, resourceId: string, durationSeconds: number) {
    if (this.state.processed_requests.includes(requestId)) {
      return null;
    }

    const onchain = await retryWithBackoff(() => this.client.getRequest(requestId), 4, this.retryDelayMs);
    if (onchain.status !== "PENDING") {
      this.markProcessed(requestId);
      return null;
    }
    if (onchain.deadline < (await this.client.getLatestTimestamp())) {
      this.appendEventLog({ action: "SKIPPED_DEADLINE", request_id: requestId });
      this.markProcessed(requestId);
      return null;
    }

    const { features, source } = this.resolveFeatures(applicant, resourceId);
    const explanation = await this.engine.explainAccessPrediction(features);
    const stored = saveEvidence(
      {
        request_id: requestId,
        applicant,
        resource_id: resourceId,
        duration_seconds: durationSeconds,
        features,
        features_source: source,
        model_family: explanation.model_family,
        model_version: this.modelVersion,
        prediction: explanation,
      },
      this.offchainDir
    );

    // Перед кожною спробою стан читається з контракту: попередня транзакція могла пройти, а відповідь загубитися
    const txHash = await retryWithBackoff(
      async () => {
        const current = await this.client.getRequest(requestId);
        if (current.status === "PENDING") {
          return this.client.sendRecommendation({
            requestId,
            recommendationCode: explanation.verdict === "APPROVE" ? 1 : 2,
            confidenceBps: explanation.confidence_bps,
            modelVersionHex: this.modelVersion,
            inputHashHex: stored.hash,
          });
        }
        const isOurs = current.input_data_hash.toLowerCase() === stored.hash.toLowerCase();
        return isOurs ? this.client.findRecommendationTx(requestId) : null;
      },
      4,
      this.retryDelayMs
    );
    if (!txHash) {
      this.appendEventLog({ action: "SKIPPED_STATE_CHANGED", request_id: requestId });
      this.markProcessed(requestId);
      return null;
    }

    const record = {
      request_id: requestId,
      applicant,
      resource_id: resourceId,
      verdict: explanation.verdict,
      confidence_bps: explanation.confidence_bps,
      confidence_pct: Number((explanation.confidence_bps / 100.0).toFixed(2)),
      approve_probability: explanation.approve_probability,
      model_family: explanation.model_family,
      model_version: this.modelVersion,
      input_data_hash: stored.hash,
      tx_hash: txHash,
      top_factors: explanation.top_factors,
      features,
      features_source: source,
      processed_at: new Date().toISOString(),
    };
    saveDecisionRecord(requestId, record, this.offchainDir);
    deletePendingProfile(profileKey(applicant, resourceId), this.offchainDir);

    this.state.total_processed += 1;
    this.markProcessed(requestId);
    this.appendEventLog({
      action: "RECOMMENDATION_ATTACHED",
      request_id: requestId,
      verdict: explanation.verdict,
      confidence_bps: explanation.confidence_bps,
      tx_hash: txHash,
      input_data_hash: stored.hash,
    });
    return record;
  }

  async pollOnce(): Promise<number> {
    if (!(await this.client.isReady())) {
      this.saveState();
      return 0;
    }

    const dep = this.client.deployment;
    const depId = dep ? `${dep.deployedAt || ""}:${dep.contracts.accessRequestManager}` : "";
    if (depId && this.state.deployment_id && this.state.deployment_id !== depId) {
      this.state.last_processed_block = -1;
      this.state.processed_requests = [];
      clearDeploymentRecords(this.offchainDir);
      this.appendEventLog({ action: "DEPLOYMENT_CHANGED_RESET", deployment_id: depId });
    }
    if (depId) {
      this.state.deployment_id = depId;
    }

    const latestBlock = await this.client.getBlockNumber();
    if (this.state.last_processed_block > latestBlock) {
      this.state.last_processed_block = -1;
      this.state.processed_requests = [];
    }

    const fromBlock = Math.max(0, this.state.last_processed_block + 1);
    if (fromBlock > latestBlock) {
      this.saveState();
      return 0;
    }

    const logs = await retryWithBackoff(() =>
      this.client.getRequestSubmittedLogs(BigInt(fromBlock), BigInt(latestBlock))
    );

    let handled = 0;
    let processedUpTo = latestBlock;
    for (const log of logs as any[]) {
      const reqId = Number(log.args.requestId);
      const applicant = String(log.args.applicant);
      const resId = String(log.args.resourceId);
      const duration = Number(log.args.durationSeconds);
      try {
        const res = await this.processRequest(reqId, applicant, resId, duration);
        if (res) {
          handled += 1;
        }
      } catch (err: any) {
        this.state.total_errors += 1;
        // Блок не вважається прочитаним, доки всі його заявки не оброблено, тож наступне опитування повторить спробу
        processedUpTo = Math.min(processedUpTo, Number(log.blockNumber) - 1);
        this.appendEventLog({ action: "ERROR", request_id: reqId, error: String(err?.message || err) });
      }
    }

    this.state.last_processed_block = processedUpTo;
    this.saveState();
    return handled;
  }

  async runForever(): Promise<void> {
    await this.engine.init();
    const intervalMs = Number(process.env.POLL_INTERVAL_SEC || "2") * 1000;
    this.appendEventLog({ action: "ORACLE_STARTED", model_version: this.modelVersion });
    console.log(`TS ONNX Oracle started. Model version: ${this.modelVersion}`);
    while (true) {
      try {
        await this.pollOnce();
      } catch (err: any) {
        this.state.total_errors += 1;
        this.appendEventLog({ action: "POLL_ERROR", error: String(err?.message || err) });
        this.saveState();
      }
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  }
}

const isEntrypoint = process.argv[1] && process.argv[1].endsWith(path.join("oracle", "src", "index.ts"));
if (isEntrypoint) {
  const service = new OracleService();
  service.runForever();
}
