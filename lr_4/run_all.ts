// Усі експерименти і графіки однією командою: npm run all
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { LR3_DIR, LR4_DIR, saveJson } from "./experiments/common.js";
import { runExperiment as exp1 } from "./experiments/exp1_blockchain_gas.js";
import { runExperiment as exp2 } from "./experiments/exp2_load_e2e.js";
import { runExperiment as exp4 } from "./experiments/exp4_centralized_vs_bc.js";
import { runExperiment as exp5 } from "./experiments/exp5_security_faults.js";
import { runExperiment as exp6 } from "./experiments/exp6_onchain_v1_v2.js";

function python(script: string): void {
  const venv = path.join(LR3_DIR, ".venv", "bin", "python");
  const bin = process.env.PYTHON ?? (fs.existsSync(venv) ? venv : "python3");
  execFileSync(bin, ["-W", "ignore", path.join("ml_experiments", script)], {
    cwd: LR4_DIR,
    stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, PYTHONPATH: LR3_DIR },
  });
}

const steps: Array<[string, () => unknown]> = [
  ["Експеримент 1. Затримка, газ і вартість", exp1],
  ["Експеримент 2. Навантаження і наскрізний час", exp2],
  ["Експеримент 3. Значущість і стійкість моделей", () => python("exp3_ml_robustness.py")],
  ["Експеримент 4. Централізований варіант", exp4],
  ["Експеримент 5. Атаки і відмови", exp5],
  ["Експеримент 6. Змагальні приклади", () => python("exp6_adversarial_ml.py")],
  ["Експеримент 6. Дві версії моделі в контракті", exp6],
  ["Графіки", () => python("plot_all.py")],
];

const timing: Record<string, number> = {};
for (const [name, run] of steps) {
  const start = performance.now();
  console.log(name);
  await run();
  timing[name] = Number(((performance.now() - start) / 1000).toFixed(1));
  console.log(`  готово за ${timing[name]} с`);
}
saveJson("run_time.json", { finished_at: new Date().toISOString(), seconds: timing });
