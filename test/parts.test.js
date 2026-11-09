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
  assert.throws(() => assign({ lines: [1, 2, 3, 4, 5].map((n) => ({ text: `${n}`, cue: null })) }, cues), /5 lines in the script, and cue-steps\.json has 3 moments \(a step and the wait after it count once\), 2 pages and 4 steps\. Start a script line with \[n\]/);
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

test("a line breaks into phrases only where a sentence ends, so numbers, times, names and URLs stay whole", () => {
  assert.deepEqual(phrases("Version 2.5 costs 9.99 a month. Doors open at 10:30, so be early."), ["Version 2.5 costs 9.99 a month.", "Doors open at 10:30, so be early."]);
  assert.deepEqual(phrases("Visit makersmcp.com at 10:30 with Node.js 22.5 installed."), ["Visit makersmcp.com at 10:30 with Node.js 22.5 installed."]);
  assert.deepEqual(phrases('Mr. Smith said "Stop." Then he left! Really?! J. R. Tolkien wrote it.'), ['Mr. Smith said "Stop."', "Then he left!", "Really?!", "J. R. Tolkien wrote it."]);
  assert.deepEqual(phrases("これはペンです。「はい。」そうですか？はい"), ["これはペンです。", "「はい。」", "そうですか？", "はい"]);
});

test("a script line loses its markup and directions, and keeps identifiers, arithmetic and bracketed names", () => {
  const { plainText } = require(path.join(lib, "cues"));
  const cases = {
    "Set my_var_name to 2 * 3 * 4.": "Set my_var_name to 2 * 3 * 4.",
    "Open file_one and file_two.": "Open file_one and file_two.",
    "Click [Save] to keep it.": "Click [Save] to keep it.",
    "Try the [beta] menu now.": "Try the [beta] menu now.",
    'Welcome <break time="1.0s" /> to the board.': "Welcome to the board.",
    '<speak>Hello <emphasis level="strong">there</emphasis>!</speak>': "Hello there!",
    'Say <sub alias="World Wide Web">WWW</sub>.': "Say WWW.",
    "Press <Enter> to save it": "Press <Enter> to save it",
    "_really_ good and *very* **fine**, in `code`": "really good and very fine, in code",
    "[laughs] Okay [2s] then [pause]": "Okay then",
    "See [Foo](https://en.wikipedia.org/wiki/Foo_(bar)) and ![a cat](cat.png \"Cat\") now.": "See Foo and now.",
    // Emphasis inside emphasis loses its marks too, and a mark between two
    // letters, or two spaces, is text inside emphasis, as Markdown reads it.
    "**Bold with *it* inside** ok": "Bold with it inside ok",
    "Recuerden que **y al _cuadrado_** es menos uno.": "Recuerden que y al cuadrado es menos uno.",
    "_my_var_ is a name": "my_var is a name",
    "_a_b_": "a_b",
    "*emphasis with * inside*": "emphasis with * inside",
  };
  for (const [line, said] of Object.entries(cases)) assert.equal(plainText(line), said, line);
});

test("a line of marks that never close, in a script, a step note or a caption of an SRT, is read in time that grows with its length, not with its square", () => {
  const { plainText } = require(path.join(lib, "cues"));
  const { phrases } = require(path.join(lib, "captions"));
  const timed = (f) => {
    const t = process.hrtime.bigint();
    f();
    return Number(process.hrtime.bigint() - t) / 1e9;
  };
  // 120,000 characters each: read anew from every mark, as such a line was,
  // each took seconds to minutes.
  const n = 120000;
  for (const unit of ["[a ", "![a ", "[a](", "*a ", "**a ", "_a "]) {
    const line = unit.repeat(n / unit.length);
    const took = timed(() => plainText(line));
    assert.ok(took < 2, `${JSON.stringify(unit)}: ${took} s`);
  }
  const script = path.join(dir, "marks-script.md");
  fs.writeFileSync(script, `${"<!--".repeat(n / 4)}\nA line.\n`);
  assert.ok(timed(() => assert.throws(() => readScript(script), /has no lines to say/)) < 2);
  const srtFile = path.join(dir, "marks.srt");
  fs.writeFileSync(srtFile, `1\n00:00:00,000 --> 00:00:05,000\n${"<a ".repeat(n / 3)}\n`);
  assert.ok(timed(() => readWords(srtFile)) < 2);
  // A sentence's end is told from the last word before it alone.
  for (const unit of ["Mr. ", "J. "]) assert.ok(timed(() => phrases(unit.repeat(n / unit.length))) < 2, unit);
});

test("captions keep < > & and an arrow as text in SRT and WebVTT, and read back so in ffmpeg", () => {
  const { spawnSync } = require("node:child_process");
  const caps = [
    { start: 0, end: 2, lines: ["Press <Enter> to save it"] },
    { start: 2.5, end: 4, lines: ["Then open Settings --> Privacy"] },
    { start: 5, end: 6, lines: ["The last line & more"] },
  ];
  const vttFile = write("escape.vtt", vtt(caps));
  const srtFile = write("escape.srt", srt(caps));
  assert.doesNotMatch(fs.readFileSync(vttFile, "utf8").split("\n").filter((l) => !/-->.*\d$/.test(l)).join("\n"), /-->|<Enter>/);
  const back = (file) => spawnSync("ffmpeg", ["-v", "error", "-i", file, "-f", "srt", "-"], { encoding: "utf8" }).stdout;
  const fromVtt = back(vttFile);
  for (const text of ["Press <Enter> to save it", "Then open Settings --> Privacy", "The last line & more"]) assert.ok(fromVtt.includes(text), `${text} in ${fromVtt}`);
  const fromSrt = back(srtFile);
  assert.equal((fromSrt.match(/ --> /g) || []).length, 3, "three cues and no more");
  assert.ok(fromSrt.includes("Press \u2039Enter\u203a to save it") && fromSrt.includes("Settings \u2192 Privacy"), fromSrt);
});

