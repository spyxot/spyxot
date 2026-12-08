import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { PNG } from "pngjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src/server/index.js";
import { FIXTURES, REPO, cleanupTmp, cli, cliAsync, makeWorkspace, readJson } from "./support/helpers.js";

afterAll(cleanupTmp);

const cfg = JSON.parse(fs.readFileSync(path.join(REPO, "test/support/revpulse.config.json"), "utf8"));

describe("HTTP server (real server, real fixtures)", () => {
  const { root, shots, ws } = makeWorkspace({ derive: cfg.derive, screens: cfg.screens, require: cfg.require, ignore: cfg.ignore });
  let srv: RunningServer;
  let base: string;
  const j = async (p: string, init?: RequestInit) => {
    const r = await fetch(base + p, init);
    return { status: r.status, body: (await r.json()) as any };
  };
  const post = (p: string, body: unknown, method = "POST") =>
    j(p, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  beforeAll(async () => {
    fs.cpSync(path.join(FIXTURES, "a"), shots, { recursive: true });
    expect(cli(["--root", root, "snapshot"], root).status).toBe(0);
    // round 2 = set b over a: genuine changed pairs
    fs.cpSync(path.join(FIXTURES, "b"), shots, { recursive: true });
    expect(cli(["--root", root, "snapshot"], root).status).toBe(0);
    srv = await startServer(ws, { port: 0, uiDir: path.join(root, "no-ui") });
    base = `http://127.0.0.1:${srv.port}`;
  });
  afterAll(async () => srv.close());

  it("GET /api/state returns everything in one call", async () => {
    const { status, body } = await j("/api/state");
    expect(status).toBe(200);
    expect(Object.keys(body).sort()).toEqual(["acks", "capture", "coverage", "latest", "notes", "queue", "require", "root", "rounds", "screens", "tags"]);
    expect(body.rounds.map((r: any) => r.round)).toEqual([1, 2]);
    expect(body.latest.round).toBe(2);
    expect(body.latest.shots).toHaveLength(8);
    const coach = body.latest.shots.find((s: any) => s.key === "app/coach-portrait");
    expect(coach.tags).toMatchObject({ screen: "coach", flow: "app", theme: "dark" });
    expect(coach.blobUrl).toMatch(/^\/api\/blob\/[0-9a-f]{64}$/);
    expect(body.tags.names).toContain("round");
    expect(body.tags.values.round).toEqual([1, 2]);
    expect(body.tags.values.screen).toContain("coach");
    expect(Object.keys(body.queue)).toEqual(expect.arrayContaining(["fixes", "unexpected", "missing", "counts", "done"]));
    expect(body.queue.unexpected.length).toBeGreaterThan(0);
    expect(body.coverage.missing.length).toBeGreaterThan(0);
    expect(body.screens.coach.title).toBe("Coach");
  });

  it("serves rounds, blobs and thumbs, and rejects bad hashes", async () => {
    const r2 = await j("/api/rounds/2");
    expect(r2.body.round).toBe(2);
    expect(r2.body.shots[0].thumbUrl).toBeDefined();
    expect((await j("/api/rounds/9")).status).toBe(404);
    const shot = r2.body.shots[0];
    const blob = await fetch(base + shot.blobUrl);
    expect(blob.headers.get("content-type")).toBe("image/png");
    expect(PNG.sync.read(Buffer.from(await blob.arrayBuffer())).width).toBe(shot.width);
    const thumb = PNG.sync.read(Buffer.from(await (await fetch(base + shot.thumbUrl)).arrayBuffer()));
    expect(thumb.width).toBeLessThanOrEqual(480);
    expect((await fetch(`${base}/api/blob/${"0".repeat(64)}`)).status).toBe(404);
    expect((await fetch(`${base}/api/blob/..%2F..%2Fx`)).status).toBe(400);
  });

  it("diff endpoint returns a cached PNG overlay", async () => {
    const [a, b] = [1, 2].map((n) => readJson(path.join(root, `.review/rounds/000${n}.json`)).shots["app/coach-portrait"]);
    const changed = a.blob !== b.blob;
    expect(changed).toBe(true);
    const q = `/api/diff?a=${a.blob.slice(7)}&b=${b.blob.slice(7)}&key=app/coach-portrait`;
    const r = await fetch(base + q);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/png");
    const png = PNG.sync.read(Buffer.from(await r.arrayBuffer()));
    expect([png.width, png.height]).toEqual([b.width, b.height]);
    let red = 0;
    for (let i = 0; i < png.data.length; i += 4) if (png.data[i] === 255 && png.data[i + 1] === 0 && png.data[i + 2] === 0) red++;
    expect(red).toBeGreaterThan(0);
    expect(fs.readdirSync(path.join(root, ".review/cache/diff"))).toHaveLength(1);
    expect((await fetch(base + q)).status).toBe(200);
    expect((await j("/api/diff?a=zz")).status).toBe(400);
  });

  it("notes: create, list, patch, events (approve/reopen/dismiss), attachments, acks, snapshot", async () => {
    const created = await post("/api/notes", { shot: "app/coach-portrait", text: "gap", kind: "spacing", region: { type: "pin", x: 0.5, y: 0.5 } });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ id: "N1", status: "open" });
    expect(created.body.events[0].by).toBe("human");
    expect((await post("/api/notes", { shot: "nope/x", text: "t" })).status).toBe(400);

    expect((await j("/api/notes?status=open")).body.map((n: any) => n.id)).toEqual(["N1"]);
    expect((await j("/api/notes?screen=coach")).body).toHaveLength(1);
    expect((await j("/api/notes?status=fixed")).body).toEqual([]);

    const patched = await post("/api/notes/N1", { text: "bigger gap", kind: "bug", region: null }, "PATCH");
    expect(patched.body).toMatchObject({ text: "bigger gap", kind: "bug", region: null });
    expect((await post("/api/notes/N1", { id: "N9" }, "PATCH")).status).toBe(400);

    expect((await post("/api/notes/N1/events", { type: "approve" })).status).toBe(409);
    expect((await post("/api/notes/N1/events", { type: "fix", summary: "done" })).body.status).toBe("fixed");
    expect((await post("/api/notes/N1/events", { type: "reopen" })).status).toBe(400); // reason required
    expect((await post("/api/notes/N1/events", { type: "reopen", reason: "still wrong" })).body.status).toBe("open");
    await post("/api/notes/N1/events", { type: "comment", text: "hm" });
    await post("/api/notes/N1/events", { type: "claim" });
    await post("/api/notes/N1/events", { type: "fix", summary: "again" });
    expect((await post("/api/notes/N1/events", { type: "approve" })).body.status).toBe("approved");
    expect((await post("/api/notes/N1/events", { type: "reopen", reason: "x" })).body.status).toBe("open");
    expect((await post("/api/notes/N1/events", { type: "dismiss", reason: "nah" })).body.status).toBe("dismissed");
    expect((await post("/api/notes/N77/events", { type: "claim" })).status).toBe(404);

    // attachment: raw PNG body and multipart
    const png = fs.readFileSync(path.join(FIXTURES, "a/share/photo-1x1.png"));
    const up = await fetch(`${base}/api/notes/N1/attachments`, { method: "POST", headers: { "content-type": "image/png" }, body: png });
    expect(up.status).toBe(201);
    const upBody: any = await up.json();
    expect(upBody.path).toBe(".review/attachments/N1-1.png");
    const fd = new FormData();
    fd.set("file", new Blob([png], { type: "image/png" }), "x.png");
    expect((await fetch(`${base}/api/notes/N1/attachments`, { method: "POST", body: fd })).status).toBe(201);
    expect(fs.existsSync(path.join(root, ".review/attachments/N1-2.png"))).toBe(true);
    expect((await fetch(base + upBody.url)).headers.get("content-type")).toBe("image/png");
    expect((await fetch(`${base}/api/notes/N1/attachments`, { method: "POST", body: "not a png" })).status).toBe(400);

    // ack
    const ack = await post("/api/acks", { shot: "app/coach-portrait" });
    expect(ack.status).toBe(201);
    expect(ack.body).toMatchObject({ shot: "app/coach-portrait", round: 2, by: "human" });
    expect((await j("/api/state")).body.queue.unexpected.map((u: any) => u.key)).not.toContain("app/coach-portrait");

    // snapshot with nothing changed -> not written
    const snap = await post("/api/snapshot", {});
    expect(snap.body).toMatchObject({ written: false, round: 2 });
    expect((await post("/api/snapshot", { force: true, label: "forced" })).body).toMatchObject({ written: true, round: 3 });

    const disk = readJson(path.join(root, ".review/feedback.json"));
    expect(disk.notes[0].status).toBe("dismissed");
    expect(disk.notes[0].refs).toHaveLength(2);
    expect(disk.acks).toHaveLength(1);
  });

  it("POST /api/notes accepts URL references and rejects non-http ones", async () => {
    const ok = await post("/api/notes", { shot: "share/video-1", text: "match the Figma frame", refs: [{ type: "url", url: "https://www.figma.com/design/abc" }] });
    expect(ok.status).toBe(201);
    expect(ok.body.refs).toEqual([{ type: "url", url: "https://www.figma.com/design/abc" }]);
    const disk = readJson(path.join(root, ".review/feedback.json"));
    expect(disk.notes.find((n: any) => n.id === ok.body.id).refs).toEqual([{ type: "url", url: "https://www.figma.com/design/abc" }]);
    expect((await post("/api/notes", { shot: "share/video-1", text: "x", refs: [{ type: "url", url: "javascript:alert(1)" }] })).status).toBe(400);
    expect((await post("/api/notes", { shot: "share/video-1", text: "x", refs: [{ type: "image", path: "/etc/passwd" }] })).status).toBe(400);
  });

  it("rejects wrong Host and Origin with 403, allows localhost", async () => {
    const raw = (headers: Record<string, string>) =>
      new Promise<number>((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port: srv.port, path: "/api/state", headers }, (res) => {
          res.resume();
          resolve(res.statusCode!);
        });
        req.on("error", reject);
        req.end();
      });
    expect(await raw({ host: "evil.example.com" })).toBe(403);
    expect(await raw({ host: `127.0.0.1:${srv.port + 1}` })).toBe(403);
    expect(await raw({ host: `127.0.0.1:${srv.port}`, origin: "http://evil.example.com" })).toBe(403);
    expect(await raw({ host: `127.0.0.1:${srv.port}`, origin: "null" })).toBe(403);
    expect(await raw({ host: `localhost:${srv.port}` })).toBe(200);
    expect(await raw({ host: `127.0.0.1:${srv.port}`, origin: `http://localhost:${srv.port}` })).toBe(200);
  });

  it("serves a placeholder page when dist/ui is absent, and static files when present", async () => {
    const r = await fetch(base + "/");
    expect(r.headers.get("content-type")).toContain("text/html");
    expect(await r.text()).toMatch(/UI is not built/);
    const ui = path.join(root, "ui-dist");
    fs.mkdirSync(path.join(ui, "assets"), { recursive: true });
    fs.writeFileSync(path.join(ui, "index.html"), "<h1>real ui</h1>");
    fs.writeFileSync(path.join(ui, "assets/app.js"), "x=1");
    const s2 = await startServer(ws, { port: 0, uiDir: ui });
    try {
      const b2 = `http://127.0.0.1:${s2.port}`;
      expect(await (await fetch(b2 + "/some/route")).text()).toBe("<h1>real ui</h1>");
      const js = await fetch(b2 + "/assets/app.js");
      expect(js.headers.get("content-type")).toContain("javascript");
      expect(await (await fetch(b2 + "/%2e%2e/%2e%2e/package.json")).text()).toBe("<h1>real ui</h1>");
    } finally {
      await s2.close();
    }
  });

  it("SSE pushes an event after a CLI child process changes a note", async () => {
    const events: string[] = [];
    const ac = new AbortController();
    const res = await fetch(base + "/api/events", { signal: ac.signal });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = "";
    const waitFor = async (pred: () => boolean) => {
      const deadline = Date.now() + 10_000;
      while (!pred() && Date.now() < deadline) {
        const { value, done } = await Promise.race([
          reader.read(),
          new Promise<{ value: undefined; done: true }>((r) => setTimeout(() => r({ value: undefined, done: true }), 10_000)),
        ]);
        if (done) break;
        buf += dec.decode(value);
        events.splice(0, events.length, ...[...buf.matchAll(/event: (\w+)\ndata: (.*)/g)].map((m) => `${m[1]} ${m[2]}`));
      }
    };
    await waitFor(() => events.some((e) => e.startsWith("hello")));
    expect(events[0]).toMatch(/^hello/);

    const created = await post("/api/notes", { shot: "app/coach-portrait", text: "sse" });
    const id = created.body.id;
    await waitFor(() => events.some((e) => e.includes('"feedback"')));
    const before = events.filter((e) => e.startsWith("change")).length;
    const r = await cliAsync(["--root", root, "notes", "fix", id, "--summary", "from cli"], root);
    expect(r.status).toBe(0);
    await waitFor(() => events.filter((e) => e.startsWith("change")).length > before);
    expect(events.filter((e) => e.startsWith("change")).length).toBeGreaterThan(before);

    // a new round file also notifies
    const n = events.filter((e) => e.includes('"rounds"')).length;
    expect(cli(["--root", root, "snapshot", "--force"], root).status).toBe(0);
    await waitFor(() => events.filter((e) => e.includes('"rounds"')).length > n);
    expect(events.filter((e) => e.includes('"rounds"')).length).toBeGreaterThan(n);
    ac.abort();
  });
});

