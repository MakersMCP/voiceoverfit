"use strict";

// The pieces on their own: word files in every shape, the script and the
// cues, the captions, the limiter and the cuts.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { dir } = require("./helpers");
const lib = path.resolve(__dirname, "../skills/voiceoverfit/scripts/lib");
const { readWords, isFiller } = require(path.join(lib, "words"));
const { readCues, readScript, assign } = require(path.join(lib, "cues"));
const { build, srt, vtt, wrap, phrases, width } = require(path.join(lib, "captions"));
const { Limiter } = require(path.join(lib, "level"));
const { applyCuts, collect, tighten, mapper } = require(path.join(lib, "edit"));
const { Raw, Sink } = require(path.join(lib, "raw"));
const { slug } = require(path.join(lib, "out"));
const { byWords } = require(path.join(lib, "split"));

function write(name, body) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, typeof body === "string" ? body : JSON.stringify(body));
  return file;
}

test("word times are read from each speech-to-text model's shape", () => {
  const shapes = {
    "openai.json": { text: "hi um there", words: [{ word: "hi", start: 0.1, end: 0.3 }, { word: "um", start: 0.4, end: 0.6 }, { word: "there", start: 0.7, end: 1.0 }] },
    "whisperx.json": { segments: [{ start: 0.1, end: 1, text: "hi um there", words: [{ word: "hi", start: 0.1, end: 0.3, score: 0.9 }, { word: "um", start: 0.4, end: 0.6 }, { word: "there", start: 0.7, end: 1.0 }] }] },
    "elevenlabs.json": { text: "hi um there", words: [{ text: "hi", start: 0.1, end: 0.3, type: "word" }, { text: " ", start: 0.3, end: 0.4, type: "spacing" }, { text: "um", start: 0.4, end: 0.6, type: "word" }, { text: "(laughs)", start: 0.6, end: 0.7, type: "audio_event" }, { text: "there", start: 0.7, end: 1.0, type: "word" }] },
    "deepgram.json": { results: { channels: [{ alternatives: [{ transcript: "hi um there", words: [{ word: "hi", start: 0.1, end: 0.3, punctuated_word: "Hi" }, { word: "um", start: 0.4, end: 0.6, punctuated_word: "um," }, { word: "there", start: 0.7, end: 1.0, punctuated_word: "there." }] }] }] } },
    "assemblyai.json": { text: "hi um there", words: [{ text: "hi", start: 100, end: 300 }, { text: "um", start: 400, end: 600 }, { text: "there", start: 700, end: 1000 }] },
    "whispercpp.json": { transcription: [{ offsets: { from: 100, to: 300 }, text: "hi" }, { offsets: { from: 400, to: 600 }, text: " um" }, { offsets: { from: 700, to: 1000 }, text: " there" }] },
    "parakeet.json": { timestamp: { word: [{ word: "hi", start: 0.1, end: 0.3 }, { word: "um", start: 0.4, end: 0.6 }, { word: "there", start: 0.7, end: 1.0 }], segment: [{ segment: "hi um there", start: 0.1, end: 1.0 }] } },
  };
  for (const [name, body] of Object.entries(shapes)) {
    const { words } = readWords(write(name, body), { duration: 1.2 });
    assert.deepEqual(words.map((w) => w.text.toLowerCase().replace(/[^a-z]/g, "")), ["hi", "um", "there"], name);
    assert.ok(Math.abs(words[2].start - 0.7) < 1e-9 && Math.abs(words[2].end - 1.0) < 1e-9, name);
    assert.equal(words.filter(isFiller).length, 1, name);
  }
  const srtWords = readWords(write("words.srt", "1\n00:00:01,000 --> 00:00:02,000\nhello there\n\n2\n00:00:02,500 --> 00:00:03,000\nyes\n")).words;
  assert.deepEqual(srtWords.map((w) => w.text), ["hello", "there", "yes"]);
  assert.ok(srtWords[0].estimated);
  assert.ok(Math.abs(srtWords[1].end - 2) < 1e-9);
  const vttWords = readWords(write("words.vtt", "WEBVTT\n\n00:01.000 --> 00:02.000\n<v Ana>hello there\n")).words;
  assert.deepEqual(vttWords.map((w) => w.text), ["hello", "there"]);
  assert.throws(() => readWords(write("nothing.json", { foo: 1 })), /holds no words with times/);
});

