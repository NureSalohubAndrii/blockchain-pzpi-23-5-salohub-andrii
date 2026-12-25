// Затримка справжніх транзакцій у публічній тестовій мережі.
// Потрібні вузол і гаманець із тестовим ефіром:
//   PUBLIC_RPC=https://... PUBLIC_KEY=0x... npm run exp1:public
// Необов'язково: PUBLIC_CONTRACT (AccessRequestManager), PUBLIC_REPEATS, PUBLIC_NAME.
import { performance } from "node:perf_hooks";
import { createPublicClient, createWalletClient, http, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { keccakId, loadArtifact, saveJson, summarizeSeries } from "./common.js";

// AccessRequestManager із ЛР 2 у Sepolia
const LR2_CONTRACT = "0x15B9fEA86831d825f280DBA19459121cFdeEc4af";

async function main() {
  const rpcUrl = process.env.PUBLIC_RPC;
  const key = process.env.PUBLIC_KEY as Hex | undefined;
  if (!rpcUrl || !key) {
    throw new Error("Задайте PUBLIC_RPC і PUBLIC_KEY");
  }
  const name = process.env.PUBLIC_NAME ?? "sepolia";
  const repeats = Number(process.env.PUBLIC_REPEATS ?? "20");
  const address = (process.env.PUBLIC_CONTRACT ?? LR2_CONTRACT) as Address;
  const { abi } = loadArtifact("AccessRequestManager.sol", "AccessRequestManager");
  const account = privateKeyToAccount(key);
  const publicClient = createPublicClient({ transport: http(rpcUrl) });
  const wallet = createWalletClient({ account, transport: http(rpcUrl) });

  const rows = [];
  for (let i = 0; i < repeats; i++) {
    const t0 = performance.now();
    const hash = await wallet.writeContract({
      chain: null,
      account,
      address,
      abi,
      functionName: "submitRequest",
      args: [keccakId("PROD_DB_ANALYTICS"), 3600n],
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash, pollingInterval: 500, timeout: 180_000 });
    const seconds = Number(((performance.now() - t0) / 1000).toFixed(2));
    rows.push({ hash, block: Number(receipt.blockNumber), seconds, status: receipt.status });
    console.log(i + 1, hash, seconds, "с");
    // Випадкова пауза, щоб надсилання не збігалося з початком слота
    await new Promise((resolve) => setTimeout(resolve, Math.random() * 12_000));
  }
  const seconds = rows.map((r) => r.seconds);
  const summary = summarizeSeries(seconds);
  const within30 = seconds.filter((s) => s <= 30).length / seconds.length;
  saveJson(`public_latency_${name}.json`, { network: name, contract: address, seconds: summary, within_30s: within30, rows });
  console.log(summary, `не довше 30 с: ${(within30 * 100).toFixed(0)} %`);
}

main();
