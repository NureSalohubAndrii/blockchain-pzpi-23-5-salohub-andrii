import * as fs from "fs";
import { ethers, network } from "hardhat";
import { deploySystem, loadDeployment } from "./deploy";
import {
  sendStubAnomalyRestriction,
  sendStubAuditBatch,
  sendStubRecommendation,
} from "./oracle-stub";
import { signTotpProof } from "../offchain/totp";
import { verifyIntegrity } from "../offchain/storage";
import { hashAuditRecord } from "../offchain/merkle";

async function main(): Promise<void> {
  const deployment =
    network.name === "hardhat" ? await deploySystem() : loadDeployment(network.name);

  const signers = await ethers.getSigners();
  const admin = signers[0];
  const oracle = signers[1] ?? admin;
  const totpSigner = signers[2] ?? admin;
  const resourceOwner = signers[3] ?? admin;
  const employee = signers[4] ?? admin;

  const acm = await ethers.getContractAt("AccessControlManager", deployment.accessControlManager);
  const arm = await ethers.getContractAt("AccessRequestManager", deployment.accessRequestManager);
  const auditOracle = await ethers.getContractAt(
    "AuditAndRestrictionOracle",
    deployment.auditAndRestrictionOracle
  );

  const isLive = network.name !== "hardhat" && network.name !== "localhost";
  const txOpts = async (signer: { getAddress: () => Promise<string> }) => {
    if (!isLive) return {};
    const nonce = await ethers.provider.getTransactionCount(await signer.getAddress(), "latest");
    const block = await ethers.provider.getBlock("latest");
    const baseFee = block?.baseFeePerGas ?? ethers.parseUnits("0.1", "gwei");
    const priorityFee = ethers.parseUnits("0.2", "gwei");
    return { nonce, maxPriorityFeePerGas: priorityFee, maxFeePerGas: baseFee * 2n + priorityFee };
  };
  const waitTx = async (tx: { hash: string; wait: (confirmations?: number) => Promise<unknown> }) => {
    await tx.wait(isLive ? 2 : 1);
    if (isLive) {
      console.log(`    tx: ${tx.hash}`);
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  };

  const resourceId = ethers.id("PROD_DB_ANALYTICS");
  const durationSeconds = 7n * 86400n;

  console.log(`[1] Registering resource owner for PROD_DB_ANALYTICS (${resourceId})...`);
  await waitTx(await acm.connect(admin).setResourceOwner(resourceId, resourceOwner.address, await txOpts(admin)));

  console.log(`[2] Employee (${employee.address}) submits access request...`);
  await waitTx(await arm.connect(employee).submitRequest(resourceId, durationSeconds, await txOpts(employee)));
  const requestId = await arm.requestCount();
  console.log(`    Created request #${requestId}`);

  console.log("[3] Oracle stub runs recommendation and anchors inputDataHash...");
  const recResult = await sendStubRecommendation(arm, oracle, requestId, true);
  console.log(
    `    Attached recommendation=${recResult.recommendation}, score=${recResult.confidenceScore}, inputHash=${recResult.stored.hash}`
  );

  console.log("[4] Resource owner approves request...");
  await waitTx(await arm.connect(resourceOwner).approveRequest(requestId, await txOpts(resourceOwner)));
  const accessAfterApprove = await acm.checkAccess(employee.address, resourceId);
  console.log(`    checkAccess(employee, PROD_DB_ANALYTICS) = ${accessAfterApprove}`);

  console.log("[5] Oracle stub detects night-time anomaly and restricts user...");
  const anomalyResult = await sendStubAnomalyRestriction(
    auditOracle,
    oracle,
    employee.address,
    1,
    9280
  );
  const accessDuringQuarantine = await acm.checkAccess(employee.address, resourceId);
  console.log(
    `    Incident #${anomalyResult.incidentId} recorded. checkAccess during quarantine = ${accessDuringQuarantine}`
  );

  console.log("[6] Security Admin resolves incident with isolated 2FA TOTP signature...");
  const chainId = (await ethers.provider.getNetwork()).chainId;
  const latestBlock = await ethers.provider.getBlock("latest");
  const totpTimestamp = BigInt(latestBlock!.timestamp);

  const proof = await signTotpProof(
    totpSigner,
    chainId,
    deployment.auditAndRestrictionOracle,
    anomalyResult.incidentId,
    employee.address,
    admin.address,
    totpTimestamp
  );

  await waitTx(
    await auditOracle
      .connect(admin)
      .unrestrictWithTOTP(
        anomalyResult.incidentId,
        employee.address,
        totpTimestamp,
        proof.signature,
        await txOpts(admin)
      )
  );

  const accessAfterUnrestrict = await acm.checkAccess(employee.address, resourceId);
  console.log(`    checkAccess after 2FA unrestrict = ${accessAfterUnrestrict}`);

  console.log("[7] Oracle stub anchors off-chain audit log batch via Merkle root...");
  const nowTs = BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
  const logs = [
    { action: "SUBMIT_REQUEST", requestId: requestId.toString(), user: employee.address },
    { action: "APPROVE_REQUEST", requestId: requestId.toString(), approver: resourceOwner.address },
    { action: "RESTRICT_USER", incidentId: anomalyResult.incidentId.toString(), user: employee.address },
    { action: "UNRESTRICT_TOTP", incidentId: anomalyResult.incidentId.toString(), admin: admin.address },
  ];
  const batch = await sendStubAuditBatch(auditOracle, oracle, logs, nowTs - 600n, nowTs);
  const leafValid = await auditOracle.verifyAuditLeaf(
    batch.batchId,
    hashAuditRecord(logs[2]),
    batch.tree.getProof(2)
  );
  console.log(`    Anchored batch #${batch.batchId}, root=${batch.tree.root}, Merkle proof valid=${leafValid}`);

  console.log("[8] Verifying off-chain file integrity (authentic vs tampered)...");
  const onChainReq = await arm.getRequest(requestId);
  const authenticCheck = verifyIntegrity(recResult.stored.filePath, onChainReq.inputDataHash);
  const tamperedPath = `${recResult.stored.filePath}.tampered.json`;
  fs.writeFileSync(tamperedPath, recResult.stored.raw.replace("0.942", "0.010"), "utf8");
  const tamperedCheck = verifyIntegrity(tamperedPath, onChainReq.inputDataHash);
  fs.unlinkSync(tamperedPath);

  console.log(`    Authentic off-chain file matches on-chain hash: ${authenticCheck.valid}`);
  console.log(`    Tampered off-chain file matches on-chain hash:  ${tamperedCheck.valid}`);
  console.log("\nEnd-to-end scenario completed successfully.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