describe("spyxot serve (CLI)", () => {
  it("starts on a port, answers /api/state and refuses a taken port", async () => {
    const { root, shots } = makeWorkspace();
    fs.cpSync(path.join(FIXTURES, "a"), shots, { recursive: true });
    expect(cli(["snapshot"], root).status).toBe(0);
    const blocker = await startServer((await import("../src/core/index.js")).openWorkspace(root), { port: 0 });
    let p: ChildProcess | undefined;
    try {
      const taken = await cliAsync(["serve", "--no-open", "--port", String(blocker.port)], root);
      expect(taken.status).toBe(1);
      expect(taken.stderr).toMatch(/in use/);
    } finally {
      await blocker.close();
    }
    try {
      p = spawn(process.execPath, [path.join(REPO, "dist/cli/main.js"), "serve", "--no-open", "--port", "0"], { cwd: root });
      const url = await new Promise<string>((resolve, reject) => {
        let out = "";
        p!.stdout!.on("data", (d) => { out += d; const m = /at (http:\/\/\S+)/.exec(out); if (m) resolve(m[1]!); });
        p!.on("exit", () => reject(new Error("serve exited: " + out)));
      });
      const state: any = await (await fetch(url + "api/state")).json();
      expect(state.latest.shots).toHaveLength(8);
    } finally {
      p?.kill();
    }
  });
});
