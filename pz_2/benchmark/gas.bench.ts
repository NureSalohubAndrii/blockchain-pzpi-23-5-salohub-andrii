import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import * as fs from "fs";
import * as path from "path";

const VERSIONS = [
  "CrowdfundingPlatformUnoptimized",
  "CrowdfundingPlatformPackedOnly",
  "CrowdfundingPlatform",
];
const GOAL = ethers.parseEther("5");
const DURATION = 7 * 24 * 3600;

async function measure(contractName: string) {
  const [admin, creator, backer1, backer2] = await ethers.getSigners();
  const gas: Record<string, number> = {};
  const run = async (label: string, tx: Promise<any>) => {
    gas[label] = Number((await (await tx).wait()).gasUsed);
  };

  const registry: any = await (await ethers.getContractFactory("CreatorRegistry")).deploy(admin.address);
  const token: any = await (await ethers.getContractFactory("RewardToken")).deploy(admin.address);
  const factory = await ethers.getContractFactory(contractName);
  const platform: any = await factory.deploy(
    await registry.getAddress(),
    await token.getAddress(),
    ethers.ZeroAddress
  );
  gas["deploy"] = Number((await platform.deploymentTransaction()!.wait())!.gasUsed);

  await token.setPlatform(await platform.getAddress());
  await registry.connect(creator).registerCreator("ipfs://creator");
  await registry.verifyCreator(creator.address);

  // Кампанія 0 збере потрібну суму, кампанія 1 - ні
  await run("createCampaign (перша)", platform.connect(creator).createCampaign("Збір на дрони", GOAL, DURATION));
  await run("createCampaign (наступна)", platform.connect(creator).createCampaign("Збір на дрони", GOAL, DURATION));

  await run("contribute (перший внесок)", platform.connect(backer1).contribute(0, { value: GOAL }));
  await platform.connect(backer1).contribute(1, { value: ethers.parseEther("1") });
  await platform.connect(backer2).contribute(1, { value: ethers.parseEther("1") });
  await run("contribute (повторний внесок)", platform.connect(backer1).contribute(1, { value: ethers.parseEther("1") }));

  await time.increase(DURATION + 1);

  await run("claimFunds", platform.connect(creator).claimFunds(0));
  await run("claimRefund (перше повернення)", platform.connect(backer1).claimRefund(1));
  await run("claimRefund (наступне)", platform.connect(backer2).claimRefund(1));
  return gas;
}

describe("Порівняння витрат газу", function () {
  it("вимірює три версії контракту на однаковому сценарії", async function () {
    const results: Record<string, Record<string, number>> = {};
    for (const version of VERSIONS) results[version] = await measure(version);

    const [before, packed, after] = VERSIONS.map((v) => results[v]);
    console.table(
      Object.fromEntries(
        Object.keys(before).map((k) => [
          k,
          {
            "до": before[k],
            "лише упаковка": packed[k],
            "після": after[k],
            "економія": before[k] - after[k],
            "%": (((before[k] - after[k]) / before[k]) * 100).toFixed(1),
          },
        ])
      )
    );
    fs.writeFileSync(path.join(__dirname, "gas_results.json"), JSON.stringify(results, null, 2));
  });
});