test("no caption line passes 42 characters, however long the phrase", () => {
  const { chunks } = require(path.join(lib, "captions"));
  const long = "This sentence keeps going without any punctuation at all so that the captions have to be split somewhere in the middle of it and then again later on as well";
  for (const c of chunks(long)) for (const l of wrap(c)) assert.ok(width(l) <= 42, l);
  const words = "the a card board team owner ready now place it in configuration responsibilities teams to of and with".split(" ");
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let k = 0; k < 3000; k++) {
    const text = Array.from({ length: 3 + Math.floor(rnd() * 40) }, () => words[Math.floor(rnd() * words.length)]).join(" ");
    for (const p of phrases(text)) for (const c of chunks(p)) for (const l of wrap(c)) assert.ok(width(l) <= 42, `${l} (${width(l)})`);
  }
});

test("one long line is timed quickly, and a long take with few lines splits", () => {
  const { byPauses } = require(path.join(lib, "split"));
  // Twenty minutes of one line, a pause every 1.8 s and a sentence every 6 s.
  const pauses = [];
  for (let t = 1.8; t < 1200 - 1; t += 1.8) pauses.push({ from: t, to: t + 0.3 });
  const text = Array.from({ length: 200 }, (_, i) => `Sentence number ${i} goes here.`).join(" ");
  const begun = Date.now();
  const { phrases: ph } = build([{ n: 1, text, start: 0, end: 1200, head: 0, pauses }]);
  assert.ok(Date.now() - begun < 5000, `took ${Date.now() - begun} ms`);
  assert.equal(ph.length, 200);
  for (let i = 1; i < ph.length; i++) assert.ok(ph[i].start >= ph[i - 1].end - 1e-9);
  // 343 pauses in a six minute take, cut into two lines.
  const levels = new Float32Array(36000).fill(-30);
  for (let k = 0; k < 343; k++) {
    // Pause 200 is the longest, so a split with no script cuts there.
    const at = 100 + k * 104;
    for (let i = at; i < at + (k === 200 ? 90 : 20); i++) levels[i] = -90;
  }
  const s = byPauses(levels, 2, null);
  assert.ok(s, "the take splits");
  assert.equal(s.cuts.length, 1);
  assert.ok(Math.abs(s.cuts[0].from - (100 + 200 * 104) * 0.01) < 0.1, JSON.stringify(s.cuts[0]));
});

test("the musicfit to run: a file is one argument, spaces and all, and a missing one is told", () => {
  const { commands } = require(path.join(lib, "musicfit"));
  const spaced = path.join(dir, "my tools");
  fs.mkdirSync(spaced, { recursive: true });
  const script = path.join(spaced, "musicfit.js");
  const program = path.join(spaced, "musicfit");
  fs.writeFileSync(script, "");
  fs.writeFileSync(program, "");
  assert.deepEqual(commands(script), [[process.execPath, script]]);
  assert.deepEqual(commands(program), [[program]]);
  assert.deepEqual(commands("npx -y musicfit@0.1.2"), [["npx", "-y", "musicfit@0.1.2"]]);
  assert.throws(() => commands(path.join(dir, "nope", "musicfit.js")), /no such file/);
  assert.throws(() => commands("/nope/musicfit"), /no such file/);
  // Mistyped in a folder with a space in its name, as home folders on
  // macOS and Windows often are: the file is not there, whatever its words.
  assert.throws(() => commands(path.join(spaced, "musicfit-typo.js")), (err) => err.message === `--musicfit ${path.join(spaced, "musicfit-typo.js")}: no such file`);
  assert.throws(() => commands(path.join(dir, "My Tools", "musicfit.js")), /My Tools\/musicfit\.js: no such file/);
});

test("the walk up to a folder that is there stops at a drive or share that is not", () => {
  const { nearest } = require(path.join(lib, "out"));
  assert.throws(() => nearest("Z:\\vo\\take", { p: path.win32, exists: () => false }), /Z:\\ is not there/);
  assert.throws(() => nearest("\\\\server\\share\\vo", { p: path.win32, exists: () => false }), /\\\\server\\share\\ is not there/);
  assert.equal(nearest("C:\\Users\\me\\vo", { p: path.win32, exists: (at) => at === "C:\\Users" }), "C:\\Users");
});

test("fillers are cut only from an English take", () => {
  const { isEnglish } = require(path.join(lib, "words"));
  const words = (list) => list.split(" ").map((text, i) => ({ text, start: i, end: i + 0.5 }));
  assert.equal(isEnglish({ words: words("so um then"), language: null }), true);
  assert.equal(isEnglish({ words: words("and the um board is here"), language: "en" }), true);
  assert.equal(isEnglish({ words: words("Eu tenho um carro novo"), language: "portuguese" }), false);
  assert.equal(isEnglish({ words: words("Er sagt um acht Uhr komme er"), language: null }), false);
  assert.equal(readWords(write("pt.json", { language: "portuguese", words: [{ word: "Eu", start: 0, end: 0.3 }, { word: "um", start: 0.4, end: 0.6 }] })).language, "portuguese");
});

