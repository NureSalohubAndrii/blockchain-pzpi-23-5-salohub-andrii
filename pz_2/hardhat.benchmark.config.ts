import base from "./hardhat.config";

// Окрема конфігурація, щоб контракти для порівняння газу
// не потрапляли в основну збірку, покриття та Slither.
export default {
  ...base,
  gasReporter: { enabled: false },
  typechain: { ...base.typechain, outDir: "benchmark/typechain-types" },
  paths: {
    sources: "./benchmark/contracts",
    tests: "./benchmark",
    cache: "./benchmark/cache",
    artifacts: "./benchmark/artifacts",
  },
};
