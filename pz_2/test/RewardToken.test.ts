import { expect } from "chai";
import { ethers } from "hardhat";
import { RewardToken } from "../typechain-types";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

describe("RewardToken (CRT)", function () {
  let token: RewardToken;
  let owner: HardhatEthersSigner;
  let platform: HardhatEthersSigner;
  let user1: HardhatEthersSigner;
  let user2: HardhatEthersSigner;

  beforeEach(async function () {
    [owner, platform, user1, user2] = await ethers.getSigners();

    const RewardTokenFactory = await ethers.getContractFactory("RewardToken");
    token = await RewardTokenFactory.deploy(owner.address);
    await token.waitForDeployment();

    await token.connect(owner).setPlatform(platform.address);
  });

  it("має коректні параметри стандарту ERC-20 (назва, символ, 18 decimals)", async function () {
    expect(await token.name()).to.equal("CrowdRewardToken");
    expect(await token.symbol()).to.equal("CRT");
    expect(await token.decimals()).to.equal(18);
    expect(await token.totalSupply()).to.equal(0);
  });

  it("дозволяє контракту платформи карбувати токени винагороди вкладнику", async function () {
    const amount = ethers.parseEther("100");
    await expect(token.connect(platform).mintReward(user1.address, amount))
      .to.emit(token, "RewardMinted")
      .withArgs(user1.address, amount);

    expect(await token.balanceOf(user1.address)).to.equal(amount);
    expect(await token.totalSupply()).to.equal(amount);
  });

  it("відхиляє карбування від неавторизованого користувача", async function () {
    const amount = ethers.parseEther("100");
    await expect(
      token.connect(user1).mintReward(user1.address, amount)
    ).to.be.revertedWithCustomError(token, "UnauthorizedMinter");
  });

  it("підтримує стандартний переказ токенів між користувачами (transfer)", async function () {
    const mintAmount = ethers.parseEther("50");
    const sendAmount = ethers.parseEther("20");

    await token.connect(platform).mintReward(user1.address, mintAmount);
    await token.connect(user1).transfer(user2.address, sendAmount);

    expect(await token.balanceOf(user1.address)).to.equal(ethers.parseEther("30"));
    expect(await token.balanceOf(user2.address)).to.equal(sendAmount);
  });

  it("відхиляє невалідні адреси та неавторизовану зміну платформи", async function () {
    await expect(
      token.connect(user1).setPlatform(user2.address)
    ).to.be.revertedWithCustomError(token, "OwnableUnauthorizedAccount")
      .withArgs(user1.address);

    await expect(
      token.connect(owner).setPlatform(ethers.ZeroAddress)
    ).to.be.revertedWithCustomError(token, "InvalidAddress");

    await expect(
      token.connect(platform).mintReward(ethers.ZeroAddress, ethers.parseEther("10"))
    ).to.be.revertedWithCustomError(token, "InvalidAddress");
  });
});
