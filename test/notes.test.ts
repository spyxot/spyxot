import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  type Workspace, ackShot, addNote, approveNote, claimNote, commentNote, dismissNote, feedbackPath, fixNote,
  getNote, listNotes, readFeedback, reopenNote, takeSnapshot, nextNoteId, replayStatus, feedbackSchema, mutateFeedback,
} from "../src/core/index.js";
import { cleanupTmp, makeWorkspace, readJson, solid, writePng } from "./support/helpers.js";

afterAll(cleanupTmp);

let ws: Workspace;
let shots: string;
let root: string;
beforeEach(() => {
  ({ ws, shots, root } = makeWorkspace());
  writePng(path.join(shots, "app/home.png"), solid(100, 100));
  writePng(path.join(shots, "app/other.png"), solid(100, 100, [4, 4, 4, 255]));
  takeSnapshot(ws);
});

const open = () => addNote(ws, { shot: "app/home", text: "dead band", kind: "spacing", region: { type: "box", x: 0.1, y: 0.1, w: 0.2, h: 0.2 } });

describe("notes", () => {
  it("add allocates N1, N2 ... with baseline, created event and round", () => {
    const a = open();
    const b = addNote(ws, { shot: "app/other", text: "copy", by: "human" });
    expect([a.id, b.id]).toEqual(["N1", "N2"]);
    expect(a).toMatchObject({ status: "open", kind: "spacing", baseline: { round: 1 }, events: [{ type: "created", round: 1, by: "agent" }] });
    expect(b.kind).toBe("other");
    expect(b.region).toBeNull();
    expect(readJson(feedbackPath(ws)).version).toBe(1);
  });

  it("ids continue after the highest existing id even with gaps", () => {
    open();
    open();
    open();
    mutateFeedback(ws, (fb) => void fb.notes.splice(0, 2)); // only N3 remains
    expect(addNote(ws, { shot: "app/home", text: "x" }).id).toBe("N4");
    expect(nextNoteId({ version: 1, notes: [], acks: [] })).toBe("N1");
  });

  it("rejects unknown shots, empty text, bad regions", () => {
    expect(() => addNote(ws, { shot: "nope", text: "x" })).toThrow(/unknown shot/);
    expect(() => addNote(ws, { shot: "app/home", text: "  " })).toThrow(/empty/);
    expect(() => addNote(ws, { shot: "app/home", text: "x", region: { type: "pin", x: 2, y: 0 } })).toThrow();
  });

  it("every legal transition", () => {
    let n = open();
    n = claimNote(ws, n.id, "agent:claude-code");
    expect(n.status).toBe("in_progress");
    n = fixNote(ws, n.id, { summary: "removed spacer", files: ["A.swift"], affects: ["app/other"], by: "agent:claude-code" });
    expect(n).toMatchObject({ status: "fixed", affects: ["app/other"] });
    expect(n.events.at(-1)).toMatchObject({ type: "fixed", summary: "removed spacer", files: ["A.swift"] });
    expect(approveNote(ws, n.id).status).toBe("approved");
    expect(reopenNote(ws, n.id, "still wrong").status).toBe("open");
    expect(fixNote(ws, n.id, { summary: "direct fix" }).status).toBe("fixed"); // open -> fixed directly
    expect(reopenNote(ws, n.id).status).toBe("open");
    expect(dismissNote(ws, n.id, "wontfix").status).toBe("dismissed");
    const last = reopenNote(ws, n.id);
    expect(last.status).toBe("open");
    expect(last.events.map((e) => e.type)).toEqual(["created", "claimed", "fixed", "approved", "reopened", "fixed", "reopened", "dismissed", "reopened"]);
    expect(dismissNote(ws, claimNote(ws, n.id).id).status).toBe("dismissed"); // in_progress -> dismissed
  });

  it("comments never change status and work in any state", () => {
    const n = open();
    expect(commentNote(ws, n.id, "hello").status).toBe("open");
    dismissNote(ws, n.id);
    expect(commentNote(ws, n.id, "still here").events.at(-1)).toMatchObject({ type: "comment", text: "still here" });
  });

  it.each([
    ["claim an in_progress note", (id: string) => { claimNote(ws, id); claimNote(ws, id); }],
    ["approve an open note", (id: string) => approveNote(ws, id)],
    ["fix a fixed note", (id: string) => { fixNote(ws, id, { summary: "a" }); fixNote(ws, id, { summary: "b" }); }],
    ["reopen an open note", (id: string) => reopenNote(ws, id)],
    ["dismiss an approved note", (id: string) => { fixNote(ws, id, { summary: "a" }); approveNote(ws, id); dismissNote(ws, id); }],
    ["claim a dismissed note", (id: string) => { dismissNote(ws, id); claimNote(ws, id); }],
    ["fix without a summary", (id: string) => fixNote(ws, id, { summary: " " })],
  ])("illegal: %s", (_name, act) => {
    const n = open();
    expect(() => act(n.id)).toThrow();
  });

  it("an illegal transition leaves the file untouched", () => {
    const n = open();
    const before = fs.readFileSync(feedbackPath(ws), "utf8");
    expect(() => approveNote(ws, n.id)).toThrow(/cannot approve/);
    expect(fs.readFileSync(feedbackPath(ws), "utf8")).toBe(before);
  });

  it("unknown note id", () => {
    expect(() => getNote(ws, "N99")).toThrow(/no note/);
  });

  it("acks are stored once per shot and round", () => {
    ackShot(ws, "app/home");
    ackShot(ws, "app/home");
    expect(readFeedback(ws).acks).toHaveLength(1);
    expect(readFeedback(ws).acks[0]).toMatchObject({ shot: "app/home", round: 1, by: "human" });
  });

  it("list filters by status, shot and screen", () => {
    const a = open();
    addNote(ws, { shot: "app/other", text: "y" });
    claimNote(ws, a.id);
    expect(listNotes(ws, { status: "in_progress" }).map((n) => n.id)).toEqual(["N1"]);
    expect(listNotes(ws, { shot: "app/other" }).map((n) => n.id)).toEqual(["N2"]);
    expect(listNotes(ws, { screen: "home", screenOf: (s) => s.split("/")[1] }).map((n) => n.id)).toEqual(["N1"]);
  });

  describe("validation of hand-edited files", () => {
    it("status that disagrees with the events is rejected on read", () => {
      const n = open();
      const fb = readJson(feedbackPath(ws));
      fb.notes[0].status = "approved";
      fs.writeFileSync(feedbackPath(ws), JSON.stringify(fb));
      expect(() => readFeedback(ws)).toThrow(/does not match the status implied/);
      void n;
    });

    it("an invalid hand-edited file is reported and never overwritten", () => {
      open();
      const fb = readJson(feedbackPath(ws));
      fb.notes[0].events.push({ type: "approved", at: "x", by: "h", round: 1 }); // open -> approved is illegal
      fs.writeFileSync(feedbackPath(ws), JSON.stringify(fb));
      const bytes = fs.readFileSync(feedbackPath(ws));
      for (const attempt of [
        () => addNote(ws, { shot: "app/home", text: "x" }),
        () => commentNote(ws, "N1", "x"),
        () => ackShot(ws, "app/home"),
      ])
        expect(attempt).toThrow(/will not overwrite/);
      expect(fs.readFileSync(feedbackPath(ws)).equals(bytes)).toBe(true);
      expect(fs.existsSync(path.join(root, ".review/.lock"))).toBe(false); // lock released
    });

    it("broken JSON is also protected", () => {
      fs.writeFileSync(feedbackPath(ws), "{ not json");
      expect(() => addNote(ws, { shot: "app/home", text: "x" })).toThrow(/not valid JSON/);
      expect(fs.readFileSync(feedbackPath(ws), "utf8")).toBe("{ not json");
    });

    it("a valid hand-edit is accepted and used", () => {
      open();
      const fb = readJson(feedbackPath(ws));
      fb.notes[0].text = "edited by hand";
      fs.writeFileSync(feedbackPath(ws), JSON.stringify(fb));
      expect(getNote(ws, "N1").text).toBe("edited by hand");
      expect(addNote(ws, { shot: "app/home", text: "next" }).id).toBe("N2");
    });

    it("duplicate ids and a missing created event are rejected", () => {
      open();
      const fb = readJson(feedbackPath(ws));
      expect(feedbackSchema.safeParse({ ...fb, notes: [fb.notes[0], fb.notes[0]] }).success).toBe(false);
      fb.notes[0].events.shift();
      expect(feedbackSchema.safeParse(fb).success).toBe(false);
      expect(replayStatus([])).toHaveProperty("error");
    });

    it("a stale lock (older than 10s) is broken", () => {
      const lock = path.join(root, ".review/.lock");
      fs.writeFileSync(lock, "dead");
      const old = new Date(Date.now() - 60_000);
      fs.utimesSync(lock, old, old);
      expect(open().id).toBe("N1");
    });
  });
});
