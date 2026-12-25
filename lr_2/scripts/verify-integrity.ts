import * as fs from "fs";
import { ethers } from "hardhat";
import { deploySystem } from "./deploy";
import { sendStubAnomalyRestriction, sendStubAuditBatch } from "./oracle-stub";
import { verifyIntegrity } from "../offchain/storage";
import { hashAuditRecord } from "../offchain/merkle";

async function main(): Promise<void> {
  const deployment = await deploySystem();
  const signers = await ethers.getSigners();
  const oracle = signers[1];
  const employee = signers[4];

  const auditOracle = await ethers.getContractAt(
    "AuditAndRestrictionOracle",
    deployment.auditAndRestrictionOracle
  );

  const anomaly = await sendStubAnomalyRestriction(auditOracle, oracle, employee.address, 1, 9320);
  const onChainIncident = await auditOracle.getIncident(anomaly.incidentId);

  console.log("=== Off-Chain File Integrity Verification ===");
  console.log(`Stored file: ${anomaly.stored.filePath}`);
  console.log(`On-chain inputDataHash: ${onChainIncident.inputDataHash}`);

  const authenticCheck = verifyIntegrity(anomaly.stored.filePath, onChainIncident.inputDataHash);
  console.log("\n[1] Authentic file check:");
  console.log(`    Computed hash: ${authenticCheck.computedHash}`);
  console.log(`    Matches on-chain: ${authenticCheck.valid}`);

  const tamperedPath = `${anomaly.stored.filePath}.tampered.json`;
  const tamperedContent = anomaly.stored.raw.replace('"requestsPerMinute": 148', '"requestsPerMinute": 5');
  fs.writeFileSync(tamperedPath, tamperedContent, "utf8");

  const tamperedCheck = verifyIntegrity(tamperedPath, onChainIncident.inputDataHash);
  console.log("\n[2] Tampered file check (requestsPerMinute altered 148 -> 5):");
  console.log(`    Computed hash: ${tamperedCheck.computedHash}`);
  console.log(`    Matches on-chain: ${tamperedCheck.valid}`);

  const latestBlock = await ethers.provider.getBlock("latest");
  const nowTs = BigInt(latestBlock!.timestamp);
  const auditRecords = [
    { event: "ACCESS_CHECK", user: employee.address, resource: "PROD_DB_ANALYTICS", allowed: true },
    { event: "ANOMALY_ALERT", user: employee.address, score: 9320, reasonCode: 1 },
    { event: "QUARANTINE_SET", user: employee.address, incidentId: anomaly.incidentId.toString() },
  ];

  const batch = await sendStubAuditBatch(
    auditOracle,
    oracle,
    auditRecords,
    nowTs - 3600n,
    nowTs
  );

  const targetLeaf = hashAuditRecord(auditRecords[1]);
  const proof = batch.tree.getProof(1);
  const validLeaf = await auditOracle.verifyAuditLeaf(batch.batchId, targetLeaf, proof);

  const forgedLeaf = hashAuditRecord({ ...auditRecords[1], score: 100 });
  const invalidLeaf = await auditOracle.verifyAuditLeaf(batch.batchId, forgedLeaf, proof);

  console.log("\n=== On-Chain Merkle Audit Proof Verification ===");
  console.log(`Batch #${batch.batchId} root: ${batch.tree.root}`);
  console.log(`[3] Authentic audit log leaf valid: ${validLeaf}`);
  console.log(`[4] Forged audit log leaf valid:    ${invalidLeaf}`);

  fs.unlinkSync(tamperedPath);

  if (!authenticCheck.valid || tamperedCheck.valid || !validLeaf || invalidLeaf) {
    throw new Error("Integrity demonstration checks did not produce expected outcomes");
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
