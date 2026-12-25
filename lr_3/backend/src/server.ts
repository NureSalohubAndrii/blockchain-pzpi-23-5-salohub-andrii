import path from "node:path";
import dotenv from "dotenv";
import { createApp } from "./app.js";
import { ROOT_DIR } from "./storage.js";

dotenv.config({ path: path.join(ROOT_DIR, ".env") });

const port = Number(process.env.PORT || 8000);
const host = process.env.HOST || "0.0.0.0";

const app = createApp();
app.listen(port, host, () => {
  console.log(`Adaptive Access Control TS API listening on http://${host}:${port} (docs: /docs)`);
});
