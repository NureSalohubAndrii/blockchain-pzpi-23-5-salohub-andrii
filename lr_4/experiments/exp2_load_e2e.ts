import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { parseAbiItem } from "viem";
import { BlockchainClient } from "../../lr_3/backend/src/chain.js";
import { OnnxInferenceEngine } from "../../lr_3/backend/src/onnxEngine.js";
import { OracleService } from "../../lr_3/oracle/src/index.js";
import {
  deploySystem,
  ensureDirs,
  fundUsers,
  HARDHAT_KEYS,
  keccakId,
  LR4_DIR,
  makeClients,
  saveJson,
  sleep,
  summarizeSeries,
  testUser,
  withHardhatNode,
  writeAndWait,
} from "./common.js";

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
const ANOMALY = { hour: 3, requests_per_hour: 145, unique_resources: 34, failed_ratio: 0.72, is_new_device: 1 };
const USERS = [10, 50, 100, 200];
const REPEATS = 5;
const POLL_MS = 2000;
const RESOURCE = keccakId("PROD_DB_ANALYTICS");
const round = (value: number, digits = 2) => Number(value.toFixed(digits));

async function startServer(port: number, env: Record<string, string>) {
  const proc = spawn("npx", ["tsx", "experiments/bench_server.ts"], {
    cwd: LR4_DIR,
    env: { ...process.env, ...env, PORT: String(port) },
    stdio: ["ignore", "pipe", "inherit"],
    detached: true,
  });
  await new Promise<void>((resolve) => proc.stdout!.on("data", (chunk) => String(chunk).includes("ready") && resolve()));
  return () => process.kill(-proc.pid!, "SIGTERM");
}

function request(agent: http.Agent, port: number, method: string, url: string, body?: unknown) {
  return new Promise<{ status: number; ms: number; body: string }>((resolve) => {
    const t0 = performance.now();
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      {
        agent,
        host: "127.0.0.1",
        port,
        method,
        path: url,
        headers: data ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {},
      },
      (res) => {
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, ms: performance.now() - t0, body: text }));
      }
    );
    req.on("error", () => resolve({ status: 0, ms: performance.now() - t0, body: "" }));
    req.end(data);
  });
}

// Кожен віртуальний користувач надсилає наступний запит одразу після відповіді на попередній
async function loadPredict(port: number, durationMs = 3000) {
  const levels = [];
  const warm = new http.Agent({ keepAlive: true });
  // Перший запит завантажує моделі й таблиці кодування, у статистику він не входить
  const firstRequestMs = round((await request(warm, port, "POST", "/api/predict", FEATURES)).ms, 0);
  for (let i = 0; i < 500; i++) await request(warm, port, "POST", "/api/predict", FEATURES);
  warm.destroy();
  for (const users of USERS) {
    const rps: number[] = [];
    const latencies: number[] = [];
    let errors = 0;
    for (let rep = 0; rep < REPEATS; rep++) {
      const agent = new http.Agent({ keepAlive: true, maxSockets: users });
      const start = performance.now();
      let done = 0;
      await Promise.all(
        Array.from({ length: users }, async () => {
          while (performance.now() - start < durationMs) {
            const res = await request(agent, port, "POST", "/api/predict", FEATURES);
            done += 1;
            latencies.push(res.ms);
            if (res.status !== 200) errors += 1;
          }
        })
      );
      rps.push(done / ((performance.now() - start) / 1000));
      agent.destroy();
    }
    levels.push({
      users,
      rps: summarizeSeries(rps),
      latency_ms: summarizeSeries(latencies),
      requests: latencies.length,
      errors,
    });
  }
  return { firstRequestMs, levels };
}

async function benchModels() {
  const engine = new OnnxInferenceEngine();
  await engine.init();
  const run = async (fn: () => Promise<unknown>) => {
    for (let i = 0; i < 50; i++) await fn();
    const out: number[] = [];
    for (let i = 0; i < 1000; i++) {
      const t0 = performance.now();
      await fn();
      out.push(performance.now() - t0);
    }
    return summarizeSeries(out);
  };
  return {
    predict_ms: await run(() => engine.predictAccessOnly(FEATURES)),
    explain_ms: await run(() => engine.explainAccessPrediction(FEATURES)),
    anomaly_ms: await run(() => engine.predictSessionAnomaly(ANOMALY)),
  };
}

const RECOMMENDED = parseAbiItem(
  "event RecommendationAttached(uint256 indexed requestId, uint8 recommendation, uint16 confidenceScore, bytes32 modelVersion, bytes32 inputDataHash)"
);