test("a long input piped into ffmpeg leaves no listeners behind, so Node warns of no leak", async () => {
  const { ffmpeg } = require(path.join(lib, "ffmpeg"));
  const warnings = [];
  const note = (w) => warnings.push(w.name);
  process.on("warning", note);
  async function* pieces() {
    // Each piece is larger than the pipe takes at once, so every write waits.
    for (let i = 0; i < 30; i++) yield new Float32Array(1 << 18);
  }
  try {
    await ffmpeg(["-v", "error", "-f", "f32le", "-ar", "48000", "-ac", "1", "-i", "pipe:0", "-f", "null", "-"], { input: pieces() });
    await new Promise((r) => setImmediate(r));
  } finally {
    process.off("warning", note);
  }
  assert.deepEqual(warnings, []);
});

test("captions break only at spaces, so URLs, paths and package@version stay whole, and an opening mark stays with its word", () => {
  const { chunks } = require(path.join(lib, "captions"));
  const whole = (text, lines) => {
    for (const token of text.split(/\s+/)) assert.ok(lines.some((l) => l.split(/\s+/).includes(token)), `${token} is broken in ${JSON.stringify(lines)}`);
  };
  const cases = [
    "Recuerden bien lo que dijimos antes, ¡esto se hace más omega al cuadrado!",
    "Pulsen el botón que dice «Guardar y salir» abajo a la derecha",
    "Run the command npx voiceoverfit@latest in a terminal to try it out",
    "Go to https://example.com/docs/start for the full guide today",
    "Open the file settings/config/defaults.json and change it",
    "Set my_var_name to 2 * 3 * 4 and try the [beta] menu now, Mr. Smith said e.g. today.",
  ];
  for (const text of cases) {
    // As captions are made: chunks of the phrase, each on two lines at most.
    const lines = chunks(text).flatMap((c) => wrap(c));
    for (const l of lines) assert.ok(width(l) <= 42, l);
    whole(text, lines);
  }
  // French sets its marks apart with spaces: each stays with its word.
  const fr = wrap("Cliquez sur « Enregistrer » puis fermez la fenêtre tout de suite , merci !");
  for (const l of fr) assert.doesNotMatch(l, /«$|^[»,!]/, JSON.stringify(fr));
  // A URL in a phrase longer than one caption is never split across two,
  // and no caption is left with a word or two.
  const long = "When you are ready head over to the page at https://example.com/docs/getting-started where the guide waits";
  const parts = chunks(long);
  assert.equal(parts.length, 2, JSON.stringify(parts));
  whole(long, parts);
  for (const c of parts) for (const l of wrap(c)) assert.ok(width(l) <= 42, l);
  // Many sentences with a pair of marks in them: no line ends on an opening one.
  const words = "esto se hace más omega cuadrado antes dijimos recuerden bien que lo la el botón dice abajo derecha".split(" ");
  const pairs = [["¿", "?"], ["¡", "!"], ["(", ")"], ["“", "”"], ["«", "»"]];
  let seed = 11;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let k = 0; k < 2000; k++) {
    const list = Array.from({ length: 8 + Math.floor(rnd() * 6) }, () => words[Math.floor(rnd() * words.length)]);
    const [open, close] = pairs[Math.floor(rnd() * pairs.length)];
    const a = 1 + Math.floor(rnd() * (list.length - 3));
    list[a] = open + list[a];
    list[a + 1] += close;
    const text = list.join(" ");
    if (width(text) <= 42) continue;
    for (const l of wrap(text)) assert.doesNotMatch(l, /[¿¡(“«]$/, `${text}: ${l}`);
  }
  // Scripts without spaces are still broken between words.
  for (const l of wrap("このムキムキのお兄さんがいるしバーだし少し高そうだと思いますよね")) assert.ok(width(l) <= 42, l);
  const ja = wrap("「はい、そうです」と彼は言いました。それから「いいえ」とも言いました");
  for (const l of ja) assert.doesNotMatch(l, /「$/, JSON.stringify(ja));
});

test("braces and backslashes in SRT read as text in ffmpeg and libass, not as an override or a line break", () => {
  const { spawnSync } = require("node:child_process");
  const caps = [
    { start: 0, end: 2, lines: ["Type {name} in the box, then {\\b1}save."] },
    { start: 2.5, end: 4, lines: ["Open C:\\new\\folder and C:\\Users\\Nina now."] },
  ];
  const text = srt(caps);
  assert.doesNotMatch(text, /[{}]/);
  assert.doesNotMatch(text, /\\(?!\u2060)/, "every backslash has a word joiner after it");
  const file = write("braces.srt", text);
  const ass = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-f", "ass", "-"], { encoding: "utf8" }).stdout;
  // ffmpeg 4.4 ends the lines of its ASS with \r\n.
  const dialogue = ass.split(/\r?\n/).filter((l) => l.startsWith("Dialogue:")).map((l) => l.split(",").slice(9).join(","));
  assert.equal(dialogue.length, 2, ass);
  // libass hides a {...} block and breaks a line at \N, \n or \h.
  for (const d of dialogue) {
    assert.doesNotMatch(d, /\{[^}]*\}/, d);
    assert.doesNotMatch(d, /\\[Nnh]/, d);
  }
  assert.match(dialogue[0], /Type \u2774name\u2775 in the box, then \u2774\\\u2060b1\u2775save\./);
  assert.equal(dialogue[1].replace(/\u2060/g, ""), "Open C:\\new\\folder and C:\\Users\\Nina now.");
});

