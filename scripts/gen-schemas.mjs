// Generates the published JSON Schemas from the zod definitions in dist/core/schema.js.
import fs from "node:fs";
import { z } from "zod";
import * as s from "../dist/core/schema.js";

const out = new URL("../schemas/", import.meta.url);
fs.mkdirSync(out, { recursive: true });
const files = {
  "review.config.schema.json": [s.configSchema, "spyxot review.config.json"],
  "screens.manifest.schema.json": [s.manifestSchema, "spyxot screens.manifest.json"],
  "round.schema.json": [s.roundSchema, "spyxot .review/rounds/NNNN.json"],
  "feedback.schema.json": [s.feedbackSchema, "spyxot .review/feedback.json"],
};
for (const [name, [schema, title]] of Object.entries(files)) {
  const json = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" });
  fs.writeFileSync(new URL(name, out), JSON.stringify({ title, ...json }, null, 2) + "\n");
}
console.log(`wrote ${Object.keys(files).length} schemas to schemas/`);
