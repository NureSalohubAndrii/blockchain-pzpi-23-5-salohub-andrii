import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OracleService } from "../../oracle/src/index.js";
import { RISK_PRESETS } from "../src/catalog.js";
import { computeKsPvalue } from "../src/onnxEngine.js";
import { loadDecisionsIndex, loadEvidence, savePendingProfile } from "../src/storage.js";

const APPLICANT = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65";
const RESOURCE_ID = `0x${"aa".repeat(32)}`;
const ZERO = `0x${"00".repeat(32)}`;
const TX = `0x${"cd".repeat(32)}`;

function fakeChain() {
  const request = { status: "PENDING", input_data_hash: ZERO, deadline: 2_000 };
  return {
    request,
    sent: [] as any[],
    failBeforeSend: 0,
    loseReceipt: false,
    deployment: { deployedAt: "t1", contracts: { accessRequestManager: "0x1" } },
    isReady: async () => true,
    getBlockNumber: async () => 5,
    getLatestTimestamp: async () => 1_000,
    getRequest: async () => ({ ...request }),
    findRecommendationTx: async () => TX,
    getRequestSubmittedLogs: async (from: bigint, to: bigint) =>
      from <= 5n && to >= 5n
        ? [{ blockNumber: 5n, args: { requestId: 1n, applicant: APPLICANT, resourceId: RESOURCE_ID, durationSeconds: 3600n } }]
        : [],
    async sendRecommendation(params: any) {
      if (this.failBeforeSend > 0) {
        this.failBeforeSend -= 1;
        throw new Error("RPC timeout");
      }
      this.sent.push(params);
      request.status = "RECOMMENDED";
      request.input_data_hash = params.inputHashHex;
      if (this.loseReceipt) {
        this.loseReceipt = false;
        throw new Error("receipt timeout");
      }
      return TX;
    },
  };
}

describe("Oracle service reliability", () => {
  let dir: string;
  const service = (chain: any) =>
    new OracleService({ client: chain, stateDir: path.join(dir, "state"), offchainDir: path.join(dir, "data"), retryDelayMs: 1 });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "aac-oracle-"));
    const features = RISK_PRESETS.high_risk.overrides;
    savePendingProfile(`${APPLICANT}:${RESOURCE_ID}`, features, path.join(dir, "data"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("records one decision even after restart", async () => {
    const chain = fakeChain();
    expect(await service(chain).pollOnce()).toBe(1);
    expect(await service(chain).pollOnce()).toBe(0);
    expect(chain.sent.length).toBe(1);

    const record = loadDecisionsIndex(path.join(dir, "data"))["1"];
    expect(record.features_source).toBe("profile");
    expect(record.verdict).toBe("REJECT");
    const evidence = loadEvidence(record.input_data_hash, path.join(dir, "data"));
    expect(evidence!.parsed.salt).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("returns to a failed request on the next poll and keeps its profile", async () => {
    const chain = fakeChain();
    chain.failBeforeSend = 4;
    const oracle = service(chain);
    expect(await oracle.pollOnce()).toBe(0);
    expect(oracle.state.last_processed_block).toBe(4);
    expect(await oracle.pollOnce()).toBe(1);
    expect(loadDecisionsIndex(path.join(dir, "data"))["1"].features_source).toBe("profile");
  });

  it("does not send twice when the receipt is lost", async () => {
    const chain = fakeChain();
    chain.loseReceipt = true;
    expect(await service(chain).pollOnce()).toBe(1);
    expect(chain.sent.length).toBe(1);
    expect(loadDecisionsIndex(path.join(dir, "data"))["1"].tx_hash).toBe(TX);
  });

  it("skips a request cancelled by the applicant", async () => {
    const chain = fakeChain();
    chain.request.status = "CANCELLED";
    expect(await service(chain).pollOnce()).toBe(0);
    expect(chain.sent.length).toBe(0);
  });

  it("computes KS p-value close to SciPy", () => {
    expect(computeKsPvalue(0.0368, 2729, 2730)).toBeCloseTo(0.0478, 2);
    expect(computeKsPvalue(0.2, 1000, 1000)).toBeLessThan(1e-5);
    expect(computeKsPvalue(0.01, 100, 100)).toBe(1);
  });
});
