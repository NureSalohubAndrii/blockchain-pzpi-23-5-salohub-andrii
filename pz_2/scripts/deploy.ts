import { ethers, network } from "hardhat";
import * as fs from "fs";
import * as path from "path";

async function main() {
  const [deployer] = await ethers.getSigners();
  console.log(`Deploying from: ${deployer.address}`);
  console.log(`Network: ${network.name} (${network.config.chainId})`);

  const RegistryFactory = await ethers.getContractFactory("CreatorRegistry");
  const registry = await RegistryFactory.deploy(deployer.address);
  await registry.waitForDeployment();
  const registryAddress = await registry.getAddress();
  console.log(`CreatorRegistry: ${registryAddress}`);

  const TokenFactory = await ethers.getContractFactory("RewardToken");
  const rewardToken = await TokenFactory.deploy(deployer.address);
  await rewardToken.waitForDeployment();
  const tokenAddress = await rewardToken.getAddress();
  console.log(`RewardToken: ${tokenAddress}`);

  let priceFeedAddress = ethers.ZeroAddress;
  if (network.config.chainId === 11155111) {
    priceFeedAddress = "0x694AA1769357215DE4FAC081bf1f309aDC325306";
  } else {
    const MockFactory = await ethers.getContractFactory("MockV3Aggregator");
    const mockFeed = await MockFactory.deploy(8, 3500 * 1e8);
    await mockFeed.waitForDeployment();
    priceFeedAddress = await mockFeed.getAddress();
  }

  const PlatformFactory = await ethers.getContractFactory("CrowdfundingPlatform");
  const platform = await PlatformFactory.deploy(registryAddress, tokenAddress, priceFeedAddress);
  await platform.waitForDeployment();
  const platformAddress = await platform.getAddress();
  console.log(`CrowdfundingPlatform: ${platformAddress}`);

  const setPlatformTx = await rewardToken.setPlatform(platformAddress);
  await setPlatformTx.wait();

  const frontendConfigDir = path.join(__dirname, "../frontend/src/contracts");
  if (!fs.existsSync(frontendConfigDir)) {
    fs.mkdirSync(frontendConfigDir, { recursive: true });
  }

  const deployedConfig = {
    network: network.name,
    chainId: network.config.chainId,
    contracts: {
      CreatorRegistry: registryAddress,
      RewardToken: tokenAddress,
      CrowdfundingPlatform: platformAddress,
      PriceFeed: priceFeedAddress,
    },
    updatedAt: new Date().toISOString(),
  };

  const configFilePath = path.join(frontendConfigDir, "deployedContracts.json");
  fs.writeFileSync(configFilePath, JSON.stringify(deployedConfig, null, 2));
  console.log(`Saved configuration to: ${configFilePath}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