test("the mix bed is the same built in memory or in the work folder, and the ducking in blocks is the ducking whole", async () => {
  const { bedOf, addVideoSound, duck } = require(path.join(lib, "mux"));
  const { spawnSync } = require("node:child_process");
  const film = path.join(dir, "bed-film.mp4");
  const made = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=64x36:rate=5:duration=12", "-f", "lavfi", "-i", "sine=frequency=300:sample_rate=48000:duration=12", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", film], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  const voice = new Float32Array(12 * 48000);
  for (let i = 0; i < voice.length; i++) voice[i] = 0.1 * Math.sin(i / 7);
  const spans = [{ from: 1, to: 3 }, { from: 6, to: 8.5 }];
  const inMemory = await bedOf({ voice, frames: voice.length });
  await addVideoSound(inMemory, film, { seconds: 12, gain: 0.5, spans, depth: 10 });
  const onDisk = await bedOf({ voice, frames: voice.length, file: path.join(dir, "bed.f32") });
  await addVideoSound(onDisk, film, { seconds: 12, gain: 0.5, spans, depth: 10 });
  const a = inMemory.data;
  const b = await onDisk.all();
  assert.equal(a.length, b.length);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff = Math.max(diff, Math.abs(a[i] - b[i]));
  assert.equal(diff, 0);
  // The whole-array ducking it replaces, as a reference.
  const whole = (stereo) => {
    const n = stereo.length / 2;
    const floor = 10 ** (-10 / 20);
    const gain = new Float32Array(n).fill(1);
    const curve = (u) => 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, u)));
    for (const { from, to } of spans) {
      const s = Math.round(from * 48000);
      const e = Math.round(to * 48000);
      for (let i = Math.max(0, s - 7200); i < Math.min(n, e + 24000); i++) {
        let g = floor;
        if (i < s) g = 1 - (1 - floor) * curve((i - (s - 7200)) / 7200);
        else if (i >= e) g = floor + (1 - floor) * curve((i - e) / 24000);
        if (g < gain[i]) gain[i] = g;
      }
    }
    for (let i = 0; i < n; i++) {
      stereo[2 * i] *= gain[i];
      stereo[2 * i + 1] *= gain[i];
    }
  };
  const x = new Float32Array(2 * 12 * 48000).fill(1);
  const y = Float32Array.from(x);
  whole(x);
  duck(y, spans, 10);
  assert.deepEqual(y, x);
});

test("the room's noise is given to afftdn as a band profile, the same in every ffmpeg, and the step says what was measured", () => {
  const { bandProfile, chain, denoised, BAND_EDGES } = require(path.join(lib, "clean"));
  assert.equal(BAND_EDGES.length, 16);
  assert.deepEqual(BAND_EDGES.slice(0, 4), [65, 98, 147, 220]);
  const white = new Float32Array(48000);
  let s = 7;
  for (let i = 0; i < white.length; i++) white[i] = ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5) * 0.01;
  const flat = bandProfile(white);
  assert.equal(flat.length, 15);
  for (const b of flat) assert.ok(Math.abs(b) <= 1, flat.join(" "));
  // Pink noise, by summing white noise into octaves: it falls with each band.
  const pink = new Float32Array(48000);
  const rows = new Float64Array(12);
  for (let i = 0; i < pink.length; i++) {
    for (let k = 0; k < rows.length; k++) if (i % (1 << k) === 0) rows[k] = (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5;
    pink[i] = rows.reduce((a, b) => a + b, 0) * 0.002;
  }
  const falling = bandProfile(pink);
  assert.ok(falling[2] > falling[7] + 5 && falling[7] > falling[13] + 5, falling.join(" "));
  const st = { pre: 0, highpass: true, notches: [], denoise: { nr: 18, floor: -40, offset: 6, bands: falling, sample: { from: 1.2, to: 2 }, step: 1 }, compress: null, deess: null, done: ["Cut the rumble under 80 Hz.", "Took the room noise down, learned from the quiet stretch at 1.20 s."] };
  assert.match(chain(st), new RegExp(`afftdn=nr=18:nf=-34:nt=c:bn=${falling.join("\\|")}`));
  assert.doesNotMatch(chain(st), /asendcmd|sn start/);
  assert.equal(denoised(st, 13.6)[1], "Took the room noise down by 14 dB, learned from the quiet stretch at 1.20 s.");
  assert.equal(denoised(st, 0.3)[1], "Ran noise reduction learned from the quiet stretch at 1.20 s, but the room tone is no quieter after it.");
});