test("a script in Markdown: headings, comments, lists and emphasis out, [n] tags read", () => {
  const s = readScript(write("script.md", "---\ntitle: demo\n---\n# Demo\n\n<!-- intro -->\n1. Meet **Acme**, the [board](https://acme.com) for teams.\n- [3] Drag it to `done`.\n\n> [scene 5] That is it. [pause]\n"));
  assert.deepEqual(s.lines, [
    { text: "Meet Acme, the board for teams.", cue: null },
    { text: "Drag it to done.", cue: 3 },
    { text: "That is it.", cue: 5 },
  ]);
  assert.deepEqual(readScript("One.\nTwo.").lines.map((l) => l.text), ["One.", "Two."]);
  assert.throws(() => readScript(write("empty.md", "# Only a heading\n")), /has no lines/);
});

test("lines go to steps with notes, to steps as moments, or to cues, and a count that matches none is refused", () => {
  const steps = write("cue-steps.json", {
    kind: "demo",
    video: { file: "missing.mp4", fps: 30, duration: 10 },
    pages: [{ start: 0, end: 5 }, { start: 5, end: 10 }],
    steps: [
      { n: 1, action: "visit", label: "Open", start: 0, end: 0 },
      { n: 2, action: "wait", label: "Wait", start: 0.002, end: 2 },
      { n: 3, action: "click", label: "Click", start: 2.5, end: 3 },
      { n: 4, action: "visit", label: "Pricing", start: 5, end: 5 },
    ],
  });
  const cues = readCues(steps);
  assert.equal(cues.kind, "steps");
  assert.equal(cues.video, null, "a video that is not there is not used");
  assert.equal(cues.length, 10);
  // Three moments: a visit and the wait after it are one.
  const three = assign({ lines: [{ text: "a", cue: null }, { text: "b", cue: null }, { text: "c", cue: null }] }, cues);
  assert.deepEqual(three.lines.map((l) => l.time), [0, 2.5, 5]);
  const two = assign({ lines: [{ text: "a", cue: null }, { text: "b", cue: null }] }, cues);
  assert.equal(two.by, "the pages");
  assert.throws(() => assign({ lines: [1, 2, 3, 4, 5].map((n) => ({ text: `${n}`, cue: null })) }, cues), /5 lines in the script, and cue-steps\.json has 3 steps, 2 pages, 4 steps/);
  const tagged = assign({ lines: [{ text: "a", cue: 3 }, { text: "b", cue: null }] }, cues);
  assert.deepEqual(tagged.lines.map((l) => l.cue), [3, 4]);
  assert.throws(() => assign({ lines: [{ text: "a", cue: 3 }, { text: "b", cue: 2 }] }, cues), /comes before step 3/);
  const framed = readCues(write("framed.json", { fps: 25, cuts: [0, 50, 125] }));
  assert.deepEqual(framed.cues.map((c) => c.time), [0, 2, 5]);
  assert.deepEqual(readCues("0, 30f, 1:05", { fps: 30 }).cues.map((c) => c.time), [0, 1, 65]);
  assert.throws(() => readCues("0, 1:05, 30f", { fps: 30 }), /go back in time at cue 3/);
  assert.throws(() => readCues(write("music-cues.json", { musicfit: "0.1.2", beats: [] })), /musicfit's cues\.json/);
});

test("captions break at punctuation, wrap into two even lines of at most 42, and CJK counts double", () => {
  assert.deepEqual(phrases("First this. Then that! And more?"), ["First this.", "Then that!", "And more?"]);
  const lines = wrap("Drag the card to the done column and watch the board update itself");
  assert.equal(lines.length, 2);
  for (const l of lines) assert.ok(l.length <= 42, l);
  assert.equal(width("お兄さん"), 8);
  const cjk = wrap("このムキムキのお兄さんがいるしバーだし少し高そうだと思いますよね");
  assert.equal(cjk.length, 2);
  for (const l of cjk) assert.ok(width(l) <= 42, l);
  // Pauses are where they sit in the line's own sound, which starts `head`
  // before its first word.
  const placed = [{ n: 1, text: "One, two. Three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen.", start: 1, end: 6, head: 0.08, pauses: [{ from: 0.6, to: 0.9 }] }];
  const { captions, phrases: ph } = build(placed);
  assert.equal(ph[0].text, "One, two.");
  assert.ok(Math.abs(ph[0].end - 1.52) < 0.01, JSON.stringify(ph[0]));
  for (let i = 1; i < captions.length; i++) assert.ok(captions[i].start >= captions[i - 1].end, "captions do not overlap");
  assert.match(srt(captions), /^1\n00:00:01,000 --> 00:00:0\d,\d{3}\nOne, two\.\n/);
  assert.match(vtt(captions), /^WEBVTT\n\n00:00:01\.000 --> /);
});

test("the limiter holds true peaks under its ceiling and gives the same result in chunks as whole", () => {
  const n = 48000;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = 0.9 * Math.sin((2 * Math.PI * 997 * i) / 48000) * (i % 9600 < 400 ? 2 : 0.3);
  const whole = new Limiter({ ceiling: 0.5 });
  const a = Float32Array.from([...whole.push(x), ...whole.end()]);
  const parts = new Limiter({ ceiling: 0.5 });
  const pieces = [];
  for (let at = 0; at < n; at += 777) pieces.push(...parts.push(x.subarray(at, Math.min(n, at + 777))));
  pieces.push(...parts.end());
  const b = Float32Array.from(pieces);
  assert.equal(a.length, n);
  assert.equal(b.length, n);
  let diff = 0;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    diff = Math.max(diff, Math.abs(a[i] - b[i]));
    peak = Math.max(peak, Math.abs(a[i]));
  }
  assert.ok(diff < 1e-6, `chunked differs by ${diff}`);
  assert.ok(peak <= 0.5 + 1e-3, `peak ${peak}`);
});

