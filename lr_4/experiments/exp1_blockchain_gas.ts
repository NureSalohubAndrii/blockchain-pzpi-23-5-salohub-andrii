import fs from "node:fs";
import path from "node:path";
import { type Hex } from "viem";
import { signTotpProof } from "../../lr_3/backend/src/totpService.js";
import {
  ACCOUNTS,
  buildMerkleTree,
  deploySystem,
  ensureDirs,
  fundUsers,
  getMerkleProof,
  HARDHAT_KEYS,
  keccakId,
  makeClients,
  RESULTS_DIR,
  saveJson,
  summarizeSeries,
  testUser,
  withHardhatNode,
  writeAndWait,
} from "./common.js";

const REQUESTS = 200;
const INCIDENTS = 30;
const BATCH_SIZES = [4, 16, 64, 256, 1024, 4096];
// Перші виклики повільніші через прогрівання вузла, у статистику затримки вони не входять
const WARMUP = 5;

const REQUESTS_PER_DAY = 1000;
const DAYS = 30;
const ANOMALY_SHARE = 0.035;

// Ціни взято зі звіту ЛР 2 (станом на 23.12.2026)
const ETH_USD = 1520;
const POL_USD = 0.06;
const NETWORKS: Array<[string, number, number]> = [
  ["Ethereum, 1 гвей", 1, ETH_USD],
  ["Ethereum, 8 гвей", 8, ETH_USD],
  ["Arbitrum One", 0.02, ETH_USD],
  ["Base", 0.005, ETH_USD],
  ["Polygon PoS", 272, POL_USD],
];