test("captions are as few and as even as the words allow, so none is left with a word or two, and a word wider than a line gets one of its own", () => {
  const { chunks, wordTimes } = require(path.join(lib, "captions"));
  const words = (c) => c.split(/\s+/).length;
  // About 80 characters that do not go on two lines of 42.
  const near = chunks("Your team shows every change you make before the meeting starts and in one place.");
  assert.equal(near.length, 2, JSON.stringify(near));
  assert.ok(near.every((c) => words(c) >= 3), JSON.stringify(near));
  // Plain sentences of that length, many of them.
  const parts = [["Your team", "The new board", "Every card on the list", "Our support crew"], ["shows", "keeps", "brings together", "tracks"], ["every change you make", "the notes from each call", "what is due this week"], ["before the meeting starts", "while you work on other things", "as soon as someone edits it"], ["and in one place.", "with a single click.", "so nobody misses it."]];
  const sentences = parts.reduce((all, list) => all.flatMap((a) => list.map((b) => (a ? `${a} ${b}` : b))), [""]);
  for (const s of sentences) {
    for (const p of phrases(s)) {
      const c = chunks(p);
      if (c.length > 1) assert.ok(c.every((x) => words(x) >= 3), `${s}: ${JSON.stringify(c)}`);
      for (const x of c) for (const l of wrap(x)) assert.ok(width(l) <= 42, l);
    }
  }
  // A URL longer than a line shares its caption with the word before it, on
  // a line of its own, and the line after it is not cut up.
  const url = "https://example.com/docs/getting-started/install-on-linux";
  const open = chunks(`Open ${url} to read the guide.`);
  assert.deepEqual(open.map((c) => wrap(c)), [["Open", url], ["to read the guide."]]);
  // A package name too: never alone, and every other line within 42.
  const pkg = "@acme/super-long-package-name-for-testing@1.0.0";
  const run = chunks(`Run npx ${pkg} now.`);
  assert.ok(run.length === 2 && run.every((c) => c !== pkg), JSON.stringify(run));
  for (const c of run) for (const l of wrap(c)) assert.ok(width(l) <= 42 || l === pkg, l);
  // The two quick words before it stay up long enough to read.
  const timed = build([{ n: 1, text: `Run npx ${pkg} now.`, start: 5.2, end: 7.28, head: 0.08, pauses: [] }]).captions;
  assert.equal(timed.length, 2);
  assert.ok(timed.every((c) => c.end - c.start >= 0.79), JSON.stringify(timed));
  assert.ok(timed[1].start >= timed[0].end + 0.039, "they do not overlap");
  // phrases.json's words are these pieces too, marks and all: they give the
  // phrase back, and a URL, a path or name@1.0 is one word.
  for (const text of [`Go to the page at ${url} where the guide waits.`, "Run npx voiceoverfit@latest take.wav --cues steps.json in a terminal,", "antes, ¡esto se hace más omega al cuadrado!", "Open C:\\new\\folder now."]) {
    const w = wordTimes(text, 0, 4);
    assert.equal(w.map((x) => x.text).join(" "), text);
    assert.ok(w.every((x, i) => x.end >= x.start && (i === 0 || x.start >= w[i - 1].end - 1e-9)));
  }
  assert.deepEqual(wordTimes("Run npx voiceoverfit@latest take.wav --cues steps.json", 0, 3).map((x) => x.text), ["Run", "npx", "voiceoverfit@latest", "take.wav", "--cues", "steps.json"]);
  // A run without spaces is still split into its words.
  assert.ok(wordTimes("これはペンです。", 0, 1).length > 1);
});

test("a recording clipped all the way through is held as one clipped place, not a run for every clipped wave", () => {
  const { clipFinder } = require(path.join(lib, "scan"));
  const finder = clipFinder(1, 48000);
  if (global.gc) global.gc();
  const before = process.memoryUsage().heapUsed;
  // Ten minutes of a 1 kHz tone turned up past full scale: each half wave
  // clipped flat, a run every 0.5 ms.
  for (let i = 0; i < 48000 * 600; i++) finder.frame(Math.max(-1, Math.min(1, 3 * Math.sin((2 * Math.PI * 1000 * i) / 48000))), 0);
  const grown = process.memoryUsage().heapUsed - before;
  const places = finder.done();
  assert.equal(places.length, 1);
  assert.ok(places[0].time < 0.001, JSON.stringify(places[0]));
  // A run kept for each of the 1.2 million half waves took over 60 MB more.
  assert.ok(grown < 40e6, `${Math.round(grown / 1e6)} MB`);
});

test("a --musicfit command that runs musicfit's script with node is taken as a command", () => {
  const { commands } = require(path.join(lib, "musicfit"));
  const script = path.join(dir, "mf tools", "musicfit.js");
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, "");
  assert.deepEqual(commands("node /opt/musicfit/skills/musicfit/scripts/musicfit.js"), [["node", "/opt/musicfit/skills/musicfit/scripts/musicfit.js"]]);
  assert.deepEqual(commands("node --no-warnings /opt/musicfit.js"), [["node", "--no-warnings", "/opt/musicfit.js"]]);
  // A script's own path, spaces and all, is still one argument.
  assert.deepEqual(commands(script), [[process.execPath, script]]);
  assert.throws(() => commands("/nope/musicfit.js"), /no such file/);
});

test("the hum's step gives its notches in whole hertz, and does not name a single notch on the hum's own frequency twice", () => {
  const { settings } = require(path.join(lib, "clean"));
  // A take with a quiet room, so only the high-pass, the notches and the
  // compression are set.
  const a = { map: { pan: null }, info: { audio: { channels: 1 } }, speech: { voice: -20, room: -90 }, noise: -90, runs: [], roomKnown: true, sibilance: null };
  const step = (hz, ks) => settings({ ...a, hum: { found: true, base: 50, hz, harmonics: ks.map((k) => ({ k })) } }).done.find((s) => /hum/.test(s));
  assert.equal(step(50.02, [1]), "Notched out the 50 Hz hum.");
  assert.equal(step(50.02, [2]), "Notched out the 50 Hz hum (one line, at 100 Hz).");
  assert.equal(step(50.004, [1, 2, 3, 4, 5]), "Notched out the 50 Hz hum (5 lines from 50 to 250 Hz).");
});

