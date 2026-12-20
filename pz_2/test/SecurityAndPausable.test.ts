import { expect } from "chai";
import { ethers } from "hardhat";
import {
  CreatorRegistry,
  RewardToken,
  CrowdfundingPlatform,
} from "../typechain-types";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

describe("Security & Pausable", function () {
  let registry: CreatorRegistry;
  let rewardToken: RewardToken;
  let platform: CrowdfundingPlatform;

  let admin: HardhatEthersSigner;
  let creator: HardhatEthersSigner;
  let user: HardhatEthersSigner;

  beforeEach(async function () {
    [admin, creator, user] = await ethers.getSigners();

    const RegistryFactory = await ethers.getContractFactory("CreatorRegistry");
    registry = await RegistryFactory.deploy(admin.address);

    const TokenFactory = await ethers.getContractFactory("RewardToken");
    rewardToken = await TokenFactory.deploy(admin.address);

    const PlatformFactory = await ethers.getContractFactory("CrowdfundingPlatform");
    platform = await PlatformFactory.deploy(
      await registry.getAddress(),
      await rewardToken.getAddress(),
      ethers.ZeroAddress
    );

    await rewardToken.connect(admin).setPlatform(await platform.getAddress());

    await registry.connect(creator).registerCreator("ipfs://verified");
    await registry.connect(admin).verifyCreator(creator.address);
  });

  it("дозволяє адміністратору активувати аварійну паузу (Circuit Breaker)", async function () {
    expect(await platform.paused()).to.be.false;
    await platform.connect(admin).pause();
    expect(await platform.paused()).to.be.true;
  });

  it("забороняє неадміністратору вмикати або вимикати паузу", async function () {
    await expect(
      platform.connect(user).pause()
    ).to.be.revertedWithCustomError(platform, "OwnableUnauthorizedAccount")
      .withArgs(user.address);
  });

  it("блокує створення кампаній під час активної паузи", async function () {
    await platform.connect(admin).pause();

    await expect(
      platform.connect(creator).createCampaign("Збір", ethers.parseEther("1"), 3600)
    ).to.be.revertedWithCustomError(platform, "EnforcedPause");
  });

  it("блокує внесення коштів під час активної паузи та відновлює при unpause", async function () {
    await platform.connect(creator).createCampaign("Збір", ethers.parseEther("1"), 3600);

    await platform.connect(admin).pause();

    await expect(
      platform.connect(user).contribute(0, { value: ethers.parseEther("0.1") })
    ).to.be.revertedWithCustomError(platform, "EnforcedPause");

    await expect(
      platform.connect(user).unpause()
    ).to.be.revertedWithCustomError(platform, "OwnableUnauthorizedAccount")
      .withArgs(user.address);

    await expect(
      platform.connect(creator).claimFunds(0)
    ).to.be.revertedWithCustomError(platform, "EnforcedPause");

    await expect(
      platform.connect(user).claimRefund(0)
    ).to.be.revertedWithCustomError(platform, "EnforcedPause");

    await platform.connect(admin).unpause();

    await expect(
      platform.connect(user).contribute(0, { value: ethers.parseEther("0.1") })
    ).to.not.be.reverted;
  });
});
