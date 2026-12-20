import { expect } from "chai";
import { ethers } from "hardhat";
import {
  CreatorRegistry,
  RewardToken,
  CrowdfundingPlatform,
  MockV3Aggregator,
} from "../typechain-types";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

describe("Chainlink Price Feed Oracle (Додаткове завдання № 1)", function () {
  let registry: CreatorRegistry;
  let rewardToken: RewardToken;
  let platform: CrowdfundingPlatform;
  let mockAggregator: MockV3Aggregator;

  let admin: HardhatEthersSigner;
  let creator: HardhatEthersSigner;

  const INITIAL_PRICE = 3500 * 1e8;
  const GOAL = ethers.parseEther("5");

  beforeEach(async function () {
    [admin, creator] = await ethers.getSigners();

    const MockFactory = await ethers.getContractFactory("MockV3Aggregator");
    mockAggregator = await MockFactory.deploy(8, INITIAL_PRICE);

    const RegistryFactory = await ethers.getContractFactory("CreatorRegistry");
    registry = await RegistryFactory.deploy(admin.address);

    const TokenFactory = await ethers.getContractFactory("RewardToken");
    rewardToken = await TokenFactory.deploy(admin.address);

    const PlatformFactory = await ethers.getContractFactory("CrowdfundingPlatform");
    platform = await PlatformFactory.deploy(
      await registry.getAddress(),
      await rewardToken.getAddress(),
      await mockAggregator.getAddress()
    );

    await rewardToken.connect(admin).setPlatform(await platform.getAddress());

    await registry.connect(creator).registerCreator("ipfs://creator");
    await registry.connect(admin).verifyCreator(creator.address);
  });

  it("повертає актуальну ціну ETH / USD з оракула Chainlink", async function () {
    const price = await platform.getLatestEthPrice();
    expect(price).to.equal(INITIAL_PRICE);
  });

  it("динамічно розраховує фінансову ціль кампанії у фіатних доларах США (USD)", async function () {
    await platform.connect(creator).createCampaign("Збір на дрони", GOAL, 3600);

    const goalInUsd = await platform.getCampaignGoalInUsd(0);
    expect(goalInUsd).to.equal(1750000);
  });

  it("динамічно оновлює розрахунок цілі при зміні курсу в оракулі", async function () {
    await platform.connect(creator).createCampaign("Збір на дрони", GOAL, 3600);

    await mockAggregator.updateAnswer(4000 * 1e8);

    const updatedGoalInUsd = await platform.getCampaignGoalInUsd(0);
    expect(updatedGoalInUsd).to.equal(2000000);
  });

  it("коректно обробляє відсутній оракул, невалідну ціну та неіснуючу кампанію", async function () {
    await expect(platform.getCampaignGoalInUsd(999)).to.be.revertedWithCustomError(
      platform,
      "CampaignNotFound"
    );

    await platform.connect(creator).createCampaign("Збір", GOAL, 3600);
    await mockAggregator.updateAnswer(0);
    expect(await platform.getCampaignGoalInUsd(0)).to.equal(0);

    const PlatformFactory = await ethers.getContractFactory("CrowdfundingPlatform");
    const platformNoOracle = await PlatformFactory.deploy(
      await registry.getAddress(),
      await rewardToken.getAddress(),
      ethers.ZeroAddress
    );
    expect(await platformNoOracle.getLatestEthPrice()).to.equal(0);
  });
});
