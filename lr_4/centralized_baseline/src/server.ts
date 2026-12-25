import path from "node:path";
import { fileURLToPath } from "node:url";
import { createCentralizedApp } from "./app.js";

const dir = path.dirname(fileURLToPath(import.meta.url));
const dbPath = path.resolve(dir, "..", "centralized.sqlite");
const port = Number(process.env.PORT || 8010);

const { app } = createCentralizedApp(dbPath);
app.listen(port, "127.0.0.1", () => {
  console.log(`Centralized TS+SQLite baseline listening on http://127.0.0.1:${port}`);
});
