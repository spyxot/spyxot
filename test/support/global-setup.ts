import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// CLI tests spawn the built binary; build it when it is missing.
export default function setup(): void {
  const bin = path.resolve("dist/cli/main.js");
  if (!fs.existsSync(bin)) execSync("npm run build", { stdio: "inherit" });
}
