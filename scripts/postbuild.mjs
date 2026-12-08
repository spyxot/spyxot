import fs from "node:fs";
const bin = new URL("../dist/cli/main.js", import.meta.url);
fs.chmodSync(bin, 0o755);
