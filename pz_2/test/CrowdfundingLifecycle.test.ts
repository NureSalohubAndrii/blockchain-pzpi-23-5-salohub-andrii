import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import {
  CreatorRegistry,
  RewardToken,
  CrowdfundingPlatform,
} from "../typechain-types";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

describe("CrowdfundingPlatform Lifecycle", function () {
  let registry: CreatorRegistry;
  let rewardToken: RewardToken;
  let platform: CrowdfundingPlatform;

  let admin: HardhatEthersSigner;
  let creator: HardhatEthersSigner;
  let backer1: HardhatEthersSigner;
  let backer2: HardhatEthersSigner;
  let stranger: HardhatEthersSigner;

  const GOAL = ethers.parseEther("5");
  const DURATION = 7 * 24 * 3600;

  beforeEach(async function () {
    [admin, creator, backer1, backer2, stranger] = await ethers.getSigners();

    const RegistryFactory = await ethers.getContractFactory("CreatorRegistry");
    registry = await RegistryFactory.deploy(admin.address);
    await registry.waitForDeployment();

    const TokenFactory = await ethers.getContractFactory("RewardToken");
    rewardToken = await TokenFactory.deploy(admin.address);
    await rewardToken.waitForDeployment();

    const PlatformFactory = await ethers.getContractFactory("CrowdfundingPlatform");
    platform = await PlatformFactory.deploy(
      await registry.getAddress(),
      await rewardToken.getAddress(),
      ethers.ZeroAddress
    );
    await platform.waitForDeployment();

    await rewardToken.connect(admin).setPlatform(await platform.getAddress());

    await registry.connect(creator).registerCreator("ipfs://creator-kyc");
    await registry.connect(admin).verifyCreator(creator.address);
  });

  it("дозволяє верифікованому автору створити кампанію", async function () {
    const tx = await platform.connect(creator).createCampaign("Збір на дрони", GOAL, DURATION);
    const receipt = await tx.wait();
    expect(receipt).to.not.be.null;

    expect(await platform.campaignCount()).to.equal(1);

    const campaigns = await platform.getCampaigns(0, 10);
    expect(campaigns.length).to.equal(1);
    expect(campaigns[0].title).to.equal("Збір на дрони");
    expect(campaigns[0].creator).to.equal(creator.address);
    expect(campaigns[0].goalAmount).to.equal(GOAL);
    expect(campaigns[0].raisedAmount).to.equal(0);
    expect(campaigns[0].state).to.equal(0);
  });

  it("відхиляє створення кампанії неверифікованим автором", async function () {
    await expect(
      platform.connect(stranger).createCampaign("Фейковий збір", GOAL, DURATION)
    ).to.be.revertedWithCustomError(platform, "NotVerifiedCreator");
  });

  it("відхиляє створення з нульовою ціллю або нульовою тривалістю", async function () {
    await expect(
      platform.connect(creator).createCampaign("Тест", 0, DURATION)
    ).to.be.revertedWithCustomError(platform, "InvalidCampaignGoal");

    await expect(
      platform.connect(creator).createCampaign("Тест", GOAL, 0)
    ).to.be.revertedWithCustomError(platform, "InvalidDuration");
  });

  it("приймає внесок ETH та автоматично нараховує токени CRT (1 ETH = 100 CRT)", async function () {
    await platform.connect(creator).createCampaign("Збір", GOAL, DURATION);

    const contribAmount = ethers.parseEther("1.0");
    const expectedTokens = ethers.parseEther("100");

    await expect(
      platform.connect(backer1).contribute(0, { value: contribAmount })
    )
      .to.emit(platform, "ContributionMade")
      .withArgs(0, backer1.address, contribAmount, expectedTokens);

    expect(await platform.getContribution(0, backer1.address)).to.equal(contribAmount);
    expect(await rewardToken.balanceOf(backer1.address)).to.equal(expectedTokens);

    const campaigns = await platform.getCampaigns(0, 1);
    expect(campaigns[0].raisedAmount).to.equal(contribAmount);
  });

  it("відхиляє внесок з 0 ETH", async function () {
    await platform.connect(creator).createCampaign("Збір", GOAL, DURATION);
    await expect(
      platform.connect(backer1).contribute(0, { value: 0 })
    ).to.be.revertedWithCustomError(platform, "ZeroContribution");
  });

  it("відхиляє внесок після закінчення дедлайну", async function () {
    await platform.connect(creator).createCampaign("Збір", GOAL, DURATION);

    await time.increase(DURATION + 10);

    await expect(
      platform.connect(backer1).contribute(0, { value: ethers.parseEther("1") })
    ).to.be.revertedWithCustomError(platform, "CampaignAlreadyEnded");
  });

  it("граничні умови: дозволяє внесок за 1 секунду до дедлайну та відхиляє через 1 секунду після", async function () {
    await platform.connect(creator).createCampaign("Збір", GOAL, DURATION);
    const campaigns = await platform.getCampaigns(0, 1);
    const deadline = Number(campaigns[0].deadline);

    await time.setNextBlockTimestamp(deadline - 1);
    await expect(
      platform.connect(backer1).contribute(0, { value: ethers.parseEther("0.5") })
    ).to.not.be.reverted;

    await time.setNextBlockTimestamp(deadline + 1);
    await expect(
      platform.connect(backer1).contribute(0, { value: ethers.parseEther("0.5") })
    ).to.be.revertedWithCustomError(platform, "CampaignAlreadyEnded");
  });

  it("автор успішно виводить зібрані кошти після досягнення мети збору", async function () {
    await platform.connect(creator).createCampaign("Збір", GOAL, DURATION);

    await platform.connect(backer1).contribute(0, { value: ethers.parseEther("3") });
    await platform.connect(backer2).contribute(0, { value: ethers.parseEther("2") });

    await time.increase(DURATION + 1);

    const initialCreatorBalance = await ethers.provider.getBalance(creator.address);

    const tx = await platform.connect(creator).claimFunds(0);
    const receipt = await tx.wait();
    const gasUsed = receipt!.gasUsed * receipt!.gasPrice;

    const finalCreatorBalance = await ethers.provider.getBalance(creator.address);

    expect(finalCreatorBalance).to.equal(initialCreatorBalance + GOAL - gasUsed);

    const campaigns = await platform.getCampaigns(0, 1);
    expect(campaigns[0].fundsClaimed).to.be.true;
    expect(campaigns[0].state).to.equal(3); // CampaignState.Claimed
  });

  it("відхиляє спробу автора вивести кошти до дедлайну або якщо мета не досягнута", async function () {
    await platform.connect(creator).createCampaign("Збір", GOAL, DURATION);
    await platform.connect(backer1).contribute(0, { value: ethers.parseEther("2") });

    await expect(platform.connect(creator).claimFunds(0)).to.be.revertedWithCustomError(
      platform,
      "CampaignStillActive"
    );

    await time.increase(DURATION + 1);
    await expect(platform.connect(creator).claimFunds(0)).to.be.revertedWithCustomError(
      platform,
      "GoalNotReached"
    );
  });

  it("відхиляє повторне зняття коштів автором", async function () {
    await platform.connect(creator).createCampaign("Збір", GOAL, DURATION);
    await platform.connect(backer1).contribute(0, { value: GOAL });
    await time.increase(DURATION + 1);

    await platform.connect(creator).claimFunds(0);

    await expect(platform.connect(creator).claimFunds(0)).to.be.revertedWithCustomError(
      platform,
      "FundsAlreadyClaimed"
    );
  });

  it("вкладник успішно повертає свій внесок (Pull payment), якщо кампанія провалилася", async function () {
    await platform.connect(creator).createCampaign("Збір", GOAL, DURATION);

    const myContribution = ethers.parseEther("2");
    await platform.connect(backer1).contribute(0, { value: myContribution });

    await time.increase(DURATION + 1);

    const initialBackerBalance = await ethers.provider.getBalance(backer1.address);

    const tx = await platform.connect(backer1).claimRefund(0);
    const receipt = await tx.wait();
    const gasUsed = receipt!.gasUsed * receipt!.gasPrice;

    const finalBackerBalance = await ethers.provider.getBalance(backer1.address);

    expect(finalBackerBalance).to.equal(initialBackerBalance + myContribution - gasUsed);
    expect(await platform.getContribution(0, backer1.address)).to.equal(0);
  });

  it("відхиляє повернення коштів, якщо кампанія досягла успіху або баланс вже обнулено", async function () {
    await platform.connect(creator).createCampaign("Збір", GOAL, DURATION);
    await platform.connect(backer1).contribute(0, { value: GOAL });
    await time.increase(DURATION + 1);

    await expect(platform.connect(backer1).claimRefund(0)).to.be.revertedWithCustomError(
      platform,
      "GoalAlreadyMet"
    );
  });

  it("відхиляє невалідні параметри конструктора, неіснуючі кампанії та неавторизовані виклики", async function () {
    const PlatformFactory = await ethers.getContractFactory("CrowdfundingPlatform");
    await expect(
      PlatformFactory.deploy(ethers.ZeroAddress, await rewardToken.getAddress(), ethers.ZeroAddress)
    ).to.be.revertedWithCustomError(platform, "InvalidAddress");

    await expect(
      PlatformFactory.deploy(await registry.getAddress(), ethers.ZeroAddress, ethers.ZeroAddress)
    ).to.be.revertedWithCustomError(platform, "InvalidAddress");

    await expect(
      platform.connect(backer1).contribute(999, { value: ethers.parseEther("1") })
    ).to.be.revertedWithCustomError(platform, "CampaignNotFound");

    await expect(
      platform.connect(creator).claimFunds(999)
    ).to.be.revertedWithCustomError(platform, "CampaignNotFound");

    await expect(
      platform.connect(backer1).claimRefund(999)
    ).to.be.revertedWithCustomError(platform, "CampaignNotFound");

    await platform.connect(creator).createCampaign("Збір", GOAL, DURATION);
    await platform.connect(backer1).contribute(0, { value: ethers.parseEther("1") });

    await expect(
      platform.connect(stranger).claimFunds(0)
    ).to.be.revertedWithCustomError(platform, "NotVerifiedCreator");

    await expect(
      platform.connect(backer1).claimRefund(0)
    ).to.be.revertedWithCustomError(platform, "CampaignStillActive");
  });

  it("підтримує повернення коштів кільком вкладникам і відхиляє повторне повернення", async function () {
    await platform.connect(creator).createCampaign("Провальний збір", GOAL, DURATION);
    await platform.connect(backer1).contribute(0, { value: ethers.parseEther("1") });
    await platform.connect(backer2).contribute(0, { value: ethers.parseEther("2") });

    await time.increase(DURATION + 1);

    await expect(platform.connect(backer1).claimRefund(0))
      .to.emit(platform, "RefundClaimed")
      .withArgs(0, backer1.address, ethers.parseEther("1"));

    await expect(platform.connect(backer2).claimRefund(0))
      .to.emit(platform, "RefundClaimed")
      .withArgs(0, backer2.address, ethers.parseEther("2"));

    await expect(
      platform.connect(backer1).claimRefund(0)
    ).to.be.revertedWithCustomError(platform, "NoContributionToRefund");
  });

  it("коректно працює безпечна пагінація списку кампаній (getCampaigns)", async function () {
    for (let i = 0; i < 5; i++) {
      await platform.connect(creator).createCampaign(`Кампанія #${i}`, GOAL, DURATION);
    }

    expect(await platform.campaignCount()).to.equal(5);

    const page1 = await platform.getCampaigns(0, 2);
    expect(page1.length).to.equal(2);
    expect(page1[0].title).to.equal("Кампанія #0");
    expect(page1[1].title).to.equal("Кампанія #1");

    const page2 = await platform.getCampaigns(2, 2);
    expect(page2.length).to.equal(2);
    expect(page2[0].title).to.equal("Кампанія #2");
    expect(page2[1].title).to.equal("Кампанія #3");

    const page3 = await platform.getCampaigns(4, 5);
    expect(page3.length).to.equal(1);
    expect(page3[0].title).to.equal("Кампанія #4");

    const emptyPage = await platform.getCampaigns(10, 5);
    expect(emptyPage.length).to.equal(0);
  });
});
