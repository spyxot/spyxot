import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { PNG } from "pngjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { takeSnapshot } from "../src/core/index.js";
import { BIN, cleanupTmp, makeWorkspace, paint, readJson, solid, writePng } from "./support/helpers.js";

afterAll(cleanupTmp);

const text = (r: any): any => JSON.parse(r.content.find((c: any) => c.type === "text").text);

describe("MCP server over stdio", () => {
  const { root, shots, ws } = makeWorkspace();
  let client: Client;

  beforeAll(async () => {
    writePng(path.join(shots, "app/home.png"), solid(200, 400));
    writePng(path.join(shots, "app/other.png"), solid(100, 100, [5, 5, 5, 255]));
    takeSnapshot(ws);
    client = new Client({ name: "test", version: "0" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [BIN, "mcp", "--root", root] }));
  });
  afterAll(async () => {
    await client.close();
  });

  it("exposes exactly the 12 tools and no reviewer actions", async () => {
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(
      ["add_comment", "capture_status", "claim_note", "create_note", "get_coverage", "get_note", "get_status", "list_changes", "list_notes", "mark_fixed", "open_review", "snapshot"],
    );
    expect(names.join(" ")).not.toMatch(/approve|reopen|dismiss|ack/);
  });

  it("create -> claim -> fix -> snapshot, with feedback.json on disk", async () => {
    const created = text(await client.callTool({
      name: "create_note",
      arguments: { shot: "app/home", text: "dead band", kind: "spacing", region: { type: "box", x: 0.1, y: 0.5, w: 0.5, h: 0.2 } },
    }));
    expect(created.id).toBe("N1");
    expect(created.events[0]).toMatchObject({ type: "created", by: "agent:mcp" });

    const claimed = text(await client.callTool({ name: "claim_note", arguments: { id: "N1", by: "agent:claude-code" } }));
    expect(claimed.status).toBe("in_progress");

    const fixed = text(await client.callTool({ name: "mark_fixed", arguments: { id: "N1", summary: "moved it", files: ["A.swift"] } }));
    expect(fixed.note.status).toBe("fixed");
    expect(fixed.reminder).toMatch(/snapshot/);

    text(await client.callTool({ name: "add_comment", arguments: { id: "N1", text: "also header" } }));

    // overwrite inside the note's box, then snapshot
    writePng(path.join(shots, "app/home.png"), paint(solid(200, 400), 30, 220, 40, 40, [255, 255, 0, 255]));
    const snap = text(await client.callTool({ name: "snapshot", arguments: { label: "after fix" } }));
    expect(snap).toMatchObject({ written: true, round: 2 });
    expect(snap.summary.changed).toEqual(["app/home"]);

    const status = text(await client.callTool({ name: "get_status", arguments: {} }));
    expect(status).toMatchObject({ round: 2, done: false });
    expect(status.counts.fixes).toBe(1);

    const note = text(await client.callTool({ name: "get_note", arguments: { id: "N1" } }));
    expect(note.check.state).toBe("ready");
    expect(note.events.map((e: any) => e.type)).toEqual(["created", "claimed", "fixed", "comment"]);
    expect(text(await client.callTool({ name: "list_notes", arguments: { status: "fixed" } })).map((n: any) => n.id)).toEqual(["N1"]);
    expect(text(await client.callTool({ name: "list_changes", arguments: {} })).unexpected.map((u: any) => u.key)).toEqual([]);
    expect(text(await client.callTool({ name: "get_coverage", arguments: {} })).round).toBe(2);

    const disk = readJson(path.join(root, ".review/feedback.json"));
    expect(disk.notes[0].status).toBe("fixed");
    expect(disk.notes[0].events[1].by).toBe("agent:claude-code");
    expect(disk.notes[0].events[2]).toMatchObject({ type: "fixed", by: "agent:mcp", files: ["A.swift"] });
  });

  it("get_note returns valid PNG image content (region is a crop, full is the whole shot)", async () => {
    const img = (r: any) => {
      const c = r.content.find((x: any) => x.type === "image");
      expect(c.mimeType).toBe("image/png");
      return PNG.sync.read(Buffer.from(c.data, "base64"));
    };
    const region = img(await client.callTool({ name: "get_note", arguments: { id: "N1", image: "region" } }));
    expect(region.width).toBeLessThan(200);
    expect(region.height).toBeLessThan(400);
    // box 0.1..0.6 x with 5% padding on a 200px image = 10..130 -> 120 wide
    expect(region.width).toBe(120);
    const full = img(await client.callTool({ name: "get_note", arguments: { id: "N1", image: "full" } }));
    expect([full.width, full.height]).toEqual([200, 400]);
    const none = await client.callTool({ name: "get_note", arguments: { id: "N1" } });
    expect((none.content as any[]).some((c) => c.type === "image")).toBe(false);
  });

  it("reports domain errors as tool errors", async () => {
    const r: any = await client.callTool({ name: "claim_note", arguments: { id: "N1" } });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/cannot claim/);
    const r2: any = await client.callTool({ name: "get_note", arguments: { id: "N99" } });
    expect(r2.isError).toBe(true);
    expect(fs.readFileSync(path.join(root, ".review/feedback.json"), "utf8")).toContain('"N1"');
  });
});

describe("MCP capture and review tools", () => {
  it("capture_status explains the last run, open_review hands out one link, and a new project is not an error at startup", async () => {
    const { root } = makeWorkspace();
    const fixtures = path.join(path.dirname(BIN), "../../test/fixtures/revpulse/a");
    fs.writeFileSync(
      path.join(root, "review.config.json"),
      JSON.stringify({ version: 1, capture: { retries: 0, steps: [{ name: "app", command: `mkdir -p {out}/app && cp "${fixtures}/app/"*.png {out}/app/` }, { name: "share", command: "echo 'error: boom'; exit 4", produces: ["share/**"] }] } }),
    );
    const client = new Client({ name: "test", version: "0" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [BIN, "mcp", "--root", root] }));
    try {
      expect(text(await client.callTool({ name: "capture_status", arguments: {} }))).toMatchObject({ configured: true, last: null });
      const { runCapture, openWorkspace } = await import("../src/core/index.js");
      await runCapture(openWorkspace(root));
      const st = text(await client.callTool({ name: "capture_status", arguments: {} }));
      expect(st.last.ok).toBe(false);
      expect(st.brief).toContain('Step "share": exited with 4');
      expect(st.next).toMatch(/fix the cause/);
      const a = text(await client.callTool({ name: "open_review", arguments: {} }));
      expect(a.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
      const b = text(await client.callTool({ name: "open_review", arguments: {} }));
      expect(b).toEqual({ url: a.url, started: false });
      const info = readJson(path.join(root, ".review/server.json"));
      process.kill(info.pid, "SIGTERM");
    } finally {
      await client.close();
    }

    // Before the project has a config, the server starts and tools say what is missing.
    const bare = fs.mkdtempSync(path.join(path.dirname(root), "bare-"));
    const c2 = new Client({ name: "test", version: "0" });
    await c2.connect(new StdioClientTransport({ command: process.execPath, args: [BIN, "mcp", "--root", bare] }));
    try {
      const r: any = await c2.callTool({ name: "get_status", arguments: {} });
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toMatch(/no review\.config\.json/);
    } finally {
      await c2.close();
      fs.rmSync(bare, { recursive: true, force: true });
    }
  });
});
