import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import {
  CreatorRegistry,
  RewardToken,
  CrowdfundingPlatform,
  Attacker,
} from "../typechain-types";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

describe("Reentrancy Exploit & Defense (Крок 4 Завдання)", function () {
  let registry: CreatorRegistry;
  let rewardToken: RewardToken;
  let platform: CrowdfundingPlatform;
  let attackerContract: Attacker;

  let admin: HardhatEthersSigner;
  let creator: HardhatEthersSigner;
  let honestBacker: HardhatEthersSigner;
  let attackerSigner: HardhatEthersSigner;

  const DURATION = 3600; // 1 година

  beforeEach(async function () {
    [admin, creator, honestBacker, attackerSigner] = await ethers.getSigners();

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

    // Верифікуємо автора
    await registry.connect(creator).registerCreator("ipfs://creator");
    await registry.connect(admin).verifyCreator(creator.address);

    await platform.connect(creator).createCampaign("Мега-проєкт", ethers.parseEther("100"), DURATION);

    await platform.connect(honestBacker).contribute(0, { value: ethers.parseEther("10") });

    const AttackerFactory = await ethers.getContractFactory("Attacker");
    attackerContract = await AttackerFactory.deploy(await platform.getAddress());
  });

  it("ТЕСТ 1: Атака вдається проти вразливої функції vulnerableRefund (кошти викрадено)", async function () {
    await attackerContract.connect(attackerSigner).setupDeposit(0, {
      value: ethers.parseEther("1"),
    });

    await time.increase(DURATION + 1);

    const platformBalanceBefore = await ethers.provider.getBalance(await platform.getAddress());
    expect(platformBalanceBefore).to.equal(ethers.parseEther("11"));

    await attackerContract.connect(attackerSigner).attackVulnerable(0);

    const platformBalanceAfter = await ethers.provider.getBalance(await platform.getAddress());
    expect(platformBalanceAfter).to.equal(0);

    const stolenBalance = await ethers.provider.getBalance(await attackerContract.getAddress());
    expect(stolenBalance).to.equal(ethers.parseEther("11"));

    await attackerContract.connect(attackerSigner).withdrawStolenFunds();
    expect(await ethers.provider.getBalance(await attackerContract.getAddress())).to.equal(0);
  });

  it("ТЕСТ 2: Атака гарантовано провалюється проти захищеної функції claimRefund (патерн CEI + ReentrancyGuard)", async function () {
    await attackerContract.connect(attackerSigner).setupDeposit(0, {
      value: ethers.parseEther("1"),
    });

    await time.increase(DURATION + 1);

    const platformBalanceBefore = await ethers.provider.getBalance(await platform.getAddress());
    expect(platformBalanceBefore).to.equal(ethers.parseEther("11"));

    await expect(
      attackerContract.connect(attackerSigner).attackSecure(0)
    ).to.be.reverted;

    const platformBalanceAfter = await ethers.provider.getBalance(await platform.getAddress());
    expect(platformBalanceAfter).to.equal(ethers.parseEther("11"));
  });

  it("ТЕСТ 3: Інваріант цілісності — чесний користувач може безпечно забрати свій внесок", async function () {
    await time.increase(DURATION + 1);

    await expect(platform.connect(honestBacker).claimRefund(0))
      .to.emit(platform, "RefundClaimed")
      .withArgs(0, honestBacker.address, ethers.parseEther("10"));

    expect(await ethers.provider.getBalance(await platform.getAddress())).to.equal(0);
  });

  it("перевіряє базові валідації у вразливій функції vulnerableRefund", async function () {
    await expect(
      platform.connect(honestBacker).vulnerableRefund(999)
    ).to.be.revertedWithCustomError(platform, "CampaignNotFound");

    await expect(
      platform.connect(honestBacker).vulnerableRefund(0)
    ).to.be.revertedWithCustomError(platform, "CampaignStillActive");

    await platform.connect(creator).createCampaign("Успішна", ethers.parseEther("1"), DURATION);
    await platform.connect(honestBacker).contribute(1, { value: ethers.parseEther("1") });

    await time.increase(DURATION + 1);

    await expect(
      platform.connect(honestBacker).vulnerableRefund(1)
    ).to.be.revertedWithCustomError(platform, "GoalAlreadyMet");

    await expect(
      platform.connect(attackerSigner).vulnerableRefund(0)
    ).to.be.revertedWithCustomError(platform, "NoContributionToRefund");
  });
});