test("a hum is lines that hold through the pauses on one fundamental within 1 % of 50 or 60 Hz, or that fundamental alone standing out clearly, so the tones of music near its multiples are none, and a real one is found whole also in short pauses", async () => {
  const { hum } = require(path.join(lib, "scan"));
  const synth = require("./synth");
  const RATE = 48000;
  // Ten pauses of 0.3 s, 0.5 s of louder room between them, and tones in
  // them: each [hz, level, in which pauses] (every one when not given).
  const pauses = async (tones) => {
    const runs = [];
    for (let k = 0; k < 10; k++) runs.push({ from: 0.5 + k * 0.8, to: 0.8 + k * 0.8 });
    const x = new Float32Array(Math.round(8.5 * RATE));
    synth.addNoise(x, { level: 0.002 });
    for (const [hz, level, only] of tones) {
      for (let k = 0; k < runs.length; k++) {
        if (only && !only.includes(k)) continue;
        for (let i = Math.round((runs[k].from - 0.05) * RATE); i < Math.round((runs[k].to + 0.05) * RATE); i++) x[i] += level * Math.sin((2 * Math.PI * hz * i) / RATE + hz);
      }
    }
    return hum(new Raw({ data: x }), null, runs, 8.5);
  };
  // Mains hum a little off 50 Hz, its lines at 1, 2, 3, 5 and 7 times it.
  const real = await pauses([1, 2, 3, 5, 7].map((k) => [50.2 * k, 0.01 / k]));
  assert.ok(real.found, JSON.stringify(real));
  assert.deepEqual(real.harmonics.map((h) => h.k), [1, 2, 3, 5, 7]);
  assert.ok(Math.abs(real.hz - 50.2) < 0.1, String(real.hz));
  // Steady tones near 50, 100 and 150 Hz that sit on no one fundamental, as
  // a voice's or an instrument's would: each a little off in its own way.
  const apart = await pauses([[47.6, 0.01], [101.4, 0.01], [152.9, 0.01]]);
  assert.equal(apart.found, false, JSON.stringify(apart));
  // Notes of music on one fundamental near 50 Hz, an F and the F above it
  // and a low note near 50 Hz, each in some pauses and not in the rest.
  const notes = await pauses([[50.1, 0.01, [0, 3, 7]], [349.2, 0.01, [1, 2, 6]], [698.5, 0.006, [1, 4, 8]]]);
  assert.equal(notes.found, false, JSON.stringify(notes));
  // A hum heard at its fundamental alone, through every pause.
  const lone = await pauses([[60.1, 0.01]]);
  assert.ok(lone.found, JSON.stringify(lone));
  assert.equal(lone.base, 60);
  assert.deepEqual(lone.harmonics.map((h) => h.k), [1]);
  // A note as low held through every pause, G1, sits 2 % off 50 Hz.
  const low = await pauses([[49.0, 0.01]]);
  assert.equal(low.found, false, JSON.stringify(low));
  // Steady notes of a synth bed high up, held through every pause, which a
  // fundamental near 50 Hz takes within 0.3 % each, as launch-film's beds
  // have them: each a few tenths of a percent off its multiple, and none
  // as low as 50, 100 or 150 Hz.
  for (const bed of [[349.7, 697.9, 799.8, 899.4], [697.4, 799.8, 999]]) {
    const held = await pauses(bed.map((hz) => [hz, 0.004]));
    assert.equal(held.found, false, `${bed.join(", ")}: ${JSON.stringify(held)}`);
  }
});

test("a line too long for its room, whose pauses once cut leave too little of its room to tell its speech by, is measured against the room it had and placed, and one that never shows speech is named", async () => {
  const { place } = require(path.join(lib, "place"));
  const synth = require("./synth");
  const RATE = 48000;
  const rnd = synth.random(9);
  const noise = (seconds, level) => Float32Array.from({ length: Math.round(seconds * RATE) }, () => level * (rnd() * 2 - 1));
  const join = (parts) => {
    const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  };
  // Six stretches of 4 s of a dense, loud sound with 0.6 s 20 dB under it
  // between them: a twelfth of the line is quiet, and once those pauses are
  // cut to 0.15 s, under a twentieth.
  const parts = [noise(0.08, 0.02)];
  for (let k = 0; k < 6; k++) parts.push(noise(4, 0.2), noise(k < 5 ? 0.6 : 0.15, 0.02));
  const dense = join(parts);
  const placed = await place([{ n: 1, time: 0, audio: dense }, { n: 2, time: 10, audio: join([noise(0.08, 0.02), noise(2, 0.2), noise(0.15, 0.02)]) }], { end: 20 });
  assert.equal(placed[0].fit, "over");
  assert.ok(placed[0].tightened > 2, JSON.stringify({ tightened: placed[0].tightened, speed: placed[0].speed }));
  assert.ok(placed[0].end - placed[0].start > 20 && placed[0].end - placed[0].start < 24, `${placed[0].start} to ${placed[0].end}`);
  // A line that is all one sound has no speech to place.
  await assert.rejects(place([{ n: 3, time: 0, audio: noise(3, 0.2) }], { end: 10 }), /^Error: Line 3 holds no speech that stands out from its own sound/);
});

test("a words file's times are milliseconds when they are all whole numbers that run past the take as seconds and end in its last half as milliseconds, and seconds otherwise, so a session's words or a whole episode's are not read as milliseconds of a short take", () => {
  // AssemblyAI's milliseconds, for a take of 12 s.
  const ms = readWords(write("ms-words.json", { words: [{ text: "one", start: 400, end: 900 }, { text: "two", start: 10500, end: 11800 }] }), { duration: 12 });
  assert.deepEqual(ms.words.map((w) => [w.start, w.end]), [[0.4, 0.9], [10.5, 11.8]]);
  // A session's words in seconds, a minute of them, for a take of 12 s cut from its start.
  const session = readWords(write("session-words.json", { words: Array.from({ length: 100 }, (_, i) => ({ word: "word", start: i * 0.6, end: i * 0.6 + 0.4 })) }), { duration: 12 });
  assert.ok(Math.abs(session.words[99].end - 59.8) < 1e-9, String(session.words[99].end));
  // Whole seconds, as a coarse model times them, past three times the take.
  const whole = readWords(write("whole-seconds.json", { words: Array.from({ length: 40 }, (_, i) => ({ word: "word", start: i, end: i + 1 })) }), { duration: 12 });
  assert.equal(whole.words[39].end, 40);
});

