import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { createApp } from "../../lr_3/backend/src/app.js";
import { BlockchainClient } from "../../lr_3/backend/src/chain.js";
import { OnnxInferenceEngine } from "../../lr_3/backend/src/onnxEngine.js";
import { OracleService } from "../../lr_3/oracle/src/index.js";
import { createCentralizedApp } from "../centralized_baseline/src/app.js";
import {
  deploySystem,
  ensureDirs,
  fundUsers,
  HARDHAT_KEYS,
  keccakId,
  makeClients,
  saveJson,
  summarizeSeries,
  testUser,
  withHardhatNode,
  writeAndWait,
} from "./common.js";

const REPEATS = 100;
const WARMUP = 5;
const RESOURCE = "PROD_DB_ANALYTICS";
const FEATURES = {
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

async function listen(app: any) {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

async function post(url: string, body: unknown): Promise<any> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json();
}

// Обидва варіанти виконують однакові кроки: заявка, та сама модель, схвалення, перевірка права
async function centralized(dir: string, engine: OnnxInferenceEngine) {
  const { app, db } = createCentralizedApp(path.join(dir, "centralized.sqlite"));
  const { url, close } = await listen(app);
  const cycle: number[] = [];
  try {
    for (let i = 0; i < REPEATS + WARMUP; i++) {
      const applicant = `employee_${i}`;
      const t0 = performance.now();
      const { request_id: id } = await post(`${url}/requests`, { applicant, resource_id: RESOURCE, duration_seconds: 604800 });
      const out = await engine.explainAccessPrediction(FEATURES);
      await post(`${url}/requests/${id}/recommend`, {
        verdict: out.verdict,
        confidence_bps: out.confidence_bps,
        model_version: String(out.model_version),
      });
      await post(`${url}/requests/${id}/approve`, { approver: "owner" });
      const check: any = await (await fetch(`${url}/access/check?applicant=${applicant}&resource_id=${RESOURCE}`)).json();
      if (!check.allowed) throw new Error("Доступ мав бути дозволений");
      if (i >= WARMUP) cycle.push(performance.now() - t0);
    }

    // Адміністратор бази змінює рекомендацію і журнал напряму
    const before: any = await (await fetch(`${url}/audit`)).json();
    db.exec("UPDATE requests SET recommendation = 'REJECT' WHERE id = 1");
    db.exec("UPDATE audit_logs SET details = 'REJECT:9999' WHERE request_id = 1 AND action = 'RECOMMEND'");
    const after: any = await (await fetch(`${url}/audit`)).json();
    return {
      cycle,
      tamper: {
        before: before.requests[0].recommendation,
        after: after.requests[0].recommendation,
        log_after: after.audit_logs.find((l: any) => l.request_id === 1 && l.action === "RECOMMEND").details,
        detected: false,
        reason: "У схемі немає нічого, з чим можна порівняти змінений запис",
      },
    };
  } finally {
    await close();
    db.close();
  }
}

async function blockchain(dir: string) {
  return withHardhatNode(8549, async (rpcUrl) => {
    process.env.ORACLE_PRIVATE_KEY = HARDHAT_KEYS.oracle;
    const deployment = path.join(dir, "deployment.json");
    const data = path.join(dir, "data");
    const ctx = await deploySystem(rpcUrl, deployment);
    await fundUsers(rpcUrl, REPEATS + WARMUP);
    const { publicClient } = makeClients(rpcUrl);
    const client = new BlockchainClient(rpcUrl, deployment);
    const oracle = new OracleService({ client, stateDir: path.join(dir, "state"), offchainDir: data });
    await oracle.engine.init();
    const resourceId = keccakId(RESOURCE);
    const cycle: number[] = [];

    for (let i = 0; i < REPEATS + WARMUP; i++) {
      const user = testUser(i);
      const t0 = performance.now();
      await writeAndWait(rpcUrl, user, ctx.arm.address, ctx.arm.abi, "submitRequest", [resourceId, 604800n]);
      await oracle.pollOnce();
      await writeAndWait(rpcUrl, "resource_owner", ctx.arm.address, ctx.arm.abi, "approveRequest", [BigInt(i + 1)]);
      const allowed = await publicClient.readContract({
        address: ctx.acm.address,
        abi: ctx.acm.abi,
        functionName: "checkAccess",
        args: [user.address, resourceId],
      });
      if (!allowed) throw new Error("Доступ мав бути дозволений");
      if (i >= WARMUP) cycle.push(performance.now() - t0);
    }

    // Та сама спроба: адміністратор бази змінює збережений доказ
    const db = new DatabaseSync(path.join(data, "offchain.db"));
    const onchain = await client.getRequest(1);
    const row = db.prepare("SELECT payload FROM evidence WHERE hash = ?").get(onchain.input_data_hash) as any;
    db.prepare("UPDATE evidence SET payload = ? WHERE hash = ?").run(
      row.payload.replace('"APPROVE"', '"REJECT"'),
      onchain.input_data_hash
    );
    db.close();
    const { url, close } = await listen(createApp({ chainClient: client, dataDir: data, oracleStateDir: path.join(dir, "state") }));
    const check = await post(`${url}/api/integrity/verify`, { request_id: 1 });
    await close();
    return { cycle, tamper: { detected: check.valid === false, ...check } };
  });
}

export async function runExperiment() {
  ensureDirs();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lr4-exp4-"));
  try {
    const engine = new OnnxInferenceEngine();
    await engine.init();
    const cent = await centralized(dir, engine);
    const chain = await blockchain(dir);
    const result = {
      experiment: "exp4_centralized_vs_bc",
      note: "Час блокчейн-варіанта наведено без очікування наступного опитування оракула",
      centralized_cycle_ms: summarizeSeries(cent.cycle),
      centralized_raw_ms: cent.cycle.map((v) => Number(v.toFixed(3))),
      blockchain_cycle_ms: summarizeSeries(chain.cycle),
      blockchain_raw_ms: chain.cycle.map((v) => Number(v.toFixed(3))),
      centralized_tamper: cent.tamper,
      blockchain_tamper: chain.tamper,
    };
    saveJson("exp4_centralized_vs_bc.json", result);
    return result;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1]?.endsWith("exp4_centralized_vs_bc.ts")) {
  runExperiment().then((out) =>
    console.log(out.centralized_cycle_ms, out.blockchain_cycle_ms, out.centralized_tamper, out.blockchain_tamper)
  );
}
