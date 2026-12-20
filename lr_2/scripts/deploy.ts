import * as fs from "fs";
import * as path from "path";
import { ethers, network, run } from "hardhat";

export interface DeploymentAddresses {
  network: string;
  chainId: number;
  deployedAt: string;
  admin: string;
  oracle: string;
  totpSigner: string;
  accessControlManager: string;
  accessRequestManager: string;
  auditAndRestrictionOracle: string;
}

export function getDeploymentPath(networkName: string): string {
  return path.resolve(__dirname, "..", "deployments", `${networkName}.json`);
}

export function loadDeployment(networkName: string): DeploymentAddresses {
  const filePath = getDeploymentPath(networkName);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Deployment file not found for network "${networkName}": ${filePath}`);
  }
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as DeploymentAddresses;
}

async function waitForSettled(
  tx: { wait: (confirmations?: number) => Promise<unknown> } | null,
  isLiveNetwork: boolean
): Promise<void> {
  if (!tx) return;
  await tx.wait(isLiveNetwork ? 2 : 1);
  if (isLiveNetwork) {
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}

export async function deploySystem(): Promise<DeploymentAddresses> {
  const signers = await ethers.getSigners();
  const admin = signers[0];
  const oracle = signers[1] ?? admin;
  const totpSigner = signers[2] ?? admin;

  const isLiveNetwork = network.name !== "hardhat" && network.name !== "localhost";
  const txOpts = async () => {
    if (!isLiveNetwork) return {};
    const nonce = await ethers.provider.getTransactionCount(admin.address, "latest");
    const block = await ethers.provider.getBlock("latest");
    const baseFee = block?.baseFeePerGas ?? ethers.parseUnits("0.1", "gwei");
    const priorityFee = ethers.parseUnits("0.2", "gwei");
    const maxFeePerGas = baseFee * 2n + priorityFee;
    return { nonce, maxPriorityFeePerGas: priorityFee, maxFeePerGas };
  };

  const AccessControlManager = await ethers.getContractFactory("AccessControlManager");
  const existingAcm = isLiveNetwork ? process.env.EXISTING_ACM_ADDRESS : undefined;
  let acm;
  if (existingAcm) {
    acm = await ethers.getContractAt("AccessControlManager", existingAcm, admin);
  } else {
    acm = await AccessControlManager.deploy(admin.address, await txOpts());
    await acm.waitForDeployment();
    await waitForSettled(acm.deploymentTransaction(), isLiveNetwork);
  }
  const acmAddress = await acm.getAddress();

  const AccessRequestManager = await ethers.getContractFactory("AccessRequestManager");
  const existingArm = isLiveNetwork ? process.env.EXISTING_ARM_ADDRESS : undefined;
  let arm;
  if (existingArm) {
    arm = await ethers.getContractAt("AccessRequestManager", existingArm, admin);
  } else {
    arm = await AccessRequestManager.deploy(admin.address, oracle.address, acmAddress, await txOpts());
    await arm.waitForDeployment();
    await waitForSettled(arm.deploymentTransaction(), isLiveNetwork);
  }
  const armAddress = await arm.getAddress();

  const AuditAndRestrictionOracle = await ethers.getContractFactory("AuditAndRestrictionOracle");
  const auditOracle = await AuditAndRestrictionOracle.deploy(
    admin.address,
    oracle.address,
    totpSigner.address,
    acmAddress,
    await txOpts()
  );
  await auditOracle.waitForDeployment();
  await waitForSettled(auditOracle.deploymentTransaction(), isLiveNetwork);
  const auditOracleAddress = await auditOracle.getAddress();

  const requestManagerRole = await acm.REQUEST_MANAGER_ROLE();
  const oracleContractRole = await acm.ORACLE_CONTRACT_ROLE();

  const txRole1 = await acm.grantRole(requestManagerRole, armAddress, await txOpts());
  await waitForSettled(txRole1, isLiveNetwork);

  const txRole2 = await acm.grantRole(oracleContractRole, auditOracleAddress, await txOpts());
  await waitForSettled(txRole2, isLiveNetwork);

  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  const deployment: DeploymentAddresses = {
    network: network.name,
    chainId,
    deployedAt: new Date().toISOString(),
    admin: admin.address,
    oracle: oracle.address,
    totpSigner: totpSigner.address,
    accessControlManager: acmAddress,
    accessRequestManager: armAddress,
    auditAndRestrictionOracle: auditOracleAddress,
  };

  if (network.name !== "hardhat") {
    const outPath = getDeploymentPath(network.name);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(deployment, null, 2), "utf8");
  }

  return deployment;
}

async function verifyContract(address: string, constructorArguments: unknown[]): Promise<void> {
  try {
    await run("verify:verify", { address, constructorArguments });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!message.toLowerCase().includes("already verified")) {
      console.error(`Verification failed for ${address}: ${message}`);
    }
  }
}

async function main(): Promise<void> {
  const deployment = await deploySystem();

  console.log("Deployment completed:");
  console.log(JSON.stringify(deployment, null, 2));

  if (network.name === "sepolia" && process.env.ETHERSCAN_API_KEY) {
    console.log("Waiting before Etherscan verification...");
    await new Promise((resolve) => setTimeout(resolve, 15000));
    await verifyContract(deployment.accessControlManager, [deployment.admin]);
    await verifyContract(deployment.accessRequestManager, [
      deployment.admin,
      deployment.oracle,
      deployment.accessControlManager,
    ]);
    await verifyContract(deployment.auditAndRestrictionOracle, [
      deployment.admin,
      deployment.oracle,
      deployment.totpSigner,
      deployment.accessControlManager,
    ]);
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
