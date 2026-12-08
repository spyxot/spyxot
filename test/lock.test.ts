import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { cleanupTmp, cli, cliAsync, makeWorkspace, readJson, solid, writePng } from "./support/helpers.js";

afterAll(cleanupTmp);

describe("two real CLI processes writing feedback.json at once", () => {
  it("lose no event (20 rounds of two concurrent comments)", async () => {
    const { root, shots } = makeWorkspace();
    writePng(path.join(shots, "a.png"), solid(10, 10));
    cli(["snapshot"], root);
    expect(cli(["notes", "add", "--shot", "a", "--text", "n"], root).status).toBe(0);
    for (let i = 0; i < 20; i++) {
      const [x, y] = await Promise.all([
        cliAsync(["notes", "comment", "N1", `from-A-${i}`, "--by", "A"], root),
        cliAsync(["notes", "comment", "N1", `from-B-${i}`, "--by", "B"], root),
      ]);
      expect([x.status, y.status]).toEqual([0, 0]);
    }
    const events = readJson(path.join(root, ".review/feedback.json")).notes[0].events;
    const texts = events.filter((e: any) => e.type === "comment").map((e: any) => e.text);
    expect(texts).toHaveLength(40);
    for (let i = 0; i < 20; i++) expect(texts).toEqual(expect.arrayContaining([`from-A-${i}`, `from-B-${i}`]));
    expect(fs.existsSync(path.join(root, ".review/.lock"))).toBe(false);
    expect(fs.readdirSync(path.join(root, ".review")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("concurrent `notes add` never hands out the same id twice", async () => {
    const { root, shots } = makeWorkspace();
    writePng(path.join(shots, "a.png"), solid(10, 10));
    cli(["snapshot"], root);
    for (let i = 0; i < 10; i++)
      await Promise.all([
        cliAsync(["notes", "add", "--shot", "a", "--text", `A${i}`], root),
        cliAsync(["notes", "add", "--shot", "a", "--text", `B${i}`], root),
      ]);
    const ids = readJson(path.join(root, ".review/feedback.json")).notes.map((n: any) => n.id);
    expect(ids).toHaveLength(20);
    expect(new Set(ids).size).toBe(20);
    expect(ids).toEqual(Array.from({ length: 20 }, (_, i) => `N${i + 1}`));
  });
});
