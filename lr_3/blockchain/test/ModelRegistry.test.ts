import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture } from "@nomicfoundation/hardhat-network-helpers";

describe("On-chain Model Version Registry and Core Flow", function () {
  async function deployFixture() {
    const [admin, oracle, totpSigner, owner, employee] = await ethers.getSigners();
    const ACM = await ethers.getContractFactory("AccessControlManager");
    const acm = await ACM.deploy(admin.address);
    const ARM = await ethers.getContractFactory("AccessRequestManager");
    const arm = await ARM.deploy(admin.address, oracle.address, await acm.getAddress());
    const Audit = await ethers.getContractFactory("AuditAndRestrictionOracle");
    const audit = await Audit.deploy(admin.address, oracle.address, totpSigner.address, await acm.getAddress());

    await acm.grantRole(await acm.REQUEST_MANAGER_ROLE(), await arm.getAddress());
    await acm.grantRole(await acm.ORACLE_CONTRACT_ROLE(), await audit.getAddress());

    const resourceId = ethers.id("PROD_DB_ANALYTICS");
    await acm.setResourceOwner(resourceId, owner.address);

    return { admin, oracle, totpSigner, owner, employee, acm, arm, audit, resourceId };
  }

  it("rejects recommendation with unregistered model version", async function () {
    const { oracle, employee, arm, resourceId } = await loadFixture(deployFixture);
    await arm.connect(employee).submitRequest(resourceId, 86400);
    const fakeModel = ethers.id("UNREGISTERED_MODEL");
    const inputHash = ethers.id("INPUT_PAYLOAD");

    await expect(
      arm.connect(oracle).attachRecommendation(1, 1, 9100, fakeModel, inputHash)
    ).to.be.revertedWithCustomError(arm, "ModelVersionNotRegistered");
  });

  it("registers model version and allows recommendation + approval", async function () {
    const { admin, oracle, owner, employee, acm, arm, resourceId } = await loadFixture(deployFixture);
    const modelHash = ethers.id("HGB_V1_FILE_BYTES");
    const modelType = ethers.encodeBytes32String("HGB_ACCESS_V1");

    await expect(arm.connect(admin).registerModelVersion(modelHash, modelType))
      .to.emit(arm, "ModelVersionRegistered");

    expect(await arm.isModelRegistered(modelHash)).to.equal(true);
    expect(await arm.activeModelVersion()).to.equal(modelHash);

    await arm.connect(employee).submitRequest(resourceId, 86400);
    await arm.connect(oracle).attachRecommendation(1, 1, 9200, modelHash, ethers.id("INPUT_1"));
    await arm.connect(owner).approveRequest(1);

    expect(await acm.checkAccess(employee.address, resourceId)).to.equal(true);
  });

  it("rejects duplicate model registration and non-admin registration", async function () {
    const { admin, employee, arm } = await loadFixture(deployFixture);
    const modelHash = ethers.id("MODEL_V1");
    const modelType = ethers.encodeBytes32String("HGB_ACCESS_V1");

    await expect(arm.connect(employee).registerModelVersion(modelHash, modelType)).to.be.reverted;
    await arm.connect(admin).registerModelVersion(modelHash, modelType);
    await expect(arm.connect(admin).registerModelVersion(modelHash, modelType))
      .to.be.revertedWithCustomError(arm, "ModelVersionAlreadyRegistered");
  });

  it("enforces registered anomaly model in AuditAndRestrictionOracle", async function () {
    const { admin, oracle, employee, acm, audit } = await loadFixture(deployFixture);
    const modelHash = ethers.id("ISOFOREST_V1");
    const modelType = ethers.encodeBytes32String("ISOFOREST_ANOM_V1");

    await expect(
      audit.connect(oracle).restrictUser(employee.address, 1, 9500, modelHash, ethers.id("TELEM"))
    ).to.be.revertedWithCustomError(audit, "ModelVersionNotRegistered");

    await audit.connect(admin).registerModelVersion(modelHash, modelType);
    await audit.connect(oracle).restrictUser(employee.address, 1, 9500, modelHash, ethers.id("TELEM"));
    expect(await acm.isRestricted(employee.address)).to.equal(true);
  });
});
