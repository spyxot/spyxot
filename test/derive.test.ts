import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { deriveTags, parseConfig } from "../src/core/index.js";
import { REPO } from "./support/helpers.js";

// The real section 5.1 Revpulse config.
const config = parseConfig(fs.readFileSync(path.join(REPO, "test/support/revpulse.config.json"), "utf8"));

const table: [string, Record<string, string | number>][] = [
  ["app/drives", { screen: "drives", state: "default", flow: "app" }],
  ["app/drives-empty", { screen: "drives", state: "empty", flow: "app" }],
  ["app/drive-detail-scrolled", { screen: "drive-detail", state: "scrolled", flow: "app" }],
  ["app/coach-connection-failed", { screen: "coach", state: "connection-failed", flow: "app" }],
  ["app/coach-ax3", { screen: "coach", state: "default", flow: "app", textSize: "ax3" }],
  ["app/coach-landscape", { screen: "coach", state: "default", flow: "app", orientation: "landscape" }],
  ["onboarding/09-prices-empty", { screen: "prices", state: "empty", flow: "onboarding", step: 9 }],
  ["onboarding/onboarding-ax3-welcome", { screen: "welcome", state: "default", flow: "onboarding", textSize: "ax3" }],
  ["share/card-9x16-dark", { screen: "card", state: "default", flow: "share", aspect: "9x16", theme: "dark" }],
  ["share/video-11", { screen: "video-11", state: "default", flow: "share" }],
];

describe("tag derivation (design 5.2 table, 5.1 config)", () => {
  it.each(table)("%s", (key, expected) => {
    expect(deriveTags(config, { key })).toMatchObject(expected);
  });

  it("step is a number", () => {
    expect(deriveTags(config, { key: "onboarding/09-prices-empty" }).step).toBe(9);
  });

  it("fills defaults", () => {
    expect(deriveTags(config, { key: "app/drives" })).toMatchObject({ theme: "dark", textSize: "default" });
  });

  it("longest declared screen prefix wins (drive-detail over drives/drive)", () => {
    expect(deriveTags(config, { key: "app/drive-detail" })).toMatchObject({ screen: "drive-detail", state: "default" });
  });

  it("manifest tags win over rules and are never overwritten", () => {
    const t = deriveTags(config, { key: "app/drives-empty", manifestTags: { screen: "x", state: "weird", theme: "light" } });
    expect(t).toMatchObject({ screen: "x", state: "weird", theme: "light", flow: "app" });
  });

  it("with no config at all every file is its own screen in state default", () => {
    const bare = parseConfig(JSON.stringify({ version: 1, sources: [{ dir: "." }] }));
    expect(deriveTags(bare, { key: "home/login-error" })).toMatchObject({ flow: "home", screen: "login-error", state: "default" });
    expect(deriveTags(bare, { key: "solo" })).toMatchObject({ screen: "solo", state: "default" });
  });

  it("the <screen>--<state> convention rule", () => {
    const c = parseConfig(JSON.stringify({ version: 1, sources: [{ dir: "." }], derive: { rules: [{ match: "^(?<flow>[^/]+)/(?<screen>.+?)--(?<state>.+)$" }] } }));
    expect(deriveTags(c, { key: "app/drives--empty" })).toMatchObject({ flow: "app", screen: "drives", state: "empty" });
  });

  it("several device sizes: a size folder in front becomes a device tag, the rest maps as usual", () => {
    // What the skill tells the agent to write when the user picks more than one size.
    const c = parseConfig(
      JSON.stringify({
        version: 1,
        capture: { command: "true" },
        screens: { coach: { states: ["default", "connecting"] }, prices: { states: ["empty"] } },
        derive: {
          vocab: { textSize: ["ax3"] },
          rules: [
            { match: "^(?<device>[^/]+)/onboarding/(?<step>\\d+)-(?<rest>.+)$", tags: { flow: "onboarding" } },
            { match: "^(?<device>[^/]+)/(?<flow>[^/]+)/(?<rest>.+)$" },
          ],
        },
      }),
    );
    expect(deriveTags(c, { key: "iphone-17/app/coach-connecting" })).toMatchObject({ device: "iphone-17", flow: "app", screen: "coach", state: "connecting" });
    expect(deriveTags(c, { key: "iphone-se/app/coach-ax3" })).toMatchObject({ device: "iphone-se", flow: "app", screen: "coach", state: "default", textSize: "ax3" });
    expect(deriveTags(c, { key: "ipad-air/onboarding/09-prices-empty" })).toMatchObject({ device: "ipad-air", flow: "onboarding", step: 9, screen: "prices", state: "empty" });
  });
});