test("cuts join with a crossfade and shorten the sound by what they remove; pauses tighten longest first", async () => {
  const x = new Float32Array(48000).fill(0.1);
  const out = await collect(applyCuts(new Raw({ data: x }), [{ from: 0.2, to: 0.5 }, { from: 0.7, to: 0.75 }]), new Sink({}));
  assert.equal(out.frames, 48000 - Math.round(0.3 * 48000) - Math.round(0.05 * 48000));
  const t = tighten([{ from: 1, to: 1.6 }, { from: 3, to: 3.3 }, { from: 5, to: 5.2 }], 0.5, { floor: 0.15 });
  assert.ok(Math.abs(t.removed - 0.5) < 0.01, JSON.stringify(t));
  assert.ok(t.cuts.every((c) => c.to - c.from > 0));
  const map = mapper([{ from: 1, to: 2 }]);
  assert.equal(map(0.5), 0.5);
  assert.equal(map(3), 2);
  assert.equal(slug("Ses kaydı final.WAV"), "ses-kaydı-final");
  assert.equal(slug("  "), "voice");
  const w = [["hello", 0, 0.4], ["um", 0.5, 0.7], ["world", 0.8, 1.2], ["again", 1.5, 2]].map(([text, start, end]) => ({ text, start, end }));
  const m = byWords(w, ["Hello world.", "Again."]);
  assert.deepEqual(m.ranges, [{ first: 0, last: 2 }, { first: 3, last: 3 }]);
});

test("the walk up to a folder that is there stops at a drive or share that is not", () => {
  const { nearest } = require(path.join(lib, "out"));
  assert.throws(() => nearest("Z:\\vo\\take", { p: path.win32, exists: () => false }), /Z:\\ is not there/);
  assert.throws(() => nearest("\\\\server\\share\\vo", { p: path.win32, exists: () => false }), /\\\\server\\share\\ is not there/);
  assert.equal(nearest("C:\\Users\\me\\vo", { p: path.win32, exists: (at) => at === "C:\\Users" }), "C:\\Users");
});

