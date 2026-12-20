import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";

describe("AccessControlManager", function () {
  async function deployFixture() {
    const [admin, requestManager, oracleContract, securityAdmin, resourceOwner, employee, outsider] =
      await ethers.getSigners();

    const Factory = await ethers.getContractFactory("AccessControlManager");
    const acm = await Factory.deploy(admin.address);

    const REQUEST_MANAGER_ROLE = await acm.REQUEST_MANAGER_ROLE();
    const ORACLE_CONTRACT_ROLE = await acm.ORACLE_CONTRACT_ROLE();
    const SECURITY_ADMIN_ROLE = await acm.SECURITY_ADMIN_ROLE();

    await acm.connect(admin).grantRole(REQUEST_MANAGER_ROLE, requestManager.address);
    await acm.connect(admin).grantRole(ORACLE_CONTRACT_ROLE, oracleContract.address);
    await acm.connect(admin).grantRole(SECURITY_ADMIN_ROLE, securityAdmin.address);

    const resourceId = ethers.id("PROD_DB_ANALYTICS");
    await acm.connect(admin).setResourceOwner(resourceId, resourceOwner.address);

    return {
      acm,
      admin,
      requestManager,
      oracleContract,
      securityAdmin,
      resourceOwner,
      employee,
      outsider,
      resourceId,
      REQUEST_MANAGER_ROLE,
      ORACLE_CONTRACT_ROLE,
      SECURITY_ADMIN_ROLE,
    };
  }

  it("reverts deployment when admin is zero address", async function () {
    const Factory = await ethers.getContractFactory("AccessControlManager");
    await expect(Factory.deploy(ethers.ZeroAddress)).to.be.revertedWithCustomError(
      Factory,
      "InvalidAddress"
    );
  });

  it("assigns resource owner and emits ResourceOwnerSet", async function () {
    const { acm, admin, resourceOwner } = await loadFixture(deployFixture);
    const newResource = ethers.id("BILLING_API");

    await expect(acm.connect(admin).setResourceOwner(newResource, resourceOwner.address))
      .to.emit(acm, "ResourceOwnerSet")
      .withArgs(newResource, resourceOwner.address);

    expect(await acm.getResourceOwner(newResource)).to.equal(resourceOwner.address);
  });

  it("rejects setResourceOwner from non-admin or with invalid arguments", async function () {
    const { acm, admin, outsider, resourceId } = await loadFixture(deployFixture);

    await expect(
      acm.connect(outsider).setResourceOwner(resourceId, outsider.address)
    ).to.be.revertedWithCustomError(acm, "AccessControlUnauthorizedAccount");

    await expect(
      acm.connect(admin).setResourceOwner(ethers.ZeroHash, outsider.address)
    ).to.be.revertedWithCustomError(acm, "InvalidResourceId");

    await expect(
      acm.connect(admin).setResourceOwner(resourceId, ethers.ZeroAddress)
    ).to.be.revertedWithCustomError(acm, "InvalidAddress");
  });

  it("grants time-limited access and expires automatically after TTL", async function () {
    const { acm, requestManager, employee, resourceId } = await loadFixture(deployFixture);
    const duration = 3600n;

    const tx = await acm.connect(requestManager).grantAccess(employee.address, resourceId, duration);
    const block = await ethers.provider.getBlock(tx.blockNumber!);
    const expectedExpiration = BigInt(block!.timestamp) + duration;

    await expect(tx)
      .to.emit(acm, "AccessGranted")
      .withArgs(employee.address, resourceId, expectedExpiration);

    expect(await acm.checkAccess(employee.address, resourceId)).to.equal(true);
    const [isActive, expiration] = await acm.getPermission(employee.address, resourceId);
    expect(isActive).to.equal(true);
    expect(expiration).to.equal(expectedExpiration);

    await time.increase(3601);
    expect(await acm.checkAccess(employee.address, resourceId)).to.equal(false);
  });

  it("rejects grantAccess from unauthorized caller or with invalid inputs", async function () {
    const { acm, requestManager, outsider, employee, resourceId } = await loadFixture(deployFixture);

    await expect(
      acm.connect(outsider).grantAccess(employee.address, resourceId, 3600)
    ).to.be.revertedWithCustomError(acm, "AccessControlUnauthorizedAccount");

    await expect(
      acm.connect(requestManager).grantAccess(ethers.ZeroAddress, resourceId, 3600)
    ).to.be.revertedWithCustomError(acm, "InvalidAddress");

    await expect(
      acm.connect(requestManager).grantAccess(employee.address, ethers.ZeroHash, 3600)
    ).to.be.revertedWithCustomError(acm, "InvalidResourceId");

    await expect(
      acm.connect(requestManager).grantAccess(employee.address, resourceId, 0)
    ).to.be.revertedWithCustomError(acm, "InvalidDuration");

    const maxDuration = await acm.MAX_ACCESS_DURATION();
    await expect(
      acm.connect(requestManager).grantAccess(employee.address, resourceId, maxDuration + 1n)
    ).to.be.revertedWithCustomError(acm, "InvalidDuration");
  });

  it("blocks grantAccess when user is restricted", async function () {
    const { acm, requestManager, oracleContract, employee, resourceId } =
      await loadFixture(deployFixture);

    await acm.connect(oracleContract).setRestrictedStatus(employee.address, true, 1);

    await expect(
      acm.connect(requestManager).grantAccess(employee.address, resourceId, 3600)
    )
      .to.be.revertedWithCustomError(acm, "UserIsRestricted")
      .withArgs(employee.address);
  });

  it("allows resource owner, security admin, and admin to revoke active access", async function () {
    const { acm, admin, requestManager, securityAdmin, resourceOwner, employee, resourceId } =
      await loadFixture(deployFixture);

    await acm.connect(requestManager).grantAccess(employee.address, resourceId, 3600);
    await expect(acm.connect(resourceOwner).revokeAccess(employee.address, resourceId))
      .to.emit(acm, "AccessRevoked")
      .withArgs(employee.address, resourceId, resourceOwner.address);
    expect(await acm.checkAccess(employee.address, resourceId)).to.equal(false);

    await acm.connect(requestManager).grantAccess(employee.address, resourceId, 3600);
    await expect(acm.connect(securityAdmin).revokeAccess(employee.address, resourceId))
      .to.emit(acm, "AccessRevoked")
      .withArgs(employee.address, resourceId, securityAdmin.address);

    await acm.connect(requestManager).grantAccess(employee.address, resourceId, 3600);
    await expect(acm.connect(admin).revokeAccess(employee.address, resourceId))
      .to.emit(acm, "AccessRevoked")
      .withArgs(employee.address, resourceId, admin.address);
  });

  it("reverts revokeAccess for unauthorized caller or missing permission", async function () {
    const { acm, requestManager, resourceOwner, outsider, employee, resourceId } =
      await loadFixture(deployFixture);

    await acm.connect(requestManager).grantAccess(employee.address, resourceId, 3600);

    await expect(
      acm.connect(outsider).revokeAccess(employee.address, resourceId)
    ).to.be.revertedWithCustomError(acm, "NotAuthorizedToRevoke");

    await acm.connect(resourceOwner).revokeAccess(employee.address, resourceId);

    await expect(
      acm.connect(resourceOwner).revokeAccess(employee.address, resourceId)
    )
      .to.be.revertedWithCustomError(acm, "PermissionNotFound")
      .withArgs(employee.address, resourceId);
  });

  it("restricts and unrestricts user and overrides active checkAccess", async function () {
    const { acm, requestManager, oracleContract, employee, resourceId } =
      await loadFixture(deployFixture);

    await acm.connect(requestManager).grantAccess(employee.address, resourceId, 3600);
    expect(await acm.checkAccess(employee.address, resourceId)).to.equal(true);

    await expect(acm.connect(oracleContract).setRestrictedStatus(employee.address, true, 2))
      .to.emit(acm, "UserRestricted")
      .withArgs(employee.address, 2);

    expect(await acm.isRestricted(employee.address)).to.equal(true);
    expect(await acm.checkAccess(employee.address, resourceId)).to.equal(false);

    await expect(acm.connect(oracleContract).setRestrictedStatus(employee.address, false, 0))
      .to.emit(acm, "UserUnrestricted")
      .withArgs(employee.address);

    expect(await acm.isRestricted(employee.address)).to.equal(false);
    expect(await acm.checkAccess(employee.address, resourceId)).to.equal(true);
  });

  it("rejects setRestrictedStatus from unauthorized caller or zero address", async function () {
    const { acm, oracleContract, outsider, employee } = await loadFixture(deployFixture);

    await expect(
      acm.connect(outsider).setRestrictedStatus(employee.address, true, 1)
    ).to.be.revertedWithCustomError(acm, "AccessControlUnauthorizedAccount");

    await expect(
      acm.connect(oracleContract).setRestrictedStatus(ethers.ZeroAddress, true, 1)
    ).to.be.revertedWithCustomError(acm, "InvalidAddress");
  });

  it("enforces emergency pause and unpause by admin only", async function () {
    const { acm, admin, requestManager, oracleContract, resourceOwner, outsider, employee, resourceId } =
      await loadFixture(deployFixture);

    await expect(acm.connect(outsider).pause()).to.be.revertedWithCustomError(
      acm,
      "AccessControlUnauthorizedAccount"
    );

    await acm.connect(admin).pause();

    await expect(
      acm.connect(requestManager).grantAccess(employee.address, resourceId, 3600)
    ).to.be.revertedWithCustomError(acm, "EnforcedPause");

    await expect(
      acm.connect(oracleContract).setRestrictedStatus(employee.address, true, 1)
    ).to.be.revertedWithCustomError(acm, "EnforcedPause");

    await expect(
      acm.connect(resourceOwner).revokeAccess(employee.address, resourceId)
    ).to.be.revertedWithCustomError(acm, "EnforcedPause");

    await expect(acm.connect(outsider).unpause()).to.be.revertedWithCustomError(
      acm,
      "AccessControlUnauthorizedAccount"
    );

    await acm.connect(admin).unpause();
    await acm.connect(requestManager).grantAccess(employee.address, resourceId, 3600);
    expect(await acm.checkAccess(employee.address, resourceId)).to.equal(true);
  });
});
