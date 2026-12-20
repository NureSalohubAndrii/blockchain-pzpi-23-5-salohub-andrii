import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";

describe("AccessRequestManager", function () {
  const MODEL_VERSION = ethers.encodeBytes32String("histgb-v1.0.0");
  const INPUT_HASH = ethers.id("sample-feature-vector-json");
  const REASON_HASH = ethers.id("OUT_OF_DEPARTMENT_SCOPE");

  async function deployFixture() {
    const [admin, oracle, newOracle, resourceOwner, employee, otherUser, oracleContract] =
      await ethers.getSigners();

    const ACM = await ethers.getContractFactory("AccessControlManager");
    const acm = await ACM.deploy(admin.address);

    const ARM = await ethers.getContractFactory("AccessRequestManager");
    const arm = await ARM.deploy(admin.address, oracle.address, await acm.getAddress());

    await acm.connect(admin).grantRole(await acm.REQUEST_MANAGER_ROLE(), await arm.getAddress());
    await acm.connect(admin).grantRole(await acm.ORACLE_CONTRACT_ROLE(), oracleContract.address);

    const resourceId = ethers.id("PROD_DB_ANALYTICS");
    await acm.connect(admin).setResourceOwner(resourceId, resourceOwner.address);

    return {
      acm,
      arm,
      admin,
      oracle,
      newOracle,
      resourceOwner,
      employee,
      otherUser,
      oracleContract,
      resourceId,
    };
  }

  it("reverts deployment when any constructor address is zero", async function () {
    const { acm, admin, oracle } = await loadFixture(deployFixture);
    const ARM = await ethers.getContractFactory("AccessRequestManager");
    const acmAddr = await acm.getAddress();

    await expect(ARM.deploy(ethers.ZeroAddress, oracle.address, acmAddr)).to.be.revertedWithCustomError(
      ARM,
      "ZeroAddress"
    );
    await expect(ARM.deploy(admin.address, ethers.ZeroAddress, acmAddr)).to.be.revertedWithCustomError(
      ARM,
      "ZeroAddress"
    );
    await expect(ARM.deploy(admin.address, oracle.address, ethers.ZeroAddress)).to.be.revertedWithCustomError(
      ARM,
      "ZeroAddress"
    );
  });

  it("submits a valid request in PENDING state and emits RequestSubmitted", async function () {
    const { arm, employee, resourceId } = await loadFixture(deployFixture);
    const duration = 7n * 86400n;

    const tx = await arm.connect(employee).submitRequest(resourceId, duration);
    const block = await ethers.provider.getBlock(tx.blockNumber!);
    const deadline = BigInt(block!.timestamp) + (await arm.requestValidityPeriod());

    await expect(tx)
      .to.emit(arm, "RequestSubmitted")
      .withArgs(1n, employee.address, resourceId, duration, deadline);

    expect(await arm.requestCount()).to.equal(1n);
    const req = await arm.getRequest(1n);
    expect(req.applicant).to.equal(employee.address);
    expect(req.resourceId).to.equal(resourceId);
    expect(req.status).to.equal(1n);
    expect(req.deadline).to.equal(deadline);
  });

  it("reverts submitRequest for invalid resource, missing owner, bad duration, or restricted applicant", async function () {
    const { acm, arm, employee, oracleContract, resourceId } = await loadFixture(deployFixture);

    await expect(arm.connect(employee).submitRequest(ethers.ZeroHash, 3600)).to.be.revertedWithCustomError(
      arm,
      "InvalidResourceId"
    );

    await expect(arm.connect(employee).submitRequest(resourceId, 0)).to.be.revertedWithCustomError(
      arm,
      "InvalidDuration"
    );

    const maxDuration = await arm.MAX_ACCESS_DURATION();
    await expect(
      arm.connect(employee).submitRequest(resourceId, maxDuration + 1n)
    ).to.be.revertedWithCustomError(arm, "InvalidDuration");

    await expect(
      arm.connect(employee).submitRequest(ethers.id("UNREGISTERED_RESOURCE"), 3600)
    ).to.be.revertedWithCustomError(arm, "ResourceHasNoOwner");

    await acm.connect(oracleContract).setRestrictedStatus(employee.address, true, 1);
    await expect(arm.connect(employee).submitRequest(resourceId, 3600)).to.be.revertedWithCustomError(
      arm,
      "ApplicantIsRestricted"
    );
  });

  it("attaches ML recommendation with modelVersion and inputDataHash and transitions PENDING -> RECOMMENDED", async function () {
    const { arm, oracle, employee, resourceId } = await loadFixture(deployFixture);
    await arm.connect(employee).submitRequest(resourceId, 3600);

    await expect(
      arm.connect(oracle).attachRecommendation(1n, 1, 9350, MODEL_VERSION, INPUT_HASH)
    )
      .to.emit(arm, "RecommendationAttached")
      .withArgs(1n, 1, 9350, MODEL_VERSION, INPUT_HASH);

    const req = await arm.getRequest(1n);
    expect(req.status).to.equal(2n);
    expect(req.recommendation).to.equal(1n);
    expect(req.confidenceScore).to.equal(9350n);
    expect(req.modelVersion).to.equal(MODEL_VERSION);
    expect(req.inputDataHash).to.equal(INPUT_HASH);
  });

  it("reverts attachRecommendation for non-oracle, unknown request, duplicate call, bad inputs, or expired deadline", async function () {
    const { arm, oracle, employee, otherUser, resourceId } = await loadFixture(deployFixture);
    await arm.connect(employee).submitRequest(resourceId, 3600);

    await expect(
      arm.connect(otherUser).attachRecommendation(1n, 1, 9000, MODEL_VERSION, INPUT_HASH)
    ).to.be.revertedWithCustomError(arm, "AccessControlUnauthorizedAccount");

    await expect(
      arm.connect(oracle).attachRecommendation(999n, 1, 9000, MODEL_VERSION, INPUT_HASH)
    ).to.be.revertedWithCustomError(arm, "RequestNotFound");

    await expect(
      arm.connect(oracle).attachRecommendation(1n, 0, 9000, MODEL_VERSION, INPUT_HASH)
    ).to.be.revertedWithCustomError(arm, "InvalidRecommendation");

    await expect(
      arm.connect(oracle).attachRecommendation(1n, 1, 10001, MODEL_VERSION, INPUT_HASH)
    ).to.be.revertedWithCustomError(arm, "InvalidConfidenceScore");

    await expect(
      arm.connect(oracle).attachRecommendation(1n, 1, 9000, ethers.ZeroHash, INPUT_HASH)
    ).to.be.revertedWithCustomError(arm, "InvalidModelMetadata");

    await expect(
      arm.connect(oracle).attachRecommendation(1n, 1, 9000, MODEL_VERSION, ethers.ZeroHash)
    ).to.be.revertedWithCustomError(arm, "InvalidModelMetadata");

    await arm.connect(oracle).attachRecommendation(1n, 1, 9000, MODEL_VERSION, INPUT_HASH);

    await expect(
      arm.connect(oracle).attachRecommendation(1n, 2, 8000, MODEL_VERSION, INPUT_HASH)
    )
      .to.be.revertedWithCustomError(arm, "InvalidStateTransition")
      .withArgs(2n, 1n);

    await arm.connect(employee).submitRequest(resourceId, 3600);
    await time.increase(8 * 86400);
    await expect(
      arm.connect(oracle).attachRecommendation(2n, 1, 9000, MODEL_VERSION, INPUT_HASH)
    ).to.be.revertedWithCustomError(arm, "RequestDeadlinePassed");
  });

  it("rejects invalid FSM transition PENDING -> APPROVED without oracle recommendation", async function () {
    const { arm, resourceOwner, employee, resourceId } = await loadFixture(deployFixture);
    await arm.connect(employee).submitRequest(resourceId, 3600);

    await expect(arm.connect(resourceOwner).approveRequest(1n))
      .to.be.revertedWithCustomError(arm, "InvalidStateTransition")
      .withArgs(1n, 2n);
  });

  it("approves RECOMMENDED request, grants TTL access, and blocks duplicate approval", async function () {
    const { acm, arm, oracle, resourceOwner, employee, resourceId } = await loadFixture(deployFixture);
    await arm.connect(employee).submitRequest(resourceId, 3600);
    await arm.connect(oracle).attachRecommendation(1n, 1, 9500, MODEL_VERSION, INPUT_HASH);

    await expect(arm.connect(resourceOwner).approveRequest(1n))
      .to.emit(arm, "RequestApproved")
      .withArgs(1n, resourceOwner.address);

    const req = await arm.getRequest(1n);
    expect(req.status).to.equal(3n);
    expect(await acm.checkAccess(employee.address, resourceId)).to.equal(true);

    await expect(arm.connect(resourceOwner).approveRequest(1n))
      .to.be.revertedWithCustomError(arm, "InvalidStateTransition")
      .withArgs(3n, 2n);
  });

  it("reverts approveRequest for unknown id, non-owner, restricted applicant, or expired deadline", async function () {
    const { acm, arm, oracle, resourceOwner, employee, otherUser, oracleContract, resourceId } =
      await loadFixture(deployFixture);

    await expect(arm.connect(resourceOwner).approveRequest(99n)).to.be.revertedWithCustomError(
      arm,
      "RequestNotFound"
    );

    await arm.connect(employee).submitRequest(resourceId, 3600);
    await arm.connect(oracle).attachRecommendation(1n, 1, 9500, MODEL_VERSION, INPUT_HASH);

    await expect(arm.connect(otherUser).approveRequest(1n)).to.be.revertedWithCustomError(
      arm,
      "NotResourceOwner"
    );

    await acm.connect(oracleContract).setRestrictedStatus(employee.address, true, 1);
    await expect(arm.connect(resourceOwner).approveRequest(1n)).to.be.revertedWithCustomError(
      arm,
      "ApplicantIsRestricted"
    );

    await acm.connect(oracleContract).setRestrictedStatus(employee.address, false, 0);
    await time.increase(8 * 86400);
    await expect(arm.connect(resourceOwner).approveRequest(1n)).to.be.revertedWithCustomError(
      arm,
      "RequestDeadlinePassed"
    );
  });

  it("rejects requests from both PENDING and RECOMMENDED states and blocks further transitions", async function () {
    const { arm, oracle, resourceOwner, employee, resourceId } = await loadFixture(deployFixture);

    await arm.connect(employee).submitRequest(resourceId, 3600);
    await expect(arm.connect(resourceOwner).rejectRequest(1n, REASON_HASH))
      .to.emit(arm, "RequestRejected")
      .withArgs(1n, resourceOwner.address, REASON_HASH);

    const req1 = await arm.getRequest(1n);
    expect(req1.status).to.equal(4n);
    expect(req1.reasonHash).to.equal(REASON_HASH);

    await expect(arm.connect(resourceOwner).approveRequest(1n))
      .to.be.revertedWithCustomError(arm, "InvalidStateTransition")
      .withArgs(4n, 2n);

    await arm.connect(employee).submitRequest(resourceId, 3600);
    await arm.connect(oracle).attachRecommendation(2n, 2, 8700, MODEL_VERSION, INPUT_HASH);
    await expect(arm.connect(resourceOwner).rejectRequest(2n, REASON_HASH))
      .to.emit(arm, "RequestRejected")
      .withArgs(2n, resourceOwner.address, REASON_HASH);

    await expect(arm.connect(resourceOwner).rejectRequest(2n, REASON_HASH))
      .to.be.revertedWithCustomError(arm, "InvalidStateTransition")
      .withArgs(4n, 2n);
  });

  it("reverts rejectRequest for unknown id, non-owner, zero reasonHash, or passed deadline", async function () {
    const { arm, resourceOwner, employee, otherUser, resourceId } = await loadFixture(deployFixture);

    await expect(arm.connect(resourceOwner).rejectRequest(99n, REASON_HASH)).to.be.revertedWithCustomError(
      arm,
      "RequestNotFound"
    );

    await arm.connect(employee).submitRequest(resourceId, 3600);

    await expect(arm.connect(otherUser).rejectRequest(1n, REASON_HASH)).to.be.revertedWithCustomError(
      arm,
      "NotResourceOwner"
    );

    await expect(
      arm.connect(resourceOwner).rejectRequest(1n, ethers.ZeroHash)
    ).to.be.revertedWithCustomError(arm, "InvalidReasonHash");

    await time.increase(8 * 86400);
    await expect(arm.connect(resourceOwner).rejectRequest(1n, REASON_HASH)).to.be.revertedWithCustomError(
      arm,
      "RequestDeadlinePassed"
    );
  });

  it("allows applicant to cancel PENDING request and prevents non-applicant or post-recommendation cancel", async function () {
    const { arm, oracle, employee, otherUser, resourceId } = await loadFixture(deployFixture);

    await expect(arm.connect(employee).cancelRequest(99n)).to.be.revertedWithCustomError(
      arm,
      "RequestNotFound"
    );

    await arm.connect(employee).submitRequest(resourceId, 3600);

    await expect(arm.connect(otherUser).cancelRequest(1n)).to.be.revertedWithCustomError(
      arm,
      "NotApplicant"
    );

    await expect(arm.connect(employee).cancelRequest(1n))
      .to.emit(arm, "RequestCancelled")
      .withArgs(1n, employee.address);

    expect((await arm.getRequest(1n)).status).to.equal(6n);

    await arm.connect(employee).submitRequest(resourceId, 3600);
    await arm.connect(oracle).attachRecommendation(2n, 1, 9000, MODEL_VERSION, INPUT_HASH);

    await expect(arm.connect(employee).cancelRequest(2n))
      .to.be.revertedWithCustomError(arm, "InvalidStateTransition")
      .withArgs(2n, 1n);
  });

  it("expires overdue PENDING and RECOMMENDED requests and rejects early or terminal expiry", async function () {
    const { arm, oracle, employee, otherUser, resourceId } = await loadFixture(deployFixture);

    await expect(arm.connect(otherUser).expireRequest(99n)).to.be.revertedWithCustomError(
      arm,
      "RequestNotFound"
    );

    await arm.connect(employee).submitRequest(resourceId, 3600);
    await arm.connect(employee).submitRequest(resourceId, 3600);
    await arm.connect(oracle).attachRecommendation(2n, 1, 9100, MODEL_VERSION, INPUT_HASH);

    await expect(arm.connect(otherUser).expireRequest(1n)).to.be.revertedWithCustomError(
      arm,
      "RequestNotYetExpired"
    );

    await time.increase(7 * 86400 + 1);

    await expect(arm.connect(otherUser).expireRequest(1n))
      .to.emit(arm, "RequestExpired")
      .withArgs(1n);
    expect((await arm.getRequest(1n)).status).to.equal(5n);

    await expect(arm.connect(otherUser).expireRequest(2n))
      .to.emit(arm, "RequestExpired")
      .withArgs(2n);
    expect((await arm.getRequest(2n)).status).to.equal(5n);

    await expect(arm.connect(otherUser).expireRequest(1n))
      .to.be.revertedWithCustomError(arm, "InvalidStateTransition")
      .withArgs(5n, 1n);
  });

  it("atomically replaces oracle address and revokes old oracle role", async function () {
    const { arm, admin, oracle, newOracle, employee, otherUser, resourceId } =
      await loadFixture(deployFixture);

    await expect(arm.connect(otherUser).replaceOracle(newOracle.address)).to.be.revertedWithCustomError(
      arm,
      "AccessControlUnauthorizedAccount"
    );

    await expect(arm.connect(admin).replaceOracle(ethers.ZeroAddress)).to.be.revertedWithCustomError(
      arm,
      "ZeroAddress"
    );

    await expect(arm.connect(admin).replaceOracle(oracle.address)).to.be.revertedWithCustomError(
      arm,
      "SameOracleAddress"
    );

    await expect(arm.connect(admin).replaceOracle(newOracle.address))
      .to.emit(arm, "OracleReplaced")
      .withArgs(oracle.address, newOracle.address);

    expect(await arm.currentOracle()).to.equal(newOracle.address);

    await arm.connect(employee).submitRequest(resourceId, 3600);
    await expect(
      arm.connect(oracle).attachRecommendation(1n, 1, 9000, MODEL_VERSION, INPUT_HASH)
    ).to.be.revertedWithCustomError(arm, "AccessControlUnauthorizedAccount");

    await expect(
      arm.connect(newOracle).attachRecommendation(1n, 1, 9000, MODEL_VERSION, INPUT_HASH)
    ).to.emit(arm, "RecommendationAttached");
  });

  it("updates request validity period within bounds and enforces pause/unpause", async function () {
    const { arm, admin, employee, otherUser, resourceId } = await loadFixture(deployFixture);

    await expect(
      arm.connect(otherUser).setRequestValidityPeriod(86400)
    ).to.be.revertedWithCustomError(arm, "AccessControlUnauthorizedAccount");

    await expect(
      arm.connect(admin).setRequestValidityPeriod(60)
    ).to.be.revertedWithCustomError(arm, "InvalidValidityPeriod");

    await expect(
      arm.connect(admin).setRequestValidityPeriod(31 * 86400)
    ).to.be.revertedWithCustomError(arm, "InvalidValidityPeriod");

    await expect(arm.connect(admin).setRequestValidityPeriod(2 * 86400))
      .to.emit(arm, "RequestValidityPeriodUpdated")
      .withArgs(7n * 86400n, 2n * 86400n);

    await expect(arm.connect(otherUser).pause()).to.be.revertedWithCustomError(
      arm,
      "AccessControlUnauthorizedAccount"
    );

    await arm.connect(admin).pause();
    await expect(arm.connect(employee).submitRequest(resourceId, 3600)).to.be.revertedWithCustomError(
      arm,
      "EnforcedPause"
    );

    await expect(arm.connect(otherUser).unpause()).to.be.revertedWithCustomError(
      arm,
      "AccessControlUnauthorizedAccount"
    );

    await arm.connect(admin).unpause();
    await arm.connect(employee).submitRequest(resourceId, 3600);
    expect(await arm.requestCount()).to.equal(1n);
  });

  it("reverts getRequest for non-existent requestId", async function () {
    const { arm } = await loadFixture(deployFixture);
    await expect(arm.getRequest(42n)).to.be.revertedWithCustomError(arm, "RequestNotFound");
  });

  it("blocks invalid FSM transitions from CANCELLED, EXPIRED, and APPROVED states", async function () {
    const { arm, oracle, resourceOwner, employee, resourceId } = await loadFixture(deployFixture);

    await arm.connect(employee).submitRequest(resourceId, 3600);
    await arm.connect(employee).cancelRequest(1n);
    await expect(
      arm.connect(oracle).attachRecommendation(1n, 1, 9000, MODEL_VERSION, INPUT_HASH)
    )
      .to.be.revertedWithCustomError(arm, "InvalidStateTransition")
      .withArgs(6n, 1n);

    await arm.connect(employee).submitRequest(resourceId, 3600);
    await arm.connect(oracle).attachRecommendation(2n, 1, 9000, MODEL_VERSION, INPUT_HASH);
    await arm.connect(resourceOwner).approveRequest(2n);
    await expect(arm.connect(resourceOwner).rejectRequest(2n, REASON_HASH))
      .to.be.revertedWithCustomError(arm, "InvalidStateTransition")
      .withArgs(3n, 2n);

    await arm.connect(employee).submitRequest(resourceId, 3600);
    await time.increase(8 * 86400);
    await arm.connect(employee).expireRequest(3n);
    await expect(arm.connect(resourceOwner).approveRequest(3n))
      .to.be.revertedWithCustomError(arm, "InvalidStateTransition")
      .withArgs(5n, 2n);
  });

  it("blocks all state-changing request transitions while paused", async function () {
    const { arm, admin, oracle, resourceOwner, employee, resourceId } =
      await loadFixture(deployFixture);

    await arm.connect(employee).submitRequest(resourceId, 3600);
    await arm.connect(admin).pause();

    await expect(
      arm.connect(oracle).attachRecommendation(1n, 1, 9000, MODEL_VERSION, INPUT_HASH)
    ).to.be.revertedWithCustomError(arm, "EnforcedPause");
    await expect(arm.connect(resourceOwner).approveRequest(1n)).to.be.revertedWithCustomError(
      arm,
      "EnforcedPause"
    );
    await expect(arm.connect(resourceOwner).rejectRequest(1n, REASON_HASH)).to.be.revertedWithCustomError(
      arm,
      "EnforcedPause"
    );
    await expect(arm.connect(employee).cancelRequest(1n)).to.be.revertedWithCustomError(
      arm,
      "EnforcedPause"
    );
    await expect(arm.connect(employee).expireRequest(1n)).to.be.revertedWithCustomError(
      arm,
      "EnforcedPause"
    );
  });
});
