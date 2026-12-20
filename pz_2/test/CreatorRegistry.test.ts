import { expect } from "chai";
import { ethers } from "hardhat";
import { CreatorRegistry } from "../typechain-types";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

describe("CreatorRegistry", function () {
  let registry: CreatorRegistry;
  let admin: HardhatEthersSigner;
  let verifier: HardhatEthersSigner;
  let creator1: HardhatEthersSigner;
  let creator2: HardhatEthersSigner;

  beforeEach(async function () {
    [admin, verifier, creator1, creator2] = await ethers.getSigners();

    const CreatorRegistryFactory = await ethers.getContractFactory("CreatorRegistry");
    registry = await CreatorRegistryFactory.deploy(admin.address);
    await registry.waitForDeployment();

    const VERIFIER_ROLE = await registry.VERIFIER_ROLE();
    await registry.connect(admin).grantRole(VERIFIER_ROLE, verifier.address);
  });

  it("дозволяє користувачеві подати заявку на реєстрацію автора", async function () {
    const metadata = "ipfs://QmCreatorProfile123";
    await expect(registry.connect(creator1).registerCreator(metadata))
      .to.emit(registry, "CreatorRegistered")
      .withArgs(creator1.address, metadata);

    const profile = await registry.getCreatorProfile(creator1.address);
    expect(profile.isRegistered).to.be.true;
    expect(profile.isVerified).to.be.false;
    expect(profile.metadataURI).to.equal(metadata);
  });

  it("відхиляє повторну реєстрацію того самого автора", async function () {
    await registry.connect(creator1).registerCreator("ipfs://test");
    await expect(registry.connect(creator1).registerCreator("ipfs://test2"))
      .to.be.revertedWithCustomError(registry, "CreatorAlreadyRegistered");
  });

  it("дозволяє модератору верифікувати зареєстрованого автора", async function () {
    await registry.connect(creator1).registerCreator("ipfs://creator1");

    await expect(registry.connect(verifier).verifyCreator(creator1.address))
      .to.emit(registry, "CreatorVerified")
      .withArgs(creator1.address, verifier.address);

    const isVerified = await registry.isCreatorVerified(creator1.address);
    expect(isVerified).to.be.true;
  });

  it("забороняє верифікацію користувачам без ролі VERIFIER_ROLE", async function () {
    await registry.connect(creator1).registerCreator("ipfs://creator1");

    const VERIFIER_ROLE = await registry.VERIFIER_ROLE();
    await expect(
      registry.connect(creator2).verifyCreator(creator1.address)
    ).to.be.revertedWithCustomError(registry, "AccessControlUnauthorizedAccount")
      .withArgs(creator2.address, VERIFIER_ROLE);
  });

  it("дозволяє адміністратору блокувати (призупиняти) автора", async function () {
    await registry.connect(creator1).registerCreator("ipfs://creator1");
    await registry.connect(verifier).verifyCreator(creator1.address);
    expect(await registry.isCreatorVerified(creator1.address)).to.be.true;

    await expect(registry.connect(admin).suspendCreator(creator1.address))
      .to.emit(registry, "CreatorSuspended")
      .withArgs(creator1.address, admin.address);

    expect(await registry.isCreatorVerified(creator1.address)).to.be.false;
  });

  it("відхиляє верифікацію незареєстрованої адреси", async function () {
    await expect(
      registry.connect(verifier).verifyCreator(creator2.address)
    ).to.be.revertedWithCustomError(registry, "CreatorNotRegistered");
  });

  it("відхиляє нульові адреси у конструкторі, верифікації та блокуванні", async function () {
    const CreatorRegistryFactory = await ethers.getContractFactory("CreatorRegistry");
    await expect(
      CreatorRegistryFactory.deploy(ethers.ZeroAddress)
    ).to.be.revertedWithCustomError(registry, "InvalidCreatorAddress");

    await expect(
      registry.connect(verifier).verifyCreator(ethers.ZeroAddress)
    ).to.be.revertedWithCustomError(registry, "InvalidCreatorAddress");

    await expect(
      registry.connect(admin).suspendCreator(ethers.ZeroAddress)
    ).to.be.revertedWithCustomError(registry, "InvalidCreatorAddress");
  });

  it("відхиляє блокування неадміністратором або для незареєстрованого автора", async function () {
    const DEFAULT_ADMIN_ROLE = await registry.DEFAULT_ADMIN_ROLE();
    await expect(
      registry.connect(verifier).suspendCreator(creator1.address)
    ).to.be.revertedWithCustomError(registry, "AccessControlUnauthorizedAccount")
      .withArgs(verifier.address, DEFAULT_ADMIN_ROLE);

    await expect(
      registry.connect(admin).suspendCreator(creator2.address)
    ).to.be.revertedWithCustomError(registry, "CreatorNotRegistered");
  });
});
