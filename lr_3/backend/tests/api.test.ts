import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { saveDecisionRecord, saveEvidence } from "../src/storage.js";
import { getTotpInstance } from "../src/totpService.js";
import { retryWithBackoff } from "../../oracle/src/index.js";

const SAMPLE_FEATURES = {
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

const TEST_KEY = `0x${"11".repeat(32)}` as `0x${string}`;

describe("Adaptive Access Control TypeScript API (ONNX + Viem + otpauth)", () => {
  let server: http.Server;
  let baseUrl: string;
  let tmpDir: string;
  let dataDir: string;

  beforeAll(async () => {
    process.env.TOTP_SIGNER_PRIVATE_KEY = TEST_KEY;
    process.env.TOTP_SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
    process.env.TOTP_DEMO = "true";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "aac-ts-test-"));
    dataDir = path.join(tmpDir, "offchain");
    const stateDir = path.join(tmpDir, "oracle_state");

    const mockChain: any = {
      isReady: async () => false,
      deployment: null,
      getBlockNumber: async () => null,
      getRecentEvents: async () => [],
    };

    const app = createApp({ chainClient: mockChain, dataDir, oracleStateDir: stateDir });
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("returns ok health status with ts-onnx runtime", async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.status).toBe("ok");
    expect(body.runtime).toBe("node-ts-onnx");
  });

  it("exposes OpenAPI 3.0 specification", async () => {
    const res = await fetch(`${baseUrl}/openapi.json`);
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.info.title).toBe("Adaptive Access Control API");
    expect(body.paths["/api/predict"]).toBeDefined();
    expect(body.paths["/api/integrity/verify"]).toBeDefined();
  });

  it("returns resources catalog with keccak256 ids", async () => {
    const res = await fetch(`${baseUrl}/api/resources`);
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.resources.length).toBeGreaterThanOrEqual(4);
    for (const item of body.resources) {
      expect(item.resource_id.startsWith("0x")).toBe(true);
      expect(item.resource_id.length).toBe(66);
    }
  });

  it("runs ONNX HistGradientBoosting prediction and local explanation", async () => {
    const res = await fetch(`${baseUrl}/api/predict`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(SAMPLE_FEATURES),
    });
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.verdict).toBe("APPROVE");
    expect(body.confidence_bps).toBeGreaterThanOrEqual(0);
    expect(body.confidence_bps).toBeLessThanOrEqual(10000);
    expect(body.top_factors.length).toBeGreaterThanOrEqual(3);
    expect(body.model_version.startsWith("0x")).toBe(true);

    const riskyRes = await fetch(`${baseUrl}/api/predict`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        RESOURCE: 42085,
        MGR_ID: 13794,
        ROLE_ROLLUP_1: 117961,
        ROLE_ROLLUP_2: 118052,
        ROLE_DEPTNAME: 120417,
        ROLE_TITLE: 118702,
        ROLE_FAMILY_DESC: 125047,
        ROLE_FAMILY: 118704,
        ROLE_CODE: 118705,
      }),
    });
    expect(riskyRes.status).toBe(200);
    const riskyBody: any = await riskyRes.json();
    expect(riskyBody.verdict).toBe("REJECT");
    expect(riskyBody.confidence_bps).toBeGreaterThan(7000);
  });

  it("rejects negative invalid feature vector with 422", async () => {
    const res = await fetch(`${baseUrl}/api/predict`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...SAMPLE_FEATURES, RESOURCE: -10 }),
    });
    expect(res.status).toBe(422);
  });

  it("saves pending request profile", async () => {
    const res = await fetch(`${baseUrl}/api/requests/profile`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        applicant: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65",
        resource_id: `0x${"aa".repeat(32)}`,
        features: SAMPLE_FEATURES,
      }),
    });
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.saved).toBe(true);
  });

  it("verifies intact and detects tampered evidence via keccak256", async () => {
    const stored = saveEvidence({ request_id: 1, features: SAMPLE_FEATURES, verdict: "APPROVE" }, dataDir);
    saveDecisionRecord(1, { request_id: 1, input_data_hash: stored.hash }, dataDir);

    const okRes = await fetch(`${baseUrl}/api/integrity/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ request_id: 1 }),
    });
    expect(okRes.status).toBe(200);
    expect((await okRes.json() as any).valid).toBe(true);

    const tampered = stored.raw.replace("APPROVE", "REJECT");
    const badRes = await fetch(`${baseUrl}/api/integrity/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ request_id: 1, raw_json: tampered }),
    });
    expect(badRes.status).toBe(200);
    const badBody: any = await badRes.json();
    expect(badBody.valid).toBe(false);
    expect(badBody.computed_hash).not.toBe(badBody.expected_hash);
  });

  it("serves evidence file and returns 404 for unknown hash", async () => {
    const stored = saveEvidence({ sample: 123 }, dataDir);
    const ok = await fetch(`${baseUrl}/api/evidence/${stored.hash}`);
    expect(ok.status).toBe(200);
    expect((await ok.json() as any).parsed.sample).toBe(123);

    const missing = await fetch(`${baseUrl}/api/evidence/0x${"00".repeat(32)}`);
    expect(missing.status).toBe(404);
  });

  it("distinguishes normal and anomalous sessions via ONNX IsolationForest", async () => {
    const normalRes = await fetch(`${baseUrl}/api/telemetry/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        user_address: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65",
        hour: 14,
        requests_per_hour: 15,
        unique_resources: 3,
        failed_ratio: 0.02,
        is_new_device: 0,
        trigger_onchain: false,
      }),
    });
    expect(normalRes.status).toBe(200);
    expect((await normalRes.json() as any).is_anomaly).toBe(false);

    const anomRes = await fetch(`${baseUrl}/api/telemetry/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        user_address: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65",
        hour: 3,
        requests_per_hour: 140,
        unique_resources: 35,
        failed_ratio: 0.75,
        is_new_device: 1,
        trigger_onchain: false,
      }),
    });
    expect(anomRes.status).toBe(200);
    const anomBody: any = await anomRes.json();
    expect(anomBody.is_anomaly).toBe(true);
    expect(anomBody.anomaly_score_bps).toBeGreaterThan(5000);
  });

  it("verifies valid otpauth TOTP code and signs ECDSA proof via viem", async () => {
    const infoRes = await fetch(`${baseUrl}/api/totp/info`);
    expect(infoRes.status).toBe(200);
    expect((await infoRes.json() as any).provisioning_uri).toContain("otpauth://");

    const code = getTotpInstance().generate();
    const res = await fetch(`${baseUrl}/api/totp/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code,
        incident_id: 1,
        user_address: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65",
        admin_address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
        totp_timestamp: 1735689600,
      }),
    });
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.verified).toBe(true);
    expect(body.signature.startsWith("0x")).toBe(true);
    expect(body.signer.toLowerCase()).toBe(privateKeyToAccount(TEST_KEY).address.toLowerCase());
  });

  it("hides TOTP secret and current code outside demo mode", async () => {
    process.env.TOTP_DEMO = "false";
    try {
      const body: any = await (await fetch(`${baseUrl}/api/totp/info`)).json();
      expect(body.demo).toBe(false);
      expect(body.provisioning_uri).toBeUndefined();
      expect(body.current_demo_code).toBeUndefined();
    } finally {
      process.env.TOTP_DEMO = "true";
    }
  });

  it("validates transaction hash and reports disconnected blockchain", async () => {
    expect((await fetch(`${baseUrl}/api/tx/0x123`)).status).toBe(422);
    expect((await fetch(`${baseUrl}/api/tx/0x${"ab".repeat(32)}`)).status).toBe(503);
  });

  it("rejects invalid TOTP code with 401", async () => {
    const res = await fetch(`${baseUrl}/api/totp/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: "000000",
        incident_id: 1,
        user_address: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65",
        admin_address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
      }),
    });
    expect(res.status).toBe(401);
  });

  it("returns model metrics summary", async () => {
    const res = await fetch(`${baseUrl}/api/models`);
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.summary.best_access_model).toBe("HistGradientBoosting");
    expect(body.summary.models.length).toBe(4);
  });

  it("detects simulated data drift via PSI and KS", async () => {
    const okRes = await fetch(`${baseUrl}/api/drift`);
    expect(okRes.status).toBe(200);
    expect((await okRes.json() as any).status).toBe("NO_DATA");

    const driftRes = await fetch(`${baseUrl}/api/drift?simulate_drift=true`);
    expect(driftRes.status).toBe(200);
    const body: any = await driftRes.json();
    expect(["WARNING", "CRITICAL"]).toContain(body.status);
    expect(body.max_psi).toBeGreaterThanOrEqual(0.1);
    expect(body.ks_pvalue).toBeLessThan(0.05);
  });

  it("exposes monitoring endpoints and retries flaky oracle calls", async () => {
    const st = await fetch(`${baseUrl}/api/monitor/status`);
    expect(st.status).toBe(200);
    expect((await st.json() as any)).toHaveProperty("oracle_alive");

    const ev = await fetch(`${baseUrl}/api/monitor/events`);
    expect(ev.status).toBe(200);
    const evBody: any = await ev.json();
    expect(evBody).toHaveProperty("chain_events");
    expect(evBody).toHaveProperty("oracle_logs");

    let count = 0;
    const out = await retryWithBackoff(
      async () => {
        count += 1;
        if (count < 3) {
          throw new Error("temporary RPC drop");
        }
        return "ok";
      },
      4,
      10
    );
    expect(out).toBe("ok");
    expect(count).toBe(3);
  });
});
