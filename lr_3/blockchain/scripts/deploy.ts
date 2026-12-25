import * as fs from "fs";
import * as path from "path";
import { ethers, network } from "hardhat";

const RESOURCES = [
  { key: "PROD_DB_ANALYTICS", ownerIndex: 3 },
  { key: "FINANCE_LEDGER_API", ownerIndex: 3 },
  { key: "HR_PAYROLL_VAULT", ownerIndex: 3 },
  { key: "ML_FEATURE_STORE", ownerIndex: 3 },
];

function loadModelHashes(): { accessHash: string; anomalyHash: string } {
  const hashPath = path.resolve(__dirname, "..", "..", "ml", "artifacts", "model_hashes.json");
  if (!fs.existsSync(hashPath)) {
    return {
      accessHash: ethers.id("ACCESS_MODEL_PLACEHOLDER_V1"),
      anomalyHash: ethers.id("ANOMALY_MODEL_PLACEHOLDER_V1"),
    };
  }
  const parsed = JSON.parse(fs.readFileSync(hashPath, "utf8"));
  return {
    accessHash: parsed.access_model.keccak256,
    anomalyHash: parsed.anomaly_model.keccak256,
  };
}

async function main(): Promise<void> {
  const signers = await ethers.getSigners();
  const admin = signers[0];
  const oracle = signers[1];
  const totpSigner = signers[2];
  const resourceOwner = signers[3];
  const employee = signers[4];

  const AccessControlManager = await ethers.getContractFactory("AccessControlManager");
  const acm = await AccessControlManager.deploy(admin.address);
  await acm.waitForDeployment();
  const acmAddress = await acm.getAddress();

  const AccessRequestManager = await ethers.getContractFactory("AccessRequestManager");
  const arm = await AccessRequestManager.deploy(admin.address, oracle.address, acmAddress);
  await arm.waitForDeployment();
  const armAddress = await arm.getAddress();

  const AuditAndRestrictionOracle = await ethers.getContractFactory("AuditAndRestrictionOracle");
  const auditOracle = await AuditAndRestrictionOracle.deploy(
    admin.address,
    oracle.address,
    totpSigner.address,
    acmAddress
  );
  await auditOracle.waitForDeployment();
  const auditOracleAddress = await auditOracle.getAddress();

  await (await acm.grantRole(await acm.REQUEST_MANAGER_ROLE(), armAddress)).wait();
  await (await acm.grantRole(await acm.ORACLE_CONTRACT_ROLE(), auditOracleAddress)).wait();

  const resourceMap: Record<string, { resourceId: string; owner: string }> = {};
  for (const item of RESOURCES) {
    const resourceId = ethers.id(item.key);
    const owner = signers[item.ownerIndex].address;
    await (await acm.setResourceOwner(resourceId, owner)).wait();
    resourceMap[item.key] = { resourceId, owner };
  }

  const { accessHash, anomalyHash } = loadModelHashes();
  const accessModelType = ethers.encodeBytes32String("HGB_ACCESS_V1");
  const anomalyModelType = ethers.encodeBytes32String("ISOFOREST_ANOM_V1");

  const regAccessTx = await (await arm.registerModelVersion(accessHash, accessModelType)).wait();
  const regAnomTx = await (await auditOracle.registerModelVersion(anomalyHash, anomalyModelType)).wait();

  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  const deployment = {
    network: network.name,
    chainId,
    deployedAt: new Date().toISOString(),
    accounts: {
      admin: admin.address,
      oracle: oracle.address,
      totpSigner: totpSigner.address,
      resourceOwner: resourceOwner.address,
      employee: employee.address,
    },
    contracts: {
      accessControlManager: acmAddress,
      accessRequestManager: armAddress,
      auditAndRestrictionOracle: auditOracleAddress,
    },
    models: {
      accessModelVersion: accessHash,
      accessModelTxHash: regAccessTx?.hash ?? "",
      anomalyModelVersion: anomalyHash,
      anomalyModelTxHash: regAnomTx?.hash ?? "",
    },
    resources: resourceMap,
  };

  const outDir = path.resolve(__dirname, "..", "deployments");
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, `${network.name}.json`);
  fs.writeFileSync(outPath, JSON.stringify(deployment, null, 2), "utf8");

  console.log("Deployed and registered models:");
  console.log(JSON.stringify(deployment, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
