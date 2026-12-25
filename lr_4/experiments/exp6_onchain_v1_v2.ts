import { type Hex } from "viem";
import {
  deploySystem,
  encodeBytes32,
  ensureDirs,
  fundUsers,
  keccakId,
  loadJson,
  makeClients,
  saveJson,
  testUser,
  withHardhatNode,
  writeAndWait,
} from "./common.js";

// Обидві версії зареєстровано за справжніми хешами файлів .onnx, рекомендації на однакових заявках записано в контракт,
// а порівняння зроблено за прочитаними з контракту даними
export async function runExperiment() {
  ensureDirs();
  const { versions } = loadJson("exp6_ml_part.json");
  const samples = versions.samples as Array<{ row: number; label: number; v1: number; v2: number }>;

  const result = await withHardhatNode(8553, async (rpcUrl) => {
    const { publicClient } = makeClients(rpcUrl);
    const ctx = await deploySystem(rpcUrl);
    await fundUsers(rpcUrl, samples.length);
    const resource = keccakId("PROD_DB_ANALYTICS");
    const contract = { address: ctx.arm.address, abi: ctx.arm.abi };
    const hashes: Record<string, Hex> = { v1: versions.v1.keccak256, v2: versions.v2.keccak256 };
    if (hashes.v2.toLowerCase() !== ctx.accessHash.toLowerCase()) {
      throw new Error("v2 не збігається з моделлю, зареєстрованою під час розгортання");
    }
    const registration = await writeAndWait(rpcUrl, "admin", ctx.arm.address, ctx.arm.abi, "registerModelVersion", [
      hashes.v1,
      encodeBytes32("LOGREG_V1"),
    ]);

    let id = 0;
    for (const version of ["v1", "v2"] as const) {
      for (const [i, sample] of samples.entries()) {
        id += 1;
        await writeAndWait(rpcUrl, testUser(i), ctx.arm.address, ctx.arm.abi, "submitRequest", [resource, 604800n]);
        const approve = sample[version] >= versions[version].threshold;
        await writeAndWait(rpcUrl, "oracle", ctx.arm.address, ctx.arm.abi, "attachRecommendation", [
          BigInt(id),
          approve ? 1 : 2,
          Math.round((approve ? sample[version] : 1 - sample[version]) * 10000),
          hashes[version],
          keccakId(`row-${sample.row}`),
        ]);
      }
    }

    const verdicts: Record<string, number[]> = { v1: [], v2: [] };
    for (let i = 1; i <= id; i++) {
      const req: any = await publicClient.readContract({ ...contract, functionName: "getRequest", args: [BigInt(i)] });
      const version = req.modelVersion.toLowerCase() === hashes.v1.toLowerCase() ? "v1" : "v2";
      verdicts[version].push(Number(req.recommendation) === 1 ? 1 : 0);
    }
    const history = (await publicClient.readContract({ ...contract, functionName: "getModelVersionHistory" })) as Hex[];
    const score = (version: string) => ({
      correct: verdicts[version].filter((v, i) => v === samples[i].label).length,
      found_rejections: verdicts[version].filter((v, i) => v === 0 && samples[i].label === 0).length,
      false_rejections: verdicts[version].filter((v, i) => v === 0 && samples[i].label === 1).length,
    });
    return {
      registration_gas: Number(registration.receipt.gasUsed),
      history,
      samples: samples.length,
      v1: score("v1"),
      v2: score("v2"),
      disagreements: verdicts.v1.filter((v, i) => v !== verdicts.v2[i]).length,
    };
  });
  const out = { experiment: "exp6_onchain_v1_v2", ...result };
  saveJson("exp6_onchain_versions.json", out);
  return out;
}

if (process.argv[1]?.endsWith("exp6_onchain_v1_v2.ts")) {
  runExperiment().then((out) => console.log(out));
}
