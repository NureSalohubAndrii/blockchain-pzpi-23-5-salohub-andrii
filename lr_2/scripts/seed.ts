import { ethers, network } from "hardhat";
import { loadDeployment } from "./deploy";

async function main(): Promise<void> {
  const deployment = loadDeployment(network.name);
  const signers = await ethers.getSigners();
  const admin = signers[0];
  const resourceOwner = signers[3] ?? admin;
  const employeeA = signers[4] ?? admin;
  const employeeB = signers[5] ?? employeeA;

  const acm = await ethers.getContractAt("AccessControlManager", deployment.accessControlManager, admin);
  const arm = await ethers.getContractAt("AccessRequestManager", deployment.accessRequestManager);

  const resources = [
    { name: "PROD_DB_ANALYTICS", id: ethers.id("PROD_DB_ANALYTICS"), duration: 7n * 86400n },
    { name: "BILLING_API_V2", id: ethers.id("BILLING_API_V2"), duration: 3n * 86400n },
    { name: "AUDIT_ARCHIVE", id: ethers.id("AUDIT_ARCHIVE"), duration: 1n * 86400n },
  ];

  for (const res of resources) {
    await (await acm.setResourceOwner(res.id, resourceOwner.address)).wait();
    console.log(`Resource registered: ${res.name} (${res.id}) -> owner ${resourceOwner.address}`);
  }

  const tx1 = await arm.connect(employeeA).submitRequest(resources[0].id, resources[0].duration);
  await tx1.wait();
  const tx2 = await arm.connect(employeeB).submitRequest(resources[1].id, resources[1].duration);
  await tx2.wait();

  const totalRequests = await arm.requestCount();
  console.log(`Seed complete. Total requests on-chain: ${totalRequests.toString()}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
