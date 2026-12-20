import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";
import { signTotpProof } from "../offchain/totp";
import { saveRecord, verifyIntegrity } from "../offchain/storage";
import { buildMerkleTree, hashAuditRecord } from "../offchain/merkle";

describe("Integration: Adaptive Access Control System", function () {
  const CLASSIFIER_VERSION = ethers.encodeBytes32String("histgb-v1.0.0");
  const ANOMALY_VERSION = ethers.encodeBytes32String("iforest-v1.0.0");

  async function deployFullSystemFixture() {
    const [admin, oracle, replacementOracle, totpSigner, securityAdmin, resourceOwner, employee] =
      await ethers.getSigners();

    const ACM = await ethers.getContractFactory("AccessControlManager");
    const acm = await ACM.deploy(admin.address);

    const ARM = await ethers.getContractFactory("AccessRequestManager");
    const arm = await ARM.deploy(admin.address, oracle.address, await acm.getAddress());

    const AuditOracle = await ethers.getContractFactory("AuditAndRestrictionOracle");
    const auditOracle = await AuditOracle.deploy(
      admin.address,
      oracle.address,
      totpSigner.address,
      await acm.getAddress()
    );

    await acm.connect(admin).grantRole(await acm.REQUEST_MANAGER_ROLE(), await arm.getAddress());
    await acm
      .connect(admin)
      .grantRole(await acm.ORACLE_CONTRACT_ROLE(), await auditOracle.getAddress());
    await acm.connect(admin).grantRole(await acm.SECURITY_ADMIN_ROLE(), securityAdmin.address);
    await auditOracle
      .connect(admin)
      .grantRole(await auditOracle.SECURITY_ADMIN_ROLE(), securityAdmin.address);

    const resourceId = ethers.id("PROD_DB_ANALYTICS");
    await acm.connect(admin).setResourceOwner(resourceId, resourceOwner.address);

    return {
      acm,
      arm,
      auditOracle,
      admin,
      oracle,
      replacementOracle,
      totpSigner,
      securityAdmin,
      resourceOwner,
      employee,
      resourceId,
    };
  }

  it("executes complete lifecycle: request -> oracle -> approve -> anomaly quarantine -> TOTP restore -> TTL expiry", async function () {
    const { acm, arm, auditOracle, oracle, totpSigner, securityAdmin, resourceOwner, employee, resourceId } =
      await loadFixture(deployFullSystemFixture);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lr2-int-"));
    try {
      const duration = 2n * 86400n;
      await arm.connect(employee).submitRequest(resourceId, duration);

      const featureRecord = saveRecord(
        { applicant: employee.address, resourceId, roleDept: 117878, score: 0.94 },
        tmpDir
      );
      await arm
        .connect(oracle)
        .attachRecommendation(1n, 1, 9400, CLASSIFIER_VERSION, featureRecord.hash);

      await arm.connect(resourceOwner).approveRequest(1n);
      expect(await acm.checkAccess(employee.address, resourceId)).to.equal(true);

      const telemetryRecord = saveRecord(
        { user: employee.address, hour: 3, rpm: 145, uniqueResources: 18 },
        tmpDir
      );
      await auditOracle
        .connect(oracle)
        .restrictUser(employee.address, 1, 9300, ANOMALY_VERSION, telemetryRecord.hash);

      expect(await acm.checkAccess(employee.address, resourceId)).to.equal(false);
      await expect(arm.connect(employee).submitRequest(resourceId, duration)).to.be.revertedWithCustomError(
        arm,
        "ApplicantIsRestricted"
      );

      const chainId = (await ethers.provider.getNetwork()).chainId;
      const totpTs = BigInt(await time.latest());
      const proof = await signTotpProof(
        totpSigner,
        chainId,
        await auditOracle.getAddress(),
        1n,
        employee.address,
        securityAdmin.address,
        totpTs
      );

      await auditOracle
        .connect(securityAdmin)
        .unrestrictWithTOTP(1n, employee.address, totpTs, proof.signature);

      expect(await acm.checkAccess(employee.address, resourceId)).to.equal(true);

      await time.increase(2 * 86400 + 1);
      expect(await acm.checkAccess(employee.address, resourceId)).to.equal(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("handles compromised oracle incident response: pause -> replaceOracle -> unpause -> continue safely", async function () {
    const { acm, arm, auditOracle, admin, oracle, replacementOracle, resourceOwner, employee, resourceId } =
      await loadFixture(deployFullSystemFixture);

    await arm.connect(employee).submitRequest(resourceId, 3600);

    await arm.connect(admin).pause();
    await auditOracle.connect(admin).pause();

    await expect(
      arm.connect(oracle).attachRecommendation(1n, 1, 9999, CLASSIFIER_VERSION, ethers.id("fake"))
    ).to.be.revertedWithCustomError(arm, "EnforcedPause");

    await arm.connect(admin).replaceOracle(replacementOracle.address);
    await auditOracle.connect(admin).replaceOracle(replacementOracle.address);

    await arm.connect(admin).unpause();
    await auditOracle.connect(admin).unpause();

    await expect(
      arm.connect(oracle).attachRecommendation(1n, 1, 9999, CLASSIFIER_VERSION, ethers.id("fake"))
    ).to.be.revertedWithCustomError(arm, "AccessControlUnauthorizedAccount");

    await arm
      .connect(replacementOracle)
      .attachRecommendation(1n, 1, 9100, CLASSIFIER_VERSION, ethers.id("verified-input"));
    await arm.connect(resourceOwner).approveRequest(1n);
    expect(await acm.checkAccess(employee.address, resourceId)).to.equal(true);
  });

  it("confirms oracle cannot grant access directly without resource owner approval", async function () {
    const { acm, oracle, employee, resourceId } = await loadFixture(deployFullSystemFixture);

    await expect(
      acm.connect(oracle).grantAccess(employee.address, resourceId, 3600)
    ).to.be.revertedWithCustomError(acm, "AccessControlUnauthorizedAccount");
  });

  it("verifies off-chain file integrity against on-chain hash for authentic and tampered files", async function () {
    const { arm, auditOracle, oracle, employee, resourceId } =
      await loadFixture(deployFullSystemFixture);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lr2-integrity-"));
    try {
      await arm.connect(employee).submitRequest(resourceId, 3600);
      const saved = saveRecord({ employee: employee.address, dept: 117878, risk: "low" }, tmpDir);

      await arm.connect(oracle).attachRecommendation(1n, 1, 9200, CLASSIFIER_VERSION, saved.hash);
      const onChainReq = await arm.getRequest(1n);

      const authentic = verifyIntegrity(saved.filePath, onChainReq.inputDataHash);
      expect(authentic.valid).to.equal(true);

      const tamperedPath = path.join(tmpDir, "tampered.json");
      fs.writeFileSync(tamperedPath, saved.raw.replace("low", "critical"), "utf8");

      const tampered = verifyIntegrity(tamperedPath, onChainReq.inputDataHash);
      expect(tampered.valid).to.equal(false);

      const logs = [
        { ts: 1, action: "REQ_SUBMITTED", reqId: 1 },
        { ts: 2, action: "REC_ATTACHED", reqId: 1 },
      ];
      const leaves = logs.map((l) => hashAuditRecord(l));
      const tree = buildMerkleTree(leaves);
      const nowTs = BigInt(await time.latest());

      await auditOracle.connect(oracle).anchorAuditBatch(tree.root, 2, nowTs - 60n, nowTs);
      expect(await auditOracle.verifyAuditLeaf(1n, leaves[0], tree.getProof(0))).to.equal(true);
      expect(
        await auditOracle.verifyAuditLeaf(1n, hashAuditRecord({ ts: 1, action: "EDITED", reqId: 1 }), tree.getProof(0))
      ).to.equal(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("allows security admin to permanently revoke access after confirmed breach while user is restricted", async function () {
    const { acm, arm, auditOracle, oracle, securityAdmin, resourceOwner, employee, resourceId } =
      await loadFixture(deployFullSystemFixture);

    await arm.connect(employee).submitRequest(resourceId, 7 * 86400);
    await arm.connect(oracle).attachRecommendation(1n, 1, 9200, CLASSIFIER_VERSION, ethers.id("in"));
    await arm.connect(resourceOwner).approveRequest(1n);
    expect(await acm.checkAccess(employee.address, resourceId)).to.equal(true);

    await auditOracle
      .connect(oracle)
      .restrictUser(employee.address, 2, 9800, ANOMALY_VERSION, ethers.id("breach"));
    expect(await acm.checkAccess(employee.address, resourceId)).to.equal(false);

    await acm.connect(securityAdmin).revokeAccess(employee.address, resourceId);
    const [isActive, expiration] = await acm.getPermission(employee.address, resourceId);
    expect(isActive).to.equal(false);
    expect(expiration).to.equal(0n);
  });
});
