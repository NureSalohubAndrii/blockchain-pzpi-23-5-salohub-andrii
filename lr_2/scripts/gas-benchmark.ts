import * as fs from "fs";
import * as path from "path";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { signTotpProof } from "../offchain/totp";
import { buildMerkleTree, hashAuditRecord } from "../offchain/merkle";

interface FunctionGasMetric {
  contract: string;
  functionName: string;
  gasUsed: number;
}

interface OptimizationMetric {
  operation: string;
  beforeGas: number;
  afterGas: number;
  savedGas: number;
  savedPercent: number;
}

async function gasOf(txPromise: Promise<{ wait: () => Promise<{ gasUsed: bigint } | null> }>): Promise<number> {
  const tx = await txPromise;
  const receipt = await tx.wait();
  return Number(receipt!.gasUsed);
}

async function main(): Promise<void> {
  const [admin, oracle, newOracle, totpSigner, newTotpSigner, securityAdmin, resourceOwner, employee] =
    await ethers.getSigners();

  const ACM = await ethers.getContractFactory("AccessControlManager");
  const acm = await ACM.deploy(admin.address);
  const acmDeployGas = Number((await acm.deploymentTransaction()!.wait())!.gasUsed);

  const ARM = await ethers.getContractFactory("AccessRequestManager");
  const arm = await ARM.deploy(admin.address, oracle.address, await acm.getAddress());
  const armDeployGas = Number((await arm.deploymentTransaction()!.wait())!.gasUsed);

  const AuditOracle = await ethers.getContractFactory("AuditAndRestrictionOracle");
  const auditOracle = await AuditOracle.deploy(
    admin.address,
    oracle.address,
    totpSigner.address,
    await acm.getAddress()
  );
  const auditDeployGas = Number((await auditOracle.deploymentTransaction()!.wait())!.gasUsed);

  await acm.connect(admin).grantRole(await acm.REQUEST_MANAGER_ROLE(), await arm.getAddress());
  await acm.connect(admin).grantRole(await acm.ORACLE_CONTRACT_ROLE(), await auditOracle.getAddress());
  await acm.connect(admin).grantRole(await acm.SECURITY_ADMIN_ROLE(), securityAdmin.address);
  await auditOracle.connect(admin).grantRole(await auditOracle.SECURITY_ADMIN_ROLE(), securityAdmin.address);

  const resourceId = ethers.id("PROD_DB_ANALYTICS");
  const modelVersion = ethers.encodeBytes32String("histgb-v1.0.0");
  const anomalyVersion = ethers.encodeBytes32String("iforest-v1.0.0");
  const inputHash = ethers.id("feature-vector-payload");
  const telemetryHash = ethers.id("night-spike-telemetry");
  const reasonHash = ethers.id("INSUFFICIENT_JUSTIFICATION");

  const functions: FunctionGasMetric[] = [];

  functions.push({
    contract: "AccessControlManager",
    functionName: "setResourceOwner",
    gasUsed: await gasOf(acm.connect(admin).setResourceOwner(resourceId, resourceOwner.address)),
  });

  const submitGas = await gasOf(arm.connect(employee).submitRequest(resourceId, 7 * 86400));
  functions.push({
    contract: "AccessRequestManager",
    functionName: "submitRequest",
    gasUsed: submitGas,
  });

  const attachGas = await gasOf(
    arm.connect(oracle).attachRecommendation(1n, 1, 9350, modelVersion, inputHash)
  );
  functions.push({
    contract: "AccessRequestManager",
    functionName: "attachRecommendation",
    gasUsed: attachGas,
  });

  const approveGas = await gasOf(arm.connect(resourceOwner).approveRequest(1n));
  functions.push({
    contract: "AccessRequestManager",
    functionName: "approveRequest",
    gasUsed: approveGas,
  });

  await arm.connect(employee).submitRequest(resourceId, 3600);
  functions.push({
    contract: "AccessRequestManager",
    functionName: "rejectRequest",
    gasUsed: await gasOf(arm.connect(resourceOwner).rejectRequest(2n, reasonHash)),
  });

  await arm.connect(employee).submitRequest(resourceId, 3600);
  functions.push({
    contract: "AccessRequestManager",
    functionName: "cancelRequest",
    gasUsed: await gasOf(arm.connect(employee).cancelRequest(3n)),
  });

  await arm.connect(employee).submitRequest(resourceId, 3600);
  await time.increase(8 * 86400);
  functions.push({
    contract: "AccessRequestManager",
    functionName: "expireRequest",
    gasUsed: await gasOf(arm.connect(employee).expireRequest(4n)),
  });

  functions.push({
    contract: "AccessRequestManager",
    functionName: "setRequestValidityPeriod",
    gasUsed: await gasOf(arm.connect(admin).setRequestValidityPeriod(3 * 86400)),
  });

  functions.push({
    contract: "AccessRequestManager",
    functionName: "replaceOracle",
    gasUsed: await gasOf(arm.connect(admin).replaceOracle(newOracle.address)),
  });

  await arm.connect(admin).replaceOracle(oracle.address);

  const restrictGas = await gasOf(
    auditOracle.connect(oracle).restrictUser(employee.address, 1, 9250, anomalyVersion, telemetryHash)
  );
  functions.push({
    contract: "AuditAndRestrictionOracle",
    functionName: "restrictUser",
    gasUsed: restrictGas,
  });

  const chainId = (await ethers.provider.getNetwork()).chainId;
  const nowTs = BigInt(await time.latest());
  const proof = await signTotpProof(
    totpSigner,
    chainId,
    await auditOracle.getAddress(),
    1n,
    employee.address,
    securityAdmin.address,
    nowTs
  );

  const unrestrictGas = await gasOf(
    auditOracle
      .connect(securityAdmin)
      .unrestrictWithTOTP(1n, employee.address, nowTs, proof.signature)
  );
  functions.push({
    contract: "AuditAndRestrictionOracle",
    functionName: "unrestrictWithTOTP",
    gasUsed: unrestrictGas,
  });

  const leaves = [
    hashAuditRecord({ id: 1, action: "SUBMIT" }),
    hashAuditRecord({ id: 2, action: "APPROVE" }),
    hashAuditRecord({ id: 3, action: "RESTRICT" }),
  ];
  const tree = buildMerkleTree(leaves);
  const batchTs = BigInt(await time.latest());

  const anchorGas = await gasOf(
    auditOracle.connect(oracle).anchorAuditBatch(tree.root, 3, batchTs - 600n, batchTs)
  );
  functions.push({
    contract: "AuditAndRestrictionOracle",
    functionName: "anchorAuditBatch",
    gasUsed: anchorGas,
  });

  functions.push({
    contract: "AuditAndRestrictionOracle",
    functionName: "replaceOracle",
    gasUsed: await gasOf(auditOracle.connect(admin).replaceOracle(newOracle.address)),
  });

  functions.push({
    contract: "AuditAndRestrictionOracle",
    functionName: "replaceTotpSigner",
    gasUsed: await gasOf(auditOracle.connect(admin).replaceTotpSigner(newTotpSigner.address)),
  });

  functions.push({
    contract: "AccessControlManager",
    functionName: "revokeAccess",
    gasUsed: await gasOf(acm.connect(securityAdmin).revokeAccess(employee.address, resourceId)),
  });

  functions.push({
    contract: "AccessControlManager",
    functionName: "pause",
    gasUsed: await gasOf(acm.connect(admin).pause()),
  });

  functions.push({
    contract: "AccessControlManager",
    functionName: "unpause",
    gasUsed: await gasOf(acm.connect(admin).unpause()),
  });

  const UnoptARM = await ethers.getContractFactory("AccessRequestManagerUnoptimized");
  const unoptArm = await UnoptARM.deploy(admin.address, oracle.address, await acm.getAddress());
  const unoptDeployGas = Number((await unoptArm.deploymentTransaction()!.wait())!.gasUsed);
  await acm.connect(admin).grantRole(await acm.REQUEST_MANAGER_ROLE(), await unoptArm.getAddress());

  const unoptSubmitGas = await gasOf(unoptArm.connect(employee).submitRequest(resourceId, 7 * 86400));
  const unoptAttachGas = await gasOf(
    unoptArm.connect(oracle).attachRecommendation(1n, 1, 9350, "histgb-v1.0.0", inputHash)
  );
  const unoptApproveGas = await gasOf(unoptArm.connect(resourceOwner).approveRequest(1n));

  const optimizations: OptimizationMetric[] = [
    {
      operation: "submitRequest (Struct Packing + uint64 + unchecked)",
      beforeGas: unoptSubmitGas,
      afterGas: submitGas,
      savedGas: unoptSubmitGas - submitGas,
      savedPercent: Number((((unoptSubmitGas - submitGas) / unoptSubmitGas) * 100).toFixed(2)),
    },
    {
      operation: "attachRecommendation (Packed slot + bytes32 vs string)",
      beforeGas: unoptAttachGas,
      afterGas: attachGas,
      savedGas: unoptAttachGas - attachGas,
      savedPercent: Number((((unoptAttachGas - attachGas) / unoptAttachGas) * 100).toFixed(2)),
    },
    {
      operation: "approveRequest (immutable ACM + Custom Errors)",
      beforeGas: unoptApproveGas,
      afterGas: approveGas,
      savedGas: unoptApproveGas - approveGas,
      savedPercent: Number((((unoptApproveGas - approveGas) / unoptApproveGas) * 100).toFixed(2)),
    },
  ];

  const mainScenarioGas = submitGas + attachGas + approveGas + restrictGas + unrestrictGas + anchorGas;
  const ethPriceUsd = 3000;

  const costModel = (gas: number, gasPriceGwei: number) => {
    const eth = (gas * gasPriceGwei) / 1e9;
    return {
      gasPriceGwei,
      eth: Number(eth.toFixed(6)),
      usd: Number((eth * ethPriceUsd).toFixed(4)),
    };
  };

  const networksComparison = [
    { network: "Ethereum L1 (Normal, 5 gwei)", ...costModel(mainScenarioGas, 5) },
    { network: "Ethereum L1 (High, 30 gwei)", ...costModel(mainScenarioGas, 30) },
    { network: "Arbitrum One (0.05 gwei)", ...costModel(mainScenarioGas, 0.05) },
    { network: "Optimism (0.02 gwei)", ...costModel(mainScenarioGas, 0.02) },
    { network: "Base (0.01 gwei)", ...costModel(mainScenarioGas, 0.01) },
    { network: "Polygon PoS (30 gwei POL @ $0.50)", gasPriceGwei: 30, eth: Number(((mainScenarioGas * 30) / 1e9).toFixed(6)), usd: Number((((mainScenarioGas * 30) / 1e9) * 0.5).toFixed(4)) },
  ];

  const report = {
    ethPriceUsd,
    deployments: {
      AccessControlManager: acmDeployGas,
      AccessRequestManager: armDeployGas,
      AuditAndRestrictionOracle: auditDeployGas,
      TotalDeployment: acmDeployGas + armDeployGas + auditDeployGas,
      AccessRequestManagerUnoptimized: unoptDeployGas,
    },
    functions,
    optimizations,
    mainScenario: {
      steps: [
        { step: "submitRequest", gas: submitGas },
        { step: "attachRecommendation", gas: attachGas },
        { step: "approveRequest", gas: approveGas },
        { step: "restrictUser", gas: restrictGas },
        { step: "unrestrictWithTOTP", gas: unrestrictGas },
        { step: "anchorAuditBatch", gas: anchorGas },
      ],
      totalGas: mainScenarioGas,
      networksComparison,
    },
  };

  const outPath = path.resolve(__dirname, "..", "docs", "gas_metrics.json");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2), "utf8");

  console.log("=== Deployment Gas ===");
  console.table(report.deployments);
  console.log("\n=== State-Changing Functions Gas ===");
  console.table(functions);
  console.log("\n=== Gas Optimizations (Before vs After) ===");
  console.table(optimizations);
  console.log(`\n=== Main Scenario Total Gas: ${mainScenarioGas} ===`);
  console.table(networksComparison);
  console.log(`\nSaved metrics to ${outPath}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
