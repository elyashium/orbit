// Makes `npm run dev` a single command: installs dependencies on first run.
import { existsSync } from "node:fs";
import { execSync } from "node:child_process";
if (!existsSync("node_modules/.bin/vite")) {
  console.log("Installing dependencies (first run)...");
  execSync("npm install --no-audit --no-fund", { stdio: "inherit" });
}
