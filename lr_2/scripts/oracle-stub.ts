import { encodeBytes32String, Signer } from "ethers";
import { ethers, network } from "hardhat";
import { AccessRequestManager, AuditAndRestrictionOracle } from "../typechain-types";
import { saveRecord, StoredRecord } from "../offchain/storage";
import { buildMerkleTree, hashAuditRecord, MerkleTreeData } from "../offchain/merkle";
import { loadDeployment } from "./deploy";

export const CLASSIFIER_STUB_VERSION = encodeBytes32String("histgb-stub-v1.0.0");
export const ANOMALY_STUB_VERSION = encodeBytes32String("iforest-stub-v1.0.0");

export interface RecommendationStubOutput {
  recommendation: number;
  confidenceScore: number;
  modelVersion: string;
  stored: StoredRecord;
}

export interface AnomalyStubOutput {
  incidentId: bigint;
  reasonCode: number;
  anomalyScore: number;
  modelVersion: string;
  stored: StoredRecord;
}

export interface AuditBatchStubOutput {
  batchId: bigint;
  tree: MerkleTreeData;
  stored: StoredRecord;
}

async function liveTxOpts(signer: Signer): Promise<Record<string, unknown>> {
  if (network.name === "hardhat" || network.name === "localhost") return {};
  const addr = await signer.getAddress();
  const nonce = await ethers.provider.getTransactionCount(addr, "latest");
  const block = await ethers.provider.getBlock("latest");
  const baseFee = block?.baseFeePerGas ?? ethers.parseUnits("0.1", "gwei");
  const priorityFee = ethers.parseUnits("0.2", "gwei");
  return { nonce, maxPriorityFeePerGas: priorityFee, maxFeePerGas: baseFee * 2n + priorityFee };
}

async function waitTx(tx: { hash: string; wait: (confirmations?: number) => Promise<unknown> }): Promise<void> {
  const isLive = network.name !== "hardhat" && network.name !== "localhost";
  await tx.wait(isLive ? 2 : 1);
  if (isLive) {
    console.log(`    tx: ${tx.hash}`);
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}

export async function sendStubRecommendation(
  arm: AccessRequestManager,
  oracleSigner: Signer,
  requestId: bigint,
  approve: boolean = true
): Promise<RecommendationStubOutput> {
  const req = await arm.getRequest(requestId);
  const featurePayload = {
    requestId: requestId.toString(),
    applicant: req.applicant,
    resourceId: req.resourceId,
    durationSeconds: req.durationSeconds.toString(),
    features: {
      roleDepartment: 117878,
      roleTitle: 118322,
      managerId: 4243,
      historicalApprovalRate: approve ? 0.942 : 0.115,
    },
    model: "histgb-stub-v1.0.0",
    generatedAt: new Date().toISOString(),
  };

  const stored = saveRecord(featurePayload);
  const recommendation = approve ? 1 : 2;
  const confidenceScore = approve ? 9240 : 8810;

  const tx = await arm
    .connect(oracleSigner)
    .attachRecommendation(
      requestId,
      recommendation,
      confidenceScore,
      CLASSIFIER_STUB_VERSION,
      stored.hash,
      await liveTxOpts(oracleSigner)
    );
  await waitTx(tx);

  return {
    recommendation,
    confidenceScore,
    modelVersion: CLASSIFIER_STUB_VERSION,
    stored,
  };
}

export async function sendStubAnomalyRestriction(
  auditOracle: AuditAndRestrictionOracle,
  oracleSigner: Signer,
  user: string,
  reasonCode: number = 1,
  anomalyScore: number = 9150
): Promise<AnomalyStubOutput> {
  const telemetryPayload = {
    user,
    reasonCode,
    anomalyScore,
    sessionTelemetry: {
      hourOfDay: 3,
      requestsPerMinute: 148,
      uniqueResourcesAccessed: 19,
      baselineMeanRpm: 6.4,
    },
    model: "iforest-stub-v1.0.0",
    detectedAt: new Date().toISOString(),
  };

  const stored = saveRecord(telemetryPayload);
  const tx = await auditOracle
    .connect(oracleSigner)
    .restrictUser(
      user,
      reasonCode,
      anomalyScore,
      ANOMALY_STUB_VERSION,
      stored.hash,
      await liveTxOpts(oracleSigner)
    );
  await waitTx(tx);

  const incidentId = await auditOracle.incidentCount();

  return {
    incidentId,
    reasonCode,
    anomalyScore,
    modelVersion: ANOMALY_STUB_VERSION,
    stored,
  };
}

export async function sendStubAuditBatch(
  auditOracle: AuditAndRestrictionOracle,
  oracleSigner: Signer,
  records: Record<string, unknown>[],
  fromTimestamp: bigint,
  toTimestamp: bigint
): Promise<AuditBatchStubOutput> {
  const leaves = records.map((record) => hashAuditRecord(record));
  const tree = buildMerkleTree(leaves);
  const stored = saveRecord({
    fromTimestamp: fromTimestamp.toString(),
    toTimestamp: toTimestamp.toString(),
    merkleRoot: tree.root,
    records,
  });

  const tx = await auditOracle
    .connect(oracleSigner)
    .anchorAuditBatch(
      tree.root,
      records.length,
      fromTimestamp,
      toTimestamp,
      await liveTxOpts(oracleSigner)
    );
  await waitTx(tx);

  const batchId = await auditOracle.batchCount();
  return { batchId, tree, stored };
}

async function main(): Promise<void> {
  const deployment = loadDeployment(network.name);
  const signers = await ethers.getSigners();
  const oracleSigner = signers[1] ?? signers[0];

  const arm = await ethers.getContractAt("AccessRequestManager", deployment.accessRequestManager);
  const total = await arm.requestCount();

  let processed = 0;
  for (let id = 1n; id <= total; id++) {
    const req = await arm.getRequest(id);
    if (req.status === 1n) {
      const result = await sendStubRecommendation(arm, oracleSigner, id, id % 2n === 1n);
      processed++;
      console.log(
        `Oracle stub recommended request #${id}: verdict=${result.recommendation}, score=${result.confidenceScore}, inputHash=${result.stored.hash}`
      );
    }
  }

  console.log(`Oracle stub finished. Processed pending requests: ${processed}`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