// N користувачів подають заявки одночасно, оракул опитує вузол кожні 2 с, як у робочій системі
async function benchOracleQueue(rpcUrl: string, ctx: any, oracle: OracleService) {
  const { publicClient } = makeClients(rpcUrl);
  const levels = [];
  for (const users of USERS) {
    const waits: number[] = [];
    const throughput: number[] = [];
    const drain: number[] = [];
    for (let rep = 0; rep < REPEATS; rep++) {
      await sleep(Math.random() * POLL_MS);
      const fromBlock = (await publicClient.getBlockNumber()) + 1n;
      const start = performance.now();
      const submitted = new Map<number, number>();
      await Promise.all(
        Array.from({ length: users }, async (_, i) => {
          const tx = await writeAndWait(rpcUrl, testUser(i), ctx.arm.address, ctx.arm.abi, "submitRequest", [RESOURCE, 604800n]);
          const log = tx.receipt.logs.find((l) => l.address.toLowerCase() === ctx.arm.address.toLowerCase())!;
          submitted.set(Number(BigInt(log.topics[1]!)), performance.now());
        })
      );
      const finished = new Map<number, number>();
      while (finished.size < users) {
        await sleep(25);
        const logs = await publicClient.getLogs({ address: ctx.arm.address, event: RECOMMENDED, fromBlock, toBlock: "latest" });
        for (const log of logs) {
          const id = Number(log.args.requestId);
          if (!finished.has(id)) finished.set(id, performance.now());
        }
      }
      const times = [...finished.values()];
      for (const [id, t] of finished) waits.push(t - submitted.get(id)!);
      drain.push(Math.max(...times) - start);
      throughput.push((users - 1) / ((Math.max(...times) - Math.min(...times)) / 1000));
    }
    levels.push({
      users,
      wait_ms: summarizeSeries(waits),
      drain_ms: summarizeSeries(drain),
      requests_per_sec: summarizeSeries(throughput),
      oracle_errors: oracle.state.total_errors,
    });
    console.log("  oracle queue", users, summarizeSeries(throughput).mean, "req/s");
  }
  return levels;
}

async function benchE2e(rpcUrl: string, ctx: any, oracle: OracleService, marks: Map<number, any>, repeats = 30) {
  const { publicClient } = makeClients(rpcUrl);
  const stages: Record<string, number[]> = {
    submit_tx: [],
    poll_wait: [],
    ml: [],
    recommend_tx: [],
    oracle_other: [],
    approve_tx: [],
    check_access: [],
    total: [],
  };
  for (let i = 0; i < repeats; i++) {
    const user = testUser(i);
    await sleep(Math.random() * POLL_MS);
    const submit = await writeAndWait(rpcUrl, user, ctx.arm.address, ctx.arm.abi, "submitRequest", [RESOURCE, 604800n]);
    const submittedAt = performance.now();
    const id = Number(
      await publicClient.readContract({ address: ctx.arm.address, abi: ctx.arm.abi, functionName: "requestCount" })
    );
    while (!marks.get(id)?.end) await sleep(2);
    const mark = marks.get(id);
    const approve = await writeAndWait(rpcUrl, "resource_owner", ctx.arm.address, ctx.arm.abi, "approveRequest", [BigInt(id)]);
    const t0 = performance.now();
    await publicClient.readContract({
      address: ctx.acm.address,
      abi: ctx.acm.abi,
      functionName: "checkAccess",
      args: [user.address, RESOURCE],
    });
    const check = performance.now() - t0;
    const oracleTotal = mark.end - mark.start;
    const row = {
      submit_tx: submit.elapsedMs,
      poll_wait: mark.start - submittedAt,
      ml: mark.ml,
      recommend_tx: mark.tx,
      oracle_other: oracleTotal - mark.ml - mark.tx,
      approve_tx: approve.elapsedMs,
      check_access: check,
    };
    for (const [k, v] of Object.entries(row)) stages[k].push(v);
    stages.total.push(Object.values(row).reduce((a, b) => a + b, 0));
  }
  return Object.fromEntries(Object.entries(stages).map(([k, v]) => [k, summarizeSeries(v)]));
}

// Екран аудиту читає кожну заявку окремим викликом
async function benchAudit(port: number, publicClient: any, ctx: any, rpcUrl: string) {
  const agent = new http.Agent({ keepAlive: true });
  const rows = [];
  for (const target of [10, 50, 100, 200, 500, 1000]) {
    let count = Number(
      await publicClient.readContract({ address: ctx.arm.address, abi: ctx.arm.abi, functionName: "requestCount" })
    );
    for (; count < target; count++) {
      await writeAndWait(rpcUrl, testUser(count % 200), ctx.arm.address, ctx.arm.abi, "submitRequest", [RESOURCE, 604800n]);
    }
    const ms: number[] = [];
    for (let i = 0; i < 10; i++) ms.push((await request(agent, port, "GET", "/api/audit")).ms);
    rows.push({ requests: target, latency_ms: summarizeSeries(ms) });
  }
  agent.destroy();
  return rows;
}