test("a words file of 150,000 words, as a recording of some 14 hours gives, is read, and so many pauses and quiet stretches are taken, where a list spread into one call stops at some 125,000", () => {
  const { readWords } = require(path.join(lib, "words"));
  const { tighten } = require(path.join(lib, "edit"));
  const { soundUnder } = require(path.join(lib, "clean"));
  const n = 150000;
  const file = path.join(dir, "words-150k.json");
  const segments = [];
  for (let i = 0; i < n; i++) segments.push({ word: i % 7 ? "the" : "um", start: Math.round(i * 4) / 10, end: Math.round(i * 4 + 3) / 10 });
  fs.writeFileSync(file, JSON.stringify({ language: "en", word_segments: segments }));
  const read = readWords(file, { duration: n * 0.4 });
  assert.equal(read.words.length, n);
  assert.equal(read.words[n - 1].end, Math.round((n - 1) * 4 + 3) / 10);
  const pauses = Array.from({ length: n }, (_, i) => ({ from: i, to: i + 0.5 + (i % 3) * 0.1 }));
  assert.ok(tighten(pauses, 1000, { floor: 0.15 }).removed > 999);
  // Quiet stretches of 0.3 s at the room tone and under it, one a second.
  const levels = new Float32Array(n * 100).fill(-20);
  const runs = [];
  for (let k = 0; k < n; k++) {
    for (let i = k * 100; i < k * 100 + 30; i++) levels[i] = k % 2 ? -72 : -60;
    runs.push({ from: k, to: k + 0.3 });
  }
  assert.deepEqual(soundUnder(levels, runs, -60, n), { below: 12 });
});

test("quiet stretches are taken for music under the voice by their sound, not by the digital silence an editor or a fit leaves in them", () => {
  const { soundUnder } = require(path.join(lib, "clean"));
  const STEP = 0.01;
  // A take of 30 s at a room of -60 dB, with quiet stretches at it.
  const levels = new Float32Array(3000).fill(-20);
  const runs = [];
  const quiet = (from, to, at) => {
    for (let i = Math.round(from / STEP); i < Math.round(to / STEP); i++) levels[i] = at(i * STEP - from);
    runs.push({ from, to });
  };
  for (const t of [2, 6, 10]) quiet(t, t + 0.6, () => -60);
  // Two gaps a fit laid between lines: a line's tail and the next one's
  // head, at the room, around a second of digital silence.
  for (const t of [14, 20]) quiet(t, t + 1.2, (u) => (u < 0.08 || u > 1.12 ? -61 : -120));
  assert.equal(soundUnder(levels, runs, -60, 30), null);
  // Music under the voice: stretches between its notes well under the room
  // tone of its soft passages, which no silence makes.
  for (const t of [24, 26]) quiet(t, t + 0.5, () => -72);
  assert.deepEqual(soundUnder(levels, runs, -60, 30), { below: 12 });
});

test("the loudness of a file whose sample rate changes part way is measured over all of it, not over the part after the change alone", async () => {
  const { loudness } = require(path.join(lib, "ffmpeg"));
  const { spawnSync } = require("node:child_process");
  const make = (args) => assert.equal(spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { encoding: "utf8" }).status, 0);
  // Six seconds at 24 kHz, 12 dB quieter than the six at 44.1 kHz after them.
  const quiet = path.join(dir, "meter-24k.mp3");
  const loud = path.join(dir, "meter-44k.mp3");
  make(["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=24000:duration=6", "-af", "volume=0.05", "-ar", "24000", "-ac", "1", quiet]);
  make(["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=6", "-af", "volume=0.2", "-ar", "44100", "-ac", "1", loud]);
  const joined = path.join(dir, "meter-joined.mp3");
  fs.writeFileSync(joined, Buffer.concat([fs.readFileSync(quiet), fs.readFileSync(loud)]));
  // The whole of it as one steady WAV, measured the same way.
  const steady = path.join(dir, "meter-joined.wav");
  make(["-i", joined, "-ar", "44100", "-ac", "1", steady]);
  const whole = await loudness(steady, { dualMono: true });
  const read = await loudness(joined, { dualMono: true });
  const after = await loudness(loud, { dualMono: true });
  assert.ok(Math.abs(read.integrated - whole.integrated) < 0.3, `${read.integrated} LUFS against ${whole.integrated} for the whole file`);
  assert.ok(after.integrated - read.integrated > 1.5, `the part after the change alone is ${after.integrated} LUFS`);
});

test("splitting by the words of a 30 minute script, 4,500 of them against as many heard, holds a byte for each pair of words, not the table of costs", () => {
  const { spawnSync } = require("node:child_process");
  // Run apart, so the most memory the process held is its own.
  const script = `
    const { byWords } = require(${JSON.stringify(path.join(lib, "split"))});
    const vocab = ["the", "quick", "brown", "fox", "jumps", "over", "lazy", "dog", "and", "then"];
    const texts = [];
    const words = [];
    let t = 0;
    for (let l = 0; l < 40; l++) {
      const said = [];
      for (let k = 0; k < 113; k++) {
        const w = vocab[(l * 7 + k * 3) % vocab.length] + (k % 13);
        said.push(w);
        words.push({ text: w, start: t, end: t + 0.3 });
        t += 0.4;
      }
      texts.push(said.join(" "));
    }
    const before = process.resourceUsage().maxRSS;
    const r = byWords(words, texts);
    process.stdout.write(JSON.stringify({ lines: r.ranges.length, matched: r.matched, of: r.of, grew: process.resourceUsage().maxRSS - before }));`;
  const r = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: 120000 });
  assert.equal(r.status, 0, r.stderr);
  const got = JSON.parse(r.stdout);
  assert.equal(got.lines, 40);
  assert.equal(got.matched, got.of);
  // The table of costs and moves took 190 MB here; a byte for each pair, 20.
  assert.ok(got.grew < 80 * 1024, `${Math.round(got.grew / 1024)} MB`);
});

