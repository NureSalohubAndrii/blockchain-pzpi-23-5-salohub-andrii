import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";
import { signTotpProof } from "../offchain/totp";
import { buildMerkleTree, hashAuditRecord } from "../offchain/merkle";

describe("AuditAndRestrictionOracle", function () {
  const ANOMALY_MODEL = ethers.encodeBytes32String("iforest-v1.0.0");
  const TELEMETRY_HASH = ethers.id("night-spike-telemetry-json");

  async function deployFixture() {
    const [admin, oracle, newOracle, totpSigner, newTotpSigner, securityAdmin, employee, outsider] =
      await ethers.getSigners();

    const ACM = await ethers.getContractFactory("AccessControlManager");
    const acm = await ACM.deploy(admin.address);

    const AuditOracle = await ethers.getContractFactory("AuditAndRestrictionOracle");
    const auditOracle = await AuditOracle.deploy(
      admin.address,
      oracle.address,
      totpSigner.address,
      await acm.getAddress()
    );

    await acm
      .connect(admin)
      .grantRole(await acm.ORACLE_CONTRACT_ROLE(), await auditOracle.getAddress());
    await auditOracle
      .connect(admin)
      .grantRole(await auditOracle.SECURITY_ADMIN_ROLE(), securityAdmin.address);

    return {
      acm,
      auditOracle,
      admin,
      oracle,
      newOracle,
      totpSigner,
      newTotpSigner,
      securityAdmin,
      employee,
      outsider,
    };
  }

  it("reverts deployment when any constructor address is zero", async function () {
    const { acm, admin, oracle, totpSigner } = await loadFixture(deployFixture);
    const AuditOracle = await ethers.getContractFactory("AuditAndRestrictionOracle");
    const acmAddr = await acm.getAddress();

    await expect(
      AuditOracle.deploy(ethers.ZeroAddress, oracle.address, totpSigner.address, acmAddr)
    ).to.be.revertedWithCustomError(AuditOracle, "InvalidAddress");

    await expect(
      AuditOracle.deploy(admin.address, ethers.ZeroAddress, totpSigner.address, acmAddr)
    ).to.be.revertedWithCustomError(AuditOracle, "InvalidAddress");

    await expect(
      AuditOracle.deploy(admin.address, oracle.address, ethers.ZeroAddress, acmAddr)
    ).to.be.revertedWithCustomError(AuditOracle, "InvalidAddress");

    await expect(
      AuditOracle.deploy(admin.address, oracle.address, totpSigner.address, ethers.ZeroAddress)
    ).to.be.revertedWithCustomError(AuditOracle, "InvalidAddress");
  });

  it("restricts user on anomaly, stores ML metadata, and blocks duplicate restriction", async function () {
    const { acm, auditOracle, oracle, employee } = await loadFixture(deployFixture);

    await expect(
      auditOracle.connect(oracle).restrictUser(employee.address, 1, 9150, ANOMALY_MODEL, TELEMETRY_HASH)
    )
      .to.emit(auditOracle, "AnomalyDetectedAndRestricted")
      .withArgs(1n, employee.address, 1, 9150, ANOMALY_MODEL, TELEMETRY_HASH);

    expect(await auditOracle.incidentCount()).to.equal(1n);
    expect(await acm.isRestricted(employee.address)).to.equal(true);

    const incident = await auditOracle.getIncident(1n);
    expect(incident.user).to.equal(employee.address);
    expect(incident.reasonCode).to.equal(1n);
    expect(incident.anomalyScore).to.equal(9150n);
    expect(incident.modelVersion).to.equal(ANOMALY_MODEL);
    expect(incident.inputDataHash).to.equal(TELEMETRY_HASH);
    expect(incident.resolved).to.equal(false);

    await expect(
      auditOracle.connect(oracle).restrictUser(employee.address, 1, 9200, ANOMALY_MODEL, TELEMETRY_HASH)
    )
      .to.be.revertedWithCustomError(auditOracle, "UserAlreadyRestricted")
      .withArgs(employee.address);
  });

  it("reverts restrictUser for unauthorized caller or invalid parameters", async function () {
    const { auditOracle, oracle, employee, outsider } = await loadFixture(deployFixture);

    await expect(
      auditOracle.connect(outsider).restrictUser(employee.address, 1, 9000, ANOMALY_MODEL, TELEMETRY_HASH)
    ).to.be.revertedWithCustomError(auditOracle, "AccessControlUnauthorizedAccount");

    await expect(
      auditOracle.connect(oracle).restrictUser(ethers.ZeroAddress, 1, 9000, ANOMALY_MODEL, TELEMETRY_HASH)
    ).to.be.revertedWithCustomError(auditOracle, "InvalidAddress");

    await expect(
      auditOracle.connect(oracle).restrictUser(employee.address, 0, 9000, ANOMALY_MODEL, TELEMETRY_HASH)
    ).to.be.revertedWithCustomError(auditOracle, "InvalidReasonCode");

    await expect(
      auditOracle.connect(oracle).restrictUser(employee.address, 1, 10001, ANOMALY_MODEL, TELEMETRY_HASH)
    ).to.be.revertedWithCustomError(auditOracle, "InvalidAnomalyScore");

    await expect(
      auditOracle.connect(oracle).restrictUser(employee.address, 1, 9000, ethers.ZeroHash, TELEMETRY_HASH)
    ).to.be.revertedWithCustomError(auditOracle, "InvalidModelMetadata");

    await expect(
      auditOracle.connect(oracle).restrictUser(employee.address, 1, 9000, ANOMALY_MODEL, ethers.ZeroHash)
    ).to.be.revertedWithCustomError(auditOracle, "InvalidModelMetadata");
  });

  it("unrestricts user with valid 2FA TOTP ECDSA proof and blocks replay", async function () {
    const { acm, auditOracle, oracle, totpSigner, securityAdmin, employee } =
      await loadFixture(deployFixture);

    await auditOracle
      .connect(oracle)
      .restrictUser(employee.address, 1, 9200, ANOMALY_MODEL, TELEMETRY_HASH);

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

    await expect(
      auditOracle
        .connect(securityAdmin)
        .unrestrictWithTOTP(1n, employee.address, nowTs, proof.signature)
    )
      .to.emit(auditOracle, "UserUnrestrictedByAdmin")
      .withArgs(1n, employee.address, securityAdmin.address);

    expect(await acm.isRestricted(employee.address)).to.equal(false);
    expect(await auditOracle.isTotpProofUsed(proof.proofHash)).to.equal(true);
    expect((await auditOracle.getIncident(1n)).resolved).to.equal(true);

    await expect(
      auditOracle
        .connect(securityAdmin)
        .unrestrictWithTOTP(1n, employee.address, nowTs, proof.signature)
    ).to.be.revertedWithCustomError(auditOracle, "IncidentAlreadyResolved");
  });

  it("prevents TOTP replay across incidents, wrong signer, malformed signature, and front-running", async function () {
    const { auditOracle, oracle, totpSigner, securityAdmin, admin, employee, outsider } =
      await loadFixture(deployFixture);

    await auditOracle
      .connect(oracle)
      .restrictUser(employee.address, 1, 9200, ANOMALY_MODEL, TELEMETRY_HASH);

    const chainId = (await ethers.provider.getNetwork()).chainId;
    const nowTs = BigInt(await time.latest());
    const oracleAddr = await auditOracle.getAddress();

    const wrongSignerProof = await signTotpProof(
      outsider,
      chainId,
      oracleAddr,
      1n,
      employee.address,
      securityAdmin.address,
      nowTs
    );

    await expect(
      auditOracle
        .connect(securityAdmin)
        .unrestrictWithTOTP(1n, employee.address, nowTs, wrongSignerProof.signature)
    ).to.be.revertedWithCustomError(auditOracle, "InvalidTOTPProof");

    await expect(
      auditOracle.connect(securityAdmin).unrestrictWithTOTP(1n, employee.address, nowTs, "0x1234")
    ).to.be.revertedWithCustomError(auditOracle, "InvalidTOTPProof");

    const proofForSecAdmin = await signTotpProof(
      totpSigner,
      chainId,
      oracleAddr,
      1n,
      employee.address,
      securityAdmin.address,
      nowTs
    );

    await expect(
      auditOracle
        .connect(admin)
        .unrestrictWithTOTP(1n, employee.address, nowTs, proofForSecAdmin.signature)
    ).to.be.revertedWithCustomError(auditOracle, "InvalidTOTPProof");

    await expect(
      auditOracle
        .connect(outsider)
        .unrestrictWithTOTP(1n, employee.address, nowTs, proofForSecAdmin.signature)
    ).to.be.revertedWithCustomError(auditOracle, "AccessControlUnauthorizedAccount");
  });

  it("reverts unrestrictWithTOTP on expired past or far-future TOTP window and invalid incident state", async function () {
    const { auditOracle, oracle, totpSigner, securityAdmin, employee, outsider } =
      await loadFixture(deployFixture);

    const chainId = (await ethers.provider.getNetwork()).chainId;
    const oracleAddr = await auditOracle.getAddress();

    await expect(
      auditOracle.connect(securityAdmin).unrestrictWithTOTP(99n, employee.address, 1000n, "0x")
    ).to.be.revertedWithCustomError(auditOracle, "IncidentNotFound");

    await auditOracle
      .connect(oracle)
      .restrictUser(employee.address, 1, 9200, ANOMALY_MODEL, TELEMETRY_HASH);

    await expect(
      auditOracle.connect(securityAdmin).unrestrictWithTOTP(1n, outsider.address, 1000n, "0x")
    ).to.be.revertedWithCustomError(auditOracle, "IncidentUserMismatch");

    const staleTs = BigInt(await time.latest()) - 100n;
    const staleProof = await signTotpProof(
      totpSigner,
      chainId,
      oracleAddr,
      1n,
      employee.address,
      securityAdmin.address,
      staleTs
    );
    await expect(
      auditOracle
        .connect(securityAdmin)
        .unrestrictWithTOTP(1n, employee.address, staleTs, staleProof.signature)
    ).to.be.revertedWithCustomError(auditOracle, "TOTPWindowExpired");

    const futureTs = BigInt(await time.latest()) + 200n;
    const futureProof = await signTotpProof(
      totpSigner,
      chainId,
      oracleAddr,
      1n,
      employee.address,
      securityAdmin.address,
      futureTs
    );
    await expect(
      auditOracle
        .connect(securityAdmin)
        .unrestrictWithTOTP(1n, employee.address, futureTs, futureProof.signature)
    ).to.be.revertedWithCustomError(auditOracle, "TOTPWindowExpired");
  });

  it("anchors Merkle audit batches and verifies authentic vs forged audit leaves", async function () {
    const { auditOracle, oracle, employee, outsider } = await loadFixture(deployFixture);

    const records = [
      { id: 1, user: employee.address, action: "LOGIN" },
      { id: 2, user: employee.address, action: "QUERY_PROD_DB" },
      { id: 3, user: employee.address, action: "ANOMALY_TRIGGER" },
    ];
    const leaves = records.map((r) => hashAuditRecord(r));
    const tree = buildMerkleTree(leaves);

    const nowTs = BigInt(await time.latest());
    const fromTs = nowTs - 600n;

    await expect(
      auditOracle.connect(oracle).anchorAuditBatch(tree.root, records.length, fromTs, nowTs)
    )
      .to.emit(auditOracle, "AuditBatchAnchored")
      .withArgs(1n, tree.root, records.length, fromTs, nowTs);

    expect(await auditOracle.batchCount()).to.equal(1n);
    const batch = await auditOracle.getAuditBatch(1n);
    expect(batch.merkleRoot).to.equal(tree.root);
    expect(batch.recordCount).to.equal(3n);

    const proof = tree.getProof(1);
    expect(await auditOracle.verifyAuditLeaf(1n, leaves[1], proof)).to.equal(true);

    const forgedLeaf = hashAuditRecord({ id: 2, user: employee.address, action: "FORGED_ACTION" });
    expect(await auditOracle.verifyAuditLeaf(1n, forgedLeaf, proof)).to.equal(false);

    await expect(
      auditOracle.connect(outsider).anchorAuditBatch(tree.root, 3, fromTs, nowTs)
    ).to.be.revertedWithCustomError(auditOracle, "AccessControlUnauthorizedAccount");
  });

  it("reverts anchorAuditBatch and getters on invalid arguments", async function () {
    const { auditOracle, oracle } = await loadFixture(deployFixture);
    const nowTs = BigInt(await time.latest());

    await expect(
      auditOracle.connect(oracle).anchorAuditBatch(ethers.ZeroHash, 5, nowTs - 10n, nowTs)
    ).to.be.revertedWithCustomError(auditOracle, "InvalidMerkleRoot");

    await expect(
      auditOracle.connect(oracle).anchorAuditBatch(ethers.id("root"), 0, nowTs - 10n, nowTs)
    ).to.be.revertedWithCustomError(auditOracle, "InvalidRecordCount");

    await expect(
      auditOracle.connect(oracle).anchorAuditBatch(ethers.id("root"), 5, nowTs, nowTs - 10n)
    ).to.be.revertedWithCustomError(auditOracle, "InvalidTimeRange");

    await expect(
      auditOracle.connect(oracle).anchorAuditBatch(ethers.id("root"), 5, nowTs, nowTs + 600n)
    ).to.be.revertedWithCustomError(auditOracle, "InvalidTimeRange");

    await expect(auditOracle.getIncident(999n)).to.be.revertedWithCustomError(
      auditOracle,
      "IncidentNotFound"
    );

    await expect(auditOracle.getAuditBatch(999n)).to.be.revertedWithCustomError(
      auditOracle,
      "BatchNotFound"
    );

    await expect(
      auditOracle.verifyAuditLeaf(999n, ethers.id("leaf"), [])
    ).to.be.revertedWithCustomError(auditOracle, "BatchNotFound");
  });

  it("replaces oracle and TOTP signer addresses atomically and enforces pause", async function () {
    const { auditOracle, admin, oracle, newOracle, totpSigner, newTotpSigner, employee, outsider } =
      await loadFixture(deployFixture);

    await expect(
      auditOracle.connect(outsider).replaceOracle(newOracle.address)
    ).to.be.revertedWithCustomError(auditOracle, "AccessControlUnauthorizedAccount");

    await expect(
      auditOracle.connect(admin).replaceOracle(ethers.ZeroAddress)
    ).to.be.revertedWithCustomError(auditOracle, "InvalidAddress");

    await expect(
      auditOracle.connect(admin).replaceOracle(oracle.address)
    ).to.be.revertedWithCustomError(auditOracle, "SameAddress");

    await expect(auditOracle.connect(admin).replaceOracle(newOracle.address))
      .to.emit(auditOracle, "OracleReplaced")
      .withArgs(oracle.address, newOracle.address);

    await expect(
      auditOracle.connect(outsider).replaceTotpSigner(newTotpSigner.address)
    ).to.be.revertedWithCustomError(auditOracle, "AccessControlUnauthorizedAccount");

    await expect(
      auditOracle.connect(admin).replaceTotpSigner(ethers.ZeroAddress)
    ).to.be.revertedWithCustomError(auditOracle, "InvalidAddress");

    await expect(
      auditOracle.connect(admin).replaceTotpSigner(totpSigner.address)
    ).to.be.revertedWithCustomError(auditOracle, "SameAddress");

    await expect(auditOracle.connect(admin).replaceTotpSigner(newTotpSigner.address))
      .to.emit(auditOracle, "TotpSignerReplaced")
      .withArgs(totpSigner.address, newTotpSigner.address);

    await expect(auditOracle.connect(outsider).pause()).to.be.revertedWithCustomError(
      auditOracle,
      "AccessControlUnauthorizedAccount"
    );

    await auditOracle.connect(admin).pause();
    await expect(
      auditOracle.connect(newOracle).restrictUser(employee.address, 1, 9000, ANOMALY_MODEL, TELEMETRY_HASH)
    ).to.be.revertedWithCustomError(auditOracle, "EnforcedPause");

    await expect(auditOracle.connect(outsider).unpause()).to.be.revertedWithCustomError(
      auditOracle,
      "AccessControlUnauthorizedAccount"
    );

    await auditOracle.connect(admin).unpause();
    await auditOracle
      .connect(newOracle)
      .restrictUser(employee.address, 1, 9000, ANOMALY_MODEL, TELEMETRY_HASH);
    expect(await auditOracle.incidentCount()).to.equal(1n);
  });

  it("reverts unrestrictWithTOTP when user is not currently restricted", async function () {
    const { acm, auditOracle, admin, oracle, totpSigner, securityAdmin, employee } =
      await loadFixture(deployFixture);

    await auditOracle
      .connect(oracle)
      .restrictUser(employee.address, 1, 9100, ANOMALY_MODEL, TELEMETRY_HASH);

    await acm.connect(admin).grantRole(await acm.ORACLE_CONTRACT_ROLE(), admin.address);
    await acm.connect(admin).setRestrictedStatus(employee.address, false, 0);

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

    await expect(
      auditOracle
        .connect(securityAdmin)
        .unrestrictWithTOTP(1n, employee.address, nowTs, proof.signature)
    ).to.be.revertedWithCustomError(auditOracle, "UserNotCurrentlyRestricted");
  });

  it("blocks unrestrictWithTOTP and anchorAuditBatch while paused", async function () {
    const { auditOracle, admin, oracle, securityAdmin, employee } = await loadFixture(deployFixture);
    const nowTs = BigInt(await time.latest());

    await auditOracle.connect(admin).pause();

    await expect(
      auditOracle.connect(securityAdmin).unrestrictWithTOTP(1n, employee.address, nowTs, "0x")
    ).to.be.revertedWithCustomError(auditOracle, "EnforcedPause");

    await expect(
      auditOracle.connect(oracle).anchorAuditBatch(ethers.id("root"), 1, nowTs - 10n, nowTs)
    ).to.be.revertedWithCustomError(auditOracle, "EnforcedPause");
  });
});
