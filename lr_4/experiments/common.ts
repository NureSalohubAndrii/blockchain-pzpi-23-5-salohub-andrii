import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import {
  BaseError,
  ContractFunctionRevertedError,
  concatHex,
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  padHex,
  stringToBytes,
  stringToHex,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
export const LR4_DIR = path.resolve(currentDir, "..");
export const WORKSPACE_DIR = path.resolve(LR4_DIR, "..");
export const LR3_DIR = path.join(WORKSPACE_DIR, "lr_3");
export const RESULTS_DIR = path.join(LR4_DIR, "results");
export const PLOTS_DIR = path.join(LR4_DIR, "plots");
export const ARTIFACTS_BASE = path.join(LR3_DIR, "blockchain", "artifacts", "contracts");

export const HARDHAT_KEYS: Record<string, Hex> = {
  admin: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  oracle: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  totp_signer: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  resource_owner: "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
  employee: "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
  attacker: "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba",
};

export const ACCOUNTS = Object.fromEntries(
  Object.entries(HARDHAT_KEYS).map(([k, v]) => [k, privateKeyToAccount(v)])
);

// Окремі тестові користувачі. Одна адреса в усіх заявках занижує газ: право на той самий ресурс лише перезаписується
export function testUser(index: number) {
  return mnemonicToAccount("test test test test test test test test test test test junk", { addressIndex: 100 + index });
}

export async function fundUsers(rpcUrl: string, count: number): Promise<void> {
  const client = createPublicClient({ transport: http(rpcUrl) });
  for (let i = 0; i < count; i++) {
    await client.request({
      method: "hardhat_setBalance" as any,
      params: [testUser(i).address, "0x8ac7230489e80000"] as any,
    });
  }
}

export const RESOURCE_KEYS = [
  "PROD_DB_ANALYTICS",
  "FINANCE_LEDGER_API",
  "HR_PAYROLL_VAULT",
  "ML_FEATURE_STORE",
];

export function ensureDirs(): void {
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  fs.mkdirSync(PLOTS_DIR, { recursive: true });
}

export function saveJson(filename: string, data: unknown): string {
  ensureDirs();
  const outPath = path.join(RESULTS_DIR, filename);
  fs.writeFileSync(outPath, JSON.stringify(data, null, 2), "utf-8");
  return outPath;
}

export function loadJson<T = any>(filename: string): T {
  return JSON.parse(fs.readFileSync(path.join(RESULTS_DIR, filename), "utf-8")) as T;
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

export function summarizeSeries(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const mean = sorted.reduce((acc, v) => acc + v, 0) / Math.max(n, 1);
  const variance =
    n > 1 ? sorted.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (n - 1) : 0;
  const q1 = percentile(sorted, 25);
  const med = percentile(sorted, 50);
  const q3 = percentile(sorted, 75);
  const round4 = (v: number) => Number(v.toFixed(4));
  return {
    n,
    mean: round4(mean),
    std: round4(Math.sqrt(variance)),
    min: round4(sorted[0] ?? 0),
    q1: round4(q1),
    median: round4(med),
    q3: round4(q3),
    iqr: round4(q3 - q1),
    p95: round4(percentile(sorted, 95)),
    p99: round4(percentile(sorted, 99)),
    max: round4(sorted[n - 1] ?? 0),
  };
}

export function keccakId(text: string): Hex {
  return keccak256(stringToBytes(text));
}

export function encodeBytes32(text: string): Hex {
  return padHex(stringToHex(text.slice(0, 32)), { dir: "right", size: 32 });
}

export function loadArtifact(fileName: string, contractName: string): { abi: Abi; bytecode: Hex } {
  const full = path.join(ARTIFACTS_BASE, fileName, `${contractName}.json`);
  const parsed = JSON.parse(fs.readFileSync(full, "utf-8"));
  return { abi: parsed.abi as Abi, bytecode: parsed.bytecode as Hex };
}

export function makeClients(rpcUrl: string) {
  const publicClient = createPublicClient({ transport: http(rpcUrl, { timeout: 15000 }), cacheTime: 0 });
  const wallets = Object.fromEntries(
    Object.entries(ACCOUNTS).map(([role, account]) => [
      role,
      createWalletClient({ account, transport: http(rpcUrl, { timeout: 15000 }) }),
    ])
  );
  return { publicClient, wallets };
}

export async function deployContract(
  rpcUrl: string,
  role: string,
  fileName: string,
  contractName: string,
  args: unknown[]
) {
  const { publicClient, wallets } = makeClients(rpcUrl);
  const { abi, bytecode } = loadArtifact(fileName, contractName);
  const t0 = performance.now();
  const hash = await wallets[role].deployContract({
    chain: null,
    account: ACCOUNTS[role],
    abi,
    bytecode,
    args,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  const elapsedMs = performance.now() - t0;
  if (receipt.status !== "success" || !receipt.contractAddress) {
    throw new Error(`Deployment failed for ${contractName}`);
  }
  return { address: receipt.contractAddress, abi, receipt, elapsedMs };
}

type Signer = string | ReturnType<typeof testUser>;

export async function writeAndWait(
  rpcUrl: string,
  signer: Signer,
  address: Address,
  abi: Abi,
  functionName: string,
  args: unknown[] = []
) {
  const { publicClient } = makeClients(rpcUrl);
  const account = typeof signer === "string" ? ACCOUNTS[signer] : signer;
  const wallet = createWalletClient({ account, transport: http(rpcUrl, { timeout: 15000 }) });
  const t0 = performance.now();
  const hash = await wallet.writeContract({ chain: null, account, address, abi, functionName, args });
  const receipt = await publicClient.waitForTransactionReceipt({ hash, pollingInterval: 50 });
  const elapsedMs = performance.now() - t0;
  if (receipt.status !== "success") {
    throw new Error(`Transaction reverted: ${hash}`);
  }
  return { hash, receipt, elapsedMs };
}

// Повертає назву помилки контракту. Самого факту revert замало: виклик міг впасти з іншої причини
export async function revertReason(
  rpcUrl: string,
  signer: Signer,
  address: Address,
  abi: Abi,
  functionName: string,
  args: unknown[] = []
): Promise<string> {
  const { publicClient } = makeClients(rpcUrl);
  const account = typeof signer === "string" ? ACCOUNTS[signer] : signer;
  try {
    await publicClient.simulateContract({ account, address, abi, functionName, args });
    return "SUCCESS";
  } catch (err) {
    const reverted = err instanceof BaseError ? err.walk((e) => e instanceof ContractFunctionRevertedError) : null;
    return reverted instanceof ContractFunctionRevertedError
      ? reverted.data?.errorName ?? reverted.signature ?? "UNKNOWN_REVERT"
      : `NOT_A_REVERT: ${String(err).slice(0, 80)}`;
  }
}

export async function deploySystem(rpcUrl: string, deploymentPath?: string) {
  const { publicClient } = makeClients(rpcUrl);
  const admin = ACCOUNTS.admin.address;
  const oracle = ACCOUNTS.oracle.address;
  const totp = ACCOUNTS.totp_signer.address;
  const owner = ACCOUNTS.resource_owner.address;

  const acm = await deployContract(rpcUrl, "admin", "AccessControlManager.sol", "AccessControlManager", [admin]);
  const arm = await deployContract(rpcUrl, "admin", "AccessRequestManager.sol", "AccessRequestManager", [
    admin,
    oracle,
    acm.address,
  ]);
  const audit = await deployContract(rpcUrl, "admin", "AuditAndRestrictionOracle.sol", "AuditAndRestrictionOracle", [
    admin,
    oracle,
    totp,
    acm.address,
  ]);

  const reqRole = await publicClient.readContract({
    address: acm.address,
    abi: acm.abi,
    functionName: "REQUEST_MANAGER_ROLE",
  });
  const orcRole = await publicClient.readContract({
    address: acm.address,
    abi: acm.abi,
    functionName: "ORACLE_CONTRACT_ROLE",
  });

  await writeAndWait(rpcUrl, "admin", acm.address, acm.abi, "grantRole", [reqRole, arm.address]);
  await writeAndWait(rpcUrl, "admin", acm.address, acm.abi, "grantRole", [orcRole, audit.address]);

  const resources: Record<string, { resourceId: Hex; owner: Address }> = {};
  for (const key of RESOURCE_KEYS) {
    const resId = keccakId(key);
    await writeAndWait(rpcUrl, "admin", acm.address, acm.abi, "setResourceOwner", [resId, owner]);
    resources[key] = { resourceId: resId, owner };
  }

  const hashes = JSON.parse(fs.readFileSync(path.join(LR3_DIR, "ml", "artifacts", "model_hashes.json"), "utf-8"));
  const accessHash = hashes.access_model.keccak256 as Hex;
  const anomalyHash = hashes.anomaly_model.keccak256 as Hex;

  await writeAndWait(rpcUrl, "admin", arm.address, arm.abi, "registerModelVersion", [
    accessHash,
    encodeBytes32("HGB_ACCESS_V1"),
  ]);
  await writeAndWait(rpcUrl, "admin", audit.address, audit.abi, "registerModelVersion", [
    anomalyHash,
    encodeBytes32("ISOFOREST_ANOM_V1"),
  ]);

  const chainId = Number(await publicClient.getChainId());
  const deployment = {
    network: "localhost",
    chainId,
    accounts: Object.fromEntries(Object.entries(ACCOUNTS).map(([k, v]) => [k, v.address])),
    contracts: {
      accessControlManager: acm.address,
      accessRequestManager: arm.address,
      auditAndRestrictionOracle: audit.address,
    },
    models: {
      accessModelVersion: accessHash,
      anomalyModelVersion: anomalyHash,
    },
    resources,
    deploymentGas: {
      AccessControlManager: Number(acm.receipt.gasUsed),
      AccessRequestManager: Number(arm.receipt.gasUsed),
      AuditAndRestrictionOracle: Number(audit.receipt.gasUsed),
    },
  };

  if (deploymentPath) {
    fs.mkdirSync(path.dirname(deploymentPath), { recursive: true });
    fs.writeFileSync(deploymentPath, JSON.stringify(deployment, null, 2), "utf-8");
  }

  return { acm, arm, audit, deployment, accessHash, anomalyHash, chainId };
}

export function buildMerkleTree(leaves: Hex[]): { root: Hex; levels: Hex[][] } {
  let level = [...leaves];
  const levels: Hex[][] = [level];
  while (level.length > 1) {
    const next: Hex[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = i + 1 < level.length ? level[i + 1] : left;
      const pair = left.toLowerCase() <= right.toLowerCase() ? concatHex([left, right]) : concatHex([right, left]);
      next.push(keccak256(pair));
    }
    level = next;
    levels.push(level);
  }
  return { root: levels[levels.length - 1][0], levels };
}

export function getMerkleProof(levels: Hex[][], index: number): Hex[] {
  const proof: Hex[] = [];
  let idx = index;
  for (let l = 0; l < levels.length - 1; l++) {
    const level = levels[l];
    const sibling = idx ^ 1;
    proof.push(sibling < level.length ? level[sibling] : level[idx]);
    idx = Math.floor(idx / 2);
  }
  return proof;
}

export async function withHardhatNode<T>(port: number, fn: (rpcUrl: string) => Promise<T>): Promise<T> {
  const rpcUrl = `http://127.0.0.1:${port}`;
  const proc: ChildProcess = spawn("npx", ["hardhat", "node", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: path.join(LR3_DIR, "blockchain"),
    stdio: "ignore",
    detached: true,
  });
  // npx запускає вузол окремим процесом, тому зупиняємо всю групу
  const stop = (signal: NodeJS.Signals) => {
    try {
      process.kill(-proc.pid!, signal);
    } catch {
      // процес уже завершився
    }
  };
  const publicClient = createPublicClient({ transport: http(rpcUrl) });
  let ready = false;
  for (let i = 0; i < 80; i++) {
    try {
      await publicClient.getBlockNumber();
      ready = true;
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  if (!ready) {
    stop("SIGKILL");
    throw new Error(`Hardhat node failed to start on port ${port}`);
  }
  try {
    return await fn(rpcUrl);
  } finally {
    stop("SIGTERM");
    await new Promise((r) => setTimeout(r, 500));
  }
}