// NFR-04: від надсилання телеметрії до підтвердженої транзакції restrictUser
async function benchAnomaly(port: number, repeats = 30) {
  const agent = new http.Agent({ keepAlive: true });
  const ms: number[] = [];
  for (let i = 0; i < repeats; i++) {
    const res = await request(agent, port, "POST", "/api/telemetry/check", {
      ...ANOMALY,
      user_address: testUser(i).address,
      trigger_onchain: true,
    });
    if (!JSON.parse(res.body).tx_hash) throw new Error(`restrictUser не надіслано: ${res.body}`);
    ms.push(res.ms);
  }
  agent.destroy();
  return summarizeSeries(ms);
}

export async function runExperiment() {
  ensureDirs();
  process.env.ORACLE_PRIVATE_KEY = HARDHAT_KEYS.oracle;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lr4-exp2-"));
  const result: Record<string, any> = {
    experiment: "exp2_load_e2e",
    host: { cpu: os.cpus()[0]?.model, cores: os.cpus().length, node: process.version },
  };
  try {
    result.model_ms = await benchModels();

    const stopIdle = await startServer(8101, {
      DEPLOYMENT_PATH: path.join(tmp, "none.json"),
      OFFCHAIN_DATA_DIR: path.join(tmp, "idle"),
      ORACLE_STATE_DIR: path.join(tmp, "idle-state"),
    });
    const load = await loadPredict(8101);
    result.first_request_ms = load.firstRequestMs;
    result.predict_load = load.levels;
    stopIdle();
    console.log("  predict load done");

    await withHardhatNode(8547, async (rpcUrl) => {
      const deployment = path.join(tmp, "a.json");
      const ctx = await deploySystem(rpcUrl, deployment);
      await fundUsers(rpcUrl, 200);
      const client = new BlockchainClient(rpcUrl, deployment);
      const oracle = new OracleService({ client, stateDir: path.join(tmp, "s1"), offchainDir: path.join(tmp, "d1") });
      await oracle.engine.init();

      const marks = new Map<number, any>();
      let current: any = null;
      const process_ = oracle.processRequest.bind(oracle);
      oracle.processRequest = async (id, ...rest) => {
        current = { start: performance.now(), ml: 0, tx: 0 };
        const out = await process_(id, ...rest);
        current.end = performance.now();
        marks.set(id, current);
        return out;
      };
      const explain = oracle.engine.explainAccessPrediction.bind(oracle.engine);
      oracle.engine.explainAccessPrediction = async (...args) => {
        const t0 = performance.now();
        const out = await explain(...args);
        current.ml = performance.now() - t0;
        return out;
      };
      const send = client.sendRecommendation.bind(client);
      client.sendRecommendation = async (params) => {
        const t0 = performance.now();
        const out = await send(params);
        current.tx = performance.now() - t0;
        return out;
      };

      let running = true;
      const loop = (async () => {
        while (running) {
          await oracle.pollOnce();
          await sleep(POLL_MS);
        }
      })();
      result.e2e_ms = await benchE2e(rpcUrl, ctx, oracle, marks);
      console.log("  e2e done");
      result.oracle_queue = await benchOracleQueue(rpcUrl, ctx, oracle);
      running = false;
      await loop;
    });

    await withHardhatNode(8548, async (rpcUrl) => {
      const deployment = path.join(tmp, "b.json");
      const ctx = await deploySystem(rpcUrl, deployment);
      await fundUsers(rpcUrl, 200);
      const stop = await startServer(8102, {
        RPC_URL: rpcUrl,
        DEPLOYMENT_PATH: deployment,
        OFFCHAIN_DATA_DIR: path.join(tmp, "d2"),
        ORACLE_STATE_DIR: path.join(tmp, "s2"),
      });
      try {
        result.audit_read = await benchAudit(8102, makeClients(rpcUrl).publicClient, ctx, rpcUrl);
        result.anomaly_response_ms = await benchAnomaly(8102);
      } finally {
        stop();
      }
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // У мережі з блоками оракул чекає підтвердження кожної рекомендації, тобто записує щонайбільше одну за блок
  const slot = 12;
  result.sepolia_oracle_limit = {
    slot_sec: slot,
    requests_per_day: (24 * 3600) / slot,
    queue_100_minutes: round((100 * slot) / 60, 1),
  };
  saveJson("exp2_load_e2e.json", result);
  return result;
}

if (process.argv[1]?.endsWith("exp2_load_e2e.ts")) {
  runExperiment().then((out) => console.log(JSON.stringify(out)));
}
