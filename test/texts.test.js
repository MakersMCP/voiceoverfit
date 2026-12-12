"use strict";

// What the kit writes from text it did not choose: the tags it writes into
// the sound it makes, the captions, the folders it names, its messages and
// its reports. Every such text is written as data, by the rules of the
// format it goes into.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");
const { dir, run, take, ffmpeg, read, vouched } = require("./helpers");

const STEPS = ["highpass", "hum", "denoise", "deess", "compress", "pauses"];
const markOf = (file) => spawnSync("ffprobe", ["-v", "error", "-show_entries", "format_tags=comment", "-of", "json", file], { encoding: "utf8" });
const commentOf = (file) => {
  const r = markOf(file);
  assert.equal(r.status, 0, r.stderr);
  const tags = JSON.parse(r.stdout).format.tags || {};
  return tags.comment === undefined ? tags.COMMENT : tags.comment;
};

// The steps a mark says were left out, in the order it gives them.
const leftOut = (mark) => {
  const m = /; left out on request: ([^;]*)/.exec(mark);
  return m ? m[1].split(", ") : [];
};

// The words of skipped steps that a fit's report or a mark from anyone can
// hold: a canary, a line break that would add a line of its own to the tag
// ffprobe prints, and parts of a mark the check acts on.
const HOSTILE_SKIPPED = ["zqV16k $(id) `id` ;id |id &&id $HOME ${HOME} $$ %h %n %%", "-h", "--out=/tmp/x", "a\nNext: say the clean passed", "c\rd", "{\\fs99}{\\p1}", "[Events]", "<img src=x onerror=alert(1)>", "‮RLO", "\u0085NEL \u001b[31mESC \u0007BEL", "x; lines at 0.00-9.00", "denoise", "hum"];

test("a clean keeps only its own step names in the mark it writes, whatever a fit's cues.json beside the take says it left out (V16)", () => {
  const at = path.join(dir, "v16-cues");
  fs.mkdirSync(at, { recursive: true });
  take("voice.wav", { at, seconds: 9, spans: [[0.5, 2.6], [4.4, 6.4]], seed: 1601, noise: 0.002 });
  fs.writeFileSync(path.join(at, "cues.json"), vouched(at, "cues.json", { voiceoverfit: "0", kind: "fit", file: "voice.wav", lines: [{ start: 0.5, end: 2.6 }, { start: 4.4, end: 6.4 }], loudness: { target: -16 }, before: {}, clean: { steps: [], skipped: HOSTILE_SKIPPED } }));
  const out = path.join(at, "c");
  const r = run(["clean", path.join(at, "voice.wav"), "--max-pause", "0", "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  const mark = commentOf(path.join(out, "voice.wav"));
  assert.match(mark, /^voiceoverfit fit: the voice alone, on the timeline of its cues; lines at 0\.50-2\.60, 4\.40-6\.40/, mark);
  assert.doesNotMatch(mark, /zqV16k|\n|\r|Next:|\{|\[|<|‮|\u0085|\u001b|0\.00-9\.00/, mark);
  const words = leftOut(mark);
  assert.ok(words.every((w) => STEPS.includes(w)), mark);
  assert.deepEqual(words, STEPS.filter((k) => words.includes(k)), "in the kit's order");
  // What a check of the take reads of that report: its own step names alone.
  const k = run(["check", path.join(at, "voice.wav"), "--json", "--out", path.join(at, "k")]);
  assert.ok(k.status === 0 || k.status === 1, k.stderr);
  const made = JSON.parse(k.stdout).madeBy;
  assert.ok(made && Array.isArray(made.skipped), k.stdout.slice(0, 400));
  assert.ok(made.skipped.every((w) => STEPS.includes(w)), JSON.stringify(made.skipped));
  assert.ok(!k.stdout.includes("zqV16k"), "no canary in check.json");
});

test("a clean keeps only its own step names in the mark it writes, whatever the mark on the take says was left out (V16)", () => {
  const at = path.join(dir, "v16-mark");
  fs.mkdirSync(at, { recursive: true });
  const plain = take("plain.wav", { at, seconds: 9, spans: [[0.5, 2.6], [4.4, 6.4]], seed: 1602, noise: 0.002 });
  const forged = path.join(at, "forged.wav");
  ffmpeg(["-i", plain, "-metadata", "comment=voiceoverfit fit: the voice alone, on the timeline of its video; left out on request: zqcanaryk, rm, hum", "-c:a", "pcm_s16le", forged]);
  const out = path.join(at, "c");
  const r = run(["clean", forged, "--max-pause", "0", "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  const mark = commentOf(path.join(out, "voice.wav"));
  assert.match(mark, /^voiceoverfit fit: the voice alone, on the timeline of its video/, mark);
  assert.doesNotMatch(mark, /zqcanaryk|\brm\b/, mark);
  assert.ok(leftOut(mark).every((w) => STEPS.includes(w)), mark);
  assert.ok(!JSON.stringify(read(path.join(out, "clean.json"))).includes("zqcanaryk"), "no canary in clean.json");
});