export async function runExperiment() {
  ensureDirs();
  const names = [
    "submitRequest",
    "attachRecommendation",
    "approveRequest",
    "restrictUser",
    "unrestrictWithTOTP",
    "anchorAuditBatch",
  ];
  const latency: Record<string, number[]> = Object.fromEntries(names.map((n) => [n, []]));
  const gas: Record<string, number[]> = Object.fromEntries(names.map((n) => [n, []]));
  const record = (name: string, tx: { elapsedMs: number; receipt: { gasUsed: bigint } }) => {
    latency[name].push(Number(tx.elapsedMs.toFixed(3)));
    gas[name].push(Number(tx.receipt.gasUsed));
    return Number(tx.receipt.gasUsed);
  };
  const scaling: Array<Record<string, number>> = [];
  const merkle: Array<Record<string, number | boolean>> = [];
  let deploymentGas = {};

  await withHardhatNode(8546, async (rpcUrl) => {
    const { publicClient } = makeClients(rpcUrl);
    const ctx = await deploySystem(rpcUrl);
    deploymentGas = ctx.deployment.deploymentGas;
    const resId = keccakId("PROD_DB_ANALYTICS");
    await fundUsers(rpcUrl, REQUESTS);

    for (let i = 1; i <= REQUESTS; i++) {
      const user = testUser(i - 1);
      const submit = await writeAndWait(rpcUrl, user, ctx.arm.address, ctx.arm.abi, "submitRequest", [resId, 604800n]);
      const attach = await writeAndWait(rpcUrl, "oracle", ctx.arm.address, ctx.arm.abi, "attachRecommendation", [
        BigInt(i),
        1,
        8750,
        ctx.accessHash,
        keccakId(`request-${i}`),
      ]);
      const approve = await writeAndWait(rpcUrl, "resource_owner", ctx.arm.address, ctx.arm.abi, "approveRequest", [
        BigInt(i),
      ]);
      scaling.push({
        record_index: i,
        submit_gas: record("submitRequest", submit),
        attach_gas: record("attachRecommendation", attach),
        approve_gas: record("approveRequest", approve),
      });
    }

    for (let i = 1; i <= INCIDENTS; i++) {
      const user = testUser(i - 1).address;
      const restrict = await writeAndWait(rpcUrl, "oracle", ctx.audit.address, ctx.audit.abi, "restrictUser", [
        user,
        1,
        9100,
        ctx.anomalyHash,
        keccakId(`incident-${i}`),
      ]);
      record("restrictUser", restrict);
      const ts = Number((await publicClient.getBlock({ blockTag: "latest" })).timestamp);
      const proof = await signTotpProof({
        chainId: ctx.chainId,
        oracleContractAddress: ctx.audit.address,
        incidentId: i,
        userAddress: user,
        adminAddress: ACCOUNTS.admin.address,
        totpTimestamp: ts,
        privateKey: HARDHAT_KEYS.totp_signer,
      });
      const unrestrict = await writeAndWait(rpcUrl, "admin", ctx.audit.address, ctx.audit.abi, "unrestrictWithTOTP", [
        BigInt(i),
        user,
        BigInt(ts),
        proof.signature,
      ]);
      record("unrestrictWithTOTP", unrestrict);
    }

    let batchId = 0;
    for (const size of BATCH_SIZES) {
      for (let rep = 0; rep < 5; rep++) {
        batchId += 1;
        const leaves: Hex[] = Array.from({ length: size }, (_, j) => keccakId(`log-${batchId}-${j}`));
        const { root, levels } = buildMerkleTree(leaves);
        const now = Number((await publicClient.getBlock({ blockTag: "latest" })).timestamp);
        const anchor = await writeAndWait(rpcUrl, "oracle", ctx.audit.address, ctx.audit.abi, "anchorAuditBatch", [
          root,
          size,
          BigInt(now - 3600),
          BigInt(now),
        ]);
        const anchorGas = record("anchorAuditBatch", anchor);
        const proof = getMerkleProof(levels, 0);
        const call = {
          address: ctx.audit.address,
          abi: ctx.audit.abi,
          functionName: "verifyAuditLeaf",
          args: [BigInt(batchId), leaves[0], proof],
          account: ACCOUNTS.admin.address,
        };
        merkle.push({
          batch_size: size,
          proof_length: proof.length,
          anchor_gas: anchorGas,
          verify_leaf_gas: Number(await publicClient.estimateContractGas(call)),
          verified: Boolean(await publicClient.readContract(call)),
        });
      }
    }
  });

  const typical = (name: string) => summarizeSeries(gas[name].slice(1)).median;
  const typicalGas = Object.fromEntries(names.map((n) => [n, typical(n)]));
  const requestCycle = typicalGas.submitRequest + typicalGas.attachRecommendation + typicalGas.approveRequest;
  const incidentCycle = typicalGas.restrictUser + typicalGas.unrestrictWithTOTP;
  const requestsPerMonth = REQUESTS_PER_DAY * DAYS;
  const incidentsPerMonth = requestsPerMonth * ANOMALY_SHARE;
  const monthlyGas =
    requestsPerMonth * requestCycle + incidentsPerMonth * incidentCycle + 24 * DAYS * typicalGas.anchorAuditBatch;

  const costs = NETWORKS.map(([network, gwei, usd]) => ({
    network,
    gas_price_gwei: gwei,
    token_usd: usd,
    request_usd: Number((requestCycle * gwei * 1e-9 * usd).toPrecision(4)),
    month_usd: Number((monthlyGas * gwei * 1e-9 * usd).toFixed(2)),
  }));

  fs.writeFileSync(
    path.join(RESULTS_DIR, "exp1_gas_scaling.csv"),
    ["record_index,submit_gas,attach_gas,approve_gas"]
      .concat(scaling.map((r) => `${r.record_index},${r.submit_gas},${r.attach_gas},${r.approve_gas}`))
      .join("\n") + "\n"
  );

  const result = {
    experiment: "exp1_blockchain_gas",
    latency_ms: Object.fromEntries(names.map((n) => [n, summarizeSeries(latency[n].slice(WARMUP))])),
    latency_raw_ms: latency,
    gas: Object.fromEntries(names.map((n) => [n, summarizeSeries(gas[n])])),
    typical_gas: typicalGas,
    request_cycle_gas: requestCycle,
    incident_cycle_gas: incidentCycle,
    deployment_gas: deploymentGas,
    record_scaling: scaling,
    merkle_scaling: merkle,
    monthly_load: {
      requests: requestsPerMonth,
      incidents: incidentsPerMonth,
      audit_batches: 24 * DAYS,
      gas: monthlyGas,
    },
    costs,
  };
  saveJson("exp1_blockchain_gas.json", result);
  return result;
}

if (process.argv[1]?.endsWith("exp1_blockchain_gas.ts")) {
  runExperiment().then((out) => console.log(out.latency_ms, out.typical_gas, out.request_cycle_gas, out.costs, out.merkle_scaling));
}