test("a time reads the same wherever it is given, in two places or rounded by r2", () => {
  const { sec, r2 } = require(path.join(lib, "report"));
  assert.equal(sec(0.245), "0.25 s");
  assert.equal(`${r2(0.245)} s`, "0.25 s");
  for (let k = 0; k < 2000; k++) {
    const t = k / 1000 + 0.005;
    assert.equal(sec(t), `${r2(t).toFixed(2)} s`, String(t));
  }
});

test("a line's phrases part where its sentences do: not at a later, longer pause that would give a phrase a fraction of its share of the time, and at the words' own times when the take was split by them", () => {
  const { timePhrases } = require(path.join(lib, "captions"));
  const { landed } = require(path.join(lib, "place"));
  const texts = ["Pero por el menos de la diferencia de cuadrados da más.", "Así que esto se hace más omega al cuadrado."];
  // The sentence edge is a dip too slight to be a pause; the one pause
  // found lies late in the second sentence (here at 8.52 to 8.69 s).
  const line = { start: 5, end: 9.12, head: 0.08, pauses: [{ from: 3.6, to: 3.77 }] };
  const byLength = timePhrases(line, texts);
  assert.equal(byLength.length, 2);
  assert.ok(byLength[0].to > 7 && byLength[0].to < 7.6, JSON.stringify(byLength));
  assert.equal(byLength[1].from, byLength[0].to);
  // A pause where the sentences part is taken, as before.
  const parted = timePhrases({ ...line, pauses: [{ from: 2.3, to: 2.5 }] }, texts);
  assert.deepEqual(parted.map((p) => [p.from, p.to].map((t) => Math.round(t * 100) / 100)), [[5, 7.22], [7.42, 9.12]]);
  // The words file's times, where they land on the timeline: the first
  // sentence's last word and the second's first word part the phrases.
  const words = ["Pero", "por", "el", "menos", "de", "la", "diferencia", "de", "cuadrados", "da", "más.", "Así", "que", "esto", "se", "hace", "más", "omega", "al", "cuadrado."];
  const at = [4.11, 4.3, 4.45, 4.55, 4.85, 4.95, 5.05, 5.55, 5.65, 6.0, 6.1, 6.4, 6.6, 6.75, 7.0, 7.1, 7.35, 7.5, 7.85, 7.95];
  const placed = { ...line, start: 5, head: 0.08, cuts: [], speed: 1, source: { at: 4.03 } };
  placed.heard = words.map((text, i) => ({ text, start: landed(placed, at[i] - 4.03), end: landed(placed, (i + 1 < at.length ? at[i + 1] - 0.05 : 8.13) - 4.03) }));
  const timed = timePhrases(placed, texts);
  assert.deepEqual(timed.map((p) => [p.from, p.to].map((t) => Math.round(t * 100) / 100)), [[5, 7.24], [7.29, 9.12]]);
  // A line that was tightened and sped up: its words land where its sound
  // did, after the cut and at its speed.
  assert.ok(Math.abs(landed({ start: 5, head: 0.08, cuts: [{ from: 1, to: 1.5 }], speed: 1.1 }, 3.08) - (5 - 0.08 + 2.58 / 1.1)) < 1e-9);
});

test("a short phrase drawn out keeps the pause after it, however few its letters, and one that swallows the next sentence's start does not", () => {
  const { timePhrases } = require(path.join(lib, "captions"));
  const texts = ["Hmm.", "That is the whole loop, from the first card to the last one."];
  // "Hmm" said slowly, 0.8 s, then a pause, then the sentence.
  const slow = timePhrases({ start: 2, end: 6.4, head: 0.08, pauses: [{ from: 0.88, to: 1.2 }] }, texts);
  assert.deepEqual(slow.map((p) => [p.from, p.to].map((t) => Math.round(t * 100) / 100)), [[2, 2.8], [3.12, 6.4]]);
  // A pause 2 s into the sentence: "Hmm." would take 2.8 s of it.
  const late = timePhrases({ start: 2, end: 6.4, head: 0.08, pauses: [{ from: 2.88, to: 3.2 }] }, texts);
  assert.ok(late[0].to < 2.5, JSON.stringify(late));
});

test("a pause in a line is 12 dB or more under its voice, so a line over a bed a few dB under its words shows them whole, while a line with no voice over its own sound shows none", () => {
  const { speech } = require(path.join(lib, "scan"));
  // Loud syllables at -16 dB and soft ones at -24, 0.2 s each, over a bed at
  // -29 dB, 13 dB under the voice, heard alone in 50 ms gaps between them.
  const levels = Float32Array.from({ length: 900 }, (_, i) => (i % 45 < 20 ? -16 : i % 45 < 40 ? -24 : -29));
  const plain = speech(levels);
  assert.ok(plain.pauses.length > 0, "without it, the soft syllables are pauses");
  const held = speech(levels, { most: 12 });
  assert.equal(held.spans.length, 1, JSON.stringify(held.spans));
  // No voice: the bed alone, every frame near its own room.
  const bed = Float32Array.from({ length: 300 }, (_, i) => -31 - (i % 3));
  assert.equal(speech(bed, { most: 12 }).spans.length, 0);
});
