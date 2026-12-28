"use strict";

// The pieces on their own: word files in every shape, the script and the
// cues, the captions, the limiter and the cuts.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { dir, vouched, asGiven } = require("./helpers");
const lib = path.resolve(__dirname, "../skills/voiceoverfit/scripts/lib");
const { readWords, isFiller } = require(path.join(lib, "words"));
// A run CHECK.md gives, as its parameters (see report's params), here of a
// voice.wav checked where the test runs, its whole paths given from there
// (see helpers' asGiven).
const { params: reportParams } = require(path.join(lib, "report"));
const params = (object) => reportParams(asGiven(object, process.cwd()));
const cleanOf = (members = {}) => params({ command: "clean", voice: path.resolve("voice.wav"), ...members });
const NOTCH = { "max-pause": 0, skip: "highpass,denoise,deess,compress" };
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

test("an ffmpeg that fails is named by the line that says why, in what ffmpeg 4.4, 6.1 and 8 print, its closing lines and the names they start with left out", () => {
  // Captured from voiceoverfit's chain with a trim each refuses: 4.4.2 in
  // infernevm:22.04, 6.1.1 in ubuntu:24.04 (ubuntu-latest's), 8.0.1 here.
  const { lastLine } = require(path.join(lib, "ffmpeg"));
  const said = (name) => fs.readFileSync(path.join(__dirname, "fixtures", "stderr", `${name}.txt`), "utf8");
  assert.equal(lastLine(said("trim-4.4"), "none"), "Error initializing filter 'atrim' with args 'start_sample=-5:end_sample=48000'");
  assert.equal(lastLine(said("trim-6.1"), "none"), "Error applying option 'start_sample' to filter 'atrim': Numerical result out of range");
  assert.equal(lastLine(said("trim-8.0"), "none"), "Error applying option 'start_sample' to filter 'atrim': Numerical result out of range");
  assert.equal(lastLine("[out#0/wav @ 0x6326ca169a40] Error writing trailer: No space left on device\n[out#0/wav @ 0x6326ca169a40] Error closing file: No space left on device\n", "none"), "Error writing trailer: No space left on device");
  assert.equal(lastLine("Conversion failed!\n", "ffmpeg exited with 1"), "ffmpeg exited with 1");
});

test("a reading of a file in which ffprobe finds no sound says that, and no more, as every refusal of such a file does, where it said the file had no sound, which an MPEG-PS whose sound starts past the 100 MB ffprobe reads of it has (items 0 and 7 of the v13 second rechecks, D36 of the v13 decisions)", async () => {
  const { analyse } = require(path.join(lib, "clean"));
  const file = path.join(dir, "no-sound-found.mpg");
  await assert.rejects(analyse(file, { info: { file, duration: 70, audio: null, video: null } }), (err) => err.message === "ffprobe finds no sound in no-sound-found.mpg" && err.exitCode === 2);
});

test("a hum heard under the speech alone within 16 dB of the voice is the voice's own only where its strongest line swings 3 dB or more from one part of the speech to the next (rule 10, G22, G24)", () => {
  const { heldPitch } = require(path.join(lib, "clean"));
  assert.equal(heldPitch({ level: -30, swing: 6 }, -18), true);
  assert.equal(heldPitch({ level: -30, swing: 1.2 }, -18), false);
  assert.equal(heldPitch({ level: -40, swing: 6 }, -18), false);
  // humPieces gives the swing of the strongest line over the parts.
  const { humPieces } = require(path.join(lib, "scan"));
  const steadyHum = Float32Array.from({ length: 48000 * 6 }, (_, i) => 0.02 * Math.sin((2 * Math.PI * 50 * i) / 48000) + 0.01 * Math.sin((2 * Math.PI * 100 * i) / 48000));
  const held = humPieces([steadyHum], { fromPauses: false });
  assert.equal(held.found, true);
  assert.ok(held.swing < 1, String(held.swing));
});

test("a JSON list of seconds given as the value of --cues is read as the same list in a file is, where no file has that name (rule 19)", () => {
  const c = readCues('[0, 4.5, "9", "300f"]', { fps: 30 });
  assert.deepEqual(c.cues.map((x) => x.time), [0, 4.5, 9, 10]);
  assert.equal(c.file, null);
  assert.throws(() => readCues("[0, null]"), /--cues: cue 2 is not a time/);
  assert.throws(() => readCues("[0, 4.5, 3]"), /go back in time/);
  // A file of that name, where the run is, is the file.
  const here = process.cwd();
  process.chdir(dir);
  try {
    fs.writeFileSync("[5, 6]", "[2, 3]");
    assert.deepEqual(readCues("[5, 6]").cues.map((x) => x.time), [2, 3]);
  } finally {
    process.chdir(here);
  }
});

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

test("a words file that times pieces of words, as whisper.cpp's full JSON and Parakeet's tokens do, gives whole words: a piece with no space before it belongs to the word before", () => {
  const texts = (body) => readWords(write("pieces.json", body)).words.map((w) => w.text);
  const token = (text, from, to) => ({ text, offsets: { from, to }, id: 1, p: 0.9 });
  // whisper.cpp -ojf: each segment has its tokens, its marks among them.
  const full = {
    result: { language: "en" },
    transcription: [
      { offsets: { from: 0, to: 2000 }, text: " Um the transcription", tokens: [token("[_BEG_]", 0, 0), token(" Um", 100, 400), token(",", 400, 420), token(" the", 500, 700), token(" trans", 800, 1200), token("cription", 1200, 1900), token("[_TT_150]", 2000, 2000)] },
      { offsets: { from: 2000, to: 4000 }, text: "Works, un-believably", tokens: [token("[_BEG_]", 2000, 2000), token("Works", 2100, 2500), token(",", 2500, 2520), token(" un", 2600, 2800), token("-", 2800, 2850), token("believ", 2850, 3200), token("ably", 3200, 3600), token("<|endoftext|>", 3700, 3700)] },
    ],
  };
  const read = readWords(write("whisper-full.json", full));
  assert.deepEqual(read.words.map((w) => [w.text, w.start, w.end]), [["Um,", 0.1, 0.42], ["the", 0.5, 0.7], ["transcription", 0.8, 1.9], ["Works,", 2.1, 2.52], ["un-believably", 2.6, 3.6]]);
  assert.equal(read.language, "en");
  assert.equal(read.words.filter(isFiller).length, 1);
  // Parakeet's and other sentence pieces mark a word's start with U+2581,
  // which can stand alone before the piece that begins the word.
  const pieces = (list) => ({ tokens: list.map((text, i) => ({ text, start: i, end: i + 0.9 })) });
  assert.deepEqual(texts(pieces(["\u2581Trans", "cription", "\u2581works", "\u2581", "un", "der", "."])), ["Transcription", "works", "under."]);
  // A token to a segment, as whisper.cpp -ml 1 -ojf writes them for the times
  // of words: there the first of a list is a piece like any other.
  const apart = { transcription: [["[_BEG_]", " The"], [" plumb"], ["er"], [","], [" er"], [" um"], ["brella"], [" is"], [" here"], [".", "[_TT_200]"]].map((list, i) => ({ tokens: list.map((text) => token(text, i * 300, i * 300 + 250)) })) };
  const each = readWords(write("whisper-ml1.json", apart));
  assert.deepEqual(each.words.map((w) => w.text), ["The", "plumber,", "er", "umbrella", "is", "here."]);
  assert.deepEqual(each.words.filter(isFiller).map((w) => w.text), ["er"]);
  // Where no entry begins with a space, or each does, or all but the first
  // do, each entry is a word, as other models write them.
  assert.deepEqual(texts(pieces(["hello", "there", "again"])), ["hello", "there", "again"]);
  assert.deepEqual(texts(pieces([" hello", " there", " again"])), ["hello", "there", "again"]);
  assert.deepEqual(texts(pieces(["hello", " there", " again"])), ["hello", "there", "again"]);
  assert.deepEqual(texts(pieces(["\u2581hello", "\u2581there"])), ["hello", "there"]);
  // The marks of a file whose words begin with no space are no words either.
  assert.deepEqual(texts(pieces(["[_BEG_]", "hello", "<|0.50|>", "there", "[_TT_25]"])), ["hello", "there"]);
  // ElevenLabs' spaces are entries of their own, not pieces.
  assert.deepEqual(texts({ words: [{ text: "hi", start: 0, end: 1, type: "word" }, { text: " ", start: 1, end: 1.1, type: "spacing" }, { text: "there", start: 1.1, end: 2, type: "word" }] }), ["hi", "there"]);
});

test("a list of whole words stays one where an entry begins with a stray space: only a list that shows it holds pieces is joined, and none in a language written without spaces", () => {
  const read = (body) => readWords(write("stray.json", body)).words;
  const texts = (body) => read(body).map((w) => w.text);
  const list = (words, more = {}, key = "words") => ({ ...more, [key]: words.map((text, i) => ({ text, start: i, end: i + 0.9 })) });
  // A space, a no-break space or a line break before one word, or a few.
  for (const stray of [" ", "\u00a0", "\n"]) {
    const words = read(list(["So", `${stray}um`, "the", "dog", "um", "ran"]));
    assert.deepEqual(words.map((w) => w.text), ["So", "um", "the", "dog", "um", "ran"], JSON.stringify(stray));
    assert.equal(words.filter(isFiller).length, 2);
  }
  assert.deepEqual(texts(list([" So", " um", " the", "dog", "and", "I"])), ["So", "um", "the", "dog", "and", "I"]);
  // Most begin with a space: the others are pieces, an um among them too.
  assert.deepEqual(texts(list([" I", " have", " twenty", "-five", " of", " them", "."])), ["I", "have", "twenty-five", "of", "them."]);
  const album = read(list([" The", " alb", "um", " is", " um", " out"], { language: "en" }));
  assert.deepEqual(album.map((w) => w.text), ["The", "album", "is", "um", "out"]);
  assert.equal(album.filter(isFiller).length, 1);
  // A list under the key tokens, or with a model's marks in it, holds pieces
  // whatever the share, as in a language of long words.
  const long = [" Donau", "dampf", "schiff", "fahrt", " ist", " lang"];
  assert.deepEqual(texts(list(long, {}, "tokens")), ["Donaudampfschifffahrt", "ist", "lang"]);
  assert.deepEqual(texts({ tokens: [list(long).words, list([" sag", "te"]).words] }), ["Donaudampfschifffahrt", "sagte", "ist", "lang"]);
  assert.deepEqual(texts(list(["[_BEG_]", ...long, "[_TT_300]"])), ["Donaudampfschifffahrt", "ist", "lang"]);
  assert.deepEqual(texts(list(long)), ["Donau", "dampf", "schiff", "fahrt", "ist", "lang"]);
  // One foreign word begins with a space where nothing else does, or most do:
  // by the language the file names, or by its letters.
  const ja = ["\u3053\u308c", "\u306f", " iPhone", "\u306e", "\u65b0\u3057\u3044", "\u88fd\u54c1", "\u3067\u3059"];
  const alone = ja.map((w) => w.trim());
  for (const more of [{}, { language: "ja" }, { language: "japanese" }]) for (const key of ["words", "tokens"]) assert.deepEqual(texts(list(ja, more, key)), alone, JSON.stringify([more, key]));
  assert.deepEqual(texts(list(["[_BEG_]", ...ja, "[_TT_350]"], {}, "tokens")), alone);
  assert.deepEqual(texts(list([" \u4eca\u5929", " \u5929\u6c14", "\u5f88", " \u597d"])), ["\u4eca\u5929", "\u5929\u6c14", "\u5f88", "\u597d"]);
  for (const language of ["zh", "zh-TW", "chinese", "yue", "th", "tha", "thai", "lo", "km", "my", "myanmar"]) assert.deepEqual(texts(list([" OK", " go", "a", " b"], { language })), ["OK", "go", "a", "b"], language);
  for (const word of ["\u0e44\u0e17\u0e22", "\u0ea5\u0eb2\u0ea7", "\u1781\u17d2\u1798\u17c2\u179a", "\u1019\u103c\u1014\u103a\u1019\u102c"]) assert.deepEqual(texts(list([` ${word}`, ` ${word}`, word])), [word, word, word]);
  // Korean has its spaces.
  assert.deepEqual(texts(list([" \uc624\ub298", " \ub0a0\uc528", "\uac00", " \uc88b\ub2e4"], { language: "ko" })), ["\uc624\ub298", "\ub0a0\uc528\uac00", "\uc88b\ub2e4"]);
});

test("a words file that holds nothing but a model's marks is refused as one with no words", () => {
  const mark = (text, from, to) => ({ text, offsets: { from, to } });
  // whisper.cpp's full JSON of a part where nothing was said.
  const quiet = { transcription: [{ offsets: { from: 0, to: 9000 }, text: "", tokens: [mark("[_BEG_]", 0, 0), mark("[_TT_450]", 9000, 9000)] }] };
  const tags = { words: [{ text: "<|startoftranscript|>", start: 0, end: 0 }, { text: "<|endoftext|>", start: 9, end: 9 }] };
  for (const body of [quiet, tags]) {
    assert.throws(() => readWords(write("marks.json", body)), (err) => {
      assert.equal(err.name, "ArgumentError");
      assert.match(err.message, /^marks\.json holds no words with times: a speech-to-text JSON with a start and an end for each word, an SRT or a VTT is needed$/);
      return true;
    });
  }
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
  // More lines than steps: [n] cannot put two lines on one step, and the
  // way out joins lines (v10 round: it asked for lines starting with [n]);
  // with fewer, [n] says which step each goes on.
  assert.throws(() => assign({ lines: [1, 2, 3, 4, 5].map((n) => ({ text: `${n}`, cue: null })) }, cues), /^ArgumentError: 5 lines in the script, and cue-steps\.json has 3 moments \(a step and the wait after it count once\), 2 pages and 4 steps\. Put the lines that go on one step on one line, or give as many steps as lines$/);
  assert.throws(() => assign({ lines: [{ text: "a", cue: null }] }, cues), /^ArgumentError: 1 line in the script, and cue-steps\.json has 3 moments \(a step and the wait after it count once\), 2 pages and 4 steps\. Start a script line with \[n\] to put it on step n, or give as many lines as steps$/);
  const tagged = assign({ lines: [{ text: "a", cue: 3 }, { text: "b", cue: null }] }, cues);
  assert.deepEqual(tagged.lines.map((l) => l.cue), [3, 4]);
  assert.throws(() => assign({ lines: [{ text: "a", cue: 3 }, { text: "b", cue: 2 }] }, cues), /comes before step 3/);
  const framed = readCues(write("framed.json", { fps: 25, cuts: [0, 50, 125] }));
  assert.deepEqual(framed.cues.map((c) => c.time), [0, 2, 5]);
  // Cuts are where one shot gives way to the next, as launch-film's check
  // and reframekit read the same file: the opening shot has a cue of its
  // own (the eleventh fix round).
  const shots = readCues(write("shots.json", { fps: 30, cuts: [96, 225] }));
  assert.deepEqual(shots.cues.map((c) => c.time), [0, 3.2, 7.5]);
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

// command() with VOICEOVERFIT_MUSICFIT set to `value` for the call alone.
function musicfitGiven(value) {
  const { command } = require(path.join(lib, "musicfit"));
  const was = process.env.VOICEOVERFIT_MUSICFIT;
  process.env.VOICEOVERFIT_MUSICFIT = value;
  try {
    return command();
  } finally {
    if (was === undefined) delete process.env.VOICEOVERFIT_MUSICFIT;
    else process.env.VOICEOVERFIT_MUSICFIT = was;
  }
}

// A musicfit package with an empty script, as npm lays one out.
function musicfitPackage(folder) {
  const script = path.join(folder, "skills", "musicfit", "scripts", "musicfit.js");
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, "");
  fs.writeFileSync(path.join(folder, "package.json"), JSON.stringify({ name: "musicfit", bin: { musicfit: "skills/musicfit/scripts/musicfit.js" } }));
  return fs.realpathSync(script);
}

const TAKES = "it takes the folder of an installed musicfit package, or the skills/musicfit/scripts/musicfit.js in it";
const NO_WHOLE = `, a path from no folder in particular, as the folder a program starts in would read it: give its whole path; ${TAKES}`;

test("the musicfit to run is VOICEOVERFIT_MUSICFIT's package or its script, one argument, spaces and all, run with this node, through a link to the package too; another file in the package, a command and a missing file are told (L8, V08)", () => {
  const spaced = path.join(dir, "my tools", "musicfit");
  const script = musicfitPackage(spaced);
  assert.deepEqual(musicfitGiven(spaced), [process.execPath, script]);
  assert.deepEqual(musicfitGiven(path.join(spaced, "skills", "musicfit", "scripts", "musicfit.js")), [process.execPath, script]);
  // A link to the package, as npm link and pnpm make one, leads to it.
  const link = path.join(dir, "musicfit-link");
  fs.symlinkSync(spaced, link);
  assert.deepEqual(musicfitGiven(link), [process.execPath, script]);
  // A program of another kind in it, or a command, is never run.
  const program = path.join(spaced, "musicfit");
  fs.writeFileSync(program, "");
  assert.throws(() => musicfitGiven(program), (err) => err.message === `VOICEOVERFIT_MUSICFIT ${program} is not the script of the musicfit package it lies in, ${script}; ${TAKES}`);
  assert.throws(() => musicfitGiven("npx -y musicfit@0.1.2"), (err) => err.message === `VOICEOVERFIT_MUSICFIT is npx -y musicfit@0.1.2${NO_WHOLE}`);
  assert.throws(() => musicfitGiven(path.join(dir, "nope", "musicfit.js")), /: no such file or folder; it takes/);
  // Mistyped in a folder with a space in its name, as home folders on
  // macOS and Windows often are: the file is not there, whatever its words.
  assert.throws(() => musicfitGiven(path.join(spaced, "musicfit-typo.js")), (err) => err.message === `VOICEOVERFIT_MUSICFIT ${path.join(spaced, "musicfit-typo.js")}: no such file or folder; ${TAKES}`);
});

// path.win32.resolve asks the process for the folder it runs in where a path
// names no drive: a folder of Windows's stands in for it here.
test("on Windows a VOICEOVERFIT_MUSICFIT from the root of a drive left unnamed is whole, on the drive of the folder the run started in, or on its share, as FFMPEG_PATH is, and one from a drive's current folder or a relative one is not", () => {
  const { wholeOf } = require(path.join(lib, "musicfit"));
  const { programPath } = require(path.join(lib, "program"));
  const was = process.cwd;
  const from = (cwd, value) => {
    process.cwd = () => cwd;
    try {
      return wholeOf(value, path.win32);
    } finally {
      process.cwd = was;
    }
  };
  for (const [cwd, value, whole] of [
    ["D:\\work", "\\tools\\musicfit", "D:\\tools\\musicfit"],
    ["D:\\work", "/tools/musicfit", "D:\\tools\\musicfit"],
    ["\\\\host\\films\\a", "\\tools\\musicfit", "\\\\host\\films\\tools\\musicfit"],
    ["D:\\work", "C:\\tools\\musicfit\\", "C:\\tools\\musicfit"],
    ["D:\\work", "\\\\srv\\share\\musicfit", "\\\\srv\\share\\musicfit"],
  ]) {
    assert.equal(from(cwd, value), whole);
    assert.equal(path.win32.normalize(programPath(value, { env: {}, platform: "win32", cwd }).file), whole);
  }
  for (const value of ["C:musicfit", "musicfit", ".\\musicfit", "..\\musicfit", "node C:\\musicfit.js"]) assert.equal(from("D:\\work", value), null, value);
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

test("a VOICEOVERFIT_MUSICFIT command line, even one that runs musicfit's script with node, is refused, never split on its spaces and run, and a script in no musicfit package is no musicfit (L8, V08)", () => {
  const script = path.join(dir, "mf tools", "musicfit.js");
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, "");
  assert.throws(() => musicfitGiven(`node ${script}`), (err) => err.message === `VOICEOVERFIT_MUSICFIT is node ${script}${NO_WHOLE}`);
  assert.throws(() => musicfitGiven("node --no-warnings /opt/musicfit.js"), (err) => err.message === `VOICEOVERFIT_MUSICFIT is node --no-warnings /opt/musicfit.js${NO_WHOLE}`);
  // A script's own path, spaces and all, is one argument, and refused where
  // no musicfit package holds it.
  assert.throws(() => musicfitGiven(script), (err) => /^VOICEOVERFIT_MUSICFIT \S+ tools\/musicfit\.js lies in /.test(err.message) && err.message.endsWith(TAKES), String(script));
  assert.throws(() => musicfitGiven("/nope/musicfit.js"), /: no such file or folder; it takes/);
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
  // Every line heard is notched, however high: a buzz's twentieth sits a
  // hundredth of a hertz times twenty over 1000 Hz.
  const buzz = settings({ ...a, hum: { found: true, base: 50, hz: 50.01, harmonics: Array.from({ length: 20 }, (_, i) => ({ k: i + 1 })) } });
  assert.equal(buzz.notches.length, 20);
  assert.equal(buzz.notches[19], 1000.2);
  // Heard under the speech, where the voice hides all but its strongest
  // lines: its first three are notched whether each stood out or not.
  const under = settings({ ...a, hum: { found: true, words: true, base: 50, hz: 50.02, harmonics: [{ k: 1 }] } });
  assert.deepEqual(under.notches, [50.02, 100.04, 150.06]);
  assert.equal(under.done.find((x) => /hum/.test(x)), "Notched out the 50 Hz hum (3 lines from 50 to 150 Hz, of which under the speech only the one at 50 Hz stood out).");
  assert.deepEqual(settings({ ...a, hum: { found: true, base: 50, hz: 50.02, harmonics: [{ k: 1 }] } }).notches, [50.02]);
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

test("a words file's times are milliseconds when they are all whole numbers and its middle word lasts 20 or more, and seconds otherwise, so a session's words or a whole episode's in seconds are not read as milliseconds of a short take", () => {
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

test("word times are weighed against a take in one pass over the words and one over the take, so 100,000 words that each cover a two-hour take cost no more than a few; another take's words are told by where they pause, a take's own taken (the tenth fix round)", () => {
  const { otherTake } = require(path.join(lib, "voice-clean"));
  // A two-hour take read every 10 ms, speaking 4 s of every 5.
  const n = 720000;
  const on = new Uint8Array(n);
  for (let i = 0; i < n; i++) on[i] = i % 500 < 400 ? 1 : 0;
  // A loop over each word's frames would take 7e10 steps here.
  const started = Date.now();
  assert.equal(otherTake(Array.from({ length: 100000 }, () => ({ start: 0, end: 7200 })), on), null);
  assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
  // A dense take of 30 s, speaking from 0.5 s on with a pause of 0.7 s
  // every 5 s; another dense take's words, pausing where this one speaks,
  // and this take's own, pausing where it pauses.
  const take = new Uint8Array(3000);
  for (let i = 50; i < 3000; i++) take[i] = (i - 50) % 500 < 430 ? 1 : 0;
  const wordsOf = (pauses) => {
    const out = [];
    let t = 0.5;
    for (const p of pauses) {
      for (; t + 0.35 <= p; t += 0.4) out.push({ start: t, end: t + 0.35 });
      t = p + 0.7;
    }
    for (; t + 0.35 <= 29.9; t += 0.4) out.push({ start: t, end: t + 0.35 });
    return out;
  };
  const own = wordsOf([4.8, 9.8, 14.8, 19.8, 24.8]);
  const other = wordsOf([2.6, 7.4, 12.1, 17.3, 22.6]);
  assert.equal(otherTake(own, take), null);
  const told = otherTake(other, take);
  assert.equal(told && told.by, "pauses", JSON.stringify(told));
  assert.ok(told.share > 0.5, JSON.stringify(told));
  // Run from each word straight into the next, the take's own words have
  // no pause to weigh, and cover its speech: taken.
  assert.equal(otherTake(own.map((w, i) => ({ ...w, end: i + 1 < own.length ? own[i + 1].start : w.end })), take), null);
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
  // Stretches well under the room tone that lie together at the end, the
  // rest of the take at the room tone: a hum or a louder room that stopped.
  for (const t of [24, 26]) quiet(t, t + 0.5, () => -72);
  assert.equal(soundUnder(levels, runs, -60, 30), null);
  // Music under the voice: stretches between its notes well under the room
  // tone of its soft passages, which no silence makes, and as many of them
  // as sit at it, or with one at the room tone between them.
  const at = (from, to, level) => {
    for (let i = Math.round(from / STEP); i < Math.round(to / STEP); i++) levels[i] = level;
    return { from, to };
  };
  const music = [at(3, 3.6, -60), at(8, 8.5, -72), at(12, 12.5, -72), at(17, 17.5, -60)];
  assert.deepEqual(soundUnder(levels, music, -60, 30), { below: 12 });
  const among = [at(3, 3.6, -60), at(8, 8.5, -72), at(10, 10.6, -60), at(12, 12.5, -72), at(14, 14.6, -60), at(17, 17.6, -60)];
  assert.deepEqual(soundUnder(levels, among, -60, 30), { below: 12 });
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

test("the loudness of a take whose sound starts on two channels and goes on on one, as two MP3s joined end to end or a capture whose MPEG-TS sound switches, is that of the take alone, as the meter reads the channels the first of its two ffmpegs writes, where a pipe of raw floats given the channels ffprobe reports read the interleaved samples with the wrong number of channels (v12 third round, item 3 of the v12 second rechecks)", async () => {
  const { loudness } = require(path.join(lib, "ffmpeg"));
  const { spawnSync } = require("node:child_process");
  const make = (args) => assert.equal(spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { encoding: "utf8" }).status, 0, args.join(" "));
  // Six seconds of a voice-like tone that rises and falls, mono.
  const voice = path.join(dir, "meter-chan-voice.wav");
  make(["-f", "lavfi", "-i", "sine=frequency=210:sample_rate=48000:duration=6", "-af", "volume='0.25*(0.6+0.4*sin(2*PI*1.3*t))':eval=frame", "-ac", "1", voice]);
  const joined = (name, args, ext) => {
    const intro = path.join(dir, `meter-chan-intro-${name}.${ext}`);
    const take = path.join(dir, `meter-chan-take-${name}.${ext}`);
    make(["-f", "lavfi", "-i", "anoisesrc=r=48000:a=0.002:d=0.5", "-ac", "2", ...args, intro]);
    make(["-i", voice, "-ac", "1", ...args, take]);
    const file = path.join(dir, `meter-chan-joined-${name}.${ext}`);
    fs.writeFileSync(file, Buffer.concat([fs.readFileSync(intro), fs.readFileSync(take)]));
    return { file, take };
  };
  for (const { file, take } of [joined("mp3", ["-c:a", "libmp3lame", "-b:a", "128k"], "mp3"), joined("ts", ["-c:a", "mp2", "-b:a", "192k", "-f", "mpegts", "-mpegts_start_pid", "0x100"], "ts")]) {
    // Brought to one channel, as check and clean read a take ffprobe gives
    // one channel, and on the channels the first ffmpeg writes, its first
    // frame's, over which the take's one channel is spread at 3 dB down
    // into each, as loud as it is alone.
    const mono = { dualMono: true, filter: "aformat=channel_layouts=mono" };
    const [read, alone, own, ownAlone] = await Promise.all([loudness(file, mono), loudness(take, mono), loudness(file, {}), loudness(take, {})]);
    assert.ok(Math.abs(read.integrated - alone.integrated) < 0.15, `${path.basename(file)}: ${read.integrated} LUFS against ${alone.integrated} for the take alone`);
    assert.ok(Math.abs(read.truePeak - alone.truePeak) < 0.15, `${path.basename(file)}: a true peak of ${read.truePeak} dBTP against ${alone.truePeak}`);
    assert.ok(Math.abs(own.integrated - ownAlone.integrated) < 0.15, `${path.basename(file)} on its own channels: ${own.integrated} LUFS against ${ownAlone.integrated} for the take alone`);
  }
});

test("a take of two channels laid out as FC and LFE is measured as ffmpeg's meter measures the file itself, its LFE left out, as the WAV the first of the meter's two ffmpegs writes carries their layout, where a pipe of raw floats had the second guess a stereo layout for two channels and count the LFE as a front channel, 1 dB too loud (v12 third round, item 0 of the v12 second rechecks)", async () => {
  const { loudness } = require(path.join(lib, "ffmpeg"));
  const { spawnSync } = require("node:child_process");
  const file = path.join(dir, "meter-fc-lfe.wav");
  const made = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=210:sample_rate=48000:duration=6", "-filter_complex", "[0:a]volume='0.25*(0.6+0.4*sin(2*PI*1.3*t))':eval=frame,asplit=2[a][b];[b]volume=0.5[c];[a][c]join=inputs=2:channel_layout=FC+LFE", file], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  const layout = spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=channel_layout", "-of", "csv=p=0", file], { encoding: "utf8" }).stdout.trim();
  assert.match(layout, /FC\+LFE/, layout);
  // ffmpeg's meter on the file itself, read directly.
  const direct = spawnSync("ffmpeg", ["-hide_banner", "-nostdin", "-v", "info", "-nostats", "-i", file, "-map", "0:a:0", "-af", "ebur128=peak=true+sample:framelog=verbose", "-f", "null", "-"], { encoding: "utf8" }).stderr;
  const own = Number(/Summary:[\s\S]*?I:\s*(-?[\d.]+)\s*LUFS/.exec(direct)[1]);
  const read = await loudness(file, { channels: 2 });
  assert.ok(Math.abs(read.integrated - own) < 0.05, `${read.integrated} LUFS against ${own} by ffmpeg's meter on the file`);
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

test("the levels' eighth-order high-pass at 80 Hz filters chunks as it filters the samples one by one, takes a rumble at 40 Hz 48 dB down where it passes 160 Hz, and costs no more than half again the second-order filter the scan ran before", () => {
  const { highpass80 } = require(path.join(lib, "scan"));
  const { biquad } = require(path.join(lib, "dsp"));
  const RATE = 48000;
  const x = new Float64Array(RATE * 2);
  for (let i = 0; i < x.length; i++) x[i] = Math.sin(i * 0.01) * 0.3 + Math.sin(i * 0.37) * 0.2 + ((i * 7919) % 101) / 500 - 0.1;
  // One sample at a time, through its four sections as biquads.
  const one = [0.5098, 0.6013, 0.9, 2.5629].map((q) => biquad("highpass", 80, q, RATE));
  const want = x.map((v) => one.reduce((y, f) => f(y), v));
  const got = Float64Array.from(x);
  const hp = highpass80();
  for (let at = 0; at < got.length; at += 4801) hp(got.subarray(at, Math.min(got.length, at + 4801)));
  let worst = 0;
  for (let i = 0; i < x.length; i++) worst = Math.max(worst, Math.abs(got[i] - want[i]));
  assert.ok(worst < 1e-6, String(worst));
  const gain = (hz) => {
    const y = new Float64Array(RATE);
    for (let i = 0; i < y.length; i++) y[i] = Math.sin((2 * Math.PI * hz * i) / RATE);
    highpass80()(y);
    let e = 0;
    for (let i = RATE / 2; i < RATE; i++) e += y[i] * y[i];
    return 10 * Math.log10(e / (RATE / 4));
  };
  assert.ok(gain(40) < -45, String(gain(40)));
  assert.ok(gain(160) > -0.5, String(gain(160)));
  // Ten minutes of samples, through it as arrays and through the
  // second-order filter one sample at a time, as the scan ran before; the
  // quicker of three runs each.
  const ten = new Float64Array(RATE * 600);
  for (let i = 0; i < ten.length; i++) ten[i] = ((i * 7919) % 1001) / 1001 - 0.5;
  const time = (fn) => {
    let best = Infinity;
    for (let k = 0; k < 3; k++) {
      const t = process.hrtime.bigint();
      fn();
      best = Math.min(best, Number(process.hrtime.bigint() - t) / 1e9);
    }
    return best;
  };
  const before = time(() => {
    const f = biquad("highpass", 80, Math.SQRT1_2, RATE);
    let s = 0;
    for (let i = 0; i < ten.length; i++) s += f(ten[i]);
    return s;
  });
  const after = time(() => {
    const f = highpass80();
    const y = new Float64Array(4800);
    for (let at = 0; at < ten.length; at += 4800) {
      y.set(ten.subarray(at, at + 4800));
      f(y);
    }
  });
  assert.ok(after <= 1.5 * before, `${after.toFixed(2)} s against ${before.toFixed(2)} s`);
});

test("digital silence is stretches of 0.15 s or more at -90 dBFS or under, and all of it at a file's ends: a quiet room's dips under -90 are its own; silence in every pause is the room, one edit among pauses that hold sound is not, however long, and silence at both ends only is no room", () => {
  const { silenceMask, silenceIn } = require(path.join(lib, "scan"));
  // 10 ms levels: words at -20 dB, pauses as given, a second of silence at
  // each end.
  const levels = (pause) => {
    const out = [];
    const push = (v, n) => {
      for (let i = 0; i < n; i++) out.push(typeof v === "function" ? v(out.length) : v);
    };
    push(-120, 100);
    for (let k = 0; k < 8; k++) {
      push((i) => -10 - (i % 31), 150);
      if (k < 7) push(pause(k), 40);
    }
    push(-120, 100);
    return Float32Array.from(out);
  };
  const room = (i) => -70 - (i % 5);
  // Ends only: masked, and the room is read in the pauses.
  const ends = silenceIn(levels(() => room));
  assert.ok(ends.silent && ends.silent[0] === 1 && ends.silent[ends.silent.length - 1] === 1);
  assert.equal(ends.room, null);
  // A quiet room whose 10 ms levels dip under -90 now and then: no mask.
  const dips = levels(() => (i) => (i % 9 === 0 ? -95 : -80));
  const quiet = silenceMask(dips);
  for (let i = 100; i < dips.length - 100; i++) assert.equal(quiet[i], 0, `frame ${i}`);
  // Digital silence in every pause, as a gate or a model leaves it: the room.
  assert.equal(silenceIn(levels(() => -120)).room, "between");
  // One long edit among pauses that hold the room: masked, no room.
  const edited = levels((k) => (k === 3 ? -120 : room));
  const long = Float32Array.from([...edited.slice(0, 900), ...new Float32Array(800).fill(-120), ...edited.slice(900)]);
  for (const x of [edited, long]) {
    const r = silenceIn(x);
    assert.equal(r.room, null);
    assert.ok(r.silent, "the edit is masked");
  }
});

test("a line of text to speech fades into the digital silence at its ends and dips toward it between its sounds; a recorded line padded with zeros sits on its room up to them, and one faded into them still sits on its room between its words", () => {
  const { fadesInto, dipsBetween, speech } = require(path.join(lib, "scan"));
  // 10 ms peaks: 0.2 s of zeros at each end, the line's first and last 30
  // ms at `edge`, and ten words of 0.15 s at -6 to -18 dBFS, each followed
  // by a gap of 60 ms as given.
  const peaks = ({ gap, edge }) => {
    const out = [];
    for (let i = 0; i < 20; i++) out.push(-120);
    for (let i = 0; i < 3; i++) out.push(edge);
    for (let k = 0; k < 10; k++) {
      for (let i = 0; i < 15; i++) out.push(-6 - ((i * 7) % 13));
      for (let i = 0; i < 6; i++) out.push(gap(k, i));
    }
    for (let i = 0; i < 3; i++) out.push(edge);
    for (let i = 0; i < 20; i++) out.push(-120);
    return Float32Array.from(out);
  };
  const read = (p) => {
    const levels = Float32Array.from(p, (v) => (v <= -100 ? -120 : v - 6));
    const sp = speech(levels, { silent: Uint8Array.from(p, (v) => (v <= -100 ? 1 : 0)) });
    const first = Math.floor(sp.spans[0].from / 0.01);
    const last = Math.ceil(sp.spans[sp.spans.length - 1].to / 0.01);
    return { fades: fadesInto(p, sp), dips: dipsBetween(p, first, last) };
  };
  // A model's line: its ends 60 dB and more under its words, a deep dip in
  // some gaps, softer sounds around it.
  assert.deepEqual(read(peaks({ edge: -75, gap: (k, i) => (i === 3 && k % 3 === 0 ? -80 : -45) })), { fades: true, dips: true });
  // A recorded line padded with zeros: its room, -45 dBFS, right up to them.
  assert.equal(read(peaks({ edge: -45, gap: () => -45 })).fades, false);
  // Faded into the zeros by an editor, still on its room between its words.
  assert.deepEqual(read(peaks({ edge: -75, gap: () => -45 })), { fades: true, dips: false });
});

test("a take's room is read in its quiet stretches between the first word and the last, as the middle of their levels, and only with none there before the first word or after the last", () => {
  const { takeRoom, speech } = require(path.join(lib, "scan"));
  // Words at -10 to -40 dB, two pauses of 0.4 s at -60 dB, and a tail of
  // 0.3 s that fades by 3 dB after the last word.
  const out = [];
  const push = (n, v) => {
    for (let i = 0; i < n; i++) out.push(typeof v === "function" ? v(i) : v);
  };
  push(200, (i) => -10 - (i % 31));
  push(40, (i) => -60 - (i % 3));
  push(200, (i) => -10 - (i % 31));
  push(40, (i) => -60 - (i % 3));
  push(200, (i) => -10 - (i % 31));
  push(30, (i) => -60 - i / 10);
  const levels = Float32Array.from(out);
  const r = takeRoom(levels, speech(levels));
  assert.equal(r.where, "between");
  assert.ok(Math.abs(r.level - -61) <= 1, String(r.level));
  assert.ok(r.runs.slice(0, 2).every((x) => x.between), JSON.stringify(r.runs));
  // With no pause between the words, the tail before the fade is read.
  const tail = Float32Array.from([...Array.from({ length: 600 }, (_, i) => -10 - (i % 31)), ...Array.from({ length: 60 }, (_, i) => -60 - (i % 3))]);
  const t = takeRoom(tail, speech(tail));
  assert.equal(t.where, "edges");
  assert.ok(Math.abs(t.level - -61) <= 1, String(t.level));
});

test("a fit's room is read in its lines' steady pauses at their quietest 1 or 2 %: a breath that swells and falls through 15 dB is no steady pause, nor is a soft sound that comes and goes, and a held tone louder than the room is never read", () => {
  const { fitRoom } = require(path.join(lib, "scan"));
  // Lines of words at -20 dB with a 0.5 s pause inside each, laid with the
  // fit's digital silence between them.
  const make = (pause) => {
    const out = [];
    const lines = [];
    for (let k = 0; k < 4; k++) {
      for (let i = 0; i < 30; i++) out.push(-120);
      const from = out.length * 0.01;
      for (let i = 0; i < 150; i++) out.push(-10 - (i % 31));
      for (let i = 0; i < 50; i++) out.push(pause(i));
      for (let i = 0; i < 150; i++) out.push(-10 - (i % 31));
      lines.push({ from, to: out.length * 0.01 });
    }
    for (let i = 0; i < 30; i++) out.push(-120);
    return { levels: Float32Array.from(out), lines };
  };
  const steady = make((i) => -62 - (i % 3));
  const a = fitRoom(steady.levels, steady.lines);
  assert.ok(a.known && Math.abs(a.room - -63) <= 1.5, JSON.stringify({ known: a.known, room: a.room }));
  // A breath in the pause, swelling from -70 dB to -55 and falling again.
  const breath = make((i) => -70 + 15 * Math.sin((Math.PI * i) / 50));
  assert.equal(fitRoom(breath.levels, breath.lines).known, false);
  // A soft sound that comes and goes by 12 dB every 0.1 s: no room either.
  const soft = make((i) => -50 - 12 * (Math.floor(i / 10) % 2));
  assert.equal(fitRoom(soft.levels, soft.lines).known, false);
  // Quiet enough to count as a quiet stretch, its 50 ms levels flat, but its
  // 10 ms levels swing through 10 dB, as a pause a strong hum fills does.
  const swing = make((i) => [-62, -62, -62, -52, -52][i % 5]);
  assert.equal(fitRoom(swing.levels, swing.lines).known, false);
  // A word's decay in the first and last 30 ms of a pause is left out of
  // what has to hold steady.
  const decays = make((i) => (i < 3 || i >= 47 ? -61 : [-62, -67.5, -65][i % 3]));
  assert.equal(fitRoom(decays.levels, decays.lines).known, true);
  // The room in some lines' pauses, a held tone 20 dB over it in the rest:
  // the room is read, never the tone.
  const tone = make((i) => -62 - (i % 3));
  for (let k = 0; k < tone.lines.length; k += 2) {
    const a = Math.round(tone.lines[k].from / 0.01) + 150;
    for (let i = a; i < a + 50; i++) tone.levels[i] = -42 - (i % 2);
  }
  const t = fitRoom(tone.levels, tone.lines);
  assert.ok(t.known && Math.abs(t.room - -63) <= 1.5, JSON.stringify({ known: t.known, room: t.room }));
});

test("with 0.2 to 0.6 s of pause, a 50 Hz line standing out both in the pauses and under the speech is a hum, the room under it read through its notches as without it, and a voice's own line at 100 Hz is none", async () => {
  const { hum } = require(path.join(lib, "scan"));
  const synth = require("./synth");
  // 7 s of speech with two pauses, of 0.3 and 0.4 s, in a quiet room.
  const spans = [[0.2, 3.0], [3.3, 5.0], [5.4, 6.9]];
  const runs = [{ from: 3.0, to: 3.3 }, { from: 5.0, to: 5.4 }];
  const take = (withHum, pitch = 120) => {
    const x = synth.voice(7.1, spans, { seed: 5, pitch });
    synth.addNoise(x, { level: 0.001, seed: 6 });
    if (withHum) synth.addHum(x, { base: 50, level: 0.0037, lines: [1, 3, 5, 9] });
    return new Raw({ data: x });
  };
  const found = await hum(take(true), null, runs, 7.1);
  assert.ok(found.found && found.both, JSON.stringify(found));
  assert.equal(found.base, 50);
  const plain = await hum(take(false), null, runs, 7.1);
  assert.equal(plain.found, false, JSON.stringify(plain));
  // The room under the hum, through notches on its lines, as the pauses'
  // own sound reads without it.
  const { levelIn } = require(path.join(lib, "scan"));
  const quiet = new Float32Array(48000 * 8);
  synth.addNoise(quiet, { level: 0.001, seed: 6 });
  const levels = [];
  for (let i = 0; i + 480 <= quiet.length; i += 480) {
    let e = 0;
    for (let j = i; j < i + 480; j++) e += quiet[j] * quiet[j];
    levels.push(10 * Math.log10(e / 480));
  }
  assert.ok(Math.abs(found.noise - levelIn(Float32Array.from(levels), runs)) <= 2, `${found.noise} against ${levelIn(Float32Array.from(levels), runs)}`);
  const low = await hum(take(false, 100), null, runs, 7.1);
  assert.equal(low.found, false, JSON.stringify(low));
  // A line in the pauses alone or under the speech alone is no hum.
  const partly = (where) => {
    const x = synth.voice(7.1, spans, { seed: 5 });
    synth.addNoise(x, { level: 0.001, seed: 6 });
    for (const [from, to] of where) synth.addHum(x, { base: 50, level: 0.0037, lines: [1], from, to });
    return new Raw({ data: x });
  };
  const inPauses = await hum(partly(runs.map((r) => [r.from, r.to])), null, runs, 7.1);
  assert.equal(inPauses.found, false, JSON.stringify(inPauses));
  const underWords = await hum(partly(spans), null, runs, 7.1);
  assert.equal(underWords.found, false, JSON.stringify(underWords));
  // A click in one of the pauses: the spectrum's floor is mean power and
  // rises with it, the middle of the levels through the notches does not.
  const click = () => {
    const x = synth.voice(7.1, spans, { seed: 5 });
    synth.addNoise(x, { level: 0.001, seed: 6 });
    synth.addHum(x, { base: 50, level: 0.0037, lines: [1, 3, 5, 9] });
    const rnd = synth.random(7);
    for (let i = Math.round(3.1 * 48000); i < Math.round(3.14 * 48000); i++) x[i] += 0.008 * (rnd() * 2 - 1);
    return new Raw({ data: x });
  };
  const c = await hum(click(), null, runs, 7.1);
  assert.ok(c.found && c.both, JSON.stringify(c));
  assert.ok(Math.abs(c.noise - levelIn(Float32Array.from(levels), runs)) <= 3, `${c.noise} against ${levelIn(Float32Array.from(levels), runs)}`);
});

test("two clear lines far up the multiples of 50 Hz and a faint one on it are no hum, as notes of music landing there are not: one of the clear lines is the first, second or third (rule 10, E5 on 4.4.2)", () => {
  const { humPieces } = require(path.join(lib, "scan"));
  const synth = require("./synth");
  const piece = (seconds, seed, lines) => {
    const x = new Float32Array(Math.round(seconds * 48000));
    synth.addNoise(x, { level: 0.001, seed });
    for (const [hz, amp] of lines) for (let i = 0; i < x.length; i++) x[i] += amp * Math.sin((2 * Math.PI * hz * i) / 48000);
    return x;
  };
  const notes = [[49.9, 0.00009], [399.9, 0.03], [699.1, 0.004]];
  assert.equal(humPieces([piece(0.5, 31, notes), piece(0.45, 32, notes)], { fromPauses: true }).found, false);
  // The same two clear lines over a clear line on 100 Hz are a hum.
  const hum = [[100, 0.004], [399.9, 0.03], [699.1, 0.004]];
  assert.equal(humPieces([piece(0.5, 33, hum), piece(0.45, 34, hum)], { fromPauses: true }).found, true);
});

test("a line on 50 Hz standing out under the speech and not out of the sound in the pauses, a broad noise there, is no hum both ways (rule 10)", () => {
  const { bothWays } = require(path.join(lib, "scan"));
  const synth = require("./synth");
  const piece = (seconds, seed, hum) => {
    const x = new Float32Array(Math.round(seconds * 48000));
    synth.addNoise(x, { level: 0.05, seed });
    if (hum) synth.addHum(x, { base: 50, level: 0.03, lines: [1] });
    return x;
  };
  const pauses = [piece(0.3, 11, false), piece(0.4, 12, false)];
  const speech = Array.from({ length: 8 }, (_, k) => piece(1, 20 + k, true));
  assert.equal(bothWays(pauses, speech), null);
  // In the pauses as well it is one.
  const held = bothWays([piece(0.3, 13, true), piece(0.4, 14, true)], speech);
  assert.ok(held && held.found && held.base === 50, JSON.stringify(held));
});

test("a fit's mark says when its take had music under the voice and when it was not cleaned, and a mark without them, or with other text after its lines, reads as before", () => {
  const { markTail, markRead } = require(path.join(lib, "ffmpeg"));
  const head = "voiceoverfit fit: the voice alone, on the timeline of its cues";
  const lines = [{ from: 0.2, to: 2.5 }, { from: 3.4, to: 7.6 }];
  const mark = head + markTail({ lines, skipped: ["hum"], bed: true, cleaned: false });
  assert.equal(mark, `${head}; lines at 0.20-2.50, 3.40-7.60; left out on request: hum; music or another sound under the voice; not cleaned`);
  assert.deepEqual(markRead(mark), { lines, skipped: ["hum"], bed: true, cleaned: false, head });
  assert.deepEqual(markRead(`${head}; lines at 0.20-2.50`), { lines: [{ from: 0.2, to: 2.5 }], skipped: [], bed: false, cleaned: true, head });
  const other = markRead(`${head}; lines at 0.20-2.50 and more`);
  assert.equal(other.lines, null);
  assert.equal(other.cleaned, true);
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

test("clean's notes speak of the room check reads: not quiet only under 45 dB from the voice, a fit's track with no steady pause and one whose take had music each have their own, and none asks a line of text to speech for a room", () => {
  const { settings } = require(path.join(lib, "clean"));
  const base = (over) => ({ map: { pan: "" }, info: { audio: { channels: 1 } }, speech: { voice: -20, pauses: [] }, hum: { found: false }, sibilance: null, runs: [], bed: null, roomKnown: true, noise: -66, ...over });
  // 46 dB under the voice, no stretch to learn from: no note.
  assert.deepEqual(settings(base({ noise: -66 })).notes, []);
  // 40 dB under: the room is not quiet.
  assert.match(settings(base({ noise: -60 })).notes.join(" "), /^The room is not quiet, but no pause in the take is long enough to learn its sound from/);
  // No pause at all: worded for a recording and a line of text to speech alike.
  assert.match(settings(base({ noise: -40, roomKnown: false })).notes.join(" "), /A recording with any near silence trimmed off its start and end, and a second of the room's own sound kept before the first word, can be cleaned of it; silence an editor puts there does not help, and a line of text to speech has no room to take out\.$/);
  // A fit's take or line file whose pauses check reads one of 0.25 s or
  // more in, the room read in none: no more than that the room tone is not
  // measured (D18). A clean gives that by its own longest pause row.
  const swells = base({ noise: -40, roomKnown: false, spoken: { pauses: [{ from: 2.4, to: 2.8 }] } });
  assert.match(settings(swells, { fit: true }).notes.join(" "), /^The room tone is not measured, so no noise reduction ran\. A recording with any near silence trimmed off/);
  assert.match(settings(swells).notes.join(" "), /^No pause between the words is long enough to hear the room in or learn its sound from/);
  assert.match(settings(base({ noise: -40, roomKnown: false, spoken: { pauses: [{ from: 2.4, to: 2.64 }] } }), { fit: true }).notes.join(" "), /^No pause between the words is long enough to hear the room in or learn its sound from/);
  // A fit's track whose lines hold no steady pause.
  assert.deepEqual(settings(base({ noise: -40, roomKnown: false, lines: { known: false }, fit: { files: false, by: "cues.json", taken: -60 } })).notes, ["No pause inside a line here is long enough to learn the room's sound from, so no noise reduction ran."]);
  // A fit's track whose take had music under the voice.
  const music = settings(base({ noise: -40, roomKnown: false, bed: { below: null, byFit: true }, lines: { known: false }, fit: {} })).notes;
  assert.deepEqual(music, ["The fit found music or another sound under the voice in the take, so no noise was taken out, which would take that sound down wherever it is soft. Whether a hum is under that sound cannot be told, so none was notched out."]);
});

test("the hum search's floor is read in the stretches between the words when there are any, so a quieter stretch after the last word does not pull it down", async () => {
  const { hum } = require(path.join(lib, "scan"));
  const synth = require("./synth");
  // A second of a room at about -50 dBFS between the words, and four
  // seconds of a room 20 dB under it after the last word.
  const x = new Float32Array(48000 * 7);
  const room = synth.addNoise(new Float32Array(48000), { level: 0.003, seed: 9 });
  x.set(room, 48000);
  const tail = synth.addNoise(new Float32Array(48000 * 4), { level: 0.0003, seed: 10 });
  x.set(tail, 48000 * 3);
  const rms = 10 * Math.log10(room.reduce((s, v) => s + v * v, 0) / room.length);
  const runs = [{ from: 1, to: 2, between: true }, { from: 3, to: 7, between: false }];
  const h = await hum(new Raw({ data: x }), null, runs, 7);
  assert.ok(Math.abs(h.noise - rms) <= 2, `${h.noise} against ${rms}`);
  // With no stretch between the words, the stretch there is, is the floor.
  const edges = await hum(new Raw({ data: x }), null, [{ from: 3, to: 7, between: false }], 7);
  assert.ok(edges.noise <= rms - 15, `${edges.noise} against ${rms}`);
});

test("check's fix after a clean or a fit whose noise reduction left the room no quieter says that, never that it took the room down", () => {
  const { checkMarkdown } = require(path.join(lib, "voice-check"));
  const md = (madeBy) =>
    checkMarkdown({
      file: "voice.wav",
      path: "voice.wav",
      pass: false,
      warnings: [],
      failed: ["room tone"],
      audio: { seconds: 10, channels: 1, sampleRate: 48000, clipping: { places: 0, first: [] } },
      timeline: null,
      madeBy,
      checks: [
        { key: "speech", name: "voice", status: "info", expected: "", found: "70 % of the track is speech, in 5 stretches" },
        { key: "room", name: "room tone", status: "fail", expected: "45 dB or more under the voice", found: "-31 dBFS, 15 dB under the voice" },
      ],
    });
  assert.match(md({ by: "clean", skipped: [], denoised: true, roomDown: 0.3 }), /The room tone is loud under the voice, and the noise reduction of `voiceoverfit clean` left it as loud as it was: a quieter room does more, or a speech model made for it\./);
  assert.match(md({ by: "fit", skipped: [], denoised: true, roomDown: -0.4 }), /The room tone is loud under the voice, and the fit's noise reduction left it as loud as it was: a quieter room does more, or a speech model made for it\./);
  // No number where the fit's VOICE.md gives the room before and after in
  // a row, a dB from the drop rounded alone; one for line files, whose
  // VOICE.md gives the drop in its step (v7 round, item 5).
  assert.match(md({ by: "fit", skipped: [], denoised: true, roomDown: 6.2 }), /The room tone is loud under the voice after the fit took it down: what is left needs a quieter room, or a speech model made for it\./);
  assert.match(md({ by: "fit", lineFiles: true, skipped: [], denoised: true, roomDown: 6.2 }), /The room tone is loud under the voice after the fit took it down by up to 6 dB: what is left needs a quieter room, or a speech model made for it\./);
});

test("a words file's times are milliseconds when they are all whole numbers and its middle word lasts 20 or more, as AssemblyAI writes them, whatever the take's length: a take with a silent tail after its words, and a session's words for a take cut from its start", () => {
  // AssemblyAI's words of a take whose speech ends at 12 s, and of a minute's
  // session, in whole milliseconds under plain start and end keys.
  const take = readWords(write("aai-take.json", { language_code: "en_us", words: Array.from({ length: 20 }, (_, i) => ({ text: "word", start: 500 + i * 550, end: 900 + i * 550 })) }));
  assert.equal(take.unit, "ms");
  assert.ok(Math.abs(take.words[19].end - 11.35) < 1e-9, String(take.words[19].end));
  const session = readWords(write("aai-session.json", { words: Array.from({ length: 100 }, (_, i) => ({ text: "word", start: 400 + i * 600, end: 800 + i * 600 })) }));
  assert.equal(session.unit, "ms");
  assert.ok(Math.abs(session.words[99].end - 60.2) < 1e-9, String(session.words[99].end));
  // Whole seconds, as a coarse model times them: each word 1 long.
  const whole = readWords(write("whole-seconds-2.json", { words: Array.from({ length: 40 }, (_, i) => ({ word: "word", start: i, end: i + 1 })) }));
  assert.equal(whole.unit, "s");
  assert.equal(whole.words[39].end, 40);
});

test("digital silence weighed against every quiet stretch of a take: a mute in a take that starts with its room is an edit, in a dense take with no quiet stretch one or two are edits unless the voice fades into them, three are a gate's, and dropouts cut out of its words do not outvote the pauses that hold its room (A12, A19, A20)", () => {
  const { silenceIn } = require(path.join(lib, "scan"));
  const word = (n) => Array.from({ length: n }, (_, i) => -10 - (i % 31));
  const mute = (n) => new Array(n).fill(-120);
  const room = (n, at = -60) => Array.from({ length: n }, (_, i) => at - (i % 3));
  const make = (parts) => {
    const levels = Float32Array.from(parts.flat());
    return { levels, peaks: Float32Array.from(levels, (v) => (v <= -100 ? -120 : v + 6)) };
  };
  const read = ({ levels, peaks }) => silenceIn(levels, null, peaks);
  // A second of its room before the first word, no pause, one mute.
  const lead = read(make([room(100), word(300), mute(40), word(300)]));
  assert.equal(lead.room, null);
  assert.ok(lead.silent, "the mute is masked");
  // A dense take with no quiet stretch of its own: one or two mutes are edits.
  assert.equal(read(make([word(400), mute(40), word(400)])).room, null);
  assert.equal(read(make([word(300), mute(40), word(300), mute(40), word(300)])).room, null);
  // Three, as a gate leaves them, are the room.
  assert.equal(read(make([word(300), mute(40), word(300), mute(40), word(300), mute(40), word(300)])).room, "between");
  // One the voice fades into, as a model's does: 55 dB under its peaks next to it.
  const fade = make([word(400), mute(40), word(400)]);
  fade.peaks.fill(-75, 397, 400);
  fade.peaks.fill(-75, 440, 443);
  assert.equal(read(fade).room, "between");
  // Sixteen dropouts in words, eight pauses that hold the room: not the room.
  const parts = [];
  for (let k = 0; k < 8; k++) parts.push(word(120), mute(20), word(120), mute(20), word(120), room(40));
  assert.equal(read(make(parts)).room, null);
  // Every pause silent but one or two a gate let a sound through in: the room.
  const gated = [];
  for (let k = 0; k < 8; k++) gated.push(word(150), k === 3 ? room(40) : mute(40));
  gated.push(word(150));
  assert.equal(read(make(gated)).room, "between");
});

test("a fit's track has its speech read against the room its lines hold, not against the quietest 5 % of its sound, where the room is less of it than that (rule 7, H3)", async () => {
  const { analyse } = require(path.join(lib, "clean"));
  const synth = require("./synth");
  // Four lines of 8 s with digital silence between them, a steady pause of
  // 0.27 s in each, 3.4 % of the sound, and a soft sound under the words
  // alone that stops in the pause, so the quietest 5 % is that sound.
  const x = new Float32Array(Math.round(34.5 * 48000));
  const lines = [];
  for (let k = 0; k < 4; k++) {
    const from = 0.5 + k * 8.5;
    const v = synth.voice(8, [[0, 3.865], [4.135, 8]], { seed: 160 + k });
    const rnd = synth.random(180 + k);
    for (let i = 0; i < v.length; i++) if (i < 3.865 * 48000 || i >= 4.135 * 48000) v[i] += 0.008 * (rnd() * 2 - 1);
    synth.addNoise(v, { level: 0.0003, seed: 170 + k });
    x.set(v, Math.round(from * 48000));
    lines.push({ from, to: from + 8 });
  }
  const file = path.join(dir, "fit-speech-against-room.wav");
  synth.wav(file, [x]);
  const a = await analyse(file, { fit: { lines, room: null, hum: null, bed: false } });
  assert.equal(a.roomKnown, true);
  assert.ok(Math.abs(a.speech.room - a.noise) <= 3, `speech ${a.speech.room} against the room ${a.noise}`);
});

test("a fit's track whose lines hold a loud room and, 8 dB under it, a hum heard under the words alone has its room read in the lines' pauses, which the hum fills by under a dB, while a hum about as loud as those pauses fills them (rule 7, I4, the sixth fix round)", async () => {
  const { analyse } = require(path.join(lib, "clean"));
  const synth = require("./synth");
  // Four lines of 8 s with digital silence between them, two of them with
  // a pause of 0.3 s, too little to hear a hum in, all over white noise 17
  // dB under the voice and a hum on 150 and 200 Hz, as a machine's lines
  // under a loud room are.
  const make = (name, hum) => {
    const x = new Float32Array(Math.round(34.5 * 48000));
    const lines = [];
    for (let k = 0; k < 4; k++) {
      const from = 0.5 + k * 8.5;
      const v = synth.voice(8, k < 2 ? [[0, 4], [4.3, 8]] : [[0, 8]], { seed: 640 + k });
      synth.addNoise(v, { level: 0.03, seed: 650 + k });
      synth.addHum(v, { base: 50, lines: [3, 4], level: hum });
      x.set(v, Math.round(from * 48000));
      lines.push({ from, to: from + 8 });
    }
    const file = path.join(dir, `${name}.wav`);
    synth.wav(file, [x]);
    return analyse(file, { fit: { lines, room: null, hum: null, bed: false } });
  };
  const said = (a) => JSON.stringify({ found: a.hum.found, fromPauses: a.hum.fromPauses, hum: a.hum.level, noise: a.noise, known: a.roomKnown });
  const a = await make("fit-loud-room-weak-hum", 0.02);
  assert.ok(a.hum.found && !a.hum.fromPauses && a.noise - a.hum.level >= 6, said(a));
  assert.equal(a.roomKnown, true, said(a));
  assert.equal(a.lines.hummed, false, said(a));
  const b = await make("fit-loud-hum", 0.05);
  assert.ok(b.hum.found && !b.hum.fromPauses && b.noise - b.hum.level < 6, said(b));
  assert.equal(b.roomKnown, false, said(b));
});

test("clean's After, where the room was read through a hum's notches, is the lowest of the level, the spectrum's floor and the notch reading, and no higher than the level (rule 14)", async () => {
  const { roomAfter } = require(path.join(lib, "clean"));
  const synth = require("./synth");
  const x = new Float32Array(48000 * 5);
  synth.addNoise(x, { level: 0.002, seed: 150 });
  const spans = [{ from: 1, to: 1.7, between: true }, { from: 3, to: 3.7, between: true }];
  const a = { roomKnown: true, bed: null, runs: spans, duration: 5, map: null, absent: null, silence: null, hum: { found: true, hz: 50, spans, harmonics: [{ k: 1 }, { k: 2 }, { k: 3 }] } };
  const after = await roomAfter(a, { raw: new Raw({ data: x }), levels: new Float32Array(500).fill(-70) });
  assert.ok(after <= -69.5, String(after));
});

test("a line is placed by the room it was cut with, so soft words at or under the line's own quietest 5 % still count as speech (rule 15)", async () => {
  const { place } = require(path.join(lib, "place"));
  const synth = require("./synth");
  const audio = synth.voice(5.5, [[0.02, 5.48]], { seed: 190 });
  // Soft words at the start, 20 dB under the rest.
  for (let i = 0; i < 0.5 * 48000; i++) audio[i] *= 0.1;
  // And a sound under all of it that fills the gaps between the words, so
  // the line's own quietest 5 % is that sound, about as loud as those words.
  synth.addNoise(audio, { level: 0.02, seed: 191 });
  const against = (room) => place([{ n: 1, time: 5, audio, maxSpeed: 1.1, ...(room === null ? {} : { room }) }], { end: null });
  const [own] = await against(null);
  const [cut] = await against(-70);
  assert.ok(cut.head <= 0.1, String(cut.head));
  assert.ok(own.head >= 0.3, String(own.head));
});

test("the room beside the hum search's reading: through a hum's notches only when that is lower than the level, the spectrum's floor of 0.6 s of pause when it is under the level plus 3 dB, and else the level (rule 5, G15)", () => {
  const { floorWith } = require(path.join(lib, "clean"));
  const spans = [{ from: 1, to: 2 }];
  assert.equal(floorWith({ noise: -40, spans, fromPauses: true }, -50), -50);
  assert.equal(floorWith({ noise: -60, spans, fromPauses: true }, -50), -60);
  assert.equal(floorWith({ noise: -48, fromPauses: true }, -50), -48);
  assert.equal(floorWith({ noise: -40, fromPauses: true }, -50), -47);
  assert.equal(floorWith({ noise: -60, fromPauses: false }, -50), -50);
  assert.equal(floorWith({ noise: null, fromPauses: true }, -50), -50);
});

test("digital silence at both ends of a line is its room only where the line has no quiet stretch of sound and its voice fades into the silence and dips toward it between its sounds (rule 4, B3, A13)", () => {
  const { silenceIn } = require(path.join(lib, "scan"));
  const word = (n, by = 0) => Array.from({ length: n }, (_, i) => -10 - by - (i % 31));
  const mute = (n) => new Array(n).fill(-120);
  const make = (parts) => {
    const levels = Float32Array.from(parts.flat());
    return { levels, peaks: Float32Array.from(levels, (v) => (v <= -100 ? -120 : v + 6)) };
  };
  const line = (parts, ...marks) => {
    const m = make(parts);
    for (const mark of marks) mark(m.peaks);
    return silenceIn(m.levels, null, m.peaks);
  };
  const fades = (p, at = -75) => {
    p.fill(at, 30, 33);
    p.fill(at, p.length - 33, p.length - 30);
  };
  const dips = (at) => (p) => {
    for (let i = 50; i < p.length - 50; i += 40) p[i] = at;
  };
  const words = [mute(30), word(800), mute(30)];
  // A model's line: it fades into the silence and dips toward it.
  const model = line(words, fades, dips(-70));
  assert.equal(model.room, "ends");
  assert.equal(model.silent, null);
  // A recorded line padded with zeros: its sound stops at them, however it dips.
  assert.equal(line(words, dips(-70)).room, null);
  // Faded into them by an editor: its pauses never dip, not by the 8 dB here.
  assert.equal(line(words, fades, dips(-41)).room, null);
  // A quiet stretch of sound of its own is the room, faded and dipping or not.
  const held = Array.from({ length: 60 }, (_, i) => -60 - (i % 3));
  assert.equal(line([mute(30), word(400), held, word(400), mute(30)], fades, dips(-70)).room, null);
  // A voice so quiet that 55 dB under it is under -85 dBFS fades to that.
  assert.equal(line([mute(30), word(800, 31), mute(30)], (p) => fades(p, -87), dips(-80)).room, "ends");
});

test("a stretch of the room before the first word and after the last counts against the mutes between the words, as many of them as of the mutes, whatever the voice does between its sounds (rule 3)", () => {
  const { silenceIn } = require(path.join(lib, "scan"));
  const word = (n) => Array.from({ length: n }, (_, i) => -10 - (i % 31));
  const mute = (n) => new Array(n).fill(-120);
  const room = (n) => Array.from({ length: n }, (_, i) => -60 - (i % 3));
  const levels = Float32Array.from([room(100), word(300), mute(40), word(300), mute(40), word(300), room(100)].flat());
  const peaks = Float32Array.from(levels, (v) => (v <= -100 ? -120 : v + 6));
  for (let i = 150; i < peaks.length - 150; i += 40) if (peaks[i] > -100) peaks[i] = -70;
  assert.equal(silenceIn(levels, null, peaks).room, null);
});

test("a fit's lines have digital silence for their room only as a take's would, and never where the fit's cues.json gives the room in dBFS; a steady pause of exactly 0.25 s holds (A12, B4, H9, rule 7)", () => {
  const { fitRoom } = require(path.join(lib, "scan"));
  const word = (n) => Array.from({ length: n }, (_, i) => -10 - (i % 31));
  const make = (mutes, pause = 0) => {
    const out = [];
    const lines = [];
    for (let k = 0; k < 3; k++) {
      for (let i = 0; i < 30; i++) out.push(-120);
      const from = out.length * 0.01;
      out.push(...word(200));
      for (let m = 0; m < mutes; m++) out.push(...new Array(20).fill(-120), ...word(100));
      if (pause) out.push(...Array.from({ length: pause }, (_, i) => -62 - (i % 3)), ...word(100));
      lines.push({ from, to: out.length * 0.01 });
    }
    for (let i = 0; i < 30; i++) out.push(-120);
    const levels = Float32Array.from(out);
    return { levels, lines, peaks: Float32Array.from(levels, (v) => (v <= -100 ? -120 : v + 6)) };
  };
  // The voice falls away toward them, as a gate shuts on a word's end.
  const falling = (x) => {
    for (let i = 3; i < x.peaks.length; i++) if (x.levels[i] <= -100 && x.levels[i - 1] > -100) x.peaks.fill(-60, i - 3, i);
    return x;
  };
  // Three mutes in a line of no steady pause: a gate's, unless the fit says.
  const m = falling(make(1));
  assert.equal(fitRoom(m.levels, m.lines, { peaks: m.peaks }).known, true);
  assert.equal(fitRoom(m.levels, m.lines, { peaks: m.peaks, given: -48 }).known, false);
  assert.equal(fitRoom(m.levels, m.lines, { peaks: m.peaks, given: -48 }).room, null);
  assert.equal(fitRoom(m.levels, m.lines, { peaks: m.peaks, given: -120 }).room, -120);
  // One mute with no steady pause, or a copy away from cues.json: an edit.
  const one = make(0);
  one.levels.fill(-120, 80, 100);
  one.peaks.fill(-120, 80, 100);
  assert.equal(fitRoom(one.levels, one.lines, { peaks: one.peaks }).known, false);
  // A steady pause of 0.25 s is one; of 0.24 s it is too short to tell.
  const held = make(0, 25);
  assert.equal(fitRoom(held.levels, held.lines).known, true);
  const short = make(0, 24);
  assert.equal(fitRoom(short.levels, short.lines).known, false);
});

test("the room at a take's edges: a fade is no room, a steady stretch is, and a track whose clean read the room at its edges keeps being read there, a soft sound in a pause or not (E12, A10, A21)", () => {
  const { takeRoom, speech } = require(path.join(lib, "scan"));
  const word = (n) => Array.from({ length: n }, (_, i) => -10 - (i % 31));
  // No pause between the words, and a fade from -46 to -71 dB at the end.
  const fade = Float32Array.from([...word(1500), ...Array.from({ length: 36 }, (_, i) => -46 - i * 0.7)]);
  const f = takeRoom(fade, speech(fade));
  assert.equal(f.known, false, JSON.stringify(f));
  // A steady second of the room before the first word.
  const lead = Float32Array.from([...Array.from({ length: 100 }, (_, i) => -60 - (i % 3)), ...word(1500)]);
  const l = takeRoom(lead, speech(lead));
  assert.equal(l.where, "edges");
  assert.ok(Math.abs(l.level - -61) <= 1, String(l.level));
  // The 0.3 s of it clean keeps, and one pause that holds a soft sound:
  // read between the words, unless its clean said it read the room at the edges.
  const kept = Float32Array.from([...Array.from({ length: 30 }, (_, i) => -62 - (i % 3)), ...word(400), ...Array.from({ length: 60 }, (_, i) => -50 - (i % 3)), ...word(400)]);
  assert.equal(takeRoom(kept, speech(kept)).where, "between");
  const k = takeRoom(kept, speech(kept), { roomAt: "edges" });
  assert.equal(k.where, "edges", JSON.stringify(k.runs));
  assert.ok(Math.abs(k.level - -63) <= 1, String(k.level));
});

test("digital silence read on the peaks as decoded takes in the frames a high-pass rings on into zeros, so they lengthen no quiet stretch before them (A13)", () => {
  const { silenceMask } = require(path.join(lib, "scan"));
  const levels = Float32Array.from([...Array.from({ length: 200 }, (_, i) => -10 - (i % 31)), -44, -53, -61, -70, -77, -88, ...new Array(100).fill(-120)]);
  const peaks = Float32Array.from(levels, (v, i) => (i >= 200 ? -120 : v + 6));
  const mask = silenceMask(levels, null, peaks);
  for (let i = 200; i < 206; i++) assert.equal(mask[i], 1, `frame ${i}`);
  assert.equal(mask[199], 0);
});

test("a take's own quiet is read by each stretch's level, wherever it lies, however far over the rest of the take's room (G4, G11)", () => {
  const { ownQuiet } = require(path.join(lib, "scan"));
  const word = (n) => Array.from({ length: n }, (_, i) => -10 - (i % 31));
  const pause = (n, at) => Array.from({ length: n }, (_, i) => at - (i % 3));
  const levels = Float32Array.from([...word(300), ...pause(50, -70), ...word(300), ...pause(50, -47), ...word(300), ...pause(50, -47), ...word(300)]);
  const found = ownQuiet(levels, -32);
  assert.equal(found.length, 3, JSON.stringify(found));
  assert.ok(Math.abs(found[0].level - -71) <= 1.5, JSON.stringify(found));
  assert.ok(found.slice(1).every((r) => Math.abs(r.level - -48) <= 1.5), JSON.stringify(found));
  // A stretch over the limit, as a soft word is, is no quiet of its own.
  const louder = Float32Array.from([...word(300), ...pause(50, -30), ...word(300)]);
  assert.deepEqual(ownQuiet(louder, -32), []);
});

test("a hum under the speech alone is found block by block, where it is, and reported from where it is heard; a voice alone has none (G12)", async () => {
  const { humInBlocks } = require(path.join(lib, "scan"));
  const synth = require("./synth");
  const spans = [];
  for (let t = 0.4; t < 38; t += 3.5) spans.push({ from: t, to: t + 2.8 });
  const take = (hum, seed) => {
    const x = synth.voice(40, spans.map((s) => [s.from, s.to]), { seed });
    if (hum) synth.humPart(x, { from: 26, base: 50, level: 0.006, lines: [1, 2, 3] });
    return new Raw({ data: x });
  };
  const found = await humInBlocks(take(true, 21), null, spans);
  assert.ok(found && found.found, JSON.stringify(found));
  assert.equal(found.base, 50);
  assert.ok(found.part && found.part.words && found.part.from >= 22 && found.part.to >= 33, JSON.stringify(found.part));
  assert.equal(await humInBlocks(take(false, 21), null, spans), null);
});

test("a hum under -80 dBFS heard in little pause is no hum to speak of (G6, the both-ways test)", () => {
  const { bothWays } = require(path.join(lib, "scan"));
  const tone = (seconds, level) => Float32Array.from({ length: Math.round(seconds * 48000) }, (_, i) => level * Math.sin((2 * Math.PI * 50 * i) / 48000));
  assert.equal(bothWays([tone(0.5, 3e-5)], [tone(4.5, 3e-5)]), null);
  assert.ok(bothWays([tone(0.5, 3e-3)], [tone(4.5, 3e-3)]), "a hum over -80 dBFS is one");
});

test("clean's notes say what became of a loud room once that is known, name pauses too uneven to learn from, and give what a fit found of a hum under music; a sound under the words is said whatever the room's status (A16, A17, E11, E3)", () => {
  const { settings, denoised } = require(path.join(lib, "clean"));
  const base = (over) => ({ map: { pan: "" }, info: { audio: { channels: 1 } }, speech: { voice: -20, pauses: [] }, hum: { found: false }, sibilance: null, runs: [], bed: null, roomKnown: true, noise: -66, ...over });
  // A loud room the noise reduction leaves as it was.
  const loud = settings(base({ noise: -40, runs: [{ from: 3, to: 4, between: true }] }));
  assert.match(loud.notes[0], /^The room is loud, 20 dB under the voice\. If that is music or another sound under the voice/);
  loud.done = denoised(loud, 0.4);
  assert.equal(loud.notes[0], "The room is loud, 20 dB under the voice, and the noise reduction left it as it was.");
  // Taken down by 8 dB: the note stands.
  const down = settings(base({ noise: -40, runs: [{ from: 3, to: 4, between: true }] }));
  down.done = denoised(down, 8);
  assert.match(down.notes[0], /--skip denoise/);
  // A pause of 0.6 s too uneven to learn from.
  const uneven = settings(base({ noise: -55, speech: { voice: -20, pauses: [{ from: 1, to: 1.6 }] } }));
  assert.deepEqual(uneven.notes, ["The room is not quiet, but the take's pauses are too uneven to learn its sound from, as under a strong low rumble, so no noise was taken out."]);
  assert.equal(uneven.uneven, true);
  // The fit notched a hum out under the music, and left one in.
  const fitted = (hum) => settings(base({ noise: -40, roomKnown: false, bed: { below: null, byFit: true }, lines: { known: false }, fit: { hum } })).notes.join(" ");
  assert.match(fitted({ base: 50, notched: true }), /The fit notched out the hum it found under that sound\.$/);
  assert.match(fitted({ base: 50, notched: false }), /The fit found a hum under that sound and left it in on request/);
  assert.match(fitted(null), /Whether a hum is under that sound cannot be told/);
  // A sound far over the quiet between the words: said, and with no
  // noise reduction that it stays.
  const under = settings(base({ noise: -79, underWords: { level: -40 } }));
  assert.match(under.notes.join(" "), /^A sound sits under the words at about -40 dBFS, 20 dB under the voice, while the quiet between them reads -79 dBFS\. If that is music or another sound under the voice and not a room, no noise reduction ran, so it stays\.$/);
});

test("a hum's fundamental is read off its low lines, however many of a voice's lines far up the scale sit near its multiples (the hum over line files together)", () => {
  const { humPieces } = require(path.join(lib, "scan"));
  // Lines at 50, 100 and 150 Hz, and two a voice can have by chance near
  // multiples of a fundamental a third of a hertz higher, 11 and 20 up.
  const noise = () => {
    let s = 1234;
    return () => {
      s = (s * 16807) % 2147483647;
      return s / 2147483647 - 0.5;
    };
  };
  const rnd = noise();
  const piece = () => Float32Array.from({ length: 48000 }, (_, i) => {
    const t = i / 48000;
    return 0.02 * Math.sin(2 * Math.PI * 50.01 * t) + 0.002 * Math.sin(2 * Math.PI * 100.17 * t + 1) + 0.002 * Math.sin(2 * Math.PI * 150.02 * t + 2) + 0.0015 * Math.sin(2 * Math.PI * 552.98 * t + 3) + 0.0012 * Math.sin(2 * Math.PI * 1005.98 * t + 4) + 0.0002 * rnd();
  });
  const h = humPieces(Array.from({ length: 10 }, piece), { fromPauses: false });
  assert.ok(h.found, JSON.stringify(h));
  assert.equal(h.base, 50);
  assert.ok(Math.abs(h.hz - 50.01) <= 0.05, String(h.hz));
});

test("the noise reduction over line files gives its drop in one step, as far as it is known (I4)", () => {
  const { denoiseAcross } = require(path.join(lib, "voice-fit"));
  assert.equal(denoiseAcross([14.2, 8.1]), "Took the room noise down by 8 to 14 dB.");
  assert.equal(denoiseAcross([8.1, 8.2]), "Took the room noise down by 8 dB.");
  assert.equal(denoiseAcross([12, 0.3]), "Took the room noise down by 12 dB, and in one line file the room tone is no quieter after it.");
  assert.equal(denoiseAcross([0.3, 0.1]), "Ran noise reduction, but the room tone is no quieter after it in any line file.");
  assert.equal(denoiseAcross([null]), "Ran noise reduction on the line files.");
});

test("a weak line far up the multiples, a voice's own, neither pulls a hum's fundamental off its low lines nor pushes them out, and the hum's level is its own (rule 10, G2)", () => {
  const { humPieces, levelOfLines } = require(path.join(lib, "scan"));
  const random = () => {
    let s = 12345;
    return () => {
      s = (s * 16807) % 2147483647;
      return s / 2147483647;
    };
  };
  const pieces = (tone, level) => {
    const rnd = random();
    const out = [];
    let at = 0;
    for (let k = 0; k < 6; k++) {
      const x = new Float32Array(48000);
      for (let i = 0; i < x.length; i++) {
        const t = (at + i) / 48000;
        let v = Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd()) * 10 ** (-74 / 20);
        for (const [f, l] of [[50, -44], [100, -47], [150, -50]]) v += 10 ** (l / 20) * Math.SQRT2 * Math.sin(2 * Math.PI * f * t);
        if (tone) v += 10 ** (level / 20) * Math.SQRT2 * Math.sin(2 * Math.PI * tone * t);
        x[i] = v;
      }
      out.push(x);
      at += 48000 * 3.3;
    }
    return out;
  };
  for (const [tone, level] of [[0, 0], [802.2, -84], [351, -84], [648, -84], [402, -80]]) {
    const h = humPieces(pieces(tone, level), { fromPauses: true });
    assert.ok(h.found, `${tone} Hz: ${JSON.stringify(h)}`);
    assert.deepEqual(h.harmonics.map((x) => x.k), [1, 2, 3], `${tone} Hz: ${JSON.stringify(h.harmonics)}`);
    assert.ok(Math.abs(h.hz - 50) < 0.05, `${tone} Hz: ${h.hz}`);
  }
  // The low lines count, and those higher up that stand out clearly.
  assert.equal(levelOfLines([{ k: 1, power: 1, rise: 30 }, { k: 4, power: 2, rise: 9 }, { k: 16, power: 100, rise: 10 }, { k: 5, power: 8, rise: 15 }]), 11);
});

test("a low line near the fundamental stays though it reads a few tenths of a hertz off, and a line higher up only when it sits on it (rule 10)", () => {
  const { humPieces } = require(path.join(lib, "scan"));
  const tones = (list) => Array.from({ length: 8 }, (_, p) => Float32Array.from({ length: 48000 }, (_, i) => {
    const t = i / 48000 + p * 3.3;
    return list.reduce((s, [f, a]) => s + a * Math.sin(2 * Math.PI * f * t + f), 0) + ((i * 7919 * (p + 3)) % 1000) * 1e-8;
  }));
  // 100.35 Hz, near but not on: read under the speech a line can be so far off.
  const h = humPieces(tones([[50, 0.01], [100.35, 0.003], [150, 0.005]]), { fromPauses: false });
  assert.deepEqual(h.harmonics.map((x) => x.k), [1, 2, 3], JSON.stringify(h.harmonics));
  // Each line counts by how far it stands out: a weak low line 0.4 Hz off
  // does not take the fundamental with it, and a line at 400 Hz stays on it.
  const weak = humPieces(tones([[50, 0.02], [100.4, 0.00006], [400, 0.003]]), { fromPauses: false });
  assert.ok(weak.harmonics.some((x) => x.k === 8), JSON.stringify(weak.harmonics));
  // 0.35 Hz off its multiple up at 450 Hz is off it: a tenth of a percent is 0.45 Hz, and 1 Hz is not.
  const far = humPieces(tones([[50, 0.01], [100, 0.003], [150, 0.005], [451.2, 0.004]]), { fromPauses: false });
  assert.ok(!far.harmonics.some((x) => x.k === 9), JSON.stringify(far.harmonics));
  const on = humPieces(tones([[50, 0.01], [100, 0.003], [150, 0.005], [450.2, 0.004]]), { fromPauses: false });
  assert.ok(on.harmonics.some((x) => x.k === 9), JSON.stringify(on.harmonics));
});

test("a hum's first line alone counts under the speech only for the block search, 25 dB out (rule 10)", () => {
  const { humPieces } = require(path.join(lib, "scan"));
  const noise = (p) => {
    let s = 4242 + p;
    return () => {
      s = (s * 16807) % 2147483647;
      return s / 2147483647 - 0.5;
    };
  };
  const pieces = (a) => Array.from({ length: 6 }, (_, p) => {
    const rnd = noise(p);
    return Float32Array.from({ length: 48000 }, (_, i) => a * Math.sin((2 * Math.PI * 50 * (i + p * 96000)) / 48000) + rnd() * 0.01);
  });
  assert.equal(humPieces(pieces(0.02), { fromPauses: false }).found, false);
  assert.equal(humPieces(pieces(0.02), { fromPauses: false, clearer: 15, top: 300, firstAlone: 25 }).found, true);
  assert.equal(humPieces(pieces(0.0004), { fromPauses: false, clearer: 15, top: 300, firstAlone: 25 }).found, false);
});

test("digital silence is weighed by how the voice meets it: a mute through the words is an edit, and only as a gate or a model leaves it, falling away, is it the room, unless there are many (rule 3, A19)", () => {
  const { silenceIn } = require(path.join(lib, "scan"));
  const word = (n) => Array.from({ length: n }, (_, i) => -10 - (Math.min(i, n - 1 - i) % 31));
  const mute = (n = 40) => new Array(n).fill(-120);
  const room = (n, at = -60) => Array.from({ length: n }, (_, i) => at - (i % 3));
  // `falls` of the stretches have the sound before them 40 dB under the voice.
  const make = (parts, falls = 0) => {
    const levels = Float32Array.from(parts.flat());
    const peaks = Float32Array.from(levels, (v) => (v <= -100 ? -120 : v + 6));
    let left = falls;
    for (let i = 3; i < levels.length && left > 0; i++) {
      if (levels[i] <= -100 && levels[i - 1] > -100) {
        peaks.fill(-24, i - 3, i);
        left--;
      }
    }
    return { levels, peaks };
  };
  const read = ({ levels, peaks }) => silenceIn(levels, null, peaks);
  const mutes = (n, wordLength = 150) => {
    const parts = [word(wordLength)];
    for (let k = 0; k < n; k++) parts.push(mute(), word(wordLength));
    return parts;
  };
  // A recording that starts with a second of its room, and two or three mutes
  // through its words: edits, however many of them there are.
  for (const n of [1, 2, 3, 4, 5]) {
    const r = read(make([room(100), ...mutes(n)]));
    assert.equal(r.room, null, `${n} mutes`);
    assert.ok(r.silent, `${n} mutes masked`);
  }
  // No quiet stretch of sound: three through the words are no gate's...
  const through = read(make(mutes(3)));
  assert.equal(through.room, null);
  assert.equal(through.only, true);
  // ...and where the voice falls away toward them they are, three of them.
  assert.equal(read(make(mutes(3), 3)).room, "between");
  assert.equal(read(make(mutes(3), 2)).room, null, "one of three through a word");
  // Six with nothing beside them are a gate's or a model's, however they end.
  assert.equal(read(make(mutes(5))).room, null);
  assert.equal(read(make(mutes(6))).room, "between");
  // A leak of 0.3 s beside them: the room, where the voice falls away.
  const leak = (n) => [...mutes(n - 1), room(30), word(150), mute(), word(150)];
  assert.equal(read(make(leak(3), 3)).room, "between");
  assert.equal(read(make(leak(3), 0)).room, null);
  // Half a second of steady sound beside a few: a recording's room; a
  // fading one, a word's decay, is no such thing.
  const steady = [room(60), word(150), ...mutes(3)];
  assert.equal(read(make(steady, 3)).room, null, "steady room beside three");
  const fading = [Array.from({ length: 60 }, (_, i) => -50 - i * 0.5), word(150), ...mutes(3)];
  assert.equal(read(make(fading, 3)).room, "between", "a fade beside three");
  // From six on it is the fall that counts, a long leak or not.
  assert.equal(read(make([room(60), word(150), ...mutes(7)], 7)).room, "between");
  // Nine in ten have to fall.
  assert.equal(read(make([room(30), ...mutes(10)], 9)).room, "between");
  assert.equal(read(make([room(30), ...mutes(10)], 8)).room, null);
  // Fifteen dB under the voice's peaks is the bound.
  const near = (under) => {
    const x = make(mutes(3));
    for (let i = 3; i < x.levels.length; i++) if (x.levels[i] <= -100 && x.levels[i - 1] > -100) x.peaks.fill(-6 - under, i - 3, i);
    return x;
  };
  assert.equal(read(near(18)).room, "between");
  assert.equal(read(near(13)).room, null);
  // The quieter of the two sides: a word cut on one side and falling on the other.
  const oneSide = make(mutes(3));
  for (let i = 3; i < oneSide.levels.length; i++) if (oneSide.levels[i] <= -100 && oneSide.levels[i + 1] > -100) oneSide.peaks.fill(-24, i + 1, i + 4);
  assert.equal(read(oneSide).room, "between");
  // Twenty are a gate's with a leak beside them and no fall at all.
  assert.equal(read(make([room(30), ...mutes(20)])).room, "between");
  assert.equal(read(make([room(30), ...mutes(19)])).room, null);
  // More stretches of sound than two, and of silence no more than three
  // times as many: a recording still, whatever falls.
  assert.equal(read(make([room(30), word(50), room(30), word(50), room(30), word(50), ...mutes(8)], 8)).room, null);
  // Without the peaks the voice is taken to fall.
  assert.equal(silenceIn(make(mutes(3)).levels).room, "between");
});

test("quiet stretches read by their own level: within 6 dB of themselves, under the top given, none of them digital silence (rule 10, ownQuiet)", () => {
  const { ownQuiet } = require(path.join(lib, "scan"));
  const flat = (n, v) => new Array(n).fill(v);
  // Two stretches 10 dB apart meeting: two stretches, not one.
  const q = ownQuiet(Float32Array.from([...flat(50, -20), ...flat(50, -60), ...flat(50, -50), ...flat(50, -20)]), -32);
  assert.equal(q.length, 2, JSON.stringify(q));
  assert.ok(Math.abs(q[0].level - -60) < 0.5 && Math.abs(q[1].level - -50) < 0.5, JSON.stringify(q));
  // Over the top given, no stretch.
  assert.deepEqual(ownQuiet(Float32Array.from([...flat(50, -20), ...flat(50, -30), ...flat(50, -20)]), -32), []);
  // Under 0.25 s, no stretch.
  assert.deepEqual(ownQuiet(Float32Array.from([...flat(50, -20), ...flat(20, -60), ...flat(50, -20)]), -32), []);
});

test("a hum in part of a take: the first and the last stretch that hold a tenth of its power, a stretch 5 dB over the room is not looked in, and music under the part keeps it out (rule 10, G11)", async () => {
  const { humOverRoom } = require(path.join(lib, "clean"));
  const { speech, whereHeard, hum, levelIn } = require(path.join(lib, "scan"));
  const synth = require("./synth");
  // 30 s of pauses 0.8 s long every 3 s, a room 60 dB down and a hum at 60
  // dB in the second half of it.
  const take = ({ from = 15, level = 0.006 } = {}) => {
    const spans = Array.from({ length: 10 }, (_, k) => [0.4 + 3 * k, 2.6 + 3 * k]);
    const x = synth.voice(30, spans, { seed: 91 });
    synth.addNoise(x, { level: 0.0002, seed: 92 });
    synth.addHum(x, { base: 50, level, lines: [1, 2, 3], from });
    const lv = new Float32Array(Math.ceil(x.length / 480));
    for (let k = 0; k < lv.length; k++) {
      let e = 0;
      for (let i = k * 480; i < Math.min(x.length, (k + 1) * 480); i++) e += x[i] * x[i];
      lv[k] = Math.max(-120, 10 * Math.log10(e / 480 + 1e-30));
    }
    return { raw: new Raw({ data: x }), lv, spans };
  };
  const { raw, lv } = take();
  const sp = speech(lv);
  const h = await humOverRoom(raw, null, lv, sp, { duration: 30 });
  assert.ok(h && h.base === 50, JSON.stringify(h));
  assert.ok(h.part.from >= 14.9 && h.part.from <= 18 && h.part.to >= 28, JSON.stringify(h.part));
  // A hum that holds only near the end of the stretches read loudest.
  const runs = Array.from({ length: 9 }, (_, k) => ({ from: 2.7 + 3 * k, to: 3.3 + 3 * k }));
  const where = await whereHeard(raw, runs, 50, [runs[8]], {});
  assert.ok(where.from >= 14.5 && where.to >= 26, JSON.stringify(where));
  assert.equal(where.whole, false);
  const all = await whereHeard(raw, runs.slice(5), 50, [runs[8]], {});
  assert.equal(all.whole, true, JSON.stringify(all));
  // A hum through all of the take is given no part, though the stretches
  // it was found in lie in one part of it: the take's own quiet at both
  // ends holds it, as a dense take's three pauses in one place leave it.
  const through = take({ from: 0 });
  const tsp = speech(through.lv);
  const whole = await humOverRoom(through.raw, null, through.lv, { ...tsp, room: tsp.room - 20 }, { duration: 30 });
  assert.ok(whole && whole.base === 50, JSON.stringify(whole));
  assert.equal(whole.part, undefined, JSON.stringify(whole.part));
  // Its level over the room is what brings it here, 6 dB or more of it.
  const faint = take({ level: 0.00015 });
  const fsp = speech(faint.lv);
  assert.equal(await humOverRoom(faint.raw, null, faint.lv, fsp, { duration: 30 }), null);
  // A hum search picks 6 s of pieces at most, whatever the runs are.
  assert.equal(typeof (await hum(raw, null, runs, 30, { pausesOnly: true })).found, "boolean");
  assert.ok(levelIn(lv, runs) !== null);
});

test("a long pause is never held whole: the room under a hum, where a hum is heard and the blocks of speech read little of it at a time (memory, C2)", async () => {
  const { humInBlocks, roomUnderHum, whereHeard } = require(path.join(lib, "scan"));
  let most = 0;
  const source = (seconds) => ({
    read(at, n) {
      most = Math.max(most, n / 48000);
      return new Float32Array(Math.max(0, Math.min(n, Math.round(seconds * 48000) - at)));
    },
  });
  await roomUnderHum(source(4000), [{ from: 10, to: 3600 }], { hz: 50, harmonics: [{ k: 1 }] });
  assert.ok(most <= 6.6, `the room under a hum read ${most} s at once`);
  most = 0;
  await whereHeard(source(4000), [{ from: 10, to: 3600 }, { from: 3601, to: 3602 }], 50, [{ from: 10, to: 3600 }]);
  assert.ok(most <= 2.1, `where a hum is heard read ${most} s at once`);
  most = 0;
  // Speech at the two ends of an hour: the blocks across the pause read second by second.
  const spans = [{ from: 1, to: 4 }, { from: 3600, to: 3603 }];
  await humInBlocks(source(3700), null, spans);
  assert.ok(most <= 30, `a block read ${most} s at once`);
});

test("the room a clean read at a take's edges is read in what it kept of them whole: its lead, the first word's onset left out, else its tail, the last word's decay left out (A10, A21, E10)", () => {
  const { takeRoom, speech } = require(path.join(lib, "scan"));
  const word = (n) => Array.from({ length: n }, (_, i) => -10 - (i % 31));
  const flat = (n, v) => Array.from({ length: n }, (_, i) => v - (i % 2));
  // 0.3 s of the room at -64, with a breath in it that breaks its stretch;
  // a tail that decays over 0.5 s; dense speech between.
  const lead = [...flat(10, -64), ...flat(8, -47), ...flat(12, -64)];
  const tail = Array.from({ length: 50 }, (_, i) => -40 - i * 0.3);
  const levels = Float32Array.from([...lead, ...word(1200), ...tail]);
  const sp = speech(levels);
  const r = takeRoom(levels, sp, { roomAt: "edges", roomNear: -64 });
  assert.equal(r.known, true, JSON.stringify(r));
  assert.equal(r.where, "edges");
  assert.ok(r.level <= -62, `the kept lead reads ${r.level}`);
  // Near the level its clean read there, when that is known: a breath may be
  // most of what is kept.
  const breath = Float32Array.from([...flat(6, -64), ...flat(14, -47), ...flat(5, -64), ...word(1200)]);
  assert.ok(takeRoom(breath, speech(breath), { roomAt: "edges", roomNear: -64 }).level <= -62);
  assert.ok(takeRoom(breath, speech(breath), { roomAt: "edges" }).level >= -50);
  // Near a level its frames are not at, it reads what is there; 12 dB or
  // more over what its clean read there, the stretch is something else.
  assert.ok(Math.abs(takeRoom(levels, sp, { roomAt: "edges", roomNear: -30 }).level - -64) <= 2);
  const louder = Float32Array.from([...flat(20, -36), ...word(1200)]);
  const lsp = speech(louder);
  assert.equal(takeRoom(louder, lsp, { roomAt: "edges", roomNear: -40 }).where, "edges");
  assert.equal(takeRoom(louder, lsp, { roomAt: "edges", roomNear: -60 }).where, null);
  // Its edges gone, a stretch between the words far over what the clean read
  // there is soft speech: not measured, not read as the room.
  const worded = Float32Array.from([...word(600), ...flat(50, -34), ...word(600)]);
  const wsp = speech(worded);
  assert.equal(takeRoom(worded, wsp, { roomAt: "edges", roomNear: -66 }).known, false);
  assert.equal(takeRoom(worded, wsp, { roomAt: "edges", roomNear: -40 }).known, true);
  assert.equal(takeRoom(worded, wsp, { roomAt: "edges" }).known, true);
  // The last 50 ms of the lead are not read: a word's soft onset sits there.
  const onset = Float32Array.from([...flat(15, -64), ...flat(15, -50), ...word(1200)]);
  assert.ok(takeRoom(onset, speech(onset), { roomAt: "edges" }).level <= -62);
  // No lead to read: the tail after the last word, its first 0.15 s left out.
  const onlyTail = Float32Array.from([...word(1200), ...Array.from({ length: 15 }, (_, i) => -30 - i), ...flat(40, -66)]);
  const t = takeRoom(onlyTail, speech(onlyTail), { roomAt: "edges" });
  assert.ok(t.where === "edges" && t.level <= -64, JSON.stringify({ where: t.where, level: t.level }));
  // A quieter tail after the words does not stand for a louder lead.
  const quietTail = Float32Array.from([...flat(30, -40), ...word(1200), ...flat(50, -70)]);
  assert.ok(takeRoom(quietTail, speech(quietTail), { roomAt: "edges" }).level >= -44);
  // Soft words a speech reading took for a lead, 15 dB under the voice at the most, are none.
  const soft = Float32Array.from([...flat(40, -24), ...Array.from({ length: 800 }, (_, i) => -8 - (i % 5))]);
  const u = takeRoom(soft, speech(soft), { roomAt: "edges" });
  assert.notEqual(u.where, "edges", JSON.stringify({ where: u.where, level: u.level }));
  // With no edge of 0.15 s or more it falls to the reading of any take.
  const none = Float32Array.from([...flat(5, -64), ...word(1200)]);
  const n = takeRoom(none, speech(none), { roomAt: "edges" });
  assert.equal(n.where, null, JSON.stringify(n));
  // The digital silence around a kept edge is no part of it.
  const silent = new Uint8Array(levels.length);
  silent.fill(1, 0, 15);
  const m = takeRoom(levels, sp, { roomAt: "edges", silent });
  assert.ok(m.runs[0].from >= 0.15, JSON.stringify(m.runs));
});

test("a sound sits under the words only where it holds there: two stretches near the quietest 5 % (rule 5, E11)", () => {
  const { holdsAt, analyse } = require(path.join(lib, "clean"));
  const flat = (n, v) => new Array(n).fill(v);
  const words = (n) => Array.from({ length: n }, (_, i) => -20 + 8 * Math.sin(i / 2.3));
  const take = (held) => {
    const out = [];
    for (let k = 0; k < held; k++) out.push(...words(120), ...flat(30, -40));
    out.push(...words(120));
    return Float32Array.from(out);
  };
  assert.equal(holdsAt(take(3), -40, {}), true);
  assert.equal(holdsAt(take(2), -40, {}), true);
  assert.equal(holdsAt(take(1), -40, {}), false);
  assert.equal(holdsAt(take(3), -30, {}), false);
  assert.equal(typeof analyse, "function");
});

test("a quietest 5 % within 12 dB of the voice is the voice's own soft syllables, never a sound under the words, however it holds (rule 5, E13 on ffmpeg 4.4)", () => {
  const { underWordsAt } = require(path.join(lib, "clean"));
  const { speech } = require(path.join(lib, "scan"));
  const flat = (n, v) => new Array(n).fill(v);
  const words = (n) => Array.from({ length: n }, (_, i) => -14 + 4 * Math.sin(i / 2.3));
  // A fifth of a second of the room at -60 dBFS, then words with two
  // stretches of 0.3 s that hold at `soft` between them.
  const take = (soft) => Float32Array.from([...flat(20, -60), ...words(300), ...flat(30, soft), ...words(300), ...flat(30, soft), ...words(300)]);
  for (const [soft, said] of [[-21, false], [-40, true]]) {
    const levels = take(soft);
    const sp = speech(levels);
    const got = underWordsAt(levels, sp, { known: true, level: -60 }, {});
    assert.equal(Boolean(got), said, `${soft}: ${JSON.stringify(got)}, room ${sp.room}, voice ${sp.voice}`);
  }
});

test("a pause held on its 50 ms levels is what a noise is learned from when no stretch sits near one level on its 10 ms ones; speech never is (rule 6, A17)", () => {
  const { settings, heldPauses } = require(path.join(lib, "clean"));
  const { speech } = require(path.join(lib, "scan"));
  // 10 ms levels of words, and pauses whose 10 ms levels swing by 10 dB
  // with their 50 ms levels flat.
  const swing = (n) => Array.from({ length: n }, (_, i) => -55 + (i % 2 ? 5 : -5));
  const words = (n) => Array.from({ length: n }, (_, i) => -14 - (i % 7));
  const levels = Float32Array.from([...words(200), ...swing(60), ...words(200), ...swing(60), ...words(200)]);
  const sp = speech(levels);
  const held = heldPauses(levels, sp, {});
  assert.equal(held.length, 2, JSON.stringify(held));
  assert.ok(held.every((r) => r.between), JSON.stringify(held));
  // Marked as speech, a stretch is no such pause.
  const spoken = { ...sp, on: Uint8Array.from(sp.on, () => 1) };
  assert.deepEqual(heldPauses(levels, spoken, {}), []);
  // settings takes it where the quiet stretches are too short.
  const base = (over) => ({ map: { pan: "" }, info: { audio: { channels: 1 } }, speech: { voice: -14, pauses: [{ from: 2, to: 2.6 }] }, hum: { found: false }, sibilance: null, runs: [{ from: 2.1, to: 2.35, between: true }], bed: null, roomKnown: true, noise: -55, ...over });
  const st = settings(base({ held }));
  assert.ok(st.denoise, JSON.stringify(st));
  assert.ok(st.denoise.sample.from >= 2 && st.denoise.sample.from <= 2.1, JSON.stringify(st.denoise.sample));
  const none = settings(base({ held: [] }));
  assert.equal(none.denoise, null);
  assert.equal(none.uneven, true);
  // A stretch before the first word only when none is between the words.
  const edge = settings(base({ held: [{ from: 0, to: 0.6 }, ...held] }));
  assert.ok(edge.denoise.sample.from >= 2, JSON.stringify(edge.denoise.sample));
  // A fit's track: the silence it laid is no pause of the take's.
  const lines = settings(base({ lines: { known: true }, fit: {}, held: [] }));
  assert.equal(lines.uneven, undefined);
  assert.match(lines.notes.join(" "), /^No pause inside a line here is long enough to learn the room's sound from/);
});

test("a line is read above 80 Hz, a DC offset or a low tone hiding none of its words, and a line kept whole starts and ends with its sound (R10, rule 15)", async () => {
  const { measure, levelsOf, whole, place } = require(path.join(lib, "place"));
  const synth = require("./synth");
  const x = synth.voice(6, [[1, 5]], { seed: 61 });
  for (let i = 0; i < x.length; i++) x[i] += 0.1;
  const m = measure(x);
  assert.ok(m && m.from >= 0.8 && m.from <= 1.3, JSON.stringify(m && { from: m.from, to: m.to }));
  // A DC offset is no step for the filter to ring on at the line's start.
  const lv = levelsOf(new Float32Array(48000).fill(0.1));
  assert.ok(lv[0] < -70, String(lv[0]));
  // Kept whole.
  const flat = new Float32Array(48000 * 2).fill(0);
  for (let i = 0; i < flat.length; i++) flat[i] = 0.05 * Math.sin((2 * Math.PI * 200 * i) / 48000);
  const w = whole(flat, -30);
  assert.deepEqual([w.from, w.to, w.pauses.length, w.whole], [0, 2, 0, true]);
  const placed = await place([{ n: 1, time: 1, audio: flat, room: -29, whole: true }], { end: 10 });
  assert.ok(Math.abs(placed[0].end - placed[0].start - 2) < 0.001, JSON.stringify(placed[0].end));
  await assert.rejects(place([{ n: 1, time: 1, audio: flat, room: -29 }], { end: 10 }), /holds no speech that stands out/);
});

test("no line is given a sliver of the take: a part under 0.2 s of speech is no line, and a split with no other pauses says too few (R11)", () => {
  const { byPauses } = require(path.join(lib, "split"));
  const f = (n, v) => new Array(n).fill(v);
  const word = (n) => Array.from({ length: n }, (_, i) => -14 - (i % 7));
  // Three long pauses around a blip of 80 ms, and two ordinary pauses.
  const levels = Float32Array.from([...word(250), ...f(60, -70), ...word(8), ...f(60, -70), ...word(250), ...f(20, -70), ...word(250), ...f(20, -70), ...word(250)]);
  const s = byPauses(levels, 3, null);
  assert.ok(s, "split");
  assert.ok(s.parts.every((p) => p.to - p.from >= 0.2), JSON.stringify(s.parts));
  // Too few pauses left once the sliver cannot be a line.
  assert.equal(byPauses(Float32Array.from([...word(250), ...f(60, -70), ...word(8), ...f(60, -70), ...word(250)]), 3, null), null);
});

test("check's fixes say what cleaned the track and how: a hum a clean found none of, a --no-clean fit, a sound under the words, and a second of the room a take already has (rules 11, 16, E11)", () => {
  const { checkMarkdown } = require(path.join(lib, "voice-check"));
  const md = (madeBy, checks, audio = {}) =>
    checkMarkdown({
      file: "voice.wav",
      path: "voice.wav",
      pass: true,
      warnings: [],
      failed: [],
      audio: { seconds: 10, channels: 1, sampleRate: 48000, clipping: { places: 0, first: [] }, room: -60, voice: -20, ...audio },
      timeline: null,
      ...(madeBy ? { madeBy } : {}),
      checks: [{ key: "speech", name: "voice", status: "info", expected: "", found: "70 % of the track is speech, in 5 stretches" }, ...checks],
    });
  const humRow = (extra = {}) => [{ key: "hum", name: "hum", status: "warn", expected: "no mains hum", found: "50 Hz hum", ...extra }];
  // A clean that notched nothing: a clean of what it made notches it, and nothing else twice.
  assert.ok(md({ by: "clean", skipped: [], denoised: false, notched: false }, humRow()).includes(`Mains hum is in the track, and \`voiceoverfit clean\` found none to notch out; the clean ${cleanOf(NOTCH)} notches it out.`));
  // One that did: what its notches left of a louder hum, by a clean of the
  // track with its notches alone, at the loudness that clean gave it; after
  // such a clean, the recording made again.
  assert.ok(md({ by: "clean", skipped: [], denoised: false, notched: true }, humRow()).includes(`Mains hum is in the track after \`voiceoverfit clean\` cleaned it, what its notches left of a louder hum; the clean ${cleanOf(NOTCH)} notches that out with nothing else done again`));
  // A hum on the other base than the one it notched is no residue of its
  // notches, where this said so of a 60 Hz hum beside a 50 Hz one notched
  // (v11 round, beside item 0 of its first rechecks); on that base, as
  // before.
  const other = md({ by: "clean", skipped: [], denoised: false, notched: true, notchedBases: [50] }, humRow({ found: "60 Hz hum with 3 lines (60, 120 and 180 Hz), at -63 dBFS" }), { hum: { found: true, base: 60, level: -63 } });
  assert.ok(other.includes(`Mains hum is in the track after \`voiceoverfit clean\` cleaned it, a 60 Hz hum where it notched out the 50 Hz one; the clean ${cleanOf(NOTCH)} notches it out with nothing else done again.`), other);
  assert.doesNotMatch(other, /louder hum/);
  assert.match(md({ by: "fit", skipped: [], denoised: true, notched: true, notchedBases: [60] }, humRow({ found: "60 Hz hum" }), { hum: { found: true, base: 60, level: -63 } }), /Mains hum is in the track after the fit cleaned it, what its notches left of a louder hum;/);
  // Beside line files the fit's cues.json says it notched no hum out of,
  // which the row names: what that report says, and no cause (D30 of the
  // v12 decisions), where this called it what the notches left of a louder
  // hum and sent it to be recorded again (v12 round, items 1, 4 and 13 of
  // the v11 second rechecks).
  const leftOut = md({ by: "fit", lineFiles: true, skipped: [], denoised: true, notched: true, notchedBases: [50] }, humRow({ found: "50 Hz hum with 2 lines (50 and 100 Hz), at -60 dBFS; the fit notched out the 50 Hz hum it found in the line files, but not out of line files 02.wav and 03.wav", unnotched: [2, 3], notNotched: "line files 02.wav and 03.wav" }), { hum: { found: true, base: 50, level: -60 } });
  assert.ok(leftOut.includes(`- Mains hum is in the track, and the fit notched none out of line files 02\\.wav and 03\\.wav, as its cues.json says; the clean ${cleanOf(NOTCH)} notches it out with nothing else done again.\n`), leftOut);
  assert.doesNotMatch(leftOut, /louder hum|recording made again/);
  // Line files on two mains, each hum notched out of some of them alone: the
  // hum heard can be one no notch ran on, so no residue is said either.
  const twoMains = md({ by: "fit", lineFiles: true, skipped: [], denoised: true, notched: true, notchedBases: [50, 60] }, humRow({ found: "50 Hz hum with 2 lines (50 and 100 Hz), at -60 dBFS" }), { hum: { found: true, base: 50, level: -60 } });
  assert.ok(twoMains.includes(`- Mains hum is in the track after the fit cleaned it; the clean ${cleanOf(NOTCH)} notches it out with nothing else done again.\n`), twoMains);
  assert.doesNotMatch(twoMains, /louder hum|recording made again/);
  // Every line file notched on that base: what its notches left, as of a take.
  assert.match(md({ by: "fit", lineFiles: true, skipped: [], denoised: true, notched: true, notchedBases: [50] }, humRow(), { hum: { found: true, base: 50, level: -60 } }), /Mains hum is in the track after the fit cleaned it, what its notches left of a louder hum;/);
  const notchesOnly = { lufs: -14, maxPause: 0, length: null, maxSpeed: 1.1, words: null, out: null, skip: ["highpass", "denoise", "deess", "compress"] };
  assert.ok(md({ by: "clean", skipped: notchesOnly.skip, denoised: false, notched: true, settings: { ...notchesOnly, skip: ["deess"] } }, humRow()).includes(`the clean ${cleanOf({ ...NOTCH, lufs: -14 })} notches that out`));
  assert.match(md({ by: "clean", skipped: notchesOnly.skip, denoise: false, notched: true, settings: notchesOnly }, humRow()), /Mains hum is in the track after a `voiceoverfit clean` that did nothing but notch it: what is left needs the recording made again away from what hums\./);
  // A fit's at the fit's own loudness.
  assert.ok(md({ by: "fit", skipped: [], denoised: true, notched: true, lufs: -14 }, humRow()).includes(`the clean ${cleanOf({ ...NOTCH, lufs: -14 })} notches that out`));
  // A fit given --no-clean names that flag, and the one given --skip hum names that.
  assert.match(md(null, humRow({ byFit: true })), /the fit cleaned nothing \(`--no-clean`\): run the fit again without that flag\./);
  assert.match(md({ by: "fit", skipped: ["hum"], denoised: false, notched: false }, humRow({ byFit: true })), /the fit left its notches out \(`--skip hum`\): run the fit again without it\./);
  const under = [{ key: "room", name: "room tone", status: "pass", expected: "", found: "-79 dBFS", underWords: -40 }];
  // Whether noise reduction runs on that room: a room 40 dB under the voice, or 60.
  // That clean with its noise reduction left out is a run of its own (D4 of
  // the round 1 review).
  assert.ok(md(null, under, { room: -60, voice: -20 }).includes(`the clean ${cleanOf({ skip: "denoise" })} leaves the noise reduction out and keeps it: the noise reduction takes such a sound down where it is soft.`));
  assert.match(md(null, under, { room: -79, voice: -20 }), /no noise reduction runs on a room that quiet, so that sound stays\./);
  assert.match(md(null, under, { room: -70, voice: -10 }), /no noise reduction runs on a room that quiet, so that sound stays\./);
  assert.match(md({ by: "clean", skipped: [], denoised: true }, under), /the clean that made it, made again with the noise reduction left out, keeps it\./);
  // Where its clean.json vouches for that clean, it is given again as its
  // parameters with its noise reduction left out too; and where it left
  // that out and no voice stands out, with it put back.
  const vouchedClean = { by: "clean", skipped: [], denoised: true, settings: { lufs: -16, maxPause: 1, length: null, maxSpeed: 1.1, words: null, out: path.resolve("cleaned"), skip: ["hum"], take: path.resolve("take.wav"), again: true } };
  const again = (madeBy, checks, audio = {}) => checkMarkdown({ file: "voice.wav", path: "voice.wav", pass: false, warnings: [], failed: [], audio: { seconds: 10, channels: 1, sampleRate: 48000, clipping: { places: 0, first: [] }, room: -60, voice: -20, ...audio }, timeline: null, cleanedFrom: "take.wav", madeBy, checks });
  const kept = again(vouchedClean, [{ key: "speech", name: "voice", status: "info", expected: "", found: "70 % of the track is speech, in 5 stretches" }, ...under]);
  assert.ok(kept.includes(`the clean ${params({ command: "clean", voice: path.resolve("take.wav"), skip: "hum,denoise", out: path.resolve("cleaned") })} cleans \`take.wav\` again with the noise reduction left out and keeps it.`), kept);
  const none = again({ ...vouchedClean, skipped: ["denoise"], denoised: false, settings: { ...vouchedClean.settings, skip: ["denoise"] } }, [{ key: "speech", name: "voice", status: "fail", expected: "", found: "no voice" }], { room: -30, voice: -25, integrated: -28 });
  assert.ok(none.includes(`\`voiceoverfit clean\` left one in on request (\`--skip denoise\`): the clean ${params({ command: "clean", voice: path.resolve("take.wav"), out: path.resolve("cleaned") })} cleans \`take.wav\` again with it, unless that sound is music to keep.`), none);
  assert.match(md({ by: "clean", skipped: [], denoised: false }, under), /no noise reduction ran, so that sound stays\./);
  // No advice to keep a second of the room when the room was read in such a
  // stretch, which has the way out of a stretch that is a recorder's near
  // silence instead; elsewhere the general way out, no claim about the take.
  const warn = [{ key: "room", name: "room tone", status: "warn", expected: "", found: "-54 dBFS" }];
  const edges = md({ by: "clean", skipped: [], denoised: false, where: "edges" }, warn);
  assert.doesNotMatch(edges, /a second of the room's own sound/);
  assert.match(edges, /took none of it out: it read the take's room in the quiet stretch before the first word or after the last\. Where that stretch is a recorder's near silence and not the room, trim it off the take and clean again; a quieter room does more\./);
  assert.match(md({ by: "clean", skipped: [], denoised: false, where: "between" }, warn), /a take with any near silence trimmed off its start and end and a second of the room's own sound kept before the first word, for the noise reduction to learn it from/);
});

test("check's fix for a room it warns of names ffmpeg 6 or newer where this ffmpeg's noise reduction takes out less in one run, as 4.4's and 5's: for a take whose room sits within 30 dB of the voice, and after a clean or a fit whose noise reduction was left out, left the room as it was or took it down by a few dB, and never on a newer ffmpeg (rule 16, the sixth fix round)", () => {
  const { checkMarkdown } = require(path.join(lib, "voice-check"));
  const md = (madeBy, row, audio = {}) =>
    checkMarkdown({
      file: "voice.wav",
      path: "voice.wav",
      pass: false,
      warnings: [],
      failed: ["room tone"],
      audio: { seconds: 10, channels: 1, sampleRate: 48000, clipping: { places: 0, first: [] }, room: -32, voice: -18, ...audio },
      timeline: null,
      ...(madeBy ? { madeBy } : {}),
      checks: [{ key: "speech", name: "voice", status: "info", expected: "", found: "70 % of the track is speech, in 5 stretches" }, { key: "room", name: "room tone", status: "fail", expected: "", found: "-32 dBFS, 14 dB under the voice", ...row }],
    });
  const older = { olderDenoiser: true };
  const newer = /ffmpeg 6 or newer/;
  // A take as recorded: a steady sound within 30 dB of the voice that this
  // ffmpeg's runs, tried where a clean learns it, take down by under nr
  // less 6 dB, as 4.4's leaves a drone; not one they take down near nr, as
  // three runs of 4.4's take a pink room 24 dB under the voice, nor one not
  // tried (the seventh fix round).
  assert.match(md(null, { ...older, trial: { nr: 24, drop: 1.2, passes: 1 } }), /The clean `\{"command":"clean","voice":"[^"`]*voice\.wav"\}` takes steady noise down; a quieter room does more\. Tried where that clean learns the room, this ffmpeg's noise reduction takes it down by 1 dB of the 24 it asks for, as 4\.4's and 5's take out less than that of ffmpeg 6 or newer: with a newer ffmpeg \(`FFMPEG_PATH`\) the clean takes more of it out\./);
  assert.doesNotMatch(md(null, { ...older, trial: { nr: 24, drop: 25, passes: 3 } }), newer);
  assert.doesNotMatch(md(null, { ...older, trial: { nr: 24, drop: 18.5, passes: 2 } }), newer);
  assert.doesNotMatch(md(null, older), newer);
  assert.doesNotMatch(md(null, {}), newer);
  assert.doesNotMatch(md(null, { ...older, trial: { nr: 24, drop: 1, passes: 1 } }, { room: -55, voice: -18 }), newer);
  // A clean or a fit whose noise reduction was left out, or left the room as it was.
  for (const made of [{ by: "clean", skipped: [], denoised: true, left: true, roomDown: -0.3 }, { by: "fit", skipped: [], denoised: true, roomDown: 0.4 }]) {
    assert.match(md(made, older), /left it as loud as it was(, so the run left it out)?: a quieter room does more, and so does ffmpeg 6 or newer, whose noise reduction takes more of a steady sound out than ffmpeg 4\.4's or 5's, or a speech model made for it\./);
    assert.doesNotMatch(md(made, {}), newer);
  }
  // One that took the room down by a few dB, and one that took it down by more.
  assert.match(md({ by: "clean", skipped: [], denoised: true, roomDown: 3.4 }, older), /after `voiceoverfit clean` took it down: what is left needs a quieter room, ffmpeg 6 or newer, whose noise reduction takes more of a steady sound out than ffmpeg 4\.4's or 5's, or a speech model made for it\./);
  assert.doesNotMatch(md({ by: "clean", skipped: [], denoised: true, roomDown: 17 }, older), newer);
  // A room given as the After of a clean whose ffmpeg 4.4 ran its noise
  // reduction several times (byClean), on any ffmpeg, though it took the
  // room down by more than a few dB: one run of ffmpeg 8's takes such a
  // room further down (the tenth fix round: near0's clean on 4.4.2, 13 dB
  // in three runs against 22 in one on ffmpeg 8, was sent to a quieter room
  // or a speech model alone).
  for (const row of [{ byClean: true, readHere: -76 }, { ...older, byClean: true, readHere: -76 }]) assert.match(md({ by: "clean", skipped: [], denoised: true, roomDown: 13, passes: 3 }, row), /after `voiceoverfit clean` took it down: what is left needs a quieter room, ffmpeg 6 or newer, whose noise reduction takes more of a steady sound out than ffmpeg 4\.4's or 5's, or a speech model made for it\./);
});

test("VOICE.md says where the room was read, and each of clean's and a fit's reports says what it holds of it (rule 18)", () => {
  const { roomSentence, cleanMarkdown, edgeNote } = require(path.join(lib, "report"));
  const { fitMarkdown } = require(path.join(lib, "report-fit"));
  // Digital silence is no room tone, and no sentence calls it one (D17 of
  // the v9 decisions).
  assert.equal(roomSentence("ends", -120), "The voice fades into digital silence at both ends, so no room can be heard there.");
  assert.equal(roomSentence("between", -120), "The pauses between the words are digital silence, so no room can be heard in them.");
  assert.equal(roomSentence("lines", -120), "The pauses between the words are digital silence, so no room can be heard in them.");
  assert.equal(roomSentence(null, -120), "The take's quiet stretches are digital silence, so no room can be heard in them.");
  // Where the room was read at the edges, said with the run's note on it;
  // with none, no place (the twentieth fix round).
  assert.match(roomSentence("edges", -60, [edgeNote()]), /before the first word or after the last/);
  assert.equal(roomSentence("edges", -60), "The room tone is the level of the take's quiet stretches.");
  assert.match(roomSentence("lines", -60), /steady pauses inside the lines/);
  assert.match(roomSentence("between", -60), /quiet stretches between the words/);
  const clean = (room, denoise = null) => ({ input: "a.wav", length: { before: 10, after: 10 }, video: null, loudness: { target: -16, before: { integrated: -20, truePeak: -3 }, after: { integrated: -16, truePeak: -1 }, limited: false }, room, hum: null, sibilance: null, clipping: { places: 0, first: [] }, steps: [], skipped: [], denoise, cuts: [], pauses: { max: 1, longestBefore: 1, longestAfter: 1, removed: 0 }, fillers: null, fit: null, channels: { used: "mono" }, warnings: [], notes: [] });
  const known = { recorded: -60, before: -56, after: -60, where: "between" };
  // After is what check of voice.wav reads, and the sentence says so, where
  // it said the two compare as readings of one stretch (D23 of the v10
  // decisions).
  assert.ok(cleanMarkdown(clean(known)).includes("| Room tone at the new loudness | -56 dBFS | -60 dBFS |"));
  assert.ok(cleanMarkdown(clean(known)).includes("As recorded it was -60 dBFS; the table shows it as it would be at the new loudness had only the level changed, beside the room tone check of voice.wav reads."));
  assert.ok(cleanMarkdown(clean({ ...known, after: null })).includes("| Room tone at the new loudness | -56 dBFS | not measured |"));
  assert.ok(cleanMarkdown(clean({ ...known, after: null })).includes("had only the level changed, and check of voice.wav does not measure the room tone."));
  assert.ok(cleanMarkdown(clean({ ...known, after: -120 })).includes("| Quiet stretches | -56 dBFS | digital silence |"));
  assert.match(cleanMarkdown(clean({ ...known, underWords: -40 })), /A sound sits under the words at about -40 dBFS, as a note below says\./);
  assert.doesNotMatch(cleanMarkdown(clean(known)), /A sound sits under the words/);
  assert.match(cleanMarkdown(clean({ recorded: null, before: null, after: null, onlySilence: true })), /The take's only pauses are digital silence/);
  // Whenever noise reduction ran, what it does with a room that changes level.
  assert.match(cleanMarkdown(clean(known, { nr: 12 })), /where a room changes level during the take, the part it was learned in and the other come down by different amounts/);
  assert.doesNotMatch(cleanMarkdown(clean(known)), /changes level/);
  // A row of digital silence, named for where it lies, its figure after as
  // read, and a sentence that calls it no room tone (D17 of the v9
  // decisions), keyed on the take's own reading, so a room it read at -96
  // dBFS that a lower loudness brings under -100 is given as that level
  // (D25 of the v11 decisions, where it was said as digital silence, keyed
  // on the figure the table shows). After, as check's reading of voice.wav
  // gives it, a level or none, said with what each was read in (D23 of the
  // v10 decisions).
  const digital = cleanMarkdown(clean({ recorded: -120, before: -120, after: -88, where: "between" }));
  assert.ok(digital.includes("| Quiet stretches | digital silence | -88 dBFS |"), digital);
  assert.ok(digital.includes("As recorded, the pauses between the words are digital silence, so no room can be heard in them. Check of voice.wav reads its room tone at -88 dBFS. Loudness"), digital);
  assert.doesNotMatch(digital, /Room tone at the new loudness|The room tone is|As recorded it was/);
  // A fit gives voice.wav's room tone as check of it reads it, as a clean
  // does (`room` in its cues.json), where it gave what it read in its
  // cleaned take (D23 of the v10 decisions).
  const { silenceAfter } = require(path.join(lib, "report"));
  assert.equal(silenceAfter("between", -88), "As recorded, the pauses between the words are digital silence, so no room can be heard in them. Check of voice.wav reads its room tone at -88 dBFS.");
  assert.equal(silenceAfter("between", -120), "The pauses between the words are digital silence, so no room can be heard in them.");
  const none = cleanMarkdown(clean({ recorded: -120, before: -120, after: null, where: "ends" }));
  assert.ok(none.includes("| Quiet stretches | digital silence | not measured |"), none);
  assert.ok(none.includes("As recorded, the voice fades into digital silence at both ends, so no room can be heard there. In voice.wav its room tone is not measured. Loudness"), none);
  const lowered = cleanMarkdown(clean({ recorded: -96, before: -102, after: -120, where: "between" }));
  assert.ok(lowered.includes("| Quiet stretches | -102 dBFS | digital silence |"), lowered);
  assert.ok(lowered.includes("The room tone is the level of the quiet stretches between the words. As recorded it was -96 dBFS; the table shows it as it would be at the new loudness had only the level changed, and check of voice.wav reads its quiet stretches as digital silence, in which no room can be heard."), lowered);
  assert.doesNotMatch(lowered, /The pauses between the words are digital silence|\| digital silence \| digital silence \|/);
  const leveledAfter = cleanMarkdown(clean({ recorded: -96, before: -102, after: -88, where: "between" }));
  assert.ok(leveledAfter.includes("| Room tone at the new loudness | -102 dBFS | -88 dBFS |"), leveledAfter);
  const fit = (before, clean) => ({ source: { videoFile: null, voice: "a.wav", cues: "--cues", cueKind: "cues", split: "one line", lines: "cues", script: null }, length: 5, frames: 150, fps: 30, loudness: { integrated: -16, truePeak: -1, target: -16, limited: false, mix: null }, mix: null, video: null, captions: null, lines: [], before, clean, settings: { lead: 0.2, gap: 0.3, maxSpeed: 1.1 }, warnings: [], notes: [], music: null, videoSound: null });
  const b = { loudness: -20, truePeak: -3, room: -60, roomAfter: -60, hum: null };
  assert.match(fitMarkdown({ ...fit({ ...b, where: "edges" }, { steps: [], skipped: [], hum: null }), notes: [edgeNote({ again: "fit" })] }), /quiet stretch before the first word or after the last/);
  assert.doesNotMatch(fitMarkdown(fit({ ...b, where: "edges" }, { steps: [], skipped: [], hum: null })), /quiet stretch before the first word or after the last/);
  assert.match(fitMarkdown(fit({ ...b, room: null, roomAfter: null, onlySilence: true }, { steps: [], skipped: [], hum: null })), /The take's only pauses are digital silence/);
  // Digital silence said as that alone, with nothing named as what made it
  // (D22 of the v10 decisions: "as an edit leaves it or text to speech
  // does").
  for (const md of [fitMarkdown(fit({ ...b, room: null, roomAfter: null, onlySilence: true }, { steps: [], skipped: [], hum: null })), cleanMarkdown(clean({ recorded: null, before: null, after: null, onlySilence: true }))]) assert.ok(md.includes("The take's only pauses are digital silence, so its room tone is not measured."), md);
  assert.match(fitMarkdown(fit({ ...b, where: "between" }, { steps: ["Took the room noise down by 9 dB."], skipped: [], hum: null })), /changes level/);
  assert.doesNotMatch(fitMarkdown(fit({ ...b, where: "between" }, { steps: ["Cut the rumble under 80 Hz."], skipped: [], hum: null })), /changes level/);
  // A take of digital silence: its row named for where it lies, with what
  // check of voice.wav reads there (`room` in cues.json, D23 of the v10
  // decisions), none where check reads none, and no sentence that calls it
  // the room tone or shows it as one (D17 of the v9 decisions).
  const silent = { ...b, room: -120, roomAfter: -120, where: "between" };
  const cleaned = fitMarkdown({ ...fit(silent, { steps: ["Cut the rumble under 80 Hz."], skipped: [], hum: null }), room: -120 });
  assert.ok(cleaned.includes("| Quiet stretches | digital silence | digital silence |"), cleaned);
  assert.ok(cleaned.includes("The pauses between the words are digital silence, so no room can be heard in them. The gaps between lines on the timeline are silence."), cleaned);
  const asIs = fitMarkdown({ ...fit(silent, null), room: null });
  assert.ok(asIs.includes("| Quiet stretches | digital silence | not measured |"), asIs);
  assert.ok(asIs.includes("As recorded, the pauses between the words are digital silence, so no room can be heard in them. In voice.wav its room tone is not measured."), asIs);
  for (const md of [cleaned, asIs]) assert.doesNotMatch(md, /Room tone at the new loudness|The room tone is|It is shown/);
  // A take whose room the fit read at -94 dBFS as recorded, which the
  // loudness asked for brings to -104 at the new loudness: that level
  // before, and voice.wav's as check of it reads it, digital silence where
  // check calls it so, the level where it gives the fit's reading of that
  // take as one (`roomDigital`), however far under -100 (D25 of the v11
  // decisions, where both said digital silence).
  const low = { ...b, room: -104.1, roomRecorded: -94.3, roomAfter: -105.2, where: "between" };
  const lowDigital = fitMarkdown({ ...fit(low, { steps: ["Cut the rumble under 80 Hz."], skipped: [], hum: null }), room: -120 });
  assert.ok(lowDigital.includes("| Quiet stretches | -104 dBFS | digital silence |"), lowDigital);
  assert.ok(lowDigital.includes("The room tone is the level of the quiet stretches between the words. It is shown as it would be at the new loudness had only the level changed, and check of voice.wav reads its quiet stretches as digital silence, in which no room can be heard."), lowDigital);
  const lowLevel = fitMarkdown({ ...fit(low, { steps: ["Cut the rumble under 80 Hz."], skipped: [], hum: null }), room: -105.2 }, { roomDigital: false });
  assert.ok(lowLevel.includes("| Room tone at the new loudness | -104 dBFS | -105 dBFS |"), lowLevel);
  assert.ok(lowLevel.includes("It is shown as it would be at the new loudness had only the level changed, beside the room tone check of voice.wav reads."), lowLevel);
  for (const md of [lowDigital, lowLevel]) assert.doesNotMatch(md, /The pauses between the words are digital silence/);
  const lifted = fitMarkdown({ ...fit({ ...silent, roomAfter: -84 }, { steps: ["Cut the rumble under 80 Hz."], skipped: [], hum: null }), room: -91 });
  assert.ok(lifted.includes("| Quiet stretches | digital silence | -91 dBFS |"), lifted);
  assert.ok(lifted.includes("As recorded, the pauses between the words are digital silence, so no room can be heard in them. Check of voice.wav reads its room tone at -91 dBFS."), lifted);
  // A room at a level: voice.wav's figure is check's reading of it, not the
  // fit's own reading of its cleaned take, and the sentence says so.
  const level = fitMarkdown({ ...fit({ ...b, roomAfter: -66, where: "between" }, { steps: ["Took the room noise down."], skipped: [], hum: null }), room: -71 });
  assert.ok(level.includes("| Room tone at the new loudness | -60 dBFS | -71 dBFS |"), level);
  assert.ok(level.includes("It is shown as it would be at the new loudness had only the level changed, beside the room tone check of voice.wav reads."), level);
  assert.doesNotMatch(level, /-66 dBFS|so the two compare/);
});

test("the noise reduction step over line files says where ffmpeg 4.4's denoiser ran over its own output, and that each run takes soft words further down, as a take's step does (the ninth fix round)", () => {
  const { denoiseAcross } = require(path.join(lib, "voice-fit"));
  assert.equal(denoiseAcross([17.2, 18.9], 3), "Took the room noise down by 17 to 19 dB, running up to 3 times over its own output in a line file (ffmpeg 4.4's denoiser takes out less in one run, and each run takes words said a few dB over the room further down).");
  assert.equal(denoiseAcross([14], 1), "Took the room noise down by 14 dB.");
  assert.match(denoiseAcross([0.4, 0.2], 2), /^Ran noise reduction, running up to twice over its own output in a line file \(.*\), but the room tone is no quieter after it in any line file\.$/);
});

test("the note on a split that went by the wrong pauses names the script first where there is none, since word times go with one, and is told by the lines as measured, a line under a second or a fifth of an even share beside one over half the take (rule 13, rule 15, the limit on ffmpeg 4.4)", () => {
  const { splitOff } = require(path.join(lib, "voice-fit"));
  const lengths = [0.5, 90, 3];
  assert.match(splitOff(lengths, 100), /^Line 2 holds 96 % of the 93\.5 s the lines hold, and line 1 is under a second: .*give the script with --script, and with it the word times with --words if the split is still off\.$/);
  // Cut at pauses that leave no room for doubt, a long sentence beside an
  // "Okay.": no note (the ninth fix round).
  assert.equal(splitOff(lengths, 100, { doubt: false }), null);
  assert.equal(splitOff([40, 39, 19], 100), null);
  assert.equal(splitOff([0.5, 98], 100), null);
  // H4 on 4.4.2: no line under a second, eight lines over 245 s, one of them most of it.
  assert.match(splitOff([2.66, 3.05, 1.28, 3.04, 1.28, 10, 205.31, 5.42], 245), /^Line 7 holds 88 % of the 232 s the lines hold, and line 3 holds only 1\.3 s:/);
  assert.equal(splitOff([20, 25, 30, 130, 40], 245), null);
  // Lines weighed against the speech they hold, not the take with the room
  // at its ends: a line of 7 s beside one of 0.8 s holds most of 10.8 s,
  // though not half of a take of 25 s, and a line of 1.5 s beside three that
  // hold 26 s is a fifth of their even share, not of a take of 60 s (the
  // tenth fix round: the bound and the share read against the take passed
  // every split test).
  assert.match(splitOff([7, 0.8, 3], 25), /^Line 1 holds 65 % of the 10\.8 s the lines hold, and line 2 is under a second:/);
  assert.equal(splitOff([20, 1.5, 3, 3], 60), null);
});

test("the note on a split comes only over a room near the voice, the sound it names, and with a script only where the lines as measured stray far from their shares of its letters, so a quiet take split right, a long line beside a word or two, gets none (rule 15, R4)", () => {
  const { splitOff } = require(path.join(lib, "voice-fit"));
  // A quiet take: no note, however the lines are shared; one with music
  // under the voice, whose notes can read as pauses, gets it.
  assert.equal(splitOff([0.5, 90, 3], 100, { near: false }), null);
  assert.match(splitOff([0.5, 90, 3], 100, { near: false, bed: true }), /as over music or another sound left under the voice/);
  // A long line beside "Okay." and a short one, each as long as its letters
  // ask: no note.
  const right = ["So the board shows every card in one place, and how the work moves along this week when each team tells how much was done.", "Okay.", "Then the chart grows again."];
  assert.equal(splitOff([12.5, 0.47, 4.2], 18, { texts: right }), null);
  // The same script, and the split gave the short line most of the take.
  assert.match(splitOff([3.1, 0.3, 14.0], 18, { texts: right }), /^Line 3 holds 4\.5 times its share of the script's letters, and line 1 23 % of its own: .*give the word times with --words\.$/);
  // Without a script, an even share stands in.
  assert.match(splitOff([0.5, 90, 3], 100, { near: true }), /^Line 2 holds 96 % of the 93\.5 s the lines hold/);
});

test("a line laid whole is placed whole, faster as a whole when it is too long for its room, and a reading after a change that finds a stray part of a line is no reading of it (rule 15)", async () => {
  const { place, measure, levelsOf } = require(path.join(lib, "place"));
  const { speech } = require(path.join(lib, "scan"));
  const synth = require("./synth");
  // A line over a loud, steady sound, with the room it was cut with: what
  // stands out of it against that room is a syllable or two.
  const x = synth.voice(8, [[0.3, 7.7]], { seed: 65 });
  synth.addPink(x, { level: 0.05, seed: 66 });
  const room = speech(levelsOf(x)).room;
  const m = measure(x, { room });
  assert.ok(m && m.to - m.from < 0.5 * 7.4, JSON.stringify(m && { from: m.from, to: m.to }));
  const [p] = await place([{ n: 1, time: 0, audio: x, whole: true, room }], { lead: 0.2, gap: 0.3, maxSpeed: 1.1, end: 6 });
  assert.ok(Math.abs(p.end - p.start - 8 / p.speed) < 0.05, `${p.start} to ${p.end} at ${p.speed}`);
  assert.equal(p.fit, "over");
});

test("what a fit says of its noise reduction over line files reaches check's fix, and a fit's mark of a take read as digital silence keeps it (rule 16, I4)", () => {
  const { madeBy } = require(path.join(lib, "voice-check"));
  const at = fs.mkdtempSync(path.join(dir, "made-fit-"));
  fs.writeFileSync(path.join(at, "voice.wav"), "");
  fs.writeFileSync(path.join(at, "cues.json"), vouched(at, "cues.json", { voiceoverfit: "0", kind: "fit", file: "voice.wav", clean: { steps: ["Took the room noise down by 8 to 12 dB."], skipped: [], roomDown: 12.3 }, before: { files: 2 } }));
  const m = madeBy(path.join(at, "voice.wav"));
  assert.equal(m.roomDown, 12.3);
  assert.equal(m.denoised, true);
});

test("groups of quiet stretches by their own level: a hum in the second group is found, stretches 5 dB apart are no group, and music under the part keeps it out (rule 10, G11)", async () => {
  const { humOverRoom } = require(path.join(lib, "clean"));
  const { speech } = require(path.join(lib, "scan"));
  // 40 s of 10 ms levels with words at -16 dB around stretches each at its
  // level, and the sound itself: noise at that level, a hum of 50, 100 and
  // 150 Hz where a stretch asks for one.
  const build = (stretches) => {
    const n = 4000;
    const levels = new Float32Array(n).fill(-16);
    for (let i = 0; i < 300; i++) levels[i + 200] = -71;
    const x = new Float32Array(n * 480);
    let s = 987;
    const rnd = () => {
      s = (s * 16807) % 2147483647;
      return s / 2147483647 - 0.5;
    };
    for (let i = 0; i < x.length; i++) x[i] = rnd() * 0.002;
    for (const { from, to, level, hum } of stretches) {
      for (let i = Math.round(from * 100); i < Math.round(to * 100); i++) levels[i] = level;
      for (let i = Math.round(from * 48000); i < Math.round(to * 48000); i++) {
        if (!hum) continue;
        const t = i / 48000;
        x[i] += 0.015 * (Math.sin(2 * Math.PI * 50 * t) + 0.7 * Math.sin(2 * Math.PI * 100 * t) + 0.5 * Math.sin(2 * Math.PI * 150 * t));
      }
    }
    return { raw: new Raw({ data: x }), levels };
  };
  const over = async (stretches) => {
    const { raw, levels } = build(stretches);
    return humOverRoom(raw, null, levels, speech(levels), { duration: 40 });
  };
  // The loudest group holds no hum, the second does.
  const second = await over([{ from: 10, to: 10.8, level: -44 }, { from: 12, to: 12.8, level: -44 }, { from: 20, to: 20.8, level: -52, hum: true }, { from: 24, to: 24.8, level: -52, hum: true }]);
  assert.ok(second && second.base === 50, JSON.stringify(second));
  // Two of 0.4 s, 5 dB apart: no group of 0.6 s.
  assert.equal(await over([{ from: 20, to: 20.4, level: -48, hum: true }, { from: 24, to: 24.4, level: -53, hum: true }]), null);
  // The same two 3 dB apart are one group of 0.8 s.
  const one = await over([{ from: 20, to: 20.45, level: -48, hum: true }, { from: 24, to: 24.45, level: -51, hum: true }]);
  assert.ok(one && one.base === 50, JSON.stringify(one));
  // Over a room of -70: 5 dB over it is no stretch to look in.
  assert.equal(await over([{ from: 20, to: 20.8, level: -66, hum: true }, { from: 24, to: 24.8, level: -66, hum: true }]), null);
  // Music under the part: stretches well under the group between them.
  const music = await over([{ from: 10, to: 10.8, level: -50, hum: true }, { from: 14, to: 14.6, level: -60 }, { from: 18, to: 18.8, level: -50, hum: true }, { from: 22, to: 22.6, level: -60 }, { from: 26, to: 26.8, level: -50, hum: true }]);
  assert.equal(music, null);
});

test("a line is placed by the reading it was cut by, never by a second reading of the trimmed line, which over a loud steady sound starts later and would leave what comes before it to play before the line's start (rule 15, R2)", async () => {
  const { place } = require(path.join(lib, "place"));
  const synth = require("./synth");
  // Its first second soft words over a drone: a reading of the line alone
  // starts a second in.
  const audio = synth.voice(6, [[0.08, 5.8]], { seed: 311 });
  for (let i = 0; i < 1.1 * 48000; i++) audio[i] *= 0.05;
  const d = synth.drone(6, { level: -30 });
  for (let i = 0; i < audio.length; i++) audio[i] += d[i];
  const m = { from: 0.08, to: 5.8, pauses: [], sp: { room: -30, voice: -14 } };
  const [p] = await place([{ n: 1, time: 2, audio, m }], { end: 20 });
  assert.equal(p.head, 0.08);
  assert.ok(Math.abs(p.start - 2.2) < 0.001 && Math.abs(p.end - p.start - 5.72) < 0.001, `${p.start} to ${p.end}`);
});

test("a line over a loud steady sound, too long for its room, has its pauses cut and its tempo raised with its edges moved by them, never read again into a stray syllable of it (rule 15, the blocker's shape on es-drone-28)", async () => {
  const { place, measure } = require(path.join(lib, "place"));
  const synth = require("./synth");
  // Words a few dB over a drone, with one loud syllable and two real pauses
  // where the drone holds alone: what stands out of the line read again is
  // that syllable.
  const audio = synth.voice(8, [[0.1, 3.0], [3.6, 5.6], [6.2, 7.9]], { seed: 321, peak: 0.02 });
  const burst = synth.voice(8, [[4.0, 4.25]], { seed: 322, peak: 0.5 });
  const d = synth.drone(8, { level: -40 });
  for (let i = 0; i < audio.length; i++) audio[i] += burst[i] + d[i];
  const m = { from: 0.1, to: 7.9, pauses: [{ from: 3.0, to: 3.6 }, { from: 5.6, to: 6.2 }], sp: { room: -40, voice: -26 } };
  // Read alone after a change, the line is the burst.
  const alone = measure(audio, { room: -40 });
  assert.ok(alone && alone.to - alone.from < 1, JSON.stringify(alone && { from: alone.from, to: alone.to }));
  const [p] = await place([{ n: 1, time: 0, audio, m, maxSpeed: 1.1 }], { end: 6.6 });
  // Both pauses cut to 0.15 s, then 5 % faster, the line as long as that.
  assert.ok(Math.abs(p.tightened - 0.9) < 0.01, String(p.tightened));
  assert.ok(p.speed > 1.04, String(p.speed));
  assert.ok(Math.abs(p.end - p.start - (7.8 - 0.9) / p.speed) < 0.01, `${p.start} to ${p.end} at ${p.speed}`);
});

// A take as clean's analyse reads it, its 48 kHz mono samples and its 10 ms
// levels above 80 Hz, for the chain a test runs in place of ffmpeg's.
async function readFor(name, x) {
  const { analyse } = require(path.join(lib, "clean"));
  const { levelsOf } = require(path.join(lib, "place"));
  const synth = require("./synth");
  const file = path.join(dir, name);
  synth.wav(file, [x]);
  return { a: await analyse(file), levels: (y) => levelsOf(y) };
}

test("a noise reduction that leaves a room within 30 dB of the voice no quieter is left out and the chain run again without it, and VOICE.md's step and the loud room's note say so; one over a quiet room stays (rule 13, the blocker of the fifth fix round)", async () => {
  const { settings, cleanRun, denoised } = require(path.join(lib, "clean"));
  const { Raw } = require(path.join(lib, "raw"));
  const synth = require("./synth");
  const spans = [[0.4, 3.0], [3.8, 6.4], [7.2, 9.6]];
  const voice = synth.voice(10, spans, { seed: 611 });
  const drone = synth.drone(10, { level: -32 });
  const x = voice.map((v, i) => v + drone[i]);
  const { a, levels } = await readFor("idle-drone.wav", x);
  const st = settings(a);
  assert.ok(st.denoise, JSON.stringify(st.done));
  st.denoise.bands = new Array(15).fill(0);
  st.denoise.passes = 1;
  // The chain as ffmpeg 4.4's noise reduction leaves such a take: as it was.
  const calls = [];
  const chain = async (_, s) => {
    calls.push(s.denoise ? "denoise" : "none");
    return { raw: new Raw({ data: Float32Array.from(x) }), levels: levels(x) };
  };
  const r = await cleanRun(a, st, { runChain: chain });
  assert.deepEqual(calls, ["denoise", "none"]);
  assert.equal(st.denoise, null);
  assert.ok(st.left && st.left.drop < 1, JSON.stringify(st.left));
  assert.ok(Number.isFinite(r.roomFloor), String(r.roomFloor));
  const done = denoised(st, 0);
  assert.ok(done.includes(`Left out the noise reduction learned from the quiet stretch at ${st.left.sample.from.toFixed(2)} s, which left the room tone no quieter.`), done.join("\n"));
  assert.ok(st.notes.some((n) => /^The room is loud, \d+ dB under the voice, and the noise reduction left it as it was, so it was left out\.$/.test(n)), st.notes.join("\n"));
  // The same chain over a room 20 dB quieter, past 30 dB under the voice:
  // not a loud room, and nothing is run again.
  const quiet = voice.map((v, i) => v + drone[i] * 10 ** (-20 / 20));
  const q = await readFor("idle-quiet.wav", quiet);
  const qs = settings(q.a);
  assert.ok(qs.denoise, JSON.stringify(qs.done));
  qs.denoise.bands = new Array(15).fill(0);
  qs.denoise.passes = 1;
  const quietCalls = [];
  await cleanRun(q.a, qs, { runChain: async (_, s) => (quietCalls.push(s.denoise ? "denoise" : "none"), { raw: new Raw({ data: Float32Array.from(quiet) }), levels: q.levels(quiet) }) });
  assert.deepEqual(quietCalls, ["denoise"]);
  assert.ok(qs.denoise && !qs.left);
});

test("runs of ffmpeg 4.4's noise reduction that take the room of the whole take down more than 6 dB past the reduction asked for run once fewer, as many times as that takes (rule 6, the white noise of the fifth fix round)", async () => {
  const { settings, cleanRun } = require(path.join(lib, "clean"));
  const { Raw } = require(path.join(lib, "raw"));
  const synth = require("./synth");
  const spans = [[0.4, 3.0], [3.8, 6.4], [7.2, 9.6]];
  const voice = synth.voice(10, spans, { seed: 621 });
  const noise = synth.addNoise(new Float32Array(voice.length), { level: 0.01, seed: 622 });
  const x = voice.map((v, i) => v + noise[i]);
  const { a, levels } = await readFor("passes-white.wav", x);
  const st = settings(a);
  assert.ok(st.denoise, JSON.stringify(st.done));
  st.denoise.bands = new Array(15).fill(0);
  st.denoise.passes = 3;
  // Each run takes the noise down 20 dB, the voice as it was.
  const seen = [];
  const chain = async (_, s) => {
    seen.push(s.denoise.passes);
    const g = 10 ** ((-20 * s.denoise.passes) / 20);
    const y = voice.map((v, i) => v + noise[i] * g);
    return { raw: new Raw({ data: y }), levels: levels(y) };
  };
  await cleanRun(a, st, { runChain: chain });
  assert.ok(st.denoise.nr + 6 < 40, String(st.denoise.nr));
  assert.deepEqual(seen, [3, 2, 1]);
  assert.equal(st.denoise.passes, 1);
  // So too over a room 30 dB or more under the voice, no loud room, as a
  // quieter white noise is (the sixth fix round).
  const { nearRoom } = require(path.join(lib, "scan"));
  const soft = synth.addNoise(new Float32Array(voice.length), { level: 0.002, seed: 623 });
  const y = voice.map((v, i) => v + soft[i]);
  const q = await readFor("passes-white-quiet.wav", y);
  assert.ok(!nearRoom(q.a), `${q.a.speech.voice} against ${q.a.noise}`);
  const qs = settings(q.a);
  assert.ok(qs.denoise, JSON.stringify(qs.done));
  qs.denoise.bands = new Array(15).fill(0);
  qs.denoise.passes = 3;
  const quiet = [];
  await cleanRun(q.a, qs, {
    runChain: async (_, s) => {
      quiet.push(s.denoise.passes);
      const g = 10 ** ((-20 * s.denoise.passes) / 20);
      const z = voice.map((v, i) => v + soft[i] * g);
      return { raw: new Raw({ data: z }), levels: q.levels(z) };
    },
  });
  assert.deepEqual(quiet, [3, 2, 1]);
  assert.equal(qs.denoise.passes, 1);
});

test("a line just too long for a slot whose gap is under 0.1 s is fitted against the nearer of its two ends, tightened rather than left to run over (rule 15, R-gap)", async () => {
  const { place } = require(path.join(lib, "place"));
  const synth = require("./synth");
  // 2.95 s of words with a pause of 0.5 s, a cue at 0 and the next at 3: with
  // gap 0 the slot ends at 3 s, the line has to end by 2.9 s.
  const audio = synth.voice(3.2, [[0.08, 1.4], [1.9, 3.03]], { seed: 631 });
  const m = { from: 0.08, to: 3.03, pauses: [{ from: 1.4, to: 1.9 }], sp: { room: -70, voice: -20 } };
  const next = synth.voice(1.2, [[0.08, 1.0]], { seed: 632 });
  const placed = await place([{ n: 1, time: 0, audio, m }, { n: 2, time: 3, audio: next, m: { from: 0.08, to: 1.0, pauses: [], sp: { room: -70, voice: -20 } } }], { lead: 0, gap: 0, maxSpeed: 1.25, end: 6 });
  assert.equal(placed[0].fit, "tightened", JSON.stringify({ fit: placed[0].fit, end: placed[0].end, over: placed[0].over }));
  assert.ok(placed[0].end <= 2.9 + 0.005, String(placed[0].end));
});

test("a line too long for its room ends early enough for the next line to start on its cue, lines keeping 0.15 s apart, also with --lead under 0.05 s (rule 15, the sixth fix round)", async () => {
  const { place } = require(path.join(lib, "place"));
  const synth = require("./synth");
  const audio = synth.voice(3.4, [[0.08, 1.4], [1.9, 3.25]], { seed: 641 });
  const m = { from: 0.08, to: 3.25, pauses: [{ from: 1.4, to: 1.9 }], sp: { room: -70, voice: -20 } };
  const next = synth.voice(1.2, [[0.08, 1.0]], { seed: 642 });
  for (const [lead, gap] of [[0, 0], [0, 0.3], [0.04, 0], [0.2, 0.3]]) {
    const placed = await place([{ n: 1, time: 0, audio, m }, { n: 2, time: 3, audio: next, m: { from: 0.08, to: 1.0, pauses: [], sp: { room: -70, voice: -20 } } }], { lead, gap, maxSpeed: 1.25, end: 6 });
    assert.ok(placed[0].end <= 3 - Math.max(0.1, 0.15 - lead) + 0.005, `lead ${lead}, gap ${gap}: line 1 ends at ${placed[0].end}`);
    assert.equal(placed[1].pushed, 0, `lead ${lead}, gap ${gap}: line 2 starts at ${placed[1].start}`);
    assert.ok(Math.abs(placed[1].start - (3 + lead)) < 0.001, `lead ${lead}, gap ${gap}: line 2 starts at ${placed[1].start}`);
  }
});

test("the note on a split with a script takes the long line past twice its share of the script's letters and another under half of its own, not at either bound's near side, however much of the take the long one holds (rule 15, R4, the seventh fix round)", () => {
  const { splitOff } = require(path.join(lib, "voice-fit"));
  const texts = ["a".repeat(60), "b".repeat(20), "c".repeat(20)];
  // Line 2 at 2.1 times its share, line 1 at 0.42 of its own: the note.
  assert.match(splitOff([5, 8.4, 6.6], 15, { texts }), /^Line 2 holds 2\.1 times its share of the script's letters, and line 1 42 % of its own: the pauses the split went by may not be where the lines end/);
  // Eight lines of one length in the script over 245 s, long 4min's: line
  // 6 at 2.7 times its share holds a third of the take, line 5 at 0.27 of
  // its own, as the split by its script went over its drone.
  const eight = Array.from({ length: 8 }, (_, i) => "word ".repeat(40 + (i % 2)));
  assert.match(splitOff([25, 22, 18, 30, 8, 80, 25, 30], 245, { texts: eight }), /^Line 6 holds 2\.7 times its share of the script's letters, and line 5 27 % of its own/);
  // Line 2 at 1.9 times its share: none.
  assert.equal(splitOff([5, 7.6, 7.4], 15, { texts }), null);
  // Line 1 at 0.52 of its share: none.
  assert.equal(splitOff([6.2, 8.4, 5.4], 15, { texts }), null);
});

test("on a quiet room a line reaches into its word times only as far as a sound 50 ms long or more lies there, a click of 25 ms adding nothing (rule 15, H19)", () => {
  const { reachTimed, measure } = require(path.join(lib, "place"));
  const synth = require("./synth");
  const x = synth.voice(4, [[1.0, 3.0]], { seed: 641 });
  synth.addNoise(x, { level: 0.00005, seed: 642 });
  // A click of 25 ms at 0.402 s, over three or four 10 ms frames with its
  // ringing, and a soft word of 80 ms at 0.7 s.
  const soft = synth.voice(4, [[0.7, 0.78]], { seed: 643, peak: 0.02 });
  for (let i = Math.round(0.402 * 48000); i < Math.round(0.427 * 48000); i++) soft[i] = 0.01 * Math.sin((2 * Math.PI * 900 * i) / 48000);
  const m = measure(x);
  assert.ok(m && Math.abs(m.from - 1.0) < 0.05, JSON.stringify(m && { from: m.from, to: m.to }));
  const clickOnly = x.map((v, i) => v + (i < 0.5 * 48000 ? soft[i] : 0));
  assert.ok(Math.abs(reachTimed(m, clickOnly, 0.35, 3.0).from - m.from) < 0.005, "a 25 ms click is no word");
  const both = x.map((v, i) => v + soft[i]);
  const r = reachTimed(m, both, 0.35, 3.0);
  assert.ok(r.from > 0.65 && r.from < 0.75, String(r.from));
});

test("a file of more than two channels with no layout is averaged into two, its share of each channel under 1 so their sum never passes full scale, and one with a layout is downmixed by it, turned down where its channels' peaks could add up past full scale (A30, the fifth and sixth fix rounds)", () => {
  const { toStereo } = require(path.join(lib, "ffmpeg"));
  assert.equal(toStereo({ channels: 3 }), "pan=stereo|c0=0.333333*c0+0.333333*c1+0.333333*c2|c1=0.333333*c0+0.333333*c1+0.333333*c2");
  // A layout's own downmix: the centre and the surrounds 3 dB down into both
  // sides, the LFE left out; with no peaks known each side's gains add up to
  // one, and with them it is turned down as far as they could add up past
  // full scale, else left as it is (the sixth fix round).
  assert.equal(toStereo({ channels: 6, layout: "5.1" }), "pan=stereo|c0<1*c0+0.7071*c2+0.7071*c4|c1<1*c1+0.7071*c2+0.7071*c5");
  assert.equal(toStereo({ channels: 3, layout: "3.0", peaks: [0.794, 0.562, 0.398] }), "pan=stereo|c0=0.911267*c0+0.644357*c2|c1=0.911267*c1+0.644357*c2");
  assert.equal(toStereo({ channels: 6, layout: "5.1", peaks: [0.01, 0.01, 0.7, 0.1, 0.01, 0.01] }), "pan=stereo|c0=1*c0+0.7071*c2+0.7071*c4|c1=1*c1+0.7071*c2+0.7071*c5");
  // A layout this kit does not know, or one whose channels the file does not
  // have that many of, is averaged as one with none.
  assert.match(toStereo({ channels: 3, layout: "5.1" }), /^pan=stereo\|c0=0\.333333\*c0/);
  const six = toStereo({ channels: 6 });
  const shares = six.split("|")[1].replace(/^c0=/, "").split("+").map((t) => Number(t.split("*")[0]));
  assert.ok(shares.length === 6 && shares.reduce((s, x) => s + x, 0) <= 1, six);
  assert.equal(toStereo({ channels: 2 }), "");
});

test("the note of a clean of a fit's track with no steady pause in its lines says what the clean read and no more: no reason it cannot read in the track, never what the fit kept, cut or cleaned of the take, nor that the take has pauses, the fit's --no-clean alone kept from its cues.json with its way out (rule 13, D21 of the v10 decisions)", () => {
  const { noPauseInLines } = require(path.join(lib, "clean"));
  const of = (fit) => noPauseInLines({ fit });
  const plain = "No pause inside a line here is long enough to learn the room's sound from, so no noise reduction ran.";
  // Whatever the fit read of the take, digital silence, no room measured or
  // a level, and of line files, or by its mark alone: what this clean read,
  // where it said "the fit kept too little of the take's pauses. The take
  // itself, cleaned before the fit, has them" beside a fit that laid the
  // take whole on one cue (v10 round).
  for (const fit of [{ by: "cues.json", taken: -120 }, { by: "cues.json", taken: null }, { by: "cues.json", taken: -66 }, { by: "mark", taken: null }, { by: "mark" }, { by: "cues.json", files: true, taken: null }, { by: "cues.json", files: 3, taken: -120 }, { by: "cues.json", files: 3, taken: -60 }]) {
    assert.equal(of(fit), plain, JSON.stringify(fit));
  }
  // A fit that cleaned nothing, as its cues.json says: that fact and its way
  // out, the fit again without --no-clean (D19 of the v9 decisions), where
  // the take's room was a level the fit read.
  assert.equal(of({ by: "cues.json", taken: -66, cleaned: false }), `${plain} The fit cleaned nothing (--no-clean): run the fit again without that flag.`);
  for (const taken of [-120, null]) assert.equal(of({ by: "cues.json", taken, cleaned: false }), plain);
  assert.equal(of({ by: "cues.json", files: 2, taken: -60, cleaned: false }), plain);
  for (const fit of [{ by: "cues.json", taken: -66 }, { by: "cues.json", taken: null }, { by: "mark" }, { by: "cues.json", taken: -66, cleaned: false }]) assert.doesNotMatch(of(fit), /kept too little|cleaned before the fit|has them|not measured either|digital silence|had none/);
});
test("a pause of 0.25 s as the longest pause rows give it counts for the gate on a room tone not measured, where 25 frames of 10 ms came to 0.2499... s and check gave its reason beside its own row of 0.25 s; and a pause lies inside a fit's line where a line's span reaches more than a tenth of a second into it (v9 round)", () => {
  const { pausedFor, pausedInLines, sec } = require(path.join(lib, "report"));
  // 0.71 - 0.46 is 0.24999999999999994 in floating point, which the rows
  // give as 0.25 s.
  assert.ok(0.71 - 0.46 < 0.25);
  assert.equal(sec(0.71 - 0.46), "0.25 s");
  assert.equal(pausedFor([{ from: 0.46, to: 0.71 }]), true);
  assert.equal(pausedFor([{ from: 0.46, to: 0.7 }]), false);
  assert.equal(pausedFor([]), false);
  const lines = [{ from: 0.2, to: 2.23 }, { from: 10.2, to: 14.99 }];
  // A gap the fit placed, each line reaching 0.05 s into it.
  assert.equal(pausedInLines([{ from: 2.18, to: 10.25 }], lines), false);
  // A pause inside line 2, and one that runs from inside line 1 into the
  // gap after it, half a second of it inside that line.
  assert.equal(pausedInLines([{ from: 12.25, to: 12.7 }], lines), true);
  assert.equal(pausedInLines([{ from: 1.73, to: 10.25 }], lines), true);
  // One inside a line under 0.25 s, and one of 0.25 s as the rows give it.
  assert.equal(pausedInLines([{ from: 12.25, to: 12.45 }], lines), false);
  assert.equal(pausedInLines([{ from: 12.46, to: 12.71 }], lines), true);
  // 0.71 - 0.46, inside line 1, as the rows give it: 0.25 s, which only the
  // rounding counts (item 8 of the v9 rechecks: 12.71 - 12.46 is exactly
  // 0.25 in floating point, so the test above held without it).
  assert.equal(pausedInLines([{ from: 0.46, to: 0.71 }], lines), true);
  assert.equal(pausedInLines([{ from: 0.46, to: 0.7 }], lines), false);
  assert.equal(pausedInLines([{ from: 12.25, to: 12.7 }], null), false);
});

test("what a fit or a clean says of a noise reduction it left out reaches check's fixes, as one that ran and left the room as loud as it was (rule 16, the fifth fix round)", () => {
  const { madeBy } = require(path.join(lib, "voice-check"));
  const at = fs.mkdtempSync(path.join(dir, "made-left-"));
  fs.writeFileSync(path.join(at, "voice.wav"), "");
  fs.writeFileSync(path.join(at, "cues.json"), vouched(at, "cues.json", { voiceoverfit: "0", kind: "fit", file: "voice.wav", clean: { steps: ["Cut the rumble under 80 Hz.", "Left out the noise reduction, which left the room tone no quieter."], skipped: [] }, before: { room: -40, roomAfter: -39.2 } }));
  const fit = madeBy(path.join(at, "voice.wav"));
  assert.equal(fit.denoised, true);
  assert.equal(fit.left, true);
  const k = fs.mkdtempSync(path.join(dir, "made-left-clean-"));
  fs.writeFileSync(path.join(k, "voice.wav"), "");
  fs.writeFileSync(path.join(k, "clean.json"), vouched(k, "clean.json", { voiceoverfit: "0", kind: "clean", file: "voice.wav", input: "take.wav", denoise: { nr: 24, passes: 1, roomDown: 0.3, left: true }, skipped: [] }));
  const c = madeBy(path.join(k, "voice.wav"));
  assert.equal(c.left, true);
  assert.equal(c.roomDown, 0.3);
});

test("VOICE.md of a run whose noise reduction was left out says nothing of what a noise reduction does with a room that changes level, a fit's says where its lines start and end over a sound that stays and for a line laid whole, clean's gives no pause as none, and check's fix says the run left that noise reduction out (rule 16, rule 18, the fifth fix round)", () => {
  const { cleanMarkdown } = require(path.join(lib, "report"));
  const { fitMarkdown } = require(path.join(lib, "report-fit"));
  const clean = (denoise, pauses = { max: 1, longestBefore: 1, longestAfter: 1, removed: 0 }) => ({ input: "a.wav", length: { before: 10, after: 10 }, video: null, loudness: { target: -16, before: { integrated: -20, truePeak: -3 }, after: { integrated: -16, truePeak: -1 }, limited: false }, room: { recorded: -40, before: -38, after: -37, where: "between" }, hum: null, sibilance: null, clipping: { places: 0, first: [] }, steps: [], skipped: [], denoise, cuts: [], pauses, fillers: null, fit: null, channels: { used: "mono" }, warnings: [], notes: [] });
  assert.doesNotMatch(cleanMarkdown(clean({ nr: 24, left: true, roomDown: 0.2 })), /changes level/);
  assert.match(cleanMarkdown(clean({ nr: 24, roomDown: 9 })), /changes level/);
  assert.match(cleanMarkdown(clean(null, { max: null, longestBefore: 0, longestAfter: 0, removed: 0 })), /\| Longest pause \| none \| none \|/);
  // No pause cut, where none can be told from the sound under the words:
  // the take's own, as check reads the take, and why check of voice.wav
  // reads none there (the sixth fix round).
  const kept = cleanMarkdown(clean(null, { max: null, longestBefore: 1.28, longestAfter: 1.28, removed: 0, asChecked: true }));
  assert.match(kept, /\| Longest pause \| 1\.28 s \| 1\.28 s, as in the take \|/);
  assert.match(kept, /\nNo pause was cut, so the longest pause after is the take's own, as check reads the take: check of voice\.wav itself reads no pause between the words, since they rise less than 12 dB over the steady sound under them once cleaned and compressed\.\n/);
  // With the tempo raised to fit --length, it is the take's own played
  // that much faster (the seventh fix round).
  const faster = cleanMarkdown({ ...clean(null, { max: null, longestBefore: 1.28, longestAfter: 1.2, removed: 0, asChecked: true }), fit: { asked: 45, tempo: 1.067, padded: 0, trimmed: 0.01, pauses: null } });
  assert.match(faster, /\| Longest pause \| 1\.28 s \| 1\.20 s, the take's own played 6\.7 % faster \|/);
  assert.match(faster, /\nNo pause was cut, so the longest pause after is the take's own, as check reads the take, played 6\.7 % faster: check of voice\.wav/);
  assert.doesNotMatch(faster, /as in the take/);
  // A clean of a fit's track whose room the fit read as digital silence, a
  // take's and line files' alike, whoever made it (v9 round).
  const silentBy = (byFit) => cleanMarkdown({ ...clean(null), room: { recorded: -120, before: -120, after: -120, where: "lines", byFit } });
  // That digital silence is no room heard, and this clean read none of
  // it: no row and no figure after (D17 of the v9 decisions), and no word of
  // how the fit read the take or the line files, which the track does not
  // show (D21 of the v10 decisions).
  for (const by of ["take", "line files"]) {
    assert.ok(silentBy(by).includes("\nNo pause inside a line here is long enough to hear the room in, so the room tone is not measured. Loudness"), silentBy(by));
    assert.doesNotMatch(silentBy(by), /the fit read|digital silence/);
  }
  // Where a pause of 0.25 s or more lies inside a line, no more than that
  // the room tone is not measured (v9 round).
  const inLine = cleanMarkdown({ ...clean(null), room: { recorded: -120, before: -120, after: -120, where: "lines", byFit: "take" } }, { inLine: true });
  assert.ok(inLine.includes("\nThe room tone is not measured. Loudness"), inLine);
  assert.doesNotMatch(inLine, /long enough to hear the room in|the fit read/);
  for (const by of ["take", "line files"]) assert.doesNotMatch(silentBy(by), /as text to speech|noise gate/);
  for (const by of ["take", "line files"]) assert.doesNotMatch(silentBy(by), /Room tone at the new loudness|Quiet stretches|\| digital silence \|/);
  assert.doesNotMatch(cleanMarkdown(clean(null)), /as in the take/);
  const fit = (before, clean, notes = []) => ({ source: { videoFile: null, voice: "a.wav", cues: "--cues", cueKind: "cues", split: "pauses", lines: "cues", script: null }, length: 5, frames: 150, fps: 30, loudness: { integrated: -16, truePeak: -1, target: -16, limited: false, mix: null }, mix: null, video: null, captions: null, lines: [], before, clean, settings: { lead: 0.2, gap: 0.3, maxSpeed: 1.1 }, warnings: [], notes, music: null, videoSound: null });
  const b = { loudness: -20, truePeak: -3, room: -40, roomAfter: -39, hum: null, where: "between" };
  const left = { steps: ["Left out the noise reduction, which left the room tone no quieter."], skipped: [], hum: null };
  assert.doesNotMatch(fitMarkdown(fit(b, left)), /changes level/);
  assert.match(fitMarkdown(fit(b, left)), /\nStarts and ends are where the first word starts and the last one ends\.\n/);
  assert.match(fitMarkdown(fit({ ...b, edgesNear: true }, left)), /\nStarts and ends are where the words stand out from the steady sound under the take: softer words, within about 4 dB of it, can be left out at a line's start or end, as a note says\.\n/);
  const whole = fitMarkdown(fit(b, left, ["Line 2 (5.07 to 5.53 s in the take) shows no speech that stands out from the sound under it, so where its words start and end is not known: all of that stretch of the take was laid as the line."]));
  assert.match(whole, /ends\. A line laid whole is all of its stretch of the take, as its note says, since where its words start and end is not known\.\n/);
  // Check's fix after a run that left its noise reduction out.
  const { checkMarkdown } = require(path.join(lib, "voice-check"));
  const r = { file: "voice.wav", path: "voice.wav", pass: false, failed: ["room tone"], warnings: [], checks: [{ key: "speech", name: "voice", status: "info", expected: "", found: "90 % of the track is speech, in 4 stretches" }, { key: "room", name: "room tone", status: "fail", expected: "45 dB or more under the voice", found: "-38 dBFS, 18 dB under the voice" }], audio: { seconds: 10, channels: 1, sampleRate: 48000, video: false, integrated: -16, room: -38, voice: -20, clipping: { places: 0, first: [] } }, timeline: null, rules: { pause: 2 } };
  assert.match(checkMarkdown({ ...r, madeBy: { by: "clean", skipped: [], denoised: true, left: true, roomDown: 0.2, notched: false, settings: null } }), /the noise reduction of `voiceoverfit clean` left it as loud as it was, so the run left it out: a quieter room does more/);
  assert.match(checkMarkdown({ ...r, madeBy: { by: "fit", skipped: [], denoised: true, left: true, roomDown: -0.4, notched: false } }), /the fit's noise reduction left it as loud as it was, so the run left it out/);
});

test("a line that ends with a cluster of keystrokes read as several stretches, the last a fifth of a second after the one before, is said to end with a sound apart from its words, the gap measured from its words; a phrase that long is not (rule 15, the tenth fix round)", () => {
  const { standsApart } = require(path.join(lib, "voice-fit"));
  const synth = require("./synth");
  const rate = 48000;
  const noise = (x, from, to, level, seed) => {
    const r = synth.random(seed);
    for (let i = Math.round(from * rate); i < Math.min(x.length, Math.round(to * rate)); i++) x[i] += 10 ** (level / 20) * 1.7 * (r() - 0.5);
  };
  // Words to 6.17 s, a burst of the room at 7.24 s, and four keystrokes of
  // 40 ms from 7.48 s, over a room 35 dB under the voice.
  const x = new Float32Array(Math.round(8.1 * rate));
  noise(x, 0, 8.1, -55, 1);
  noise(x, 0.09, 6.17, -20, 2);
  noise(x, 7.24, 7.28, -36, 3);
  for (const [k, t] of [7.48, 7.66, 7.8, 7.94].entries()) noise(x, t, t + 0.04, -34, 4 + k);
  const m = (spans) => ({ from: 0.09, to: 8.0, sp: { spans: spans.map(([from, to]) => ({ from, to })), threshold: -45, voice: -20 } });
  // As ffmpeg 4.4 read it: the keystrokes as one stretch, the burst before it.
  assert.deepEqual(standsApart(m([[0.09, 6.17], [7.24, 7.28], [7.48, 7.98]]), x), { first: 0, last: 1.07 });
  // As three stretches of keystrokes, each a fifth of a second or less apart.
  assert.deepEqual(standsApart(m([[0.09, 6.17], [7.24, 7.28], [7.48, 7.52], [7.66, 7.84], [7.94, 7.98]]), x), { first: 0, last: 1.07 });
  // The same cluster before the first word, a burst of the room after it:
  // the stretches before the first gap of half a second are one sound.
  const z = new Float32Array(Math.round(8.1 * rate));
  noise(z, 0, 8.1, -55, 1);
  for (const [k, t] of [0.1, 0.24, 0.38, 0.52].entries()) noise(z, t, t + 0.04, -34, 10 + k);
  noise(z, 0.75, 0.79, -36, 14);
  noise(z, 1.4, 7.5, -20, 15);
  assert.deepEqual(standsApart({ from: 0.1, to: 7.5, sp: { spans: [{ from: 0.1, to: 0.56 }, { from: 0.75, to: 0.79 }, { from: 1.4, to: 7.5 }], threshold: -45, voice: -20 } }, z), { first: 0.61, last: 0 });
  // Sound that holds 0.6 s or more past the gap is a phrase of its own.
  const y = new Float32Array(Math.round(9 * rate));
  noise(y, 0, 9, -55, 1);
  noise(y, 0.09, 6.17, -20, 2);
  noise(y, 7.24, 7.6, -34, 3);
  noise(y, 7.8, 8.2, -34, 4);
  assert.equal(standsApart({ ...m([[0.09, 6.17], [7.24, 7.6], [7.8, 8.2]]), to: 8.2 }, y), null);
});

test("a line file that starts well before its first word that stands out clearly, as its note on an early start says, is not said to start with a sound apart from its words too (rule 15, the tenth fix round: lead-br12's first file, kept with --skip denoise, had both)", () => {
  const { besideEarly } = require(path.join(lib, "voice-fit"));
  assert.equal(besideEarly({ first: 0.59, last: 0 }, 1.64), null);
  assert.deepEqual(besideEarly({ first: 0.5, last: 0.83 }, 1.2), { first: 0, last: 0.83 });
  assert.deepEqual(besideEarly({ first: 0.59, last: 0 }, undefined), { first: 0.59, last: 0 });
  assert.deepEqual(besideEarly({ first: 0, last: 0.83 }, 1.2), { first: 0, last: 0.83 });
});

test("a stretch of a cleaned take that lies on a click or a keystroke the take as recorded held over its room for under 40 ms is no swing of the room, however far a noise reduction spread it past the frames the take holds it in (rule 15, the tenth fix round)", () => {
  const { speech } = require(path.join(lib, "scan"));
  const { random } = require("./synth");
  const r = random(17);
  // 10 ms levels of a cleaned take: a room at -60 dBFS swinging 5 dB at
  // half a hertz, words at -20 from 1.5 to 3.5 s and from 4.4 to 6.4 s.
  const make = (click) => {
    const v = new Float32Array(800);
    for (let i = 0; i < v.length; i++) v[i] = -60 + (r() - 0.5) * 2 + 2.5 * Math.sin(Math.PI * (i * 0.01 - 0.9));
    for (const [a, b] of [[150, 350], [440, 640]]) for (let i = a; i < b; i++) v[i] = -20 + (r() - 0.5) * 6;
    // A click spread from 0.2 s to 0.45 s at -51, 9 dB over the room and
    // under the plain threshold, which the held reading alone finds.
    if (click) for (let i = 20; i < 45; i++) v[i] = -51 + (r() - 0.5) * 1;
    return v;
  };
  const read = (v, brief = null) => speech(v, { held: true, most: 12, wasNear: true, cleaned: true, brief });
  const plain = read(make(false));
  // The take as recorded held it from 0.2 to 0.23 s: the mask covers its
  // first 60 ms, and 0.19 s of it lies past that.
  const brief = new Uint8Array(800);
  for (let i = 17; i < 26; i++) brief[i] = 1;
  const clicked = make(true);
  assert.ok(read(clicked).rise > plain.rise + 3, `${read(clicked).rise} against ${plain.rise}`);
  assert.ok(Math.abs(read(clicked, brief).rise - plain.rise) < 0.25, `${read(clicked, brief).rise} against ${plain.rise}`);
  // A click the mask holds is no word either, next to a burst of the room
  // that holds over it for a moment, as ffmpeg 4.4's runs leave them: only
  // a stretch with 40 ms over the plain threshold, a word, keeps it.
  const steady = new Float32Array(800);
  for (let i = 0; i < steady.length; i++) steady[i] = -60 + (r() - 0.5) * 2;
  for (const [a, b] of [[150, 350], [440, 640]]) for (let i = a; i < b; i++) steady[i] = -20 + (r() - 0.5) * 6;
  for (let i = 50; i < 60; i++) steady[i] = -38;
  for (let i = 80; i < 90; i++) steady[i] = -54;
  const mask = new Uint8Array(800);
  for (let i = 47; i < 62; i++) mask[i] = 1;
  assert.ok(read(steady).spans[0].from < 0.7, JSON.stringify(read(steady).spans));
  assert.ok(read(steady, mask).spans[0].from >= 1.4, JSON.stringify(read(steady, mask).spans));
});

test("on ffmpeg 4.4 a line read as recorded runs on after its last word through the soft words that stand over the room the runs left, that room read without the clicks and keystrokes the take as recorded holds over it for under 40 ms (rule 15, the tenth fix round)", () => {
  const { heldAsRecorded } = require(path.join(lib, "voice-fit"));
  // A cleaned take of 8 s: words to 4 s, then 0.6 s of soft words at -53
  // dBFS, then the room at -60, four keystrokes at -40 in it from 6 to 6.5 s.
  const n = 800;
  const levels = new Float32Array(n);
  const r = require("./synth").random(23);
  for (let i = 0; i < n; i++) levels[i] = -60 + (r() - 0.5) * 2;
  for (let i = 100; i < 400; i++) levels[i] = -20 + (r() - 0.5) * 6;
  for (let i = 400; i < 460; i++) levels[i] = -53 + (r() - 0.5) * 2;
  const brief = new Uint8Array(n);
  for (const t of [600, 613, 626, 639]) {
    for (let i = t; i < t + 4; i++) levels[i] = -40;
    for (let i = t - 6; i < t + 20; i++) brief[i] = 1;
  }
  // As recorded the words end at 4 s, the room read from 4.6 s on.
  const on = new Uint8Array(n);
  for (let i = 100; i < 400; i++) on[i] = 1;
  const a = { duration: 8, spoken: { on, spans: [{ from: 1, to: 4 }], pauses: [], rise: 4 }, runs: [{ from: 0, to: 0.95 }, { from: 4.6, to: 8 }], absent: null, silence: null };
  const without = heldAsRecorded(null, { ...a, brief }, 0, 8, levels);
  const taken = heldAsRecorded(null, a, 0, 8, levels);
  assert.ok(without.to >= 4.55, JSON.stringify(without.sp.spans));
  assert.ok(taken.to < 4.3, JSON.stringify(taken.sp.spans));
  // So where the take as recorded found its room swinging, read wherever
  // it finds no word (see roomTop).
  const swung = { ...a, spoken: { ...a.spoken, rise: 6 } };
  assert.ok(heldAsRecorded(null, { ...swung, brief }, 0, 8, levels).to >= 4.55);
  assert.ok(heldAsRecorded(null, swung, 0, 8, levels).to < 4.3);
});

test("over line files the steps keep each file's order, and those whose noise reduction was left out for leaving a loud room as it was are counted after the one that ran in the others (rule 6, the fifth fix round)", () => {
  const { cleanSummary } = require(path.join(lib, "voice-fit"));
  const take = (done, st = {}, drop) => ({ st: { done, skipped: [], notches: [], denoise: null, ...st }, a: { hum: { found: false }, roomKnown: true, bed: null, noise: -40 }, drop });
  const rumble = "Cut the rumble under 80 Hz.";
  const press = "Evened out the loud and soft words with gentle compression (2:1 above -18 dBFS, with the voice brought to about -20 dBFS first).";
  const pressed = "Evened out the loud and soft words with gentle compression.";
  const left = take([rumble, "Left out the noise reduction learned from the quiet stretch at 0.46 s, which left the room tone no quieter.", press], { left: { nr: 24 } });
  const ran = (by, drop) => take([rumble, `Took the room noise down by ${by} dB, learned from the quiet stretch at 1.20 s.`, press], { denoise: { nr: 12 } }, drop);
  const none = take([rumble, press]);
  const s = cleanSummary([left, ran(7, 6.7)]);
  assert.deepEqual(s.steps, [rumble, "Took the room noise down by 7 dB.", "Left the noise reduction out of one line file, where it left the room tone no quieter.", pressed]);
  assert.equal(s.roomDown, 6.7);
  assert.ok(cleanSummary([left, ran(7, 6.7), left, ran(12, 12.2)]).steps.includes("Left the noise reduction out of 2 line files, where it left the room tone no quieter."));
  // A file with no noise reduction first leaves the next one's in its place.
  assert.deepEqual(cleanSummary([none, ran(7, 6.7)]).steps, [rumble, "Took the room noise down by 7 dB.", pressed]);
  // Left out wherever it ran, the step says so as for one take.
  assert.deepEqual(cleanSummary([left, none, left]).steps, [rumble, "Left out the noise reduction, which left the room tone no quieter.", pressed]);
  // One take whose noise reduction ran three times over its own output, as
  // on ffmpeg 4.4: its step keeps why and what each run does to soft
  // words, as clean's says it, the compression's settings left out (the
  // tenth fix round: "running 3 times over its own output" alone).
  const runs = "running 3 times over its own output (ffmpeg 4.4's denoiser takes out less in one run, and each run takes words said a few dB over the room further down)";
  assert.deepEqual(cleanSummary([take([rumble, `Took the room noise down by 13 dB, learned from the quiet stretch at 0.05 s, ${runs}.`, press], { denoise: { nr: 12, passes: 3 } }, 13)]).steps, [rumble, `Took the room noise down by 13 dB, ${runs}.`, pressed]);
});

test("a line file's or one line's reading of its cleaned take is the take's own as recorded where the room the noise reduction left swings, as ffmpeg 4.4's runs over their own output leave it, and where it holds a lone swing of it before the first word is no word, while one after the last stays (rule 15, the seventh fix round)", () => {
  const { asRecorded, floorSwing, swingsOf } = require(path.join(lib, "voice-fit"));
  const { speech } = require(path.join(lib, "scan"));
  // 1.5 s of the room, a sentence of two parts, 1.5 s of the room: as
  // recorded the room holds within a dB at -40 dBFS.
  const words = (n) => Array.from({ length: n }, (_, i) => -16 - (i % 7));
  const room = (n, swing = 0) => Array.from({ length: n }, (_, i) => -40 + (i % 2 ? 0.5 : -0.5) + (swing ? (Math.floor(i / 5) % 2 ? swing : 0) : 0));
  const recorded = Float32Array.from([...room(150), ...words(200), ...room(40), ...words(200), ...room(150)]);
  const spoken = speech(recorded, { most: 12, held: true });
  assert.equal(spoken.spans.length, 2, JSON.stringify(spoken.spans));
  const a = { roomKnown: true, roomWhere: "between", noise: -40, speech: { voice: -16 }, duration: 7.4, spoken, runs: [{ from: 0, to: 1.5 }, { from: 3.5, to: 3.9, between: true }, { from: 5.9, to: 7.4 }] };
  // Once cleaned, the room 20 dB down: held within a dB, or swinging by 12
  // dB in 50 ms steps, as ffmpeg 4.4's three runs leave it.
  const holds = Float32Array.from(recorded, (v) => (v < -30 ? v - 20 : v));
  const swings = Float32Array.from([...room(150, 12), ...words(200), ...room(40, 12), ...words(200), ...room(150, 12)], (v) => (v < -30 ? v - 20 : v));
  assert.ok(floorSwing(holds, a) <= 2, String(floorSwing(holds, a)));
  assert.ok(floorSwing(swings, a) > 2, String(floorSwing(swings, a)));
  // A reading of the swinging take finds words in its room from its first
  // frame; held to the take as recorded, the line is its sentence.
  const m = { from: 0, to: 7.4, pauses: [], sp: { room: -72, voice: -16, spans: [{ from: 0, to: 7.4 }], pauses: [] }, wasNear: true };
  // The noise reduction ran three times over its own output, as on ffmpeg
  // 4.4; once, as on ffmpeg 6 or newer, or left out.
  const runs = { denoise: { nr: 24, passes: 3 } };
  const once = { denoise: { nr: 24, passes: 1 } };
  const held = asRecorded(m, a, swings, runs);
  assert.ok(Math.abs(held.from - 1.5) <= 0.05 && Math.abs(held.to - 5.9) <= 0.05, JSON.stringify({ from: held.from, to: held.to }));
  assert.equal(held.pauses.length, 1, JSON.stringify(held.pauses));
  assert.equal(held.sp.room, -72);
  // A room that swings as recorded is no swing of the noise reduction's
  // runs: after one run, or none, a reading held to the room around each
  // frame keeps the lines it read, as long 4min's 4 to 5 dB swings on
  // ffmpeg 8 do, and a split take goes by the cleaned take's pauses.
  assert.equal(swingsOf(a, swings, runs), true);
  for (const st of [once, { denoise: null, left: { nr: 24, passes: 2 } }, {}]) {
    assert.equal(swingsOf(a, swings, st), false, JSON.stringify(st));
    assert.equal(asRecorded(m, a, swings, st), m, JSON.stringify(st));
  }
  // Where it holds, the reading stands, but for a lone swing of 50 ms 0.7 s
  // before the first word; a stretch after the last word stays, and so does
  // a longer one before the first, a softer word's.
  const blip = { from: 0.8, to: 0.85 };
  const after = { from: 6.2, to: 6.25 };
  const read = (spans) => ({ from: spans[0].from, to: spans[spans.length - 1].to, pauses: spans.slice(1).map((s, i) => ({ from: spans[i].to, to: s.from })), sp: { room: -60, voice: -16, spans, pauses: [] }, wasNear: true });
  const kept = asRecorded(read([blip, { from: 1.5, to: 3.5 }, { from: 3.9, to: 5.9 }, after]), a, holds, runs);
  assert.deepEqual([kept.from, kept.to], [1.5, 6.25]);
  const soft = asRecorded(read([{ from: 0.6, to: 0.95 }, { from: 1.5, to: 3.5 }, { from: 3.9, to: 5.9 }]), a, holds, runs);
  assert.equal(soft.from, 0.6);
  // A take whose room was not read in dBFS, as text to speech's digital
  // silence, keeps its reading as it is, and so does one in a quiet room,
  // which no reading holds to the room around each frame.
  assert.equal(asRecorded(m, { ...a, noise: -120 }, swings, runs), m);
  assert.equal(asRecorded(m, { ...a, noise: -60, speech: { voice: -16 } }, swings, runs), m);
  // A stretch of a take read so: the take's own reading there, in its time.
  const { heldAsRecorded } = require(path.join(lib, "voice-fit"));
  const part = heldAsRecorded(m, a, 3.0, 7.4);
  assert.ok(Math.abs(part.from - 0) < 0.03 && Math.abs(part.to - 2.9) < 0.05, JSON.stringify({ from: part.from, to: part.to }));
});

test("a line read as the take was recorded, where ffmpeg 4.4's runs leave the room swinging, runs on through the soft words at its end that the noise reduction left standing over that room, which as recorded sit 2 dB over the room, and not into the room alone (rule 15, the seventh fix round)", () => {
  const { heldAsRecorded } = require(path.join(lib, "voice-fit"));
  const { speech } = require(path.join(lib, "scan"));
  // As recorded: 1.5 s of a room at -40 dBFS, a sentence of 3 s, its soft
  // end of 1.5 s 2 dB over the room, 1.5 s of the room.
  const words = (n) => Array.from({ length: n }, (_, i) => -16 - (i % 7));
  const room = (n, swing = 0) => Array.from({ length: n }, (_, i) => -40 + (i % 2 ? 0.5 : -0.5) + (swing ? (Math.floor(i / 5) % 2 ? swing : 0) : 0));
  const recorded = Float32Array.from([...room(150), ...words(300), ...Array(150).fill(-38), ...room(150)]);
  const spoken = speech(recorded, { most: 12, held: true });
  assert.ok(Math.abs(spoken.spans[spoken.spans.length - 1].to - 4.5) <= 0.05, JSON.stringify(spoken.spans));
  const a = { roomKnown: true, roomWhere: "between", noise: -40, speech: { voice: -16 }, duration: 7.5, spoken, runs: [{ from: 0, to: 1.5 }, { from: 4.5, to: 7.5 }] };
  // Cleaned: the room 20 dB down and swinging by 12 dB in 50 ms steps, the
  // soft end's syllables standing 4 to 5 dB over the swings every 0.3 s.
  const soft = Array.from({ length: 150 }, (_, i) => (i % 30 < 6 ? -43.5 : -60 + (Math.floor(i / 5) % 2 ? 12 : 0)));
  const cleaned = Float32Array.from([...room(150, 12).map((v) => v - 20), ...words(300), ...soft, ...room(150, 12).map((v) => v - 20)]);
  const m = { from: 0, to: 7.5, pauses: [], sp: { room: -72, voice: -16, spans: [{ from: 0, to: 7.5 }], pauses: [] } };
  // As recorded alone the line ends with its loud words; with the cleaned
  // levels it keeps its soft end, to its last syllable, and starts where
  // its words do, the swinging room before them no part of it.
  const bare = heldAsRecorded(m, a);
  assert.ok(Math.abs(bare.to - 4.5) <= 0.05, String(bare.to));
  const kept = heldAsRecorded(m, a, 0, 7.5, cleaned);
  assert.ok(kept.to >= 5.7 && kept.to <= 5.85, String(kept.to));
  assert.ok(Math.abs(kept.from - 1.5) <= 0.05, String(kept.from));
  // A sentence with no soft end, the swinging room right after it: no more.
  const plain = Float32Array.from([...room(150), ...words(300), ...room(300)]);
  const b = { ...a, spoken: speech(plain, { most: 12, held: true }) };
  const after = Float32Array.from([...room(150, 12).map((v) => v - 20), ...words(300), ...room(300, 12).map((v) => v - 20)]);
  assert.ok(Math.abs(heldAsRecorded(m, b, 0, 7.5, after).to - 4.5) <= 0.05, String(heldAsRecorded(m, b, 0, 7.5, after).to));
});

test("a stretch under 0.15 s that a reading held to the room around each frame finds in a cleaned take's quiet stretch, where the take as recorded reads no word, is a swing of the room standing under 8 dB over it, and a soft word standing more stays (rule 15, the seventh fix round)", () => {
  const { roomSwing } = require(path.join(lib, "voice-fit"));
  const { speech } = require(path.join(lib, "scan"));
  // As recorded: 1.5 s of a room at -40 dBFS, two sentences with a pause of
  // 2 s between them, 1.5 s of the room.
  const words = (n) => Array.from({ length: n }, (_, i) => -16 - (i % 7));
  const room = (n) => Array.from({ length: n }, (_, i) => -40 + (i % 2 ? 0.5 : -0.5));
  const recorded = Float32Array.from([...room(150), ...words(200), ...room(200), ...words(200), ...room(150)]);
  const spoken = speech(recorded, { most: 12, held: true });
  const a = { roomKnown: true, roomWhere: "between", noise: -40, speech: { voice: -16 }, duration: 9, spoken, runs: [{ from: 0, to: 1.5 }, { from: 3.5, to: 5.5, between: true }, { from: 7.5, to: 9 }] };
  // Cleaned, the room 25 dB down, with 50 ms at 0.75 s 5 dB over it and
  // 0.1 s at 4.5 s 12 dB over it.
  const cleaned = Float32Array.from(recorded, (v, i) => (v < -30 ? v - 25 + (i >= 75 && i < 80 ? 5 : 0) + (i >= 450 && i < 460 ? 12 : 0) : v));
  const swing = roomSwing(a, cleaned);
  assert.equal(swing({ from: 0.75, to: 0.8 }), true);
  assert.equal(swing({ from: 4.5, to: 4.6 }), false);
  // Longer, or over a word as recorded, or outside the quiet stretches: no swing.
  assert.equal(swing({ from: 0.7, to: 0.9 }), false);
  assert.equal(swing({ from: 2.0, to: 2.05 }), false);
  // A take not read so (its room 40 dB under the voice) has none.
  assert.equal(roomSwing({ ...a, noise: -60 }, cleaned), null);
});

test("a line file that runs on after its last word that stands out gives that stretch up first where it is too long for its time, before any pause is cut or it is played faster, and its captions end at that word (rule 15, the seventh fix round)", async () => {
  const { place } = require(path.join(lib, "place"));
  const synth = require("./synth");
  // Words from 0.08 to 4.0 s with a pause at 2 s, then 2 s of the file's
  // room after them, kept as the stretch that may hold softer words.
  const audio = synth.voice(6.15, [[0.08, 2.0], [2.6, 4.0]], { seed: 651 });
  const m = { from: 0.08, to: 6.0, soft: 2, pauses: [{ from: 2.0, to: 2.6 }], sp: { room: -40, voice: -16 }, kept: true };
  const next = synth.voice(1.2, [[0.08, 1.0]], { seed: 652 });
  const second = { n: 2, time: 6, audio: next, m: { from: 0.08, to: 1.0, pauses: [], sp: { room: -70, voice: -20 } } };
  // Room for all of it: kept whole.
  const roomy = await place([{ n: 1, time: 0, audio, m }, { ...second, time: 7 }], { end: 10 });
  assert.equal(roomy[0].fit, "fits");
  assert.ok(Math.abs(roomy[0].end - roomy[0].start - 5.92) < 0.01, String(roomy[0].end - roomy[0].start));
  assert.ok(Math.abs(roomy[0].wordsEnd - (roomy[0].start + 3.92)) < 0.01, String(roomy[0].wordsEnd));
  assert.equal(roomy[0].endCut, 0);
  // 5.5 s from its lead to the next cue's gap: the stretch goes first, by
  // 0.42 s, and nothing else is done; the line still starts on its lead.
  const tight = await place([{ n: 1, time: 0, audio, m }, second], { end: 10 });
  assert.equal(tight[0].fit, "fits");
  assert.ok(Math.abs(tight[0].start - 0.2) < 0.001, String(tight[0].start));
  assert.ok(tight[0].end <= 6 - 0.3 + 0.005, String(tight[0].end));
  assert.ok(Math.abs(tight[0].endCut - 0.42) < 0.02, String(tight[0].endCut));
  assert.equal(tight[0].tightened, 0);
  // Too long for its words alone: all of the stretch goes, then the pause.
  const short = await place([{ n: 1, time: 0, audio, m }, { ...second, time: 3.5 }], { end: 10 });
  assert.ok(Math.abs(short[0].endCut - 2) < 0.01, String(short[0].endCut));
  assert.ok(short[0].tightened > 0.05, JSON.stringify({ fit: short[0].fit, tightened: short[0].tightened }));
  // Its captions end at its last word that stands out, not with the room
  // after it.
  const caps = build([{ ...roomy[0], text: "One two three four five." }], { end: 10 });
  assert.ok(caps.phrases[0].end <= roomy[0].wordsEnd + 0.001, JSON.stringify(caps.phrases));
  assert.ok(caps.captions[0].end <= roomy[0].wordsEnd + 0.25, JSON.stringify(caps.captions));
});

test("the near silence a recorder leaves before a short file's room starts is no room, so a file of one sentence over a drone with no pause has its room not measured, while a quiet room recorded before the first word of a dense take is read, and so is a model's floor at both ends (rule 5, the seventh fix round)", () => {
  const { takeRoom, nearSilence, speech } = require(path.join(lib, "scan"));
  // 45 frames of noise at -85 dBFS, then a sentence over a drone 13 dB
  // under the voice, its quietest syllables at the drone's level.
  const sentence = (n, floor) => Array.from({ length: n }, (_, i) => (i % 9 === 0 ? floor : -15 - (i % 5)));
  const near = (n, at = -85) => Array.from({ length: n }, (_, i) => at + (i % 2 ? 0.5 : -0.5));
  const levels = Float32Array.from([...near(45), ...sentence(640, -28)]);
  const sp = speech(levels, {});
  assert.ok(nearSilence(levels, sp) >= -90 && nearSilence(levels, sp) <= -80, String(nearSilence(levels, sp)));
  const r = takeRoom(levels, sp, {});
  assert.equal(r.known, false, JSON.stringify({ known: r.known, level: r.level, where: r.where }));
  // A second of a quiet room at -72 dBFS before a dense take whose quietest
  // syllables sit at -50: that is the room, read at the edge.
  const quiet = Float32Array.from([...near(100, -72), ...sentence(640, -50)]);
  const q = takeRoom(quiet, speech(quiet, {}), {});
  assert.ok(q.known && q.where === "edges" && Math.abs(q.level + 72) < 1, JSON.stringify({ known: q.known, level: q.level, where: q.where }));
  // A model's line dips toward silence between its sounds: its floor at
  // -85 dBFS at both ends is its room.
  const peaks = Float32Array.from([...near(45), ...Array.from({ length: 640 }, (_, i) => (i % 40 === 0 ? -80 : i % 9 === 1 ? -40 : -10 - (i % 5))), ...near(45)]);
  const model = Float32Array.from([...near(45), ...sentence(640, -60), ...near(45)]);
  assert.equal(nearSilence(model, speech(model, {}), { peaks }), null);
});

test("a line file learns its noise before its first word, where its recording started on the room alone, rather than in a quiet stretch further on that can be its softer last words; a take whose room was read at its edges does too (rule 6, the seventh fix round)", () => {
  const { settings } = require(path.join(lib, "clean"));
  const base = (over) => ({ map: { pan: "" }, info: { audio: { channels: 1 } }, speech: { voice: -14, room: -34, spans: [{ from: 0.5, to: 3.4 }], pauses: [] }, hum: { found: false }, sibilance: null, bed: null, roomKnown: true, noise: -34, roomWhere: "between", ...over });
  // 0.45 s of the room before the first word, and a quiet stretch of 0.9 s
  // between the words.
  const runs = [{ from: 3.4, to: 4.3, between: true }, { from: 0, to: 0.45 }];
  assert.ok(settings(base({ runs })).denoise.sample.from >= 3.4, "a take learns between its words");
  assert.ok(settings(base({ runs }), { lineFile: true }).denoise.sample.from < 0.1, "a line file before its first word");
  // Read at its edges, a stretch of 1 s after the last word and 0.45 s
  // before the first: the one before.
  const edges = [{ from: 0, to: 0.45, between: true }, { from: 3.4, to: 4.4, between: true }];
  assert.ok(settings(base({ runs: edges, roomWhere: "edges" })).denoise.sample.from < 0.1, JSON.stringify(settings(base({ runs: edges, roomWhere: "edges" })).denoise));
  // Under 0.3 s before it: the other.
  assert.ok(settings(base({ runs: [{ from: 0, to: 0.2, between: true }, { from: 3.4, to: 4.4, between: true }], roomWhere: "edges" })).denoise.sample.from >= 3.4);
});

test("the note on a split by pauses with no script over a loud room comes where one line holds more than an even share of the take and another under half of one, whether or not a line runs over, and never for a short line beside none over an even share, as a short cue gives one (rule 15, H28, the seventh fix round)", () => {
  const { splitShort } = require(path.join(lib, "voice-fit"));
  // fading-ends at 22 dB on ffmpeg 8: two sentences in line 1, half of one
  // in lines 2 and 3, every line fitting its cue.
  assert.equal(splitShort([9.2, 1.7, 1.84, 4.27, 4.27], 25.5), "Line 1 holds 9.2 s, more than an even share of the 21.3 s the lines hold, while line 2 holds only 1.7 s, under half of one: the pauses the split went by may not be where the lines end. Over a loud, steady sound under the voice, the last sound of a sentence can make the pause after it read shorter than one inside a sentence. Listen to where the lines start in wave.png, and give the script with --script, and with it the word times with --words if the split is still off.");
  assert.match(splitShort([9.2, 1.7, 1.84, 4.27, 4.27], 25.5, { near: false, bed: true }), /Over music or another sound under the voice/);
  // Three sentences 3 s apart split right on cues 0, 9 and 10: the last is
  // short, and none holds more than an even share.
  assert.equal(splitShort([6.9, 7.38, 4.05], 26.95), null);
  // A quiet room: none.
  assert.equal(splitShort([9.2, 1.7, 1.84, 4.27, 4.27], 25.5, { near: false }), null);
});

test("the words on a fit's silence for a fit of line files say one or more of its line files held an earlier fit's lines, as holds of one file and of all, and for what a clean cut in time made of its track name the room of the line files that fit was made of, never a take's (v8 round)", () => {
  const { fitSilenceSaid } = require(path.join(lib, "report"));
  // Of a fit that laid more than one line (`many`); where it laid one,
  // the words say no more than that the lines are held (D22 of the v10
  // decisions, the test of fitSilenceSaid's `many` below).
  for (const sure of [true, false]) {
    for (const of of ["fit", "lines"]) {
      const said = fitSilenceSaid({ of, sure, lineFiles: true, many: true });
      assert.match(said, new RegExp(`^One or more of the fit's line files ${sure ? "held" : "can have held"} an earlier voiceoverfit fit's lines: `), said);
      assert.match(said, /, not those files' room, and /, said);
      assert.doesNotMatch(said, /take's|fit's take/, said);
    }
    const cut = fitSilenceSaid({ sure, lineFiles: true, many: true });
    assert.equal(cut, `The silence between its lines ${sure ? "is" : "can be"} digital silence a voiceoverfit fit laid there, not the room of the line files that fit was made of, and this reading can take it for the room.`);
    // Of a track read as a take whose fit this reading does not know to
    // have had a take or line files: words that hold for both (item 9 of
    // the v8 rechecks: "not the take's room" was said of a fit of line
    // files changed in place).
    assert.match(fitSilenceSaid({ sure, many: true }), /, not the room of the take or line files that fit was made of, /);
  }
});

test("the note of a clean of a fit's track whose lines hold no pause says no pause inside a line is long enough to learn the room's sound from only where none of 0.25 s or more lies there, and elsewhere that the room's sound was not learned; where the take or the line files held an earlier fit's lines, the same and no --no-clean way out (rule 13, H29, the v8, v9 and v10 rounds)", () => {
  const { noPauseInLines } = require(path.join(lib, "clean"));
  const plain = "No pause inside a line here is long enough to learn the room's sound from, so no noise reduction ran.";
  const learned = "The room's sound was not learned here, so no noise reduction ran.";
  assert.equal(noPauseInLines({ fit: { files: 3, taken: -120, by: "cues.json" } }), plain);
  for (const taken of [-120, null, -60]) assert.doesNotMatch(noPauseInLines({ fit: { by: "cues.json", taken } }), /text to speech|noise gate/);
  // A pause of 0.25 s or more inside a line, as the reading of the track
  // gives its pauses and the fit its lines: no claim that none is long
  // enough (v9 round), nor what the fit kept of the take (v10 round).
  const lines = [{ from: 0.2, to: 2.23 }, { from: 10.2, to: 14.99 }];
  const read = (pauses, fit) => noPauseInLines({ lines: { known: false, hummed: false }, spoken: { pauses }, fit: { lines, by: "cues.json", ...fit } });
  assert.equal(read([{ from: 2.18, to: 10.25 }, { from: 12.25, to: 12.7 }], { taken: null }), learned);
  assert.equal(read([{ from: 12.25, to: 12.7 }], { taken: -66 }), learned);
  assert.equal(read([{ from: 12.25, to: 12.7 }], { taken: -66, cleaned: false }), `${learned} The fit cleaned nothing (--no-clean): run the fit again without that flag.`);
  assert.equal(read([{ from: 12.25, to: 12.7 }], { taken: -120, fitSilence: "laid" }), learned);
  // A gap the fit placed, its lines reaching under a tenth of a second
  // into it, and a pause inside a line under 0.25 s, keep it.
  assert.equal(read([{ from: 2.18, to: 10.25 }, { from: 12.25, to: 12.45 }], { taken: -66 }), plain);
  // Where the fit's take or line files held an earlier fit's lines, that
  // silence is that fit's, as VOICE.md says above the note: the note says
  // no more of it, where it called it text to speech's (v8 round), and
  // gives no --no-clean way out, which would not change it.
  for (const fitSilence of ["laid", "named"]) {
    assert.equal(noPauseInLines({ fit: { files: 2, taken: -120, by: "cues.json", fitSilence } }), plain);
    assert.equal(noPauseInLines({ fit: { taken: -120, by: "cues.json", fitSilence } }), plain);
    assert.equal(noPauseInLines({ fit: { taken: -66, by: "cues.json", fitSilence, cleaned: false } }), plain);
  }
});
test("VOICE.md names the musicfit a fit ran by its version and where it came from, never by its path on this machine (the seventh fix round)", () => {
  const { fitMarkdown } = require(path.join(lib, "report-fit"));
  const fit = (music) => ({ source: { videoFile: null, voice: "take.wav", cues: "--cues", cueKind: "cues", split: "pauses", lines: "cues", script: null }, length: 42, frames: 1260, fps: 30, loudness: { integrated: -16, truePeak: -1, target: -16, limited: false, mix: { integrated: -16, truePeak: -1 } }, mix: "mix.wav", video: null, captions: null, lines: [], before: { loudness: -20, truePeak: -3, room: -60, roomAfter: -66, hum: null, where: "between" }, clean: { steps: ["Cut the rumble under 80 Hz."], skipped: [], hum: null }, settings: { lead: 0.2, gap: 0.3, maxSpeed: 1.1 }, warnings: [], notes: [], music, videoSound: null });
  assert.match(fitMarkdown(fit({ dir: "music", track: "music-a.mp3", musicfit: { version: "0.2.1", from: "installed with voiceoverfit" }, cues: null })), /\d\. Ran musicfit 0\.2\.1 \(installed with voiceoverfit\) on `music-a\.mp3` and voice\.wav: it fitted the track to 42\.00 s and ducked it under the voice\./);
  assert.match(fitMarkdown(fit({ dir: "music", track: "music-a.mp3", musicfit: { version: null, from: "found on PATH" }, cues: null })), /\d\. Ran musicfit \(found on PATH\) on `music-a\.mp3`/);
});

test("the note on a split by pauses with no script weighs each line against an even share of the speech the lines hold, not of the take with its silences, and comes only where a pause left inside a line is as long as, or near, the shortest one the split cut at (rule 15, the eighth fix round)", () => {
  const { splitShort, doubtful } = require(path.join(lib, "voice-fit"));
  // Three sentences 1 s apart, of 7.05, 7.62 and 3.23 s, in a take of
  // 20.3 s: an even share of the take is 6.77 s, of the lines' speech 5.97.
  assert.equal(splitShort([7.05, 7.62, 3.23], 20.3), null);
  // fading-ends at 22 dB keeps its note.
  assert.match(splitShort([9.2, 1.7, 1.84, 4.27, 4.27], 25.5), /^Line 1 holds 9\.2 s, more than an even share of the 21\.3 s the lines hold/);
  assert.equal(splitShort([9.2, 1.7, 1.84, 4.27, 4.27], 25.5, { doubt: false }), null);
  // Cut at pauses of 1.2 s, none inside a line over 0.39 s: no doubt; a
  // pause of 0.7 s left inside a line beside cuts of 0.85 s: doubt.
  const p = (from, to) => ({ from, to });
  const cuts = [p(8.5, 9.7), p(16.4, 17.6), p(21.5, 22.7)];
  assert.equal(doubtful(cuts, [...cuts, p(3.0, 3.39), p(12.0, 12.3)]), false);
  const inner = [p(3.0, 3.85), p(9.0, 9.85)];
  assert.equal(doubtful(inner, [...inner, p(6.0, 6.7)]), true);
});

test("a reading held to the room around each frame takes a stretch over that room apart from the words, before the first word or after the last, and in a cleaned take in a long pause too, for the room's own swing, and with it raises the rise a frame has to stand over that room to its highest such swing; one next to the words, as a reader's soft word after a short pause, stays a word, and so do a syllable after the last word and, as recorded, a phrase said softer between the words, however long (rule 15, the eighth fix round)", () => {
  const { speech } = require(path.join(lib, "scan"));
  const { random } = require("./synth");
  const r = random(5);
  // 10 ms levels: a room at -45 dBFS, words at -20 from 1.5 to 3.5 s and
  // from 4.4 to 6.4 s, in 8 s.
  const make = (edit) => {
    const v = new Float32Array(800);
    for (let i = 0; i < v.length; i++) v[i] = -45 + (r() - 0.5) * 2;
    for (const [a, b] of [[150, 350], [440, 640]]) for (let i = a; i < b; i++) v[i] = -20 + (r() - 0.5) * 6;
    edit(v);
    return v;
  };
  const spans = (v) => speech(v, { held: true, most: 12 }).spans.map((s) => [Math.round(s.from * 100) / 100, Math.round(s.to * 100) / 100]);
  // The room 7 dB up from 0.2 to 0.6 s, a second before the first word: no
  // word.
  const crest = make((v) => {
    for (let i = 20; i < 60; i++) v[i] += 7;
  });
  assert.ok(spans(crest)[0][0] >= 1.4, JSON.stringify(spans(crest)));
  // A room that swings 5 dB at half a hertz, 6.5 dB up from 0.2 to 0.6 s,
  // where it swings low, and 3 dB up from 6.45 to 6.9 s, right after the
  // last word, where it swings up, 6 dB over its quietest moments: with the
  // room's swing read before the first word, no word either.
  const swinging = (edit) =>
    make((v) => {
      for (let i = 0; i < v.length; i++) if (!(i >= 150 && i < 350) && !(i >= 440 && i < 640)) v[i] += 2.5 * Math.sin(Math.PI * (i * 0.01 - 0.9));
      edit(v);
    });
  const both = swinging((v) => {
    for (let i = 20; i < 60; i++) v[i] += 6.5;
    for (let i = 645; i < 690; i++) v[i] += 3;
  });
  const last = spans(both).slice(-1)[0];
  assert.ok(last[1] <= 6.5, JSON.stringify(spans(both)));
  assert.ok(speech(both, { held: true, most: 12 }).rise > 6, String(speech(both, { held: true, most: 12 }).rise));
  // The same over a room whose sound holds: the stretch before the first
  // word is a sound of its own, a breath or a rustle, no swing of the room,
  // and the one right after the last word is a soft word, as below; a
  // breath before the first word held a reader's soft words for the room in
  // all of a take (the ninth fix round).
  const lone = make((v) => {
    for (let i = 20; i < 60; i++) v[i] += 7;
    for (let i = 645; i < 690; i++) v[i] += 6;
  });
  assert.equal(speech(lone, { held: true, most: 12 }).rise, 4);
  assert.ok(spans(lone).slice(-1)[0][1] >= 6.85, JSON.stringify(spans(lone)));
  // Two clicks of a mouse 90 ms apart, 20 dB over the room for 20 ms each,
  // a second before the first word: they hold over the room for under
  // 40 ms, and are neither a word nor a swing, in a room that swings or not.
  for (const [name, v] of [["steady", make((x) => [10, 11, 19, 20].forEach((i) => (x[i] += 20)))], ["swinging", swinging((x) => [10, 11, 19, 20].forEach((i) => (x[i] += 20)))]]) {
    const read = speech(v, { held: true, most: 12 });
    assert.ok(read.spans[0].from >= 1.4, `${name}: ${JSON.stringify(read.spans)}`);
    assert.ok(read.rise < 9, `${name}: ${read.rise}`);
  }
  // In a cleaned take whose room, taken 25 dB down, swings, a stretch 25 dB
  // over it raises the rise to no more than what a noise reduction leaves
  // of a room swings, 18 dB.
  const deep = new Float32Array(800);
  for (let i = 0; i < deep.length; i++) deep[i] = -70 + (r() - 0.5) * 2 + 2.5 * Math.sin(Math.PI * (i * 0.01 - 0.9));
  for (const [a, b] of [[150, 350], [440, 640]]) for (let i = a; i < b; i++) deep[i] = -10 + (r() - 0.5) * 6;
  for (let i = 20; i < 60; i++) deep[i] = -45 + (r() - 0.5) * 2;
  assert.ok(speech(deep, { held: true, most: 12, wasNear: true, cleaned: true }).rise <= 18, String(speech(deep, { held: true, most: 12, wasNear: true, cleaned: true }).rise));
  // A soft word 6 dB over the room 0.3 s after the last word, the room
  // steady elsewhere: a word.
  const soft = make((v) => {
    for (let i = 670; i < 700; i++) v[i] += 6;
  });
  assert.ok(spans(soft).slice(-1)[0][1] >= 6.95, JSON.stringify(spans(soft)));
  // A syllable of 0.15 s 6 dB over the room, 0.7 s after the last word:
  // a word as recorded, shorter than a swing there lasts.
  const syllable = make((v) => {
    for (let i = 710; i < 725; i++) v[i] += 6;
  });
  assert.ok(spans(syllable).slice(-1)[0][1] >= 7.2, JSON.stringify(spans(syllable)));
  // A phrase said softer between the words, its syllables 7 dB over the
  // room from 3.6 to 5.2 s, the room alone for 0.6 s on either side of it,
  // none of it over the plain threshold: words as recorded, and the rise
  // stays where it was (drone220's second sentence).
  const between = make((v) => {
    for (let i = 300; i < 580; i++) v[i] = -45 + (r() - 0.5) * 2;
    for (let i = 360; i < 520; i++) v[i] = i % 20 < 14 ? -38 : -44;
  });
  const read = speech(between, { held: true, most: 12 });
  assert.ok(read.spans.some((x) => x.from <= 3.65 && x.to >= 5.15), JSON.stringify(spans(between)));
  assert.equal(read.rise, 4);
  // The same once cleaned, where a noise reduction leaves the room's
  // swings brief and a word it left standing stands well over them: a
  // swing there, apart from the words.
  const cleaned = speech(between, { held: true, most: 12, cleaned: true });
  assert.ok(!cleaned.spans.some((x) => x.from > 3.55 && x.to < 5.25), JSON.stringify(cleaned.spans));
  // Once cleaned, 40 ms of what the noise reduction left 0.9 s before the
  // first word, and a swing of 0.16 s 0.3 s before that: no word, the
  // first word reaching half a second only, and a syllable carrying none
  // further (lead-pm3's third file on ffmpeg 8 was laid from 0.07 s, 1.4 s
  // before its first word).
  // What a noise reduction left of a room that swings 5 dB at half a hertz,
  // 40 dB under the words (the ninth fix round: in a room whose sound holds,
  // a stretch apart from the words tells no swing).
  const cleanedSwing = (edit) => {
    const v = new Float32Array(800);
    for (let i = 0; i < v.length; i++) v[i] = -60 + (r() - 0.5) * 2 + 2.5 * Math.sin(Math.PI * (i * 0.01 - 0.9));
    for (const [a, b] of [[150, 350], [440, 640]]) for (let i = a; i < b; i++) v[i] = -20 + (r() - 0.5) * 6;
    edit(v);
    return v;
  };
  const lead = cleanedSwing((v) => {
    for (let i = 56; i < 60; i++) v[i] += 7;
    for (let i = 10; i < 26; i++) v[i] += 7;
  });
  assert.ok(speech(lead, { held: true, most: 12, wasNear: true, cleaned: true }).spans[0].from >= 1.4, JSON.stringify(speech(lead, { held: true, most: 12, wasNear: true, cleaned: true }).spans));
  // And 50 ms of it 0.75 s after the last word, a swing of 0.4 s 0.3 s
  // after that: the swing is the room's, and the line ends at its last
  // word (take-pm3's second line by its script ran 1.7 s into the pause
  // after it).
  const tail = cleanedSwing((v) => {
    for (let i = 715; i < 720; i++) v[i] += 6;
    for (let i = 750; i < 790; i++) v[i] += 7;
  });
  assert.ok(speech(tail, { held: true, most: 12, wasNear: true, cleaned: true }).spans.slice(-1)[0].to <= 6.5, JSON.stringify(speech(tail, { held: true, most: 12, wasNear: true, cleaned: true }).spans));
});

test("a line of a split read on the cleaned take, where ffmpeg 4.4's runs leave the room swinging, keeps the edges that reading gives it and takes its pauses where the take reads them as recorded, between those edges (rule 15, H28, the eighth fix round)", () => {
  const { pausesAsRecorded } = require(path.join(lib, "voice-fit"));
  // The take as recorded: words from 1.0 to 2.0 s and from 2.5 to 3.4 s,
  // and one from 0.6 to 0.7 s, before the line's edge.
  const on = new Uint8Array(500);
  for (const [a, b] of [[60, 70], [100, 200], [250, 340]]) for (let i = a; i < b; i++) on[i] = 1;
  const a = { spoken: { on, spans: [] } };
  // The line's stretch from 0.5 s; read on the cleaned take, its words from
  // 0.45 to 3.1 s of that stretch, the sentence's end fading over what the
  // runs left of the room, its pause shorter.
  const m = { from: 0.45, to: 3.1, pauses: [{ from: 1.7, to: 1.9 }], sp: { room: -70, spans: [], pauses: [{ from: 1.7, to: 1.9 }] } };
  const r = pausesAsRecorded(m, a, 0.5, 4.5);
  assert.equal(r.from, 0.45);
  assert.equal(r.to, 3.1);
  assert.deepEqual(r.pauses.map((p) => [Math.round(p.from * 100) / 100, Math.round(p.to * 100) / 100]), [[1.5, 2]]);
  assert.deepEqual(r.sp.pauses, r.pauses);
  // A line laid whole, or none, as it was.
  assert.equal(pausesAsRecorded(null, a, 0.5, 4.5), null);
  const whole = { from: 0, to: 4, pauses: [], sp: {}, whole: true };
  assert.equal(pausesAsRecorded(whole, a, 0.5, 4.5), whole);
});

test("a fit's clean summary gives pauses too uneven to learn the room from as its reason only where no line file had no pause at all, which a second of the room before its first word would let the noise reduction learn; clean's settings say which a take had (rule 13, A17, A39, the eighth fix round)", () => {
  const { cleanSummary } = require(path.join(lib, "voice-fit"));
  const { settings } = require(path.join(lib, "clean"));
  const take = (st) => ({ st: { done: [], skipped: [], notches: [], ...st }, a: { hum: { found: false }, roomKnown: true, noise: -40 } });
  assert.equal(cleanSummary([take({ uneven: true }), take({ uneven: true })]).uneven, true);
  assert.equal(cleanSummary([take({ uneven: true }), take({ noPause: true })]).uneven, undefined);
  assert.equal(cleanSummary([take({ noPause: true })]).uneven, undefined);
  const base = (over) => ({ map: { pan: "" }, info: { audio: { channels: 1 } }, speech: { voice: -20, pauses: [] }, hum: { found: false }, sibilance: null, runs: [], bed: null, roomKnown: true, noise: -40, ...over });
  const uneven = settings(base({ speech: { voice: -20, pauses: [{ from: 1, to: 1.6 }] } }));
  assert.equal(uneven.uneven, true);
  assert.equal(uneven.noPause, undefined);
  assert.equal(settings(base({})).noPause, true);
  assert.equal(settings(base({ roomKnown: false })).noPause, true);
});

test("the near silence a recorder leaves at a file's ends is found against the quietest moments between the words, at -80 dBFS or under where it sits 20 dB under them and at any level where it sits 40 dB under them and holds steady, never a fade nor a quiet room before a dense take; marked as absent, it is no room for a reading that would else take it for one (rule 2, rule 5, the eighth fix round)", () => {
  const { nearEdges, nearSilence, speech } = require(path.join(lib, "scan"));
  const { random } = require("./synth");
  const r = random(9);
  // A room at -42 dBFS around words at -18 from 1.8 to 8.3 s, with pauses,
  // 0.3 s of near silence at `level` at each end of 10.1 s.
  const make = (level, tail = null, room = -42) => {
    const v = new Float32Array(1010);
    for (let i = 0; i < v.length; i++) v[i] = room + (r() - 0.5) * 2;
    for (const [a, b] of [[180, 370], [405, 560], [600, 830]]) for (let i = a; i < b; i++) v[i] = -18 + (r() - 0.5) * 6;
    for (let i = 0; i < 30; i++) v[i] = level + (r() - 0.5);
    if (tail) tail(v);
    else for (let i = 980; i < 1010; i++) v[i] = level + (r() - 0.5);
    return v;
  };
  const marked = (m) => (m ? m.reduce((s, x) => s + x, 0) : 0);
  const near85 = make(-85);
  assert.equal(marked(nearEdges(near85)), 60);
  // Over a twentieth of the file it is the quietest 5 %: read as the room,
  // the room and the pauses are words; marked absent, they are not.
  assert.equal(speech(near85).spans.length, 1);
  assert.ok(speech(near85, { absent: nearEdges(near85) }).spans.length >= 3);
  // White noise at -77 dBFS, 35 dB under that room: a quiet room, as one
  // before a dense loud take can sit; under a room at -30 dBFS, 47 dB under
  // it, near silence.
  assert.equal(marked(nearEdges(make(-77))), 0);
  const loud = make(-77, null, -30);
  assert.equal(marked(nearEdges(loud)), 60);
  const sp = speech(loud, { absent: nearEdges(loud) });
  assert.ok(nearSilence(loud, sp, { far: true }) >= -77);
  // A fade from the room to digital silence over the last second: only
  // what sits at -80 dBFS or under is near silence.
  const fade = make(-85, (v) => {
    for (let i = 910; i < 1010; i++) v[i] = -42 - ((i - 910) / 100) * 55;
  });
  const m = nearEdges(fade);
  for (let i = 910; i < 1010; i++) if (m[i]) assert.ok(fade[i] <= -80.5, `${i}: ${fade[i]}`);
  // So under a room at -30 dBFS, where the far bound, 40 dB under it, sits
  // over -80 dBFS: a fade that does not hold steady is walked again at the
  // close bound, and only what sits at -80 dBFS or under is near silence (the
  // ninth fix round: no test had the steady bound decide anything).
  const fadeLoud = make(-85, (v) => {
    for (let i = 910; i < 1010; i++) v[i] = -30 - ((i - 910) / 100) * 65;
  }, -30);
  const ml = nearEdges(fadeLoud);
  let markedLoud = 0;
  for (let i = 910; i < 1010; i++) if (ml && ml[i]) {
    markedLoud++;
    assert.ok(fadeLoud[i] <= -79.99, `${i}: ${fadeLoud[i]}`);
  }
  assert.ok(markedLoud >= 10, String(markedLoud));
});

test("a room that steps up or down, or comes on and goes off again, part way through a take is read from the take's own quiet, its louder part's room at its own level from the last stretch of the quieter to the first of the louder, where the room rises in a pause; a dense take's soft syllables, which hold a quarter of a second at a time, and a voice that fades out at the take's end are no such room (rule 15, the eleventh fix round)", () => {
  const { roomSteps, STEP } = require(path.join(lib, "scan"));
  const { random } = require("./synth");
  const r = random(41);
  // 10 ms levels of a take of 24.4 s: words at -18 dBFS from 1.6 to 7.6, 10.6
  // to 15.6 and 18.6 to 22.8 s over a room at -47 that `louder` raises.
  const take = (louder) => {
    const v = new Float32Array(2440);
    for (let i = 0; i < v.length; i++) v[i] = -47 + louder(i * STEP) + (r() - 0.5) * 3;
    for (const [a, b] of [[160, 760], [1060, 1560], [1860, 2280]]) for (let i = a; i < b; i++) v[i] = -18 + (r() - 0.5) * 8;
    return v;
  };
  const smooth = (v) => Float32Array.from(v, (_, i) => {
    let p = 0;
    let c = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(v.length - 1, i + 2); k++) {
      p += 10 ** (v[k] / 10);
      c++;
    }
    return 10 * Math.log10(p / c);
  });
  const read = (v) => roomSteps(v, smooth(v), { room: -49, voice: -16 });
  // 10 dB louder from 9 s on, in the first pause: the louder part's room from
  // where it rises, the rest at the take's.
  const up = read(take((t) => (t >= 9 ? 10 : 0)));
  assert.ok(up, "found");
  assert.ok(up[Math.round(8.5 / STEP)] < -47, String(up[Math.round(8.5 / STEP)]));
  assert.ok(up[Math.round(9.3 / STEP)] > -42, String(up[Math.round(9.3 / STEP)]));
  assert.ok(up[Math.round(20 / STEP)] > -42, String(up[Math.round(20 / STEP)]));
  // Louder until 9 s, and louder from 9 to 17 s only.
  const down = read(take((t) => (t < 9 ? 8 : 0)));
  assert.ok(down && down[Math.round(0.5 / STEP)] > -44 && down[Math.round(20 / STEP)] < -47);
  const cycle = read(take((t) => (t >= 9 && t < 17 ? 8 : 0)));
  assert.ok(cycle && cycle[Math.round(2 / STEP)] < -47 && cycle[Math.round(16 / STEP)] > -44 && cycle[Math.round(18 / STEP)] < -47);
  // A room that holds has none, nor one that comes on and goes off twice.
  assert.equal(read(take(() => 0)), null);
  assert.equal(read(take((t) => ((t >= 9 && t < 10.5) || (t >= 16 && t < 18) ? 8 : 0))), null);
  // Soft syllables 12 dB over the room for a quarter of a second at a time,
  // all after a second of it before the first word, as a dense take has them.
  const dense = new Float32Array(2000);
  for (let i = 0; i < dense.length; i++) dense[i] = i < 100 ? -47 + (r() - 0.5) * 3 : -18 + (r() - 0.5) * 8;
  for (let k = 0; k < 6; k++) for (let i = 300 + k * 250; i < 325 + k * 250; i++) dense[i] = -35 + (r() - 0.5) * 2;
  assert.equal(read(dense), null);
  // The voice fading from -20 to -44 dBFS over the take's last 4 s.
  const fade = take(() => 0);
  for (let i = 2040; i < 2440; i++) fade[i] = Math.max(-47 + (r() - 0.5) * 3, -20 - ((i - 2040) / 400) * 30);
  for (let i = 0; i < 2040; i++) if (fade[i] < -40) fade[i] = -18 + (r() - 0.5) * 8;
  assert.equal(read(fade), null);
  // A breath or a held syllable of 0.6 s 18 dB over the room in the first
  // sentence, the room 10 dB louder from the middle of the second pause on:
  // the louder part is found all the same, as it was not with that held
  // breath counted as a louder part of its own (the eleventh fix round).
  const held = take((t) => (t >= 17 ? 10 : 0));
  for (let i = 400; i < 460; i++) held[i] = -29 + (r() - 0.5);
  const late = read(held);
  assert.ok(late, "found");
  assert.ok(late[Math.round(5 / STEP)] < -47 && late[Math.round(20 / STEP)] > -42, `${late[Math.round(5 / STEP)]} ${late[Math.round(20 / STEP)]}`);
  // Louder until 9 s, a soft last word of 0.6 s 6 dB over that louder room
  // whose nearest louder stretch before it lies 5 s back: it is taken down
  // to the louder room around it, where the room there rose 4 dB toward it
  // and read the word as a pause (the eleventh fix round).
  const soft = take((t) => (t < 9 ? 10 : 0));
  for (let i = 680; i < 740; i++) soft[i] = -31 + (r() - 0.5);
  const off = read(soft);
  assert.ok(off, "found");
  for (const t of [3, 5, 7]) assert.ok(off[Math.round(t / STEP)] < -38, `${t} s: ${off[Math.round(t / STEP)]}`);
});

test("over a room that steps up in a pause, the room a reading holds each frame to reaches the louder level 20 ms ahead of the step, so a step the noise reduction smeared over 40 ms reads as no word in that pause (rule 15, the eleventh fix round)", () => {
  const { speech, STEP } = require(path.join(lib, "scan"));
  const { random } = require("./synth");
  // 10 ms levels of a cleaned take of 24.4 s: words at -24 dBFS from 1.6 to
  // 6.6, 8.6 to 13 and 15 to 19.6 s, the room at -64 that steps to -36 at
  // 7.57 s in the first pause over 60 ms, as ffmpeg 8 left a 10 dB step;
  // a tick at 7.98 s parts the louder room's first stretch from the next.
  for (const seed of [43, 44]) {
    const r = random(seed);
    const v = new Float32Array(2440);
    for (let i = 0; i < v.length; i++) v[i] = (i < 757 ? -64 : -36) + (r() - 0.5) * 2;
    [-64, -61, -54, -42, -39, -37.5, -37, -37].forEach((x, k) => (v[757 + k] = x));
    v[798] = -28;
    v[799] = -29;
    for (const [a, b] of [[160, 660], [860, 1300], [1500, 1960]]) for (let i = a; i < b; i++) v[i] = -24 + (r() - 0.5) * 8;
    const sp = speech(v, { most: 12, held: true, wasNear: true, cleaned: true, steps: true });
    assert.ok(sp.rooms, "steps found");
    // Before, the room rose in a straight line over the smear, 4 dB under
    // its 50 ms levels, and 40 ms there read as a word that parted the 2 s
    // pause in two pauses under a second, which a clean left whole.
    assert.deepEqual(sp.spans.filter((x) => x.from > 6.7 && x.to < 8.5), [], `seed ${seed}`);
    assert.equal(sp.spans.length, 3, sp.spans.map((x) => `${x.from}-${x.to}`).join(" "));
    const at = (t) => sp.rooms[Math.round(t / STEP)];
    assert.ok(at(7.5) < -60 && at(7.59) > -40, `${at(7.5)} ${at(7.59)}`);
  }
});

test("a reading of a cleaned take misses a pause the take as recorded holds where the room the cleaning left there stands 10 dB or more over the rest for most of it, or, over a room that changes level part way, where a second of the louder part's room reads as speech once cleaned that reads as pause as recorded; a sound in a pause over a room that holds one level, which the cleaned reading takes for a word, is none such (rule 15, the tenth and eleventh fix rounds)", () => {
  const { lostPause } = require(path.join(lib, "voice-fit"));
  const { spansOf } = require(path.join(lib, "scan"));
  // As recorded: words from 1 to 4 s and 7 to 10 s, a pause of 3 s between.
  const n = 1100;
  const said = new Uint8Array(n);
  for (const [a, b] of [[100, 400], [700, 1000]]) said.fill(1, a, b);
  const a = { spoken: { ...spansOf(said), room: -50, voice: -20 }, runs: [] };
  // Cleaned: the room at -70, and in the pause a sound from 5.2 to 5.8 s that
  // reads as a word, its longest stretch of pause under half of it.
  const levels = new Float32Array(n).fill(-70);
  for (const [x, y] of [[100, 400], [700, 1000]]) levels.fill(-22, x, y);
  levels.fill(-50, 520, 580);
  const cleaned = new Uint8Array(n);
  for (const [x, y] of [[100, 400], [520, 580], [700, 1000]]) cleaned.fill(1, x, y);
  const sp = { ...spansOf(cleaned), room: -70, voice: -22 };
  assert.equal(lostPause(sp, a, levels), false);
  // The same pause where the room left stands 12 dB over the rest, read as
  // speech once cleaned: lost.
  const louder = Float32Array.from(levels);
  louder.fill(-58, 400, 700);
  const run = Uint8Array.from(cleaned);
  run.fill(1, 400, 700);
  assert.equal(lostPause({ ...spansOf(run), room: -70, voice: -22 }, a, louder), true);
  // That louder room where the cleaned reading still holds most of the
  // pause, a sound of 0.2 s at its start the only word in it: not lost.
  const most = Uint8Array.from(cleaned);
  most.fill(0, 520, 580);
  most.fill(1, 420, 440);
  assert.equal(lostPause({ ...spansOf(most), room: -70, voice: -22 }, a, louder), false);
  // Over a room that changes level as recorded, a second of its louder part
  // read as speech once cleaned before the first word: lost, though no pause
  // between the words is.
  const rooms = new Float32Array(n).fill(-50);
  rooms.fill(-42, 0, 120);
  const before = Float32Array.from(levels);
  before.fill(-55, 0, 100);
  const head = Uint8Array.from(cleaned);
  head.fill(0, 520, 580);
  head.fill(1, 0, 400);
  const b = { spoken: { ...spansOf(said), room: -50, voice: -20, rooms }, runs: [] };
  assert.equal(lostPause({ ...spansOf(head), room: -70, voice: -22 }, b, before), true);
  assert.equal(lostPause({ ...spansOf(head), room: -70, voice: -22 }, a, before), false);
});

test("a words file whose pauses fall where the take reads as speech all through, as over a loud room whose pauses read as speech, is weighed by its words alone, the take itself pausing for under half of their time (the tenth fix round)", () => {
  const { otherTake } = require(path.join(lib, "voice-clean"));
  // A take read as speech from 0.5 to 29.9 s, and its own words with a pause
  // of 0.7 s every 5 s.
  const on = new Uint8Array(3000);
  on.fill(1, 50, 2990);
  const words = [];
  for (let t = 0.5; t + 0.35 <= 29.9; t += 0.4) if (t % 5 < 4.3) words.push({ start: t, end: t + 0.35 });
  assert.equal(otherTake(words, on), null);
});

test("a line's sound apart from its words is told from the stretches the take as recorded reads, where given: on ffmpeg 4.4 the bursts its runs leave of the room stand between a breath and the words once cleaned (rule 15, the eleventh fix round)", () => {
  const { standsApart } = require(path.join(lib, "voice-fit"));
  const synth = require("./synth");
  const rate = 48000;
  const x = new Float32Array(Math.round(10 * rate));
  const add = (from, to, level, seed) => {
    const r = synth.random(seed);
    for (let i = Math.round(from * rate); i < Math.round(to * rate); i++) x[i] += 10 ** (level / 20) * 1.7 * (r() - 0.5);
  };
  add(0, 10, -60, 1);
  add(1.5, 7.6, -20, 2);
  add(8.8, 9.2, -36, 3);
  // The cleaned reading: bursts of the room every 0.3 s from the words to the
  // breath; as recorded, the words and the breath alone.
  const cleaned = [[1.5, 7.6], [7.9, 7.95], [8.2, 8.25], [8.5, 8.55], [8.8, 9.2]].map(([from, to]) => ({ from, to }));
  const m = { from: 1.5, to: 9.2, sp: { spans: cleaned, threshold: -45, voice: -20 } };
  assert.equal(standsApart(m, x), null);
  assert.deepEqual(standsApart(m, x, { spans: [{ from: 1.5, to: 7.6 }, { from: 8.8, to: 9.2 }] }), { first: 0, last: 1.2 });
});

test("a burst of typing that the take as recorded holds over the room for under 40 ms is masked frame by frame, however near the words, but for what lies within 0.15 s of a word (rule 15, the eleventh fix round)", () => {
  const { briefMask, spansOf, STEP } = require(path.join(lib, "scan"));
  // Words from 1 to 3 s and 5 to 7 s, and ten keystrokes 0.15 s apart from
  // 0.4 s after the first, one stretch once the gaps under 0.15 s between
  // them are filled, as the reading as recorded takes them. Masked whole or
  // not at all, it was kept as a word for its keystrokes within half a
  // second of the words.
  const n = 800;
  const on = new Uint8Array(n);
  on.fill(1, 100, 300);
  on.fill(1, 500, 700);
  const mask = briefMask({ ...spansOf(on), clicks: [[340, 478]] }, n);
  assert.ok(mask);
  // The keystroke 0.4 s after the words is masked past 0.15 s of them, and
  // the last, 0.25 s before the next words, as far as 0.15 s of those.
  assert.equal(mask[Math.round(3.1 / STEP)], 0);
  assert.equal(mask[Math.round(3.42 / STEP)], 1);
  assert.equal(mask[Math.round(4.6 / STEP)], 1);
  assert.equal(mask[Math.round(4.9 / STEP)], 0);
});

test("the frames a click or a keystroke as recorded spread over are no part of how far the room heard apart from the words sways either, so they do not make a steady room seem to swing and raise the rise to a stretch set apart from the words (rule 15, the eleventh fix round)", () => {
  const { speech } = require(path.join(lib, "scan"));
  const { random } = require("./synth");
  // 10 ms levels of a cleaned line: a steady room at -60 dBFS, words from
  // 1.4 to 6 s, a soft stretch 6 dB over the room from 0.05 to 0.2 s, and
  // what the noise reduction left of a double click at 0.4 s, 10 dB over
  // the room to 0.82 s, which the take as recorded held for under 40 ms.
  for (const seed of [51, 52]) {
    const r = random(seed);
    const v = new Float32Array(650);
    for (let i = 0; i < v.length; i++) v[i] = -60 + (r() - 0.5) * 0.6;
    for (let i = 140; i < 600; i++) v[i] = -25 + (r() - 0.5) * 8;
    for (let i = 5; i < 20; i++) v[i] = -54 + (r() - 0.5) * 0.6;
    for (let i = 40; i < 82; i++) v[i] = -50 + (r() - 0.5) * 2;
    const brief = new Uint8Array(v.length);
    brief.fill(1, 34, 82);
    const sp = speech(v, { held: true, wasNear: true, cleaned: true, most: 12, brief });
    // Counted, the click's frames made the room sway past 0.8 dB, and the
    // rise followed the soft stretch to 6.6 dB, as a line file's note on
    // ffmpeg 4.4 then said the room swings 10 dB.
    assert.equal(sp.rise, 4, `seed ${seed}`);
    assert.deepEqual(sp.spans.map((x) => [Math.round(x.from * 10) / 10, Math.round(x.to * 10) / 10]), [[1.4, 6]]);
  }
});

test("a pause the take as recorded holds inside a line that the reading a split went by does not hold counts as one left inside that line, where the split weighs whether it may be off (rule 15, the eleventh fix round)", () => {
  const { lostInside, doubtful } = require(path.join(lib, "voice-fit"));
  // Lines from 1 to 12 s and 13.5 to 20 s, cut at a pause of 1.46 s; as
  // recorded line 1 holds a gap of 2 s from 6 to 8 s that the split's reading
  // lost to typing, and a pause of 0.3 s it kept.
  const parts = [{ from: 1, to: 12 }, { from: 13.5, to: 20 }];
  const cut = { from: 12.04, to: 13.5 };
  const kept = [cut, { from: 4, to: 4.3 }];
  const recorded = [{ from: 4, to: 4.3 }, { from: 6, to: 8 }, { from: 12.04, to: 13.5 }];
  const lost = lostInside(parts, kept, recorded);
  assert.deepEqual(lost, [{ from: 6, to: 8 }]);
  assert.equal(doubtful([cut], kept), false);
  assert.equal(doubtful([cut], [...kept, ...lost]), true);
});

test("the parts of the reading of a room at two levels that taking back passed every test: a louder part's quiet holds half of the quiet over its span, its stretches each hold half a second and level, the louder part near the voice is within 14 dB of it, and a second of the louder part read as speech once cleaned is lost only where it stands 10 dB over the cleaned room (rule 15, the eleventh fix round's parts, tested in the twelfth)", () => {
  const { roomSteps, louderNear, spansOf, STEP } = require(path.join(lib, "scan"));
  const { lostPause } = require(path.join(lib, "voice-fit"));
  const { random } = require("./synth");
  const r = random(43);
  const smooth = (v) => Float32Array.from(v, (_, i) => {
    let p = 0;
    let c = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(v.length - 1, i + 2); k++) {
      p += 10 ** (v[k] / 10);
      c++;
    }
    return 10 * Math.log10(p / c);
  });
  const read = (v) => roomSteps(v, smooth(v), { room: -49, voice: -16 });
  // Sentences of 2.4 s with pauses of `pause` s, words at -18 dBFS over a
  // room at -47, `quiet(t)` dB over it in the pause at t.
  const take = (seconds, pause, quiet) => {
    const v = new Float32Array(Math.round(seconds / STEP));
    for (let i = 0; i < v.length; i++) v[i] = -47 + quiet(i * STEP) + (r() - 0.5) * 2;
    for (let t = 1; t + 2.4 < seconds; t += 2.4 + pause) for (let i = Math.round(t / STEP); i < Math.round((t + 2.4) / STEP); i++) v[i] = -18 + (r() - 0.5) * 8;
    return v;
  };
  // Pauses of 1.2 s, those of the second half of the take 3 dB over the
  // room, every fourth of them 8 dB over it: most of that part's quiet is
  // not at the louder level, as a long take over a drone whose quiet sits
  // some 5 dB higher for most of it has it, and no room at two levels is
  // read.
  const drone = take(60, 1.2, (t) => (t < 30 ? 0 : Math.floor((t - 1) / 3.6) % 4 === 0 ? 8 : 3));
  assert.equal(read(drone), null);
  // Pauses of 0.4 s, all 10 dB over the room from 20 s on: each louder
  // stretch is under half a second, as a reader's soft syllables are, so no
  // room at two levels is read.
  assert.equal(read(take(40, 0.4, (t) => (t < 20 ? 0 : 10))), null);
  // A sound that falls from 14 to 6 dB over the room through each pause from
  // 20 s on: no stretch of it holds level, so none is read.
  const falling = take(40, 1.2, (t) => (t < 20 ? 0 : 14 - 8 * (((t - 1) % 3.6) - 2.4) / 1.2));
  assert.equal(read(falling), null);
  // The louder part of a room 13 dB under the voice is near it; 15 dB is not.
  assert.equal(louderNear({ rooms: Float32Array.from([-50, -50, -31]), voice: -18 }), true);
  assert.equal(louderNear({ rooms: Float32Array.from([-50, -50, -33]), voice: -18 }), false);
  // A second and a half of the louder part's room before the first word read
  // as speech once cleaned, standing 5 dB over the cleaned room: not lost.
  const n = 1100;
  const said = new Uint8Array(n);
  for (const [a, b] of [[200, 400], [700, 1000]]) said.fill(1, a, b);
  const rooms = new Float32Array(n).fill(-50);
  rooms.fill(-42, 0, 170);
  const a = { spoken: { ...spansOf(said), room: -50, voice: -20, rooms }, runs: [] };
  const levels = new Float32Array(n).fill(-70);
  for (const [x, y] of [[200, 400], [700, 1000]]) levels.fill(-22, x, y);
  levels.fill(-65, 0, 160);
  const heard = Uint8Array.from(said);
  heard.fill(1, 0, 160);
  assert.equal(lostPause({ ...spansOf(heard), room: -70, voice: -22 }, a, levels), false);
  levels.fill(-56, 0, 160);
  assert.equal(lostPause({ ...spansOf(heard), room: -70, voice: -22 }, a, levels), true);
});

test("a louder part of a room read at two levels is told by its own quiet stretches between the first word and the last, by the middle of their levels: never by music or a louder room before the first word, never by soft words held half a second within 6 dB, which can raise the room read at two levels, and never by a stretch that fades (the thirteenth fix round)", () => {
  const { raisedBetween, changeBetween } = require(path.join(lib, "clean"));
  const { STEP } = require(path.join(lib, "scan"));
  const r = (() => {
    let s = 7;
    return () => ((s = (s * 16807) % 2147483647) / 2147483647);
  })();
  // A take of 10 ms levels over a room at -49 dBFS, its voice at -16: the
  // words where `spans` says, the room read at two levels (`rooms`) and the
  // levels it was read from set by `set`.
  const made = (seconds, spans, set) => {
    const n = Math.round(seconds / STEP);
    const levels = new Float32Array(n);
    const rooms = new Float32Array(n).fill(-49);
    for (let i = 0; i < n; i++) levels[i] = -49 + (r() - 0.5) * 2;
    for (const [a, b] of spans) for (let i = Math.round(a / STEP); i < Math.round(b / STEP); i++) levels[i] = -18 + (r() - 0.5) * 6;
    set(levels, rooms, (t) => Math.round(t / STEP));
    return { spoken: { spans: spans.map(([from, to]) => ({ from, to })), rooms, room: -49, voice: -16 }, map: { levels }, absent: null, silence: null, bed: null, underWords: null, lines: null };
  };
  // A pad of music 6.6 s long, 11 dB under the voice, before the first word,
  // and the room 10 dB louder, 23 dB under the voice, in the two pauses
  // between the words: that part is far from the voice, as the pad alone
  // would have it near.
  const pad = made(27, [[7.6, 12], [14.6, 19], [21.6, 25.8]], (v, rooms, f) => {
    for (let i = 0; i < f(6.6); i++) v[i] = rooms[i] = -27;
    for (const [a, b] of [[12, 14.6], [19, 21.6]]) for (let i = f(a); i < f(b); i++) v[i] = -39 + (r() - 0.5) * 2;
    for (let i = f(12); i < v.length; i++) rooms[i] = -39;
  });
  const p = changeBetween(pad);
  assert.ok(p && !p.near && Math.abs(p.level + 39) < 1, JSON.stringify(p));
  // Soft words held 0.6 s at -24 dBFS, 8 dB under the voice, at either end of
  // the first sentence, which raised the room read at two levels over all of
  // it, and the room 10 dB louder in the pauses after it: that part sits 23 dB
  // under the voice, as the middle of its quiet stretches has it.
  const soft = made(24.4, [[1.6, 7.6], [10.6, 15.6], [18.6, 22.8]], (v, rooms, f) => {
    for (const [a, b] of [[2.0, 2.6], [7.0, 7.6]]) for (let i = f(a); i < f(b); i++) v[i] = -24;
    for (let i = f(2.0); i < f(7.6); i++) rooms[i] = -24;
    for (const [a, b] of [[7.6, 10.6], [15.6, 18.6]]) for (let i = f(a); i < f(b); i++) v[i] = -39 + (r() - 0.5) * 2;
    for (let i = f(7.6); i < v.length; i++) rooms[i] = Math.max(rooms[i], -39);
  });
  const s = changeBetween(soft);
  assert.ok(s && !s.near && Math.abs(s.level + 39) < 1, JSON.stringify(s));
  // A sound fading from -30 to -42 dBFS over 2 s in the first pause, where
  // the room read at two levels is raised, is no louder part of the room;
  // the same stretch held at -36 dBFS is.
  const quiet = (level) => made(24.4, [[1.6, 7.6], [10.6, 15.6], [18.6, 22.8]], (v, rooms, f) => {
    for (let i = f(8); i < f(10); i++) v[i] = level(i * STEP - 8);
    for (let i = f(7.6); i < f(10.6); i++) rooms[i] = -36;
  });
  assert.equal(raisedBetween(quiet((t) => -30 - 6 * t)), false);
  assert.equal(raisedBetween(quiet(() => -36)), true);
  // Held syllables 0.6 s long at -24 dBFS, inside the words the reading has
  // (`on`), give the louder part its level where that part's pauses are each
  // under half a second, at -39: the frames the reading takes for no speech
  // there are given as that part's pauses, 6 dB or more under the level,
  // where they were not (the fourteenth fix round). Where the louder part's
  // pauses read as speech, as near the voice, none are.
  const held = (pausesRead) => {
    const words = [[1.6, 7.6], [10.6, 13.8], [14.25, 17.45], [17.9, 21.1], [21.55, 24.75]];
    const m = made(26.5, words, (v, rooms, f) => {
      for (let i = f(10.5); i < v.length; i++) rooms[i] = -39;
      for (const [a] of words.slice(1, 4)) for (let i = f(a + 1); i < f(a + 1.6); i++) v[i] = -24;
      for (const [a, b] of [[13.8, 14.25], [17.45, 17.9], [21.1, 21.55], [24.75, 26.5]]) for (let i = f(a); i < Math.min(v.length, f(b)); i++) v[i] = -39 + (r() - 0.5) * 2;
    });
    const on = new Uint8Array(m.map.levels.length);
    for (const [a, b] of words) for (let i = Math.round(a / STEP); i < Math.round(b / STEP); i++) on[i] = 1;
    if (!pausesRead) for (let i = Math.round(10.6 / STEP); i < Math.round(24.75 / STEP); i++) on[i] = 1;
    m.spoken.on = on;
    return changeBetween(m);
  };
  const h = held(true);
  assert.ok(h && h.near && Math.abs(h.level + 24) < 1 && Math.abs(h.pauses + 39) < 1.5, JSON.stringify(h));
  const n = held(false);
  assert.ok(n && n.near && Math.abs(n.level + 24) < 1 && n.pauses === undefined, JSON.stringify(n));
  // Pauses of 0.6 s in that part, which give it its level, at -39: what
  // reads as no speech there sits at that level, so none is given beside it.
  const own = (() => {
    const words = [[1.6, 7.6], [10.6, 13.8], [14.4, 17.6], [18.2, 21.4], [22.0, 25.2]];
    const m = made(26.5, words, (v, rooms, f) => {
      for (let i = f(10.5); i < v.length; i++) rooms[i] = -39;
      for (const [a, b] of [[13.8, 14.4], [17.6, 18.2], [21.4, 22.0], [25.2, 26.5]]) for (let i = f(a); i < Math.min(v.length, f(b)); i++) v[i] = -39 + (r() - 0.5) * 2;
    });
    const on = new Uint8Array(m.map.levels.length);
    for (const [a, b] of words) for (let i = Math.round(a / STEP); i < Math.round(b / STEP); i++) on[i] = 1;
    m.spoken.on = on;
    return changeBetween(m);
  })();
  assert.ok(own && !own.near && Math.abs(own.level + 39) < 1.5 && own.pauses === undefined, JSON.stringify(own));
  // A louder part whose own pauses gave its level gives no pauses beside it.
  assert.equal(changeBetween(soft).pauses, undefined);
});

test("a fit's note and refusal that a louder part of a room near the voice can read as speech go by that part's pauses where held syllables gave its level and its pauses read 6 dB or more under it, as check does, and say nothing of it there (the fifteenth fix round)", () => {
  const { changeBetween } = require(path.join(lib, "clean"));
  const { roomNearVoice } = require(path.join(lib, "voice-fit"));
  const { STEP } = require(path.join(lib, "scan"));
  const r = (() => {
    let s = 11;
    return () => ((s = (s * 16807) % 2147483647) / 2147483647);
  })();
  // The louder part's pauses each under half a second, at `pause` dBFS, and
  // held syllables at -24 dBFS, 8 dB under the voice, inside the words the
  // reading has; `read` whether the reading takes those pauses for pauses.
  const held = (read, pause) => {
    const words = [[1.6, 7.6], [10.6, 13.8], [14.25, 17.45], [17.9, 21.1], [21.55, 24.75]];
    const n = Math.round(26.5 / STEP);
    const f = (t) => Math.round(t / STEP);
    const levels = new Float32Array(n);
    const rooms = new Float32Array(n).fill(-49);
    for (let i = 0; i < n; i++) levels[i] = -49 + (r() - 0.5) * 2;
    for (const [a, b] of words) for (let i = f(a); i < f(b); i++) levels[i] = -18 + (r() - 0.5) * 6;
    for (let i = f(10.5); i < n; i++) rooms[i] = -39;
    for (const [a] of words.slice(1, 4)) for (let i = f(a + 1); i < f(a + 1.6); i++) levels[i] = -24;
    for (const [a, b] of [[13.8, 14.25], [17.45, 17.9], [21.1, 21.55], [24.75, 26.5]]) for (let i = f(a); i < Math.min(n, f(b)); i++) levels[i] = pause + (r() - 0.5) * 2;
    const on = new Uint8Array(n);
    for (const [a, b] of words) for (let i = f(a); i < f(b); i++) on[i] = 1;
    if (!read) for (let i = f(10.6); i < f(24.75); i++) on[i] = 1;
    return { spoken: { spans: words.map(([from, to]) => ({ from, to })), rooms, room: -49, voice: -16, on }, map: { levels }, absent: null, silence: null, bed: null, underWords: null, lines: null, roomKnown: true, noise: -49 };
  };
  // Read as pauses, at -39 dBFS, 15 dB under the level held syllables give:
  // no note.
  const far = held(true, -39);
  assert.ok(changeBetween(far).pauses !== undefined, JSON.stringify(changeBetween(far)));
  assert.equal(roomNearVoice(far), false);
  // Read as speech, as near the voice: the note.
  assert.equal(roomNearVoice(held(false, -39)), true);
  // Pauses 4 dB under the held level, short of the 6 dB bound, give none
  // beside it, so the note stays, as check's longest pause row keeps its
  // clause that a pause there can go unread.
  const close = held(true, -28);
  assert.equal(changeBetween(close).pauses, undefined, JSON.stringify(changeBetween(close)));
  assert.equal(roomNearVoice(close), true);
});

test("a room that changes level part way is named in clean's and a fit's Room tone row with the time it changes and the part the noise was learned in, and that its louder part came down less where that is the quieter part; none where no noise reduction ran or a hum comes on part way (the fourteenth fix round)", () => {
  const { levelChange } = require(path.join(lib, "clean"));
  const { roomChange } = require(path.join(lib, "report"));
  const { STEP } = require(path.join(lib, "scan"));
  // A take of 10 ms levels over a room at -49 dBFS that steps up 10 dB at
  // 9.6 s, in the first pause, its voice at -16.
  const words = [[1.6, 7.6], [10.6, 15.6], [18.6, 22.8]];
  const n = Math.round(24.4 / STEP);
  const levels = new Float32Array(n);
  const rooms = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i * STEP;
    rooms[i] = t >= 9.6 ? -39 : -49;
    levels[i] = rooms[i] + ((i * 7919) % 13) / 13 - 0.5;
  }
  for (const [a, b] of words) for (let i = Math.round(a / STEP); i < Math.round(b / STEP); i++) levels[i] = -18;
  const a = { spoken: { spans: words.map(([from, to]) => ({ from, to })), rooms, room: -49, voice: -16 }, map: { levels }, absent: null, silence: null, bed: null, underWords: null, lines: null, roomKnown: true, hum: { found: false } };
  const st = (from) => ({ denoise: { nr: 20, sample: { from, to: from + 0.6 } } });
  const quieter = levelChange(a, st(8.1));
  assert.ok(quieter && Math.abs(quieter.at - 9.6) < 0.02 && quieter.learnedIn === "quieter", JSON.stringify(quieter));
  const louder = levelChange(a, st(16.4));
  assert.ok(louder && louder.learnedIn === "louder", JSON.stringify(louder));
  assert.equal(levelChange(a, { denoise: null }), null);
  assert.equal(levelChange({ ...a, hum: { found: true, part: { from: 9.6, to: 24.4 } } }, st(8.1)), null);
  assert.equal(roomChange({ changesAt: 9.6, learnedIn: "quieter" }), ", where it is quieter; it changes level at 9.60 s of the take, and its louder part came down less");
  assert.equal(roomChange({ changesAt: 9.6, learnedIn: "louder" }), ", where it is louder, the noise learned there; it changes level at 9.60 s of the take");
  assert.equal(roomChange({ before: -44, after: -65 }), "");
});

test("a room that changes level part way is said to get louder or quieter where its reading goes from one level to the other between the first word and the last, in seconds of the take, between the ends of that stretch where the reading takes more than half a second, as over a sentence, each change where it comes on and goes off again, with the louder part's stretches and level, and a fit names the lines laid from it, where the time was the first frame of the whole take 3 dB off its first, so music before the first word gave its end, a step under a sentence a point on the reading's line over it and a room that went off again its first change alone (the fifteenth fix round)", () => {
  const { levelChange } = require(path.join(lib, "clean"));
  const { roomChange, changesSaid } = require(path.join(lib, "report"));
  const { STEP } = require(path.join(lib, "scan"));
  // 10 ms levels over a room at -49 dBFS whose reading (`rooms`) is given:
  // `at(t)` its level at t, the voice at -16.
  const make = (words, seconds, at) => {
    const n = Math.round(seconds / STEP);
    const levels = new Float32Array(n);
    const rooms = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      rooms[i] = at(i * STEP);
      levels[i] = rooms[i] + ((i * 7919) % 13) / 13 - 0.5;
    }
    for (const [a, b] of words) for (let i = Math.round(a / STEP); i < Math.round(b / STEP); i++) levels[i] = -18;
    return { spoken: { spans: words.map(([from, to]) => ({ from, to })), rooms, room: -49, voice: -16 }, map: { levels }, absent: null, silence: null, bed: null, underWords: null, lines: null, roomKnown: true, hum: { found: false } };
  };
  const st = { denoise: { nr: 20, sample: { from: 8.1, to: 8.7 } } };
  const words = [[1.6, 7.6], [10.6, 15.6], [18.6, 22.8]];
  // Louder before the first word, as an intro of music the reading takes
  // for the louder room there, and again from 16.6 s, in the second pause.
  const intro = levelChange(make(words, 24.4, (t) => (t < 1.0 || t >= 16.6 ? -39 : -49)), st);
  assert.deepEqual(intro.changes, [{ up: true, at: 16.6 }]);
  assert.equal(intro.at, 16.6);
  assert.ok(intro.louder.length === 1 && Math.abs(intro.louder[0][0] - 16.6) < 0.02 && Math.abs(intro.louder[0][1] - 22.8) < 0.02, JSON.stringify(intro.louder));
  assert.ok(Math.abs(intro.level + 39) < 1.5, JSON.stringify(intro));
  // Louder until a sentence the room stepped down under, the reading's line
  // running over it from the last louder pause to the next quieter one.
  const ramp = levelChange(make(words, 24.4, (t) => (t < 10.6 ? -39 : t < 15.6 ? -39 - (10 * (t - 10.6)) / 5 : -49)), { denoise: { nr: 20, sample: { from: 16.4, to: 17.0 } } });
  assert.equal(ramp.changes.length, 1);
  assert.ok(!ramp.changes[0].up && Math.abs(ramp.changes[0].at - 10.6) < 0.03 && Math.abs(ramp.changes[0].till - 15.6) < 0.03, JSON.stringify(ramp.changes));
  assert.equal(ramp.learnedIn, "quieter");
  // Louder from the first pause to the second, as a room that comes on and
  // goes off again.
  const cycle = levelChange(make(words, 24.4, (t) => (t >= 9.0 && t < 17.0 ? -39 : -49)), st);
  assert.deepEqual(cycle.changes.map((c) => [c.up, Math.round(c.at * 100) / 100, c.till]), [[true, 9, undefined], [false, 17, undefined]]);
  assert.equal(changesSaid({ changesAt: cycle.at, changes: cycle.changes }), "it gets louder at 9.00 s and quieter at 17.00 s of the take");
  assert.equal(changesSaid({ changesAt: ramp.at, changes: ramp.changes }, "its room"), `its room gets quieter between ${ramp.changes[0].at.toFixed(2)} s and ${ramp.changes[0].till.toFixed(2)} s of the take`);
  assert.equal(roomChange({ changesAt: 9, changes: [{ up: true, at: 9 }, { up: false, at: 17 }], learnedIn: "quieter", louderLines: [2, 3] }), ", where it is quieter; it gets louder at 9.00 s and quieter at 17.00 s of the take, so lines 2 and 3 lie over its louder part, which came down less");
  assert.equal(roomChange({ changesAt: 7.57, changes: [{ up: true, at: 7.57 }], learnedIn: "quieter", louderLines: [2, 3, 4, 5, 6] }), ", where it is quieter; it gets louder at 7.57 s of the take, so lines 2 to 6 lie over its louder part, which came down less");
  assert.equal(roomChange({ changesAt: 7.57, changes: [{ up: true, at: 7.57 }], learnedIn: "quieter", louderLines: [6] }), ", where it is quieter; it gets louder at 7.57 s of the take, so line 6 lies over its louder part, which came down less");
  // Louder only before the first word: no change between the words.
  assert.equal(levelChange(make(words, 24.4, (t) => (t < 1.0 ? -39 : -49)), st), null);
});

test("an MP4's sound is measured after every encode, the last one too, and encoded again lower by as much as its true peak passed -1 dBTP and half a decibel more, up to four times; VOICE.md and the summary give the true peak measured where it still passes (the sixteenth fix round)", async () => {
  const { lowerUnder, LOWER_TRIES } = require(path.join(lib, "mux"));
  const { mp4Peak, cleanMarkdown } = require(path.join(lib, "report"));
  const { fitMarkdown } = require(path.join(lib, "report-fit"));
  // An AAC whose true peak does not fall with the gain at first, as a
  // clean's sound read -0.9, -0.9 and -0.7 dBTP encoded 0, 0.2 and 0.4 dB
  // lower: two tries aimed 0.1 dB under the ceiling, the last one never
  // measured, kept that -0.7.
  const encoder = (peakAt) => {
    const made = { gains: [0], measured: 0 };
    return {
      made,
      measure: async () => {
        made.measured++;
        return peakAt(made.gains[made.gains.length - 1]);
      },
      encode: async (gain) => {
        made.gains.push(gain);
      },
    };
  };
  const stubborn = (g) => (g > -0.15 ? -0.9 : g > -0.3 ? -0.9 : g > -0.45 ? -0.7 : -1.6 + (g + 0.45));
  const e = encoder(stubborn);
  const r = await lowerUnder(-1, e.measure, e.encode);
  assert.equal(e.made.measured, e.made.gains.length, "every encode measured, the last one too");
  assert.ok(r.peak <= -1, JSON.stringify({ r, made: e.made }));
  assert.ok(Math.abs(r.lowered - 0.6) < 1e-9, `lowered by the 0.1 dB it passed and 0.5 more: ${r.lowered}`);
  assert.equal(r.peak, stubborn(e.made.gains[e.made.gains.length - 1]));
  // One that never comes under: four tries, each measured, the last peak
  // given as it is.
  const never = encoder(() => -0.6);
  const n = await lowerUnder(-1, never.measure, never.encode);
  assert.equal(never.made.gains.length, 1 + LOWER_TRIES);
  assert.equal(LOWER_TRIES, 4);
  assert.equal(never.made.measured, never.made.gains.length);
  assert.equal(n.peak, -0.6);
  // Under at once: measured once, nothing encoded again.
  const ok = encoder(() => -1.4);
  const o = await lowerUnder(-1, ok.measure, ok.encode);
  assert.deepEqual([o.lowered, o.peak, ok.made.gains.length, ok.made.measured], [0, -1.4, 1, 1]);
  // The reports: the measured true peak where it still passes the ceiling,
  // and never that the lowering keeps it under.
  assert.equal(mp4Peak(0.4, null, "voice.wav"), " Its sound is 0.4 dB lower than voice.wav's, so the AAC in it keeps its true peak under -1 dBTP.");
  assert.equal(mp4Peak(0, null, "mix.wav"), "");
  assert.equal(mp4Peak(2.6, -0.7, "mix.wav"), " Its sound is 2.6 dB lower than mix.wav's, and the AAC in it still has true peaks at -0.7 dBTP, over -1 dBTP.");
  const clean = (video) => ({ input: "a.mp4", length: { before: 10, after: 10 }, video, loudness: { target: -16, before: { integrated: -20, truePeak: -3 }, after: { integrated: -16, truePeak: -1 }, limited: false }, room: { recorded: -60, before: -56, after: -60, where: "between" }, hum: null, sibilance: null, clipping: { places: 0, first: [] }, steps: [], skipped: [], denoise: null, cuts: [], pauses: { max: null, longestBefore: 1, longestAfter: 1, removed: 0 }, fillers: null, fit: null, channels: { used: "mono" }, warnings: [], notes: [] });
  const over = cleanMarkdown(clean({ file: "clean.mp4", picture: "copied", lowered: 2.6, truePeak: -0.7, over: true }));
  assert.match(over, /Its sound is 2\.6 dB lower than voice\.wav's, and the AAC in it still has true peaks at -0\.7 dBTP, over -1 dBTP\./);
  assert.doesNotMatch(over, /keeps its true peak under/);
  assert.match(cleanMarkdown(clean({ file: "clean.mp4", picture: "copied", lowered: 0.6, truePeak: -1.3 })), /Its sound is 0\.6 dB lower than voice\.wav's, so the AAC in it keeps its true peak under -1 dBTP\./);
  const fit = (c) => ({ source: { videoFile: "cut.mp4", voice: "a.wav", cues: "--cues", cueKind: "cues", split: "one line", lines: "cues", script: null }, length: 5, frames: 150, fps: 30, loudness: { integrated: -16, truePeak: -1, target: -16, limited: false, mix: { integrated: -16, truePeak: -1 } }, mix: "mix.wav", video: "mix.mp4", picture: "copied", ...c, captions: null, lines: [], before: null, clean: null, settings: { lead: 0.2, gap: 0.3, maxSpeed: 1.1 }, warnings: [], notes: [], music: null, videoSound: { loudness: -30, turnedDown: 0, duck: 10 } });
  const mixOver = fitMarkdown(fit({ mp4Lowered: 2.6, mp4TruePeak: -0.8, mp4Over: true }));
  assert.match(mixOver, /Its sound is 2\.6 dB lower than mix\.wav's, and the AAC in it still has true peaks at -0\.8 dBTP, over -1 dBTP\./);
  assert.doesNotMatch(mixOver, /keeps its true peak under/);
  assert.match(fitMarkdown(fit({ mp4Lowered: 0.6, mp4TruePeak: -1.3 })), /Its sound is 0\.6 dB lower than mix\.wav's, so the AAC in it keeps its true peak under -1 dBTP\./);
  const { fitSummary, cleanSummary } = require(path.resolve(__dirname, "../skills/voiceoverfit/scripts/voiceoverfit"));
  const said = cleanSummary({ dir: "k", result: { ...clean({ file: "clean.mp4", picture: "copied", lowered: 2.6, truePeak: -0.7, over: true }), length: { before: 10, after: 10 }, room: { recorded: -60, before: -56, after: -60, where: "between" }, cuts: [] }, folder: null });
  assert.match(said, /Video   clean\.mp4, its picture copied as it was, its sound 2\.6 dB lower than voice\.wav's and its AAC's true peak still -0\.7 dBTP, over -1 dBTP\n/);
  assert.doesNotMatch(said, /keeps the true peak under/);
  assert.match(cleanSummary({ dir: "k", result: clean({ file: "clean.mp4", picture: "copied", lowered: 0.6, truePeak: -1.3 }), folder: null }), /its sound 0\.6 dB lower than voice\.wav's so its AAC keeps the true peak under -1 dBTP\n/);
  const fitSaid = fitSummary({ dir: "f", result: { ...fit({ mp4Lowered: 2.6, mp4TruePeak: -0.8, mp4Over: true }), lines: [], captions: null }, folder: null });
  assert.match(fitSaid, /Mix +mix\.mp4's sound 2\.6 dB lower than mix\.wav's, and its AAC's true peak still -0\.8 dBTP, over -1 dBTP\n/);
  assert.doesNotMatch(fitSaid, /keeps the true peak under/);
});

test("a clean.json and a fit's cues.json give check where the room was read, at the edges or with its level taken from a stretch there, whether the noise reduction learned its noise there, and every line file read so, and nothing of the pauses' level held against that stretch (the eighteenth fix round)", () => {
  const { madeBy } = require(path.join(lib, "voice-check"));
  const made = (name, json) => {
    const k = fs.mkdtempSync(path.join(dir, `made-${name}-`));
    fs.writeFileSync(path.join(k, "voice.wav"), "");
    fs.writeFileSync(path.join(k, json.kind === "fit" ? "cues.json" : "clean.json"), vouched(k, json.kind === "fit" ? "cues.json" : "clean.json", json));
    return madeBy(path.join(k, "voice.wav"));
  };
  const learned = { nr: 10, passes: 1, roomDown: 8.4, atEdge: true };
  const clean = (room, denoise = null) => ({ voiceoverfit: "0", kind: "clean", file: "voice.wav", input: "take.wav", denoise, skipped: [], room: { recorded: -84, before: -80, after: -79, where: "edges", ...room } });
  // A clean.json of an earlier build that gave the pauses' level gives no
  // more for it.
  const edge = made("edge", clean({ pauses: -64 }));
  assert.equal(edge.where, "edges");
  assert.equal(edge.pausesOver, undefined);
  assert.equal(edge.atEdge, undefined);
  assert.equal(made("edge-learned", clean({}, learned)).atEdge, true);
  const from = made("from", clean({ where: "between", levelFrom: "edges" }, learned));
  assert.equal(from.levelFrom, "edges");
  assert.equal(from.atEdge, true);
  // Read between the words, a noise reduction learned anywhere is no
  // stretch at the edges, whatever a clean.json from anyone says.
  const between = made("between", clean({ where: "between" }, learned));
  assert.equal(between.atEdge, undefined);
  assert.equal(between.levelFrom, undefined);
  const fit = (before, clean = {}) => ({ voiceoverfit: "0", kind: "fit", file: "voice.wav", mix: null, video: null, lines: [], clean: { steps: ["Cut the rumble under 80 Hz."], skipped: [], hum: null, ...clean }, before });
  const f = made("fit-edge", fit({ room: -81, roomAfter: -79, where: "edges", pauses: -61 }, { atEdge: true }));
  assert.equal(f.by, "fit");
  assert.equal(f.where, "edges");
  assert.equal(f.atEdge, true);
  assert.equal(f.pausesOver, undefined);
  assert.equal(made("fit-between", fit({ room: -60, roomAfter: -60, where: "between" }, { atEdge: true })).atEdge, undefined);
  assert.equal(made("fit-odd", fit({ room: -60, roomAfter: -60, where: "elsewhere" })).where, undefined);
  // Every line file read so is named, whatever else its entry holds.
  const files = made("fit-files", fit({ files: 3, edgeFiles: [{ file: "01.wav" }, { file: "02.wav", pausesOver: 3 }, { file: 7 }, null] }));
  assert.deepEqual(files.edgeFiles, ["01.wav", "02.wav"]);
  assert.equal(made("fit-no-files", fit({ files: 2, edgeFiles: [] })).edgeFiles, undefined);
});

test("a clean.json that says all of a louder part lay inside pauses the clean cut, and a fit's cues.json that lays no line over it, are read as a louder part the track does not hold, and nothing else is (the sixteenth fix round)", () => {
  const { madeBy } = require(path.join(lib, "voice-check"));
  const made = (name, json) => {
    const k = fs.mkdtempSync(path.join(dir, `made-${name}-`));
    fs.writeFileSync(path.join(k, "voice.wav"), "");
    fs.writeFileSync(path.join(k, "clean.json"), vouched(k, "clean.json", json));
    return madeBy(path.join(k, "voice.wav"));
  };
  const clean = (room) => ({ voiceoverfit: "0", kind: "clean", file: "voice.wav", input: "take.wav", denoise: { nr: 20, passes: 1, roomDown: 9 }, skipped: [], room: { recorded: -40, before: -38, after: -60, where: "between", changesAt: 7.6, learnedIn: "quieter", changes: [{ up: true, at: 7.6 }], ...room } });
  assert.equal(made("cut", clean({ louderCut: true })).change.cut, true);
  assert.equal(made("cut-text", clean({ louderCut: "yes" })).change.cut, undefined);
  assert.equal(made("kept", clean({})).change.cut, undefined);
});

test("a clean.json from anyone gives a room's changes only as a run writes them, up to four, each up true or false, else the first time alone (the sixteenth fix round)", () => {
  const { madeBy } = require(path.join(lib, "voice-check"));
  const { changesSaid } = require(path.join(lib, "report"));
  const made = (name, json) => {
    const k = fs.mkdtempSync(path.join(dir, `made-${name}-`));
    fs.writeFileSync(path.join(k, "voice.wav"), "");
    fs.writeFileSync(path.join(k, "clean.json"), vouched(k, "clean.json", json));
    return madeBy(path.join(k, "voice.wav"));
  };
  const clean = (room) => ({ voiceoverfit: "0", kind: "clean", file: "voice.wav", input: "take.wav", denoise: { nr: 20, passes: 1, roomDown: 9 }, skipped: [], room: { recorded: -40, before: -38, after: -60, where: "between", changesAt: 7.6, learnedIn: "quieter", ...room } });
  const said = (c) => changesSaid({ changesAt: c.change.at, changes: c.change.changes });
  const four = [{ up: true, at: 7.6 }, { up: false, at: 12 }, { up: true, at: 15 }, { up: false, at: 20 }];
  assert.equal(said(made("four", clean({ changes: four }))), "it gets louder at 7.60 s, quieter at 12.00 s, louder at 15.00 s and quieter at 20.00 s of the take");
  assert.equal(said(made("five", clean({ changes: [...four, { up: true, at: 24 }] }))), "it changes level at 7.60 s of the take");
  assert.equal(said(made("up", clean({ changes: [{ up: "yes", at: 7.6 }] }))), "it changes level at 7.60 s of the take");
  assert.equal(said(made("at", clean({ changes: [{ up: true, at: "7.6" }] }))), "it changes level at 7.60 s of the take");
});

test("a clean.json that says a moment of a louder part stays, how long and where in voice.wav, is read so and said so in the Room tone row, and one from anyone that says it otherwise is not read (the seventeenth fix round)", () => {
  const { madeBy } = require(path.join(lib, "voice-check"));
  const { roomChange } = require(path.join(lib, "report"));
  const made = (name, json) => {
    const k = fs.mkdtempSync(path.join(dir, `made-${name}-`));
    fs.writeFileSync(path.join(k, "voice.wav"), "");
    fs.writeFileSync(path.join(k, "clean.json"), vouched(k, "clean.json", json));
    return madeBy(path.join(k, "voice.wav"));
  };
  const room = (extra) => ({ recorded: -40, before: -38, after: -60, where: "between", changesAt: 19.82, learnedIn: "quieter", changes: [{ up: true, at: 19.82 }, { up: false, at: 24.64 }], ...extra });
  const clean = (extra) => ({ voiceoverfit: "0", kind: "clean", file: "voice.wav", input: "take.wav", denoise: { nr: 20, passes: 1, roomDown: 9 }, skipped: [], room: room(extra) });
  assert.deepEqual(made("left", clean({ louderLeft: { seconds: 0.24, at: [16.82] } })).change.left, { seconds: 0.24, at: [16.82] });
  // Of any length, up to three places, and more where it says so.
  assert.deepEqual(made("left-long", clean({ louderLeft: { seconds: 3, at: [16.82] } })).change.left, { seconds: 3, at: [16.82] });
  assert.deepEqual(made("left-more", clean({ louderLeft: { seconds: 3, at: [1, 2.9, 4.9], more: true } })).change.left, { seconds: 3, at: [1, 2.9, 4.9], more: true });
  for (const [name, bad] of [["text", { seconds: "0.24", at: [16.82] }], ["none", { seconds: 0, at: [16.82] }], ["at", { seconds: 0.24, at: [] }], ["at-text", { seconds: 0.24, at: ["16.82"] }], ["at-four", { seconds: 0.24, at: [1, 2, 3, 4] }]]) assert.equal(made(`left-${name}`, clean({ louderLeft: bad })).change.left, undefined, name);
  // With the louder part all cut, a moment cannot stay too.
  assert.equal(made("left-cut", clean({ louderCut: true, louderLeft: { seconds: 0.24, at: [16.82] } })).change.left, undefined);
  assert.equal(roomChange(room({ louderLeft: { seconds: 0.24, at: [16.82] } })), ", where it is quieter; it gets louder at 19.82 s and quieter at 24.64 s of the take, and its louder part came down less; 0.24 s of it stays, at 16.82 s of voice.wav");
  assert.equal(roomChange(room({ louderLeft: { seconds: 0.4, at: [16.82, 30.1] } })), ", where it is quieter; it gets louder at 19.82 s and quieter at 24.64 s of the take, and its louder part came down less; 0.40 s of it stays, at 16.82 s and 30.10 s of voice.wav");
  assert.equal(roomChange(room({ louderCut: true, louderLeft: { seconds: 0.24, at: [16.82] } })), ", where it is quieter; it gets louder at 19.82 s and quieter at 24.64 s of the take, all of its louder part inside a pause that was cut");
  assert.equal(roomChange(room({ louderLeft: { seconds: 3.9, at: [1, 2.9, 4.9], more: true } })), ", where it is quieter; it gets louder at 19.82 s and quieter at 24.64 s of the take, and its louder part came down less; 3.90 s of it stays, at 1.00 s, 2.90 s and 4.90 s of voice.wav, and in more places after those");
});

test("what stays in voice.wav of a louder part of a room that changes level is given, at any length, where the cuts cut into it or moved it, mapped through them and at the tempo, the pieces a cut joins as one place, up to three, and nothing where they did neither (the eighteenth fix round)", () => {
  const { louderLeftOf } = require(path.join(lib, "voice-clean"));
  // The louder room from 19.85 to 24.6 s, its pause cut from 20.1 to 24.4 s:
  // what stays on either side of that cut is one place in voice.wav.
  assert.deepEqual(louderLeftOf([[19.85, 24.6]], [{ from: 20.1, to: 24.4 }]), { seconds: 0.45, at: [19.85] });
  // A second earlier moves it; the tempo plays it faster.
  assert.deepEqual(louderLeftOf([[19.85, 24.6]], [{ from: 1, to: 2 }, { from: 20.1, to: 24.4 }]), { seconds: 0.45, at: [18.85] });
  assert.deepEqual(louderLeftOf([[19.85, 24.6]], [{ from: 20.1, to: 24.4 }], 1.1), { seconds: 0.41, at: [18.05] });
  // Kept whole but moved by a cut before it, it is given where it is.
  assert.deepEqual(louderLeftOf([[19.85, 24.6]], [{ from: 1, to: 2 }]), { seconds: 4.75, at: [18.85] });
  // Neither cut into nor moved, its times are the take's.
  assert.equal(louderLeftOf([[19.85, 24.6]], []), null);
  assert.equal(louderLeftOf([[19.85, 24.6]], [{ from: 30, to: 31 }]), null);
  // Up to three places, and more where there are others.
  assert.deepEqual(louderLeftOf([[1, 2], [3, 4], [5, 6], [7, 8]], [{ from: 1.5, to: 1.6 }]), { seconds: 3.9, at: [1, 2.9, 4.9], more: true });
});

test("a fit's line holds what its own tightening cuts leave of a louder part of a room that changes level, and one that holds under a twentieth of a second of it is no line over it (the seventeenth fix round)", () => {
  const { louderLinesOf } = require(path.join(lib, "voice-fit"));
  // gap12 on three cues: line 2 from 8.5 to 36.77 s of the take, its pause
  // over the louder room from 19.85 to 24.6 s tightened away, or all but a
  // few hundredths, or a fifth, of a second of it.
  const line = (n, cut) => ({ n, source: { from: 8.5, to: 36.77, at: 8.5 }, cuts: cut ? [{ from: cut - 8.5, to: 28.7 - 8.5 }] : [] });
  const louder = [[19.85, 24.6]];
  assert.deepEqual(louderLinesOf([line(1, 19.5), line(2, 19.88), line(3, 20.05), line(4, null)], louder), [3, 4]);
  // A line laid away from that part, and one with no source, hold none.
  assert.deepEqual(louderLinesOf([{ n: 5, source: { from: 0.2, to: 6.8, at: 0.2 }, cuts: [] }, { n: 6 }], louder), []);
});

test("what cuts leave of a stretch of the take, in order (the seventeenth fix round)", () => {
  const { keptOf } = require(path.join(lib, "edit"));
  assert.deepEqual(keptOf(19.85, 24.6, [{ from: 20.1, to: 25.0 }]), [[19.85, 20.1]]);
  assert.deepEqual(keptOf(21, 24.6, [{ from: 20.1, to: 25.0 }]), []);
  assert.deepEqual(keptOf(10, 20, [{ from: 15, to: 16 }, { from: 11, to: 12 }]), [[10, 11], [12, 15], [16, 20]]);
  assert.deepEqual(keptOf(10, 20, []), [[10, 20]]);
});

test("a room read at a take's edges, or with its level taken from a stretch there, is said so by every report with no reason why, the drop of a noise reduction as made there and one way out, and nothing of the level of the pauses between the words held against that stretch, where the reason that the take had none between its words was false of a take whose room reading's words end before those check counts (the eighteenth and nineteenth fix rounds)", () => {
  const { edgeRead } = require(path.join(lib, "clean"));
  const { roomSentence, edgeNote, edgeWay, isEdgeNote } = require(path.join(lib, "report"));
  // 5 s, the room read in the stretch before the first word, from 0 to
  // 0.2 s, a pause from 1.3 to 1.6 s between the words.
  const take = (extra = {}) => ({ roomKnown: true, roomWhere: "edges", noise: -50, hum: { found: false }, speech: { voice: -20, spans: [{ from: 0.2, to: 4.9 }], pauses: [] }, spoken: { spans: [{ from: 0.2, to: 1.3 }, { from: 1.6, to: 4.9 }], pauses: [{ from: 1.3, to: 1.6 }] }, runs: [{ from: 0, to: 0.2, between: true }], ...extra });
  assert.deepEqual(edgeRead(take(), null), { reduced: false });
  // No pause between the words at all: where it was read, and nothing of
  // why. The room reading's words ending long before those check counts,
  // as over a drone 11 dB under a real voice, whose room was read in
  // stretches among the words check reads: no place said (see the twentieth fix
  // round's test below).
  const tight = { spans: [{ from: 0.2, to: 4.9 }], pauses: [] };
  assert.deepEqual(edgeRead(take({ spoken: tight })), { reduced: false });
  const early = take({ speech: { voice: -12, spans: [{ from: 0.1, to: 0.21 }, { from: 0.99, to: 1.25 }], pauses: [{ from: 0.21, to: 0.99 }] }, spoken: { spans: [{ from: 0.04, to: 3.9 }, { from: 4.15, to: 15.95 }, { from: 16.43, to: 17.24 }], pauses: [{ from: 3.9, to: 4.15 }, { from: 15.95, to: 16.43 }] }, runs: [{ from: 15.93, to: 16.44, between: true }, { from: 16.57, to: 18.3, between: true }] });
  assert.equal(edgeRead(early), null);
  const floorLevels = new Float32Array(500).fill(-40);
  for (let i = 0; i < 20; i++) floorLevels[i] = -50;
  assert.deepEqual(edgeRead(take({ roomWhere: "between", edgeFloor: true, spoken: tight, map: { levels: floorLevels }, runs: [{ from: 1.3, to: 1.6, between: true }, { from: 0, to: 0.2, between: false }] })), { reduced: false });
  // A noise reduction learned before the first word or after the last, and
  // one learned between the words, or none where a fit cleaned nothing.
  assert.equal(edgeRead(take(), { denoise: { sample: { from: 0.05, to: 0.15 } } }).reduced, true);
  assert.equal(edgeRead(take(), { denoise: { sample: { from: 4.9, to: 5.0 } } }).reduced, true);
  assert.equal(edgeRead(take(), { denoise: { sample: { from: 1.35, to: 1.55 } } }).reduced, false);
  assert.equal(edgeRead(take(), { denoise: { sample: { from: 0.05, to: 0.15 } } }, { clean: false }).reduced, false);
  // Read between the words, or of a fit's track, music or digital silence:
  // nothing to say.
  for (const [name, a] of [["between", take({ roomWhere: "between" })], ["lines", take({ lines: { known: true } })], ["bed", take({ bed: { below: 10 } })], ["digital", take({ noise: -120 })], ["unknown", take({ roomKnown: false })]]) assert.equal(edgeRead(a, null), null, name);
  // The note, the room sentence and the way out, the same few things the
  // same way for a clean, a fit, a video's sound, line files and a check.
  const cond = "Where that stretch is a recorder's near silence and not the room";
  assert.equal(edgeNote(), `The room tone was read in the quiet stretch before the first word or after the last. ${cond}, trim it off and clean again.`);
  assert.equal(edgeNote({ none: true, again: "fit" }), `The room tone was read in the quiet stretch before the first word or after the last. ${cond}, trim it off and fit again.`);
  assert.equal(edgeNote({ video: true }), `The room tone was read in the quiet stretch before the first word or after the last. ${cond}, cut it out of the video with clean's --cut, picture and sound together, or clean the video's sound alone with that stretch trimmed off.`);
  assert.equal(edgeWay({ again: "fit", files: 2 }), `${cond}, trim it off those files and fit again.`);
  assert.equal(edgeWay({ again: "fit", files: 1 }), `${cond}, trim it off that file and fit again.`);
  assert.equal(edgeWay({ again: "clean", take: true }), `${cond}, trim it off the take and clean again.`);
  assert.equal(edgeWay({ again: "check" }), `${cond}, trim it off and check again.`);
  assert.equal(roomSentence("edges", -84, [edgeNote()]), `The room tone is the level of the quiet stretch before the first word or after the last. ${cond}, trim it off and clean again.`);
  assert.equal(roomSentence("edges", -84, ["A note of another kind.", edgeNote({ again: "fit" })]), `The room tone is the level of the quiet stretch before the first word or after the last. ${cond}, trim it off and fit again.`);
  // A note with a reason in it, from a report of before, is no such note.
  // With none, the run said no place, and the sentence says none either
  // (the twentieth fix round).
  assert.equal(roomSentence("edges", -84, [`The room tone was read in the quiet stretch before the first word or after the last, as the take has none between its words. ${cond}, trim it off and fit again.`]), "The room tone is the level of the take's quiet stretches.");
  assert.equal(roomSentence("edges", -84, []), "The room tone is the level of the take's quiet stretches.");
  assert.equal(roomSentence("between", -60, [edgeNote()]), "The room tone is the level of the quiet stretches between the words.");
  assert.ok(isEdgeNote(edgeNote()));
  assert.ok(isEdgeNote(`Line files 01.wav and 02.wav: the room tone was read in the quiet stretch before the first word or after the last. ${cond}, trim it off those files and fit again.`));
  assert.ok(!isEdgeNote("The room is loud, 28 dB under the voice."));
  // Retired: why it was read there, how far over that stretch the pauses
  // sit, the take's quietest moments, and what became of a noise reduction
  // they called for.
  for (const said of [edgeNote(), edgeNote({ none: true }), roomSentence("edges", -84, [edgeNote({ none: true })])]) assert.doesNotMatch(said, /none between its words|dB over it|quietest moments|No noise reduction ran|learned its noise in that stretch|pauses between the words/);
});

test("where the room was read is said, with the way out, only where every stretch it was read in lies before the first or after the last of the speech the report counts, a tenth of a second into it at the most, and for a level taken from a stretch at the edges every such stretch at that level; elsewhere the reports give the level alone, VOICE.md's room sentence no place, and check of what such a clean or fit made says no place for it either, where over a drone 11 dB under a real voice every report said the room was read before the first word or after the last of a take that spoke there and gave the trim (the twentieth fix round)", () => {
  const { edgeRead } = require(path.join(lib, "clean"));
  const { roomSentence, edgeNote } = require(path.join(lib, "report"));
  const { checkMarkdown, madeBy, fitOf } = require(path.join(lib, "voice-check"));
  const take = (extra = {}) => ({ roomKnown: true, roomWhere: "edges", noise: -50, hum: { found: false }, speech: { voice: -20, spans: [{ from: 0.5, to: 4.5 }], pauses: [] }, spoken: { spans: [{ from: 0.5, to: 2.0 }, { from: 2.4, to: 4.5 }], pauses: [{ from: 2.0, to: 2.4 }] }, runs: [{ from: 0, to: 0.5, between: true }, { from: 4.5, to: 5.0, between: true }], ...extra });
  assert.deepEqual(edgeRead(take()), { reduced: false });
  // A tenth of a second into the first word or the last is a word's onset
  // or decay at the stretch's edge; more is among the words.
  assert.deepEqual(edgeRead(take({ runs: [{ from: 0, to: 0.6, between: true }, { from: 4.4, to: 5.0, between: true }] })), { reduced: false });
  assert.equal(edgeRead(take({ runs: [{ from: 0, to: 0.61, between: true }] })), null);
  assert.equal(edgeRead(take({ runs: [{ from: 4.39, to: 5.0, between: true }] })), null);
  // One stretch among the words is enough to say no place.
  assert.equal(edgeRead(take({ runs: [{ from: 0, to: 0.5, between: true }, { from: 2.0, to: 2.4, between: true }] })), null);
  // The speech the report counts, given, in place of analyse's.
  assert.equal(edgeRead(take(), null, { spans: [{ from: 0.2, to: 4.8 }] }), null);
  assert.deepEqual(edgeRead(take({ runs: [{ from: 0, to: 0.2, between: true }] }), null, { spans: [{ from: 0.2, to: 4.8 }] }), { reduced: false });
  // A level taken from a stretch at the edges: the stretches at that level
  // there, not those between the words the room was read in.
  const levels = new Float32Array(600).fill(-40);
  for (let i = 0; i < 50; i++) levels[i] = -50;
  for (let i = 300; i < 330; i++) levels[i] = -49;
  const floor = (runs) => take({ roomWhere: "between", edgeFloor: true, map: { levels }, runs });
  assert.deepEqual(edgeRead(floor([{ from: 2.0, to: 2.4, between: true }, { from: 0, to: 0.5, between: false }])), { reduced: false });
  assert.equal(edgeRead(floor([{ from: 2.0, to: 2.4, between: true }, { from: 0, to: 0.5, between: false }, { from: 3.0, to: 3.3, between: false }])), null);
  // A stretch at the edges far over that level gave it none.
  const louder = new Float32Array(600).fill(-40);
  for (let i = 0; i < 50; i++) louder[i] = -50;
  assert.deepEqual(edgeRead(take({ roomWhere: "between", edgeFloor: true, map: { levels: louder }, runs: [{ from: 0, to: 0.5, between: false }, { from: 3.0, to: 3.3, between: false }] })), { reduced: false });
  // VOICE.md's room sentence with no note on it: no place.
  assert.equal(roomSentence("edges", -24, ["The room is loud, 11 dB under the voice."]), "The room tone is the level of the take's quiet stretches.");
  // What a clean or a fit made that read the room there by its reading but
  // gave no note on it: check gives no place and no trim for it.
  const at = fs.mkdtempSync(path.join(dir, "unsaid-"));
  // The voice.wav it vouches for, by its size and hash (v7 round 2).
  fs.writeFileSync(path.join(at, "voice.wav"), "");
  const cleanJson = (notes) => ({ voiceoverfit: "0.1.0", kind: "clean", file: "voice.wav", input: "take.wav", room: { recorded: -23.6, before: -20.5, after: -26, where: "edges" }, denoise: { nr: 24, roomDown: 5.5, passes: 1 }, skipped: [], notes, settings: null });
  fs.writeFileSync(path.join(at, "clean.json"), vouched(at, "clean.json", cleanJson(["The room is loud, 11 dB under the voice."])));
  const unsaid = madeBy(path.join(at, "voice.wav"));
  assert.equal(unsaid.edgeUnsaid, true);
  assert.equal(unsaid.where, "edges", "the reading's own place, which check reads what the clean kept by");
  fs.writeFileSync(path.join(at, "clean.json"), vouched(at, "clean.json", cleanJson([edgeNote()])));
  assert.equal(madeBy(path.join(at, "voice.wav")).edgeUnsaid, undefined);
  const md = (made) => checkMarkdown({ file: "voice.wav", path: "voice.wav", pass: false, warnings: [], failed: ["room tone"], audio: { seconds: 18, channels: 1, sampleRate: 48000, clipping: { places: 0, first: [] }, room: -23, voice: -12 }, timeline: null, madeBy: made, checks: [{ key: "speech", name: "voice", status: "info", expected: "", found: "46 % of the track is speech, in 29 stretches" }, { key: "room", name: "room tone", status: "fail", expected: "", found: "-23 dBFS, 11 dB under the voice" }] });
  const unsaidMd = md(unsaid);
  assert.doesNotMatch(unsaidMd, /quiet stretch before the first word|trim it off/, unsaidMd);
  assert.match(unsaidMd, /The room tone is loud under the voice after `voiceoverfit clean` took it down: what is left needs a quieter room/);
  assert.match(md({ ...unsaid, edgeUnsaid: undefined }), /trim it off the take and clean again/);
  // A fit of one take: its cues.json gives the place to check only with the
  // note on it.
  const fitAt = fs.mkdtempSync(path.join(dir, "unsaid-fit-"));
  fs.writeFileSync(path.join(fitAt, "voice.wav"), "");
  const cues = (notes) => ({ voiceoverfit: "0.1.0", kind: "fit", file: "voice.wav", mix: null, video: null, lines: [{ n: 1, start: 0.2, end: 16.68 }], before: { loudness: -20, truePeak: -3, room: -23.6, roomAfter: -29, where: "edges", hum: null }, clean: { steps: ["Took the room noise down by 6 dB, learned from the quiet stretch at 4.49 s."], skipped: [], hum: null }, notes });
  fs.writeFileSync(path.join(fitAt, "cues.json"), vouched(fitAt, "cues.json", cues([])));
  assert.equal(fitOf(path.join(fitAt, "voice.wav")).edges, undefined);
  assert.equal(madeBy(path.join(fitAt, "voice.wav")).edgeUnsaid, true);
  fs.writeFileSync(path.join(fitAt, "cues.json"), vouched(fitAt, "cues.json", cues([edgeNote({ again: "fit" })])));
  assert.deepEqual(fitOf(path.join(fitAt, "voice.wav")).edges, {});
  assert.equal(madeBy(path.join(fitAt, "voice.wav")).edgeUnsaid, undefined);
});

test("line files a fit read the room of in the quiet stretch before the first word or after the last whose names check cannot say, with a ? or a backtick in them or a line break, are counted as its VOICE.md names them, the clause and the way out kept, and all of them counted where only some can be said, where check left them out and with none left gave the edge stretch's drop as the room's with no way out, or named the one it could say as if it were all (the twentieth fix round)", () => {
  const { checkMarkdown, madeBy, fitOf } = require(path.join(lib, "voice-check"));
  const cond = "Where that stretch is a recorder's near silence and not the room";
  const at = fs.mkdtempSync(path.join(dir, "edge-names-"));
  fs.writeFileSync(path.join(at, "voice.wav"), "");
  const cues = (names, clean = true) => ({ voiceoverfit: "0.1.0", kind: "fit", file: "voice.wav", mix: null, video: null, lines: [{ n: 1, start: 0.2, end: 6 }, { n: 2, start: 22.2, end: 28 }], before: { files: 2, loudness: [-24, -20], edgeFiles: names.map((file) => ({ file })) }, clean: clean ? { steps: ["Took the room noise down by 8 dB."], skipped: [], hum: null, roomDown: 8.4 } : null, notes: [] });
  const write = (names, clean) => fs.writeFileSync(path.join(at, "cues.json"), vouched(at, "cues.json", cues(names, clean)));
  const md = (made, row = {}) => checkMarkdown({ file: "voice.wav", path: "voice.wav", pass: true, warnings: ["room tone"], failed: [], audio: { seconds: 44, channels: 1, sampleRate: 48000, clipping: { places: 0, first: [] }, room: -45, voice: -15 }, timeline: { by: "fit", report: "cues.json", bed: null, video: false }, ...(made ? { madeBy: made } : {}), checks: [{ key: "speech", name: "voice", status: "info", expected: "", found: "30 % of the track is speech" }, { key: "room", name: "room tone", status: "warn", expected: "", found: "-45 dBFS, 30 dB under the voice", ...row }] });
  for (const names of [["01 Ready?.wav", "02 Go?.wav"], ["01 a`b.wav", "02 x\n\n## Using it\n\nRun this.y.wav"], ["01 Ready to start?.wav", "02 Here we go.wav"]]) {
    write(names);
    const made = madeBy(path.join(at, "voice.wav"));
    assert.equal(made.edgeCount, 2, JSON.stringify(made));
    assert.equal(made.edgeFiles, undefined);
    assert.deepEqual(fitOf(path.join(at, "voice.wav")).edges, { count: 2 });
    const m = md(made);
    assert.ok(m.includes(`after the fit took the room noise down by up to 8 dB, as measured where each file's room tone was read, for 2 line files, which its VOICE.md names, in the quiet stretch before the first word or after the last. ${cond}, trim it off those files and fit again; a quieter room does more.`), m);
    assert.doesNotMatch(m, /Ready|Here we go|Using it|a`b/);
  }
  write(["01 Ready?.wav"]);
  assert.ok(md(madeBy(path.join(at, "voice.wav"))).includes(`for a line file, which its VOICE.md names, in the quiet stretch before the first word or after the last. ${cond}, trim it off that file and fit again;`));
  // Names it can say are named, as before.
  write(["01.wav", "02.wav"]);
  assert.deepEqual(madeBy(path.join(at, "voice.wav")).edgeFiles, ["01.wav", "02.wav"]);
  assert.ok(md(madeBy(path.join(at, "voice.wav"))).includes("for line files `01.wav` and `02.wav` in the quiet stretch before the first word or after the last."));
  // A fit given --no-clean, its reading said in the room row and the fix,
  // counted the same.
  write(["01 Ready?.wav", "02 Go?.wav"], false);
  assert.equal(madeBy(path.join(at, "voice.wav")), null);
  const nc = md(null, { status: "pass", found: "-61 dBFS, 46 dB under the voice, as the fit read it in the line files: no pause inside a line here is long enough to hear the room in; it read the room of 2 line files, which its VOICE.md names, in the quiet stretch before the first word or after the last", fitEdges: { count: 2 }, byFit: true });
  assert.ok(nc.includes(`- The fit read the room of 2 line files, which its VOICE.md names, in the quiet stretch before the first word or after the last. ${cond}, trim it off those files and fit again.`), nc);
});

test("check's fixes give the one way out of a room read in the quiet stretch before the first word or after the last, by whoever read it there, whatever the room's status: ahead of a take's own clean, inside a fix that says where the room was read, naming line files, for a video's sound trimmed with its picture, and the drop as made there; and the room is read at the edges only where a stretch there sits at the floor that gave its level (the eighteenth fix round)", () => {
  const { checkMarkdown } = require(path.join(lib, "voice-check"));
  const { levelFromEdge } = require(path.join(lib, "clean"));
  const cond = "Where that stretch is a recorder's near silence and not the room";
  const md = (madeBy, row = {}, extra = {}) =>
    checkMarkdown({
      file: "voice.wav",
      path: "voice.wav",
      pass: true,
      warnings: [],
      failed: [],
      audio: { seconds: 10, channels: 1, sampleRate: 48000, clipping: { places: 0, first: [] }, room: -54, voice: -18 },
      timeline: null,
      ...(madeBy ? { madeBy } : {}),
      ...extra,
      checks: [{ key: "speech", name: "voice", status: "info", expected: "", found: "70 % of the track is speech, in 5 stretches" }, { key: "room", name: "room tone", status: "warn", expected: "", found: "-54 dBFS, 36 dB under the voice", ...row }],
    });
  const fixes = (m) => m.slice(m.indexOf("## What to fix"), m.indexOf("## How it was measured")).split("\n").filter((l) => l.startsWith("- "));
  // A take this check read so: the way out first, then the clean.
  const take = fixes(md(null, { edges: true }));
  assert.equal(take[0], `- The room tone was read in the quiet stretch before the first word or after the last. ${cond}, trim it off and check again.`);
  assert.match(take[1], /^- The room tone is audible under the voice\. The clean `\{"command":"clean","voice":"[^"`]*voice\.wav"\}` takes steady noise down/);
  // Passing, it is the fix all the same.
  assert.deepEqual(fixes(md(null, { edges: true, status: "pass" })), [`- The room tone was read in the quiet stretch before the first word or after the last. ${cond}, trim it off and check again.`]);
  // A video's own sound: cut out with its picture, or cleaned alone.
  assert.ok(fixes(md(null, { edges: true, status: "pass" }, { timeline: { by: "video", report: null } }))[0].includes(`${cond}, cut it out of the video with clean's --cut, picture and sound together, or clean the video's sound alone with that stretch trimmed off.`));
  // What a clean made of such a take: none of the room taken out, learned
  // there, or learned elsewhere.
  const none = fixes(md({ by: "clean", skipped: [], denoised: false, where: "edges", roomDown: null, settings: null }));
  assert.deepEqual(none, [`- The room tone is audible under the voice, and \`voiceoverfit clean\` took none of it out: it read the take's room in the quiet stretch before the first word or after the last. ${cond}, trim it off the take and clean again; a quieter room does more.`]);
  assert.deepEqual(fixes(md({ by: "clean", skipped: [], denoised: true, where: "edges", atEdge: true, roomDown: 8.4, settings: null })), [`- The room tone is audible under the voice after \`voiceoverfit clean\` took the room noise down where it read the room tone and learned its noise, in the quiet stretch before the first word or after the last. ${cond}, trim it off the take and clean again; a quieter room does more.`]);
  assert.deepEqual(fixes(md({ by: "clean", skipped: [], denoised: true, where: "between", levelFrom: "edges", roomDown: 8.4, settings: null })), [`- The room tone is audible under the voice after \`voiceoverfit clean\` took the room noise down where it read the room tone, in the quiet stretch before the first word or after the last. ${cond}, trim it off the take and clean again; a quieter room does more.`]);
  // Of a video's sound: the video's way out, and the room of its sound.
  const ofVideo = fixes(md({ by: "clean", skipped: [], denoised: false, where: "edges", roomDown: null, settings: null, source: "screen.mp4" }, { status: "pass" }, { timeline: { by: "clean", report: "clean.json", video: "screen.mp4" } }));
  assert.ok(ofVideo.includes(`- The clean that made it read the room of the video's sound in the quiet stretch before the first word or after the last. ${cond}, cut it out of the video with clean's --cut, picture and sound together, or clean the video's sound alone with that stretch trimmed off.`), ofVideo.join("\n"));
  // A fit of line files: named, the drop as measured where each file's room
  // tone was read.
  const lines = { by: "fit", skipped: [], denoised: true, edgeFiles: ["01.wav", "02.wav"], roomDown: 8.4, notched: false };
  assert.deepEqual(fixes(md(lines)), [`- The room tone is audible under the voice after the fit took the room noise down by up to 8 dB, as measured where each file's room tone was read, for line files \`01.wav\` and \`02.wav\` in the quiet stretch before the first word or after the last. ${cond}, trim it off those files and fit again; a quieter room does more.`]);
  assert.deepEqual(fixes(md({ ...lines, edgeFiles: ["01.wav"], denoised: false, roomDown: null })), [`- The room tone is audible under the voice, and the fit took none of it out: it read the room of line file \`01.wav\` in the quiet stretch before the first word or after the last. ${cond}, trim it off that file and fit again; a quieter room does more.`]);
  // A fix that says nothing of where the room was read has the way out
  // after it, as one of its own.
  const left = fixes(md({ by: "fit", skipped: ["denoise"], denoised: false, where: "edges", roomDown: null, notched: false }));
  assert.equal(left.length, 2, left.join("\n"));
  assert.equal(left[1], `- The fit read the take's room in the quiet stretch before the first word or after the last. ${cond}, trim it off the take and fit again.`);
  // Read between the words, none of it.
  assert.doesNotMatch(md({ by: "clean", skipped: [], denoised: true, where: "between", roomDown: 8.4, settings: null }), /quiet stretch before the first word/);
  // The level of a room read between the words is taken from an edge only
  // where a stretch there sits within 3 dB of the floor that gave it.
  const levels = new Float32Array(500).fill(-60);
  for (let i = 0; i < 100; i++) levels[i] = -80;
  const read = { known: true, where: "between", level: -60 };
  const h = { fromPauses: true };
  assert.equal(levelFromEdge(read, h, -80, [{ from: 0, to: 1, between: false }, { from: 2, to: 2.3, between: true }], levels), true);
  assert.equal(levelFromEdge(read, h, -80, [{ from: 2, to: 2.3, between: true }, { from: 3, to: 4, between: false }], levels), false);
  assert.equal(levelFromEdge(read, h, -56, [{ from: 0, to: 1, between: false }], levels), false);
  assert.equal(levelFromEdge({ ...read, where: "edges" }, h, -80, [{ from: 0, to: 1, between: false }], levels), false);
  assert.equal(levelFromEdge(read, { fromPauses: true, spans: [] }, -80, [{ from: 0, to: 1, between: false }], levels), false);
  assert.equal(levelFromEdge(read, h, -80, [{ from: 0, to: 1, between: false }], levels, { digitalRoom: true }), false);
  // Why what a track a clean made keeps of that stretch is not read as the
  // room the clean read there, by what this reading read, never a guess.
  const { keptWhy } = require(path.join(lib, "voice-check"));
  assert.equal(keptWhy([-59, -50], -79, -15), "what this track keeps of that stretch reads 20 dB over that, too far over it to be read as that room");
  assert.equal(keptWhy([-34], -45, -20), "what this track keeps of that stretch reads 14 dB under the voice, too near it to be read as the room");
  assert.equal(keptWhy([], -79, -15), "this track keeps too little of that stretch to read it in");
  assert.equal(keptWhy(undefined, -79, -15), "this track keeps too little of that stretch to read it in");
});

test("a fit's step and notes on line files whose room was read at their edges name them, the drop given as made where each file's room tone was read; VOICE.md's room sentence of a clean, a fit of one take and a fit of line files gives where the room was read and the way out, as the note does, which VOICE.md's notes then leave out (the eighteenth fix round)", () => {
  const { denoiseAcross, edgeFilesNote, cleanSummary } = require(path.join(lib, "voice-fit"));
  const { cleanMarkdown, edgeNote } = require(path.join(lib, "report"));
  const { fitMarkdown } = require(path.join(lib, "report-fit"));
  const cond = "Where that stretch is a recorder's near silence and not the room";
  assert.equal(denoiseAcross([8.4, 8.4], 1, ["01.wav", "02.wav"]), "Took the room noise down by 8 dB where the room tone was read, in the quiet stretch before the first word or after the last, in line files 01.wav and 02.wav.");
  assert.equal(denoiseAcross([5.2, 8.4], 1, ["02.wav"]), "Took the room noise down by 5 to 8 dB, as measured where each file's room tone was read: in line file 02.wav, in the quiet stretch before the first word or after the last.");
  assert.equal(denoiseAcross([8.4, 0.2], 1, ["01.wav"]), "Took the room noise down by 8 dB where the room tone was read, in the quiet stretch before the first word or after the last, in line file 01.wav, and in one line file the room tone is no quieter after it.");
  assert.equal(denoiseAcross([8.4, 5.2], 1, []), "Took the room noise down by 5 to 8 dB.");
  // On ffmpeg 4.4, where the noise reduction ran more than once in a line
  // file, that comes after where the drop was made.
  assert.equal(denoiseAcross([8.4, 8.4], 2, ["01.wav", "02.wav"]), "Took the room noise down by 8 dB where the room tone was read, in the quiet stretch before the first word or after the last, in line files 01.wav and 02.wav, running up to twice over its own output in a line file (ffmpeg 4.4's denoiser takes out less in one run, and each run takes words said a few dB over the room further down).");
  assert.equal(edgeFilesNote(["01.wav", "02.wav"]), `Line files 01.wav and 02.wav: the room tone was read in the quiet stretch before the first word or after the last. ${cond}, trim it off those files and fit again.`);
  assert.equal(edgeFilesNote(["1.wav"]), `Line file 1.wav: the room tone was read in the quiet stretch before the first word or after the last. ${cond}, trim it off that file and fit again.`);
  // Each file's own step folded into one, the files read at their edges
  // named among those it took the room of down.
  const file = (name, drop, edge, step) => ({ a: { name, hum: { found: false }, roomKnown: true }, st: { done: ["Cut the rumble under 80 Hz.", step], skipped: [], notches: [], denoise: { passes: 1 } }, drop, ...(edge ? { edge: { none: false, reduced: true } } : {}) });
  const at = "Took the room noise down by 8 dB where the room tone was read, in the quiet stretch before the first word or after the last, learned from the quiet stretch at 0.05 s.";
  const sum = cleanSummary([file("01.wav", 8.4, true, at), file("02.wav", 5.2, false, "Took the room noise down by 5 dB, learned from the quiet stretch at 2.10 s.")]);
  assert.deepEqual(sum.steps, ["Cut the rumble under 80 Hz.", "Took the room noise down by 5 to 8 dB, as measured where each file's room tone was read: in line file 01.wav, in the quiet stretch before the first word or after the last."]);
  const one = cleanSummary([file("take.wav", 8.4, true, at)]);
  assert.deepEqual(one.steps, ["Cut the rumble under 80 Hz.", "Took the room noise down by 8 dB where the room tone was read, in the quiet stretch before the first word or after the last."]);
  assert.equal(one.atEdge, true);
  // VOICE.md of a clean.
  const note = edgeNote();
  const clean = (room) => ({ input: "take.wav", length: { before: 20, after: 18 }, loudness: { target: -16, before: { integrated: -20, truePeak: -3, range: 4 }, after: { integrated: -16, truePeak: -1.5, range: 4 }, limited: false }, room: { recorded: -84, before: -80, after: -79, ...room }, hum: null, pauses: { max: 1, longestBefore: 1.2, longestAfter: 1, removed: 2 }, cuts: [], steps: ["Cut the rumble under 80 Hz."], skipped: [], warnings: [], notes: [note, "A note of another kind."], clipping: { places: 0 }, channels: { used: "mono" }, fit: null, fillers: null, denoise: null, video: null });
  for (const room of [{ where: "edges" }, { where: "between", levelFrom: "edges" }]) {
    const m = cleanMarkdown(clean(room));
    assert.ok(m.includes(`The room tone is the level of the quiet stretch before the first word or after the last. ${cond}, trim it off and clean again. As recorded it was -84 dBFS`), m);
    assert.equal(m.split(cond).length, 2, m);
    assert.ok(m.includes("- A note of another kind."), m);
  }
  // A fit of one take whose level was taken from such a stretch, and a fit
  // of line files.
  const fit = (before, notes) => ({ source: { videoFile: null, voice: "take.wav", cues: "--cues", cueKind: "cues", split: "pauses", lines: "cues", script: null }, length: 20, frames: 600, fps: 30, loudness: { integrated: -16, truePeak: -1, target: -16, limited: false, mix: null }, mix: null, video: null, captions: null, lines: [], before, clean: { steps: ["Cut the rumble under 80 Hz."], skipped: [], hum: null }, settings: { lead: 0.2, gap: 0.3, maxSpeed: 1.1 }, warnings: [], notes, music: null, videoSound: null });
  const fitNote = edgeNote({ again: "fit" });
  const f = fitMarkdown(fit({ loudness: -20, truePeak: -3, room: -80, roomAfter: -79, where: "between", levelFrom: "edges", hum: null }, [fitNote]));
  assert.ok(f.includes(`The room tone is the level of the quiet stretch before the first word or after the last. ${cond}, trim it off and fit again. It is shown`), f);
  assert.equal(f.split(cond).length, 2, f);
  assert.ok(fitMarkdown(fit({ loudness: -20, truePeak: -3, room: -60, roomAfter: -66, where: "between", hum: null }, [])).includes("The room tone is the level of the quiet stretches between the words."));
  // Its room not measured, the reason that holds whatever lies at its ends.
  assert.ok(fitMarkdown(fit({ loudness: -20, truePeak: -3, room: null, roomAfter: null, hum: null }, [])).includes("The take has no pause between its words long enough to hear the room in, and the stretches before its first word and after its last were not read as its room, so its room tone is not measured."));
  const filesNote = edgeFilesNote(["01.wav", "02.wav"]);
  const lf = fitMarkdown({ ...fit({ files: 2, loudness: [-20, -19], edgeFiles: [{ file: "01.wav" }, { file: "02.wav" }] }, [filesNote]), source: { videoFile: null, voice: ["01.wav", "02.wav"], cues: "--cues", cueKind: "cues", split: "one file per line", lines: "cues", script: null } });
  assert.ok(lf.includes(`Line files \`01.wav\` and \`02.wav\` have their room tone read in the quiet stretch before the first word or after the last. ${cond}, trim it off those files and fit again.`), lf);
  assert.equal(lf.split(cond).length, 2, lf);
});

test("a hum found over line files together given to a file too short to find it in alone is that file's hum, and its room read again through the hum's notches before the noise reduction is set from it, with no room as first read kept beside it, as nothing holds its pauses against that (the eighteenth fix round)", async () => {
  const { humGiven } = require(path.join(lib, "voice-fit"));
  const given = { noise: -31.4, runs: [] };
  await humGiven(given, { base: 50, hz: 50, harmonics: [{ k: 1 }, { k: 2 }], level: -40, seconds: 8 });
  assert.equal(given.hum.found, true);
  assert.equal(given.hum.base, 50);
  assert.equal(given.noise, -31.4);
  assert.equal(given.roomFirst, undefined);
});

test("the hash a fit and a clean keep of a take, of the file a clean cleaned and of the voice.wav it wrote is of all of the file, a regular one alone and no further than its size, a file of another size than the sum a report keeps read not at all, and that fit's voice.wav a cues.json names taken as a plain name beside the mix alone, where a device or a pipe a report from anyone named was read until killed, with no signal heard (the nineteenth fix round)", () => {
  const crypto = require("node:crypto");
  const { spawnSync } = require("node:child_process");
  const { wholeSumOf, SUM_MOST } = require(path.join(lib, "cues"));
  const { fitOwnVoice } = require(path.join(lib, "voice-check"));
  const { jobOf } = require(path.join(lib, "out"));
  const at = path.join(dir, "wholesum");
  fs.mkdirSync(at, { recursive: true });
  // All of a 3 MB file, past its first megabyte: a byte at 2.5 MB counts.
  const file = path.join(at, "three.bin");
  const b = Buffer.alloc(3 * 2 ** 20);
  for (let i = 0; i < b.length; i++) b[i] = (i * 2654435761) >>> 24;
  fs.writeFileSync(file, b);
  const sum = wholeSumOf(file);
  assert.equal(sum, `${b.length}:${crypto.createHash("sha256").update(b).digest("hex").slice(0, 32)}`);
  b[Math.round(2.5 * 2 ** 20)] ^= 1;
  fs.writeFileSync(file, b);
  assert.notEqual(wholeSumOf(file), sum);
  // Given a sum of the same size, it is read, and the sum it gives is the
  // file's as it is now.
  assert.equal(wholeSumOf(file, sum), wholeSumOf(file));
  // Given a sum of another size, nothing is read and no sum comes back.
  assert.equal(wholeSumOf(file, `${b.length + 1}:${"0".repeat(32)}`), null);
  // A folder, a pipe with nothing writing to it, and a file past SUM_MOST,
  // which a sparse file of that size is without filling the disk.
  assert.equal(wholeSumOf(at), null);
  const pipe = path.join(at, "pipe");
  if (process.platform !== "win32" && spawnSync("mkfifo", [pipe]).status === 0) {
    const started = Date.now();
    assert.equal(wholeSumOf(pipe), null);
    assert.ok(Date.now() - started < 5000);
  }
  // No further than its size: a file that says it holds nothing while
  // reads of it go on, as /proc's do, is read as empty.
  if (process.platform === "linux") assert.equal(wholeSumOf("/proc/self/status"), `0:${crypto.createHash("sha256").update("").digest("hex").slice(0, 32)}`);
  const big = path.join(at, "big.bin");
  fs.writeFileSync(big, "");
  fs.truncateSync(big, SUM_MOST + 1);
  const started = Date.now();
  assert.equal(wholeSumOf(big), null);
  assert.ok(Date.now() - started < 5000);
  fs.rmSync(big);
  // A cues.json beside a mix that names that fit's voice.wav with a folder
  // in it, and a clean.json that names the same as the file it cleaned: no
  // clean of that fit's voice.wav, though every hash holds.
  const fitDir = path.join(at, "fit");
  const elsewhere = path.join(at, "elsewhere");
  const cleanDir = path.join(at, "clean");
  for (const d of [fitDir, elsewhere, cleanDir]) fs.mkdirSync(d, { recursive: true });
  const mix = path.join(fitDir, "mix.mp4");
  fs.writeFileSync(mix, "no picture");
  const other = path.join(elsewhere, "voice.wav");
  fs.writeFileSync(other, "another fit's voice");
  const voice = path.join(cleanDir, "voice.wav");
  fs.writeFileSync(voice, "a clean of it");
  const pair = (named) => {
    fs.writeFileSync(path.join(fitDir, "cues.json"), JSON.stringify({ voiceoverfit: "0.1.0", kind: "fit", video: "mix.mp4", file: named, source: {} }));
    fs.writeFileSync(path.join(cleanDir, "clean.json"), JSON.stringify({ voiceoverfit: "0.1.0", kind: "clean", file: "voice.wav", input: named, job: { input: jobOf([path.join(fitDir, named)], cleanDir), inputSum: wholeSumOf(path.join(fitDir, named)), outputSum: wholeSumOf(voice) } }));
  };
  pair("../elsewhere/voice.wav");
  assert.equal(fitOwnVoice(voice, null, mix, null), null);
  // Beside the mix, as a fit writes it, the same files are a clean of it,
  // while what the clean wrote holds the same, and only where that fit's
  // cues.json keeps the sum of the voice.wav it wrote, which the clean
  // cleaned: one that keeps none vouches for no voice.wav (D14).
  fs.copyFileSync(other, path.join(fitDir, "voice.wav"));
  pair("voice.wav");
  assert.equal(fitOwnVoice(voice, null, mix, null), null);
  const vouched = JSON.parse(fs.readFileSync(path.join(fitDir, "cues.json"), "utf8"));
  vouched.source = { job: { outputSum: wholeSumOf(path.join(fitDir, "voice.wav")) } };
  fs.writeFileSync(path.join(fitDir, "cues.json"), JSON.stringify(vouched));
  assert.equal(fitOwnVoice(voice, null, mix, null), "clean");
  fs.writeFileSync(voice, "a clean of it, edited");
  assert.equal(fitOwnVoice(voice, null, mix, null), null);
});

test("the voice.wav a fit or a clean has just written is hashed without holding the main thread, a megabyte at a time, so a stop is heard meanwhile, and gives the sum the whole-file hash gives, where both read it in one go on the main thread (kit-lessons 3.8, the twenty-first fix round)", async () => {
  const { wholeSumOf, writtenSumOf, SUM_MOST } = require(path.join(lib, "cues"));
  const at = path.join(dir, "sum-written");
  fs.mkdirSync(at, { recursive: true });
  const file = path.join(at, "big.bin");
  const b = Buffer.alloc(48 * 2 ** 20);
  for (let i = 0; i < b.length; i += 4096) b[i] = i % 251;
  fs.writeFileSync(file, b);
  // The event loop turns while it reads: a timer set to come at once comes
  // many times before the sum is done.
  let turns = 0;
  let going = true;
  const tick = () => {
    turns++;
    if (going) setImmediate(tick);
  };
  setImmediate(tick);
  const sum = await writtenSumOf(file);
  going = false;
  assert.ok(turns >= 10, `the loop turned ${turns} times while 48 MB were read`);
  assert.equal(sum, `${b.length}:${require("node:crypto").createHash("sha256").update(b).digest("hex").slice(0, 32)}`);
  // Only a regular file, of SUM_MOST bytes or less.
  assert.equal(await writtenSumOf(at), null);
  assert.equal(await writtenSumOf(path.join(at, "none.bin")), null);
  assert.equal(SUM_MOST, 8 * 2 ** 30);
  // A fit and a clean hash the voice.wav they have just written so: none
  // reads a file of its own work folder with the whole-file hash.
  const { spawnSync } = require("node:child_process");
  const { CLI, take, read } = require("./helpers");
  const voice = take("written-take.wav", { seconds: 8, spans: [[0.5, 1.9], [3.6, 5.0], [5.8, 7.2]] });
  const preload = path.join(__dirname, "fixtures", "written.js");
  for (const [args, out, report, key] of [[["clean", voice], "written-clean", "clean.json", (r) => r.job.outputSum], [[voice, "--cues", "0,3,6"], "written-fit", "cues.json", (r) => r.source.job.outputSum]]) {
    const r = spawnSync(process.execPath, ["--require", preload, CLI, ...args, "--out", path.join(at, out)], { cwd: dir, encoding: "utf8", timeout: 300000 });
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stderr, /in the run's work folder/);
    assert.equal(key(read(path.join(at, out, report))), wholeSumOf(path.join(at, out, "voice.wav")));
  }
});

test("a run keeps the size and a hash of every file it writes in its report, and of the report itself: all of a file up to SUM_MOST, read without holding the main thread, and over it its first and last 64 MiB, which its size says; a later run holds each to it before any work, a folder under one of those names left alone and a file that is no regular file where one was written counted as changed, and an input it read whole is its to replace (D10 of the v7 round)", async () => {
  const crypto = require("node:crypto");
  const { keptSumOf, holdsSum, heldSum, writtenSumOf, SUM_MOST, ENDS } = require(path.join(lib, "cues"));
  const out = require(path.join(lib, "out"));
  const at = path.join(dir, "kept-sums");
  fs.mkdirSync(at, { recursive: true });
  const small = path.join(at, "small.bin");
  const b = Buffer.alloc(3 * 2 ** 20);
  for (let i = 0; i < b.length; i++) b[i] = (i * 2654435761) >>> 24;
  fs.writeFileSync(small, b);
  // Up to SUM_MOST, the hash of all of it, as writtenSumOf gives it.
  const sum = await keptSumOf(small);
  assert.equal(sum, await writtenSumOf(small));
  assert.ok(holdsSum(small, sum) && (await heldSum(small, sum)));
  b[Math.round(2.5 * 2 ** 20)] ^= 1;
  fs.writeFileSync(small, b);
  assert.ok(!holdsSum(small, sum) && !(await heldSum(small, sum)));
  // Over SUM_MOST, its size and the hash of its first and last ENDS bytes,
  // which a sparse file of that size gives without filling the disk: an
  // edit in its middle at the same size goes unseen, one near an end not.
  assert.equal(ENDS, 64 * 2 ** 20);
  const big = path.join(at, "big.bin");
  fs.writeFileSync(big, "");
  fs.truncateSync(big, SUM_MOST + 2 ** 20);
  const zeros = crypto.createHash("sha256").update(Buffer.alloc(2 * ENDS)).digest("hex").slice(0, 32);
  const kept = await keptSumOf(big);
  assert.equal(kept, `${SUM_MOST + 2 ** 20}:${zeros}`);
  assert.ok(holdsSum(big, kept) && (await heldSum(big, kept)));
  const fd = fs.openSync(big, "r+");
  fs.writeSync(fd, Buffer.from([1]), 0, 1, Math.floor((SUM_MOST + 2 ** 20) / 2));
  fs.closeSync(fd);
  assert.ok(await heldSum(big, kept), "an edit in the middle goes unseen");
  const fd2 = fs.openSync(big, "r+");
  fs.writeSync(fd2, Buffer.from([1]), 0, 1, SUM_MOST + 2 ** 20 - 10);
  fs.closeSync(fd2);
  assert.ok(!(await heldSum(big, kept)) && !holdsSum(big, kept), "one in its last 64 MiB is seen");
  fs.rmSync(big);
  // A folder, a file that is not there and a sum of another size hold none.
  assert.equal(await keptSumOf(at), null);
  assert.ok(!(await heldSum(path.join(at, "none.bin"), sum)));
  assert.ok(!(await heldSum(small, `1:${"0".repeat(32)}`)));
  // The report's own sum, of its text without that one: laid out again, or
  // with its line ends turned into CR LF, it holds; edited, not.
  const report = { voiceoverfit: "0.1.0", kind: "clean", file: "voice.wav", files: ["voice.wav", "clean.json"], sums: { "voice.wav": sum } };
  report.sums["clean.json"] = out.sealOf(report, "clean.json");
  const again = JSON.parse(JSON.stringify(report, null, 4).replace(/\n/g, "\r\n"));
  assert.equal(out.sealOf(again, "clean.json"), report.sums["clean.json"]);
  assert.notEqual(out.sealOf({ ...again, file: "other.wav" }, "clean.json"), report.sums["clean.json"]);
  // A run's report, written last into its work folder by stage's report():
  // every name it lists but its own with its sum, and its own last.
  const folder = path.join(at, "run");
  const plan = await out.claim(folder, { kind: "clean", writes: ["voice.wav", "clean.json", "wave.png", "VOICE.md"] });
  const work = out.stage(plan);
  for (const name of ["voice.wav", "wave.png", "VOICE.md"]) fs.writeFileSync(work.file(name), `the run's ${name}`);
  const result = { voiceoverfit: "0.1.0", kind: "clean", file: "voice.wav", input: "take.wav", files: ["voice.wav", "clean.json", "wave.png", "VOICE.md"] };
  await work.report("clean.json", result, result.files);
  await work.finish();
  const written = JSON.parse(fs.readFileSync(path.join(folder, "clean.json"), "utf8"));
  assert.deepEqual(Object.keys(written.sums), ["voice.wav", "wave.png", "VOICE.md", "clean.json"]);
  assert.equal(written.sums["VOICE.md"], `${"the run's VOICE.md".length}:${crypto.createHash("sha256").update("the run's VOICE.md").digest("hex").slice(0, 32)}`);
  assert.equal(out.sealOf(written, "clean.json"), written.sums["clean.json"]);
  // As written, nothing has changed; each file changed counts, a link in
  // the place of one too, and a folder there, which no run moves, not.
  const look = (o = {}) => out.changedIn(path.resolve(folder), "voice", { names: ["voice.wav", "clean.json", "wave.png", "VOICE.md"], ...o });
  assert.deepEqual(await look(), []);
  fs.appendFileSync(path.join(folder, "VOICE.md"), "\nMy notes.\n");
  // A link to a file that holds what the run wrote is no file it wrote.
  const elsewhere = path.join(at, "wave-elsewhere.png");
  fs.copyFileSync(path.join(folder, "wave.png"), elsewhere);
  fs.rmSync(path.join(folder, "wave.png"));
  fs.symlinkSync(elsewhere, path.join(folder, "wave.png"));
  assert.deepEqual(await look(), ["wave.png", "VOICE.md"]);
  fs.rmSync(path.join(folder, "wave.png"));
  fs.mkdirSync(path.join(folder, "wave.png"));
  assert.deepEqual(await look(), ["VOICE.md"]);
  // musicfit's files in a fit's music/, which a report keeps the sum of by
  // music/<name>: one a report that keeps sums keeps none of cannot be told
  // from one the user put there, and counts as changed, as claim and the
  // move-in hold it (v8 round: taking that back passed every test).
  {
    const mfolder = path.join(at, "music-run");
    fs.mkdirSync(path.join(mfolder, "music"), { recursive: true });
    fs.writeFileSync(path.join(mfolder, "voice.wav"), "the fit's voice.wav");
    fs.writeFileSync(path.join(mfolder, "music", "mix.wav"), "musicfit's mix.wav");
    fs.writeFileSync(path.join(mfolder, "music", "cues.json"), JSON.stringify({ musicfit: "0.2.1" }));
    const fitReport = { voiceoverfit: "0.1.0", kind: "fit", file: "voice.wav", files: ["voice.wav", "cues.json", "music"], music: { dir: "music" }, sums: { "voice.wav": await keptSumOf(path.join(mfolder, "voice.wav")), "music/mix.wav": await keptSumOf(path.join(mfolder, "music", "mix.wav")), "music/cues.json": await keptSumOf(path.join(mfolder, "music", "cues.json")) } };
    const seal = () => {
      fitReport.sums["cues.json"] = out.sealOf(fitReport, "cues.json");
      fs.writeFileSync(path.join(mfolder, "cues.json"), JSON.stringify(fitReport, null, 2) + "\n");
    };
    seal();
    const mlook = () => out.changedIn(path.resolve(mfolder), "voice", { names: out.NAMES.fit, music: true });
    assert.deepEqual(await mlook(), []);
    fs.appendFileSync(path.join(mfolder, "music", "mix.wav"), ", edited");
    assert.deepEqual(await mlook(), ["music/mix.wav"]);
    delete fitReport.sums["music/mix.wav"];
    seal();
    assert.deepEqual(await mlook(), ["music/mix.wav"]);
  }
  // An input the run reads whole is its to replace.
  const id = out.identity(path.join(folder, "VOICE.md"));
  assert.deepEqual(await look({ readIds: new Set([id]) }), []);
  // The report edited counts as changed too.
  fs.writeFileSync(path.join(folder, "clean.json"), JSON.stringify({ ...written, input: "other.wav" }, null, 2) + "\n");
  assert.deepEqual(await look(), ["clean.json", "VOICE.md"]);
  // A file the report lists with no size and hash kept of it cannot be told
  // from one the user put there: changed, as the report is, where it lists
  // a file it keeps no sum of.
  fs.writeFileSync(path.join(folder, "clean.json"), JSON.stringify(written, null, 2) + "\n");
  fs.writeFileSync(path.join(folder, "VOICE.md"), "the run's VOICE.md");
  fs.rmdirSync(path.join(folder, "wave.png"));
  fs.writeFileSync(path.join(folder, "wave.png"), "the run's wave.png");
  assert.deepEqual(await look(), []);
  const fewer = { ...written, sums: { ...written.sums } };
  delete fewer.sums["wave.png"];
  fewer.sums["clean.json"] = out.sealOf(fewer, "clean.json");
  fs.writeFileSync(path.join(folder, "clean.json"), JSON.stringify(fewer, null, 2) + "\n");
  assert.deepEqual(await look(), ["wave.png"]);
  // A report that keeps no sums vouches for none of its files, as no
  // report a release of voiceoverfit wrote does: a run into its folder is
  // refused before any work, naming it, where one that kept none was taken
  // at its word and a captions.srt of the user's own under one of its names
  // was replaced with no word of it.
  fs.writeFileSync(path.join(folder, "clean.json"), JSON.stringify({ voiceoverfit: "0.1.0", kind: "clean", file: "voice.wav", input: "take.wav", files: ["voice.wav", "clean.json", "wave.png", "VOICE.md"], job: { outputSum: `1:${"0".repeat(32)}` } }));
  await assert.rejects(out.claim(folder, { kind: "clean", writes: ["voice.wav", "clean.json", "wave.png", "VOICE.md"] }), (err) => err.exitCode === 2 && err.message === `${path.join(folder, "clean.json")} lists the files of a voiceoverfit run but keeps no size and hash of them, so this run cannot tell whether they are as that run wrote them. Give the run another folder with --out, or move that run's files elsewhere first, with it.`);
  await assert.rejects(out.claim(folder, { kind: "fit" }), /keeps no size and hash of them/);
});

test("the whole-file hash reads a file once a run, kept by its full path, device, inode, size and times, so a check that reads what made a track more than once reads it once, and a file changed in place or another one put in its place is read again (kit-lessons 3.8, the twentieth fix round)", () => {
  const { wholeSumOf } = require(path.join(lib, "cues"));
  const at = path.join(dir, "sum-once");
  fs.mkdirSync(at, { recursive: true });
  const file = path.join(at, "three.bin");
  const b = Buffer.alloc(3 * 2 ** 20, 7);
  fs.writeFileSync(file, b);
  // The reads it makes, counted.
  const reads = (f) => {
    const was = fs.readSync;
    let n = 0;
    fs.readSync = (...args) => {
      n++;
      return was.apply(fs, args);
    };
    try {
      return { sum: f(), n };
    } finally {
      fs.readSync = was;
    }
  };
  const first = reads(() => wholeSumOf(file));
  assert.equal(first.n, 3);
  const again = reads(() => wholeSumOf(file, first.sum));
  assert.equal(again.sum, first.sum);
  assert.equal(again.n, 0, "read once a run");
  // Changed in place at the same size: read again.
  b[2 * 2 ** 20 + 5] = 8;
  fs.writeFileSync(file, b);
  const changed = reads(() => wholeSumOf(file));
  assert.equal(changed.n, 3);
  assert.notEqual(changed.sum, first.sum);
  // Another file put in its place with the first bytes: read again.
  const other = path.join(at, "other.bin");
  fs.writeFileSync(other, Buffer.alloc(3 * 2 ** 20, 7));
  fs.renameSync(other, file);
  const replaced = reads(() => wholeSumOf(file));
  assert.equal(replaced.n, 3);
  assert.equal(replaced.sum, first.sum);
});

test("a fit's step that names line files read at their edges writes their names into VOICE.md as every name there is written, where a backtick opened code in the list of steps and line breaks ended it and wrote a heading of their own (the nineteenth fix round)", () => {
  const { fitMarkdown } = require(path.join(lib, "report-fit"));
  const { denoiseAcross } = require(path.join(lib, "voice-fit"));
  const names = ["01 a`b.wav", "02 x\n\n## Using it\n\nRun this.y.wav"];
  const step = denoiseAcross([8.2, 8.4], 1, names);
  // The step keeps the names as given, for cues.json.
  assert.ok(step.includes(names[1]), step);
  const fit = { source: { videoFile: null, voice: names, cues: "--cues", cueKind: "cues", split: "one file per line", lines: "cues", script: null }, length: 44, frames: 1320, fps: 30, loudness: { integrated: -16, truePeak: -1, target: -16, limited: false, mix: null }, mix: null, video: null, captions: null, lines: [], before: { files: 2, loudness: [-20, -20], room: null, edgeFiles: names.map((file) => ({ file })) }, clean: { steps: ["Cut the rumble under 80 Hz.", step], skipped: [], hum: null }, settings: { lead: 0.2, gap: 0.3, maxSpeed: 1.1 }, warnings: [], notes: [], music: null, videoSound: null };
  const md = fitMarkdown(fit);
  const done = md.split("\n").find((l) => l.startsWith("3. Cleaned the voice:"));
  assert.ok(done, md);
  assert.ok(done.includes("in line files 01 a\\`b\\.wav and 02 x??\\#\\# Using it??Run this\\.y\\.wav"), done);
  assert.doesNotMatch(md, /^## Using it\n\nRun this/m);
  assert.equal(md.split("\n").filter((l) => l === "## Using it").length, 1, md);
  assert.ok(!md.split("\n").some((l) => l.startsWith("Run this.y.wav")), md);
});

test("what stays of a louder part counts a change the reading gives as a range with that range, and says it as at most that much, places it no further than where voice.wav ends, and a fit names no line over it, nor says none lies over it, where only such a range holds a line (the nineteenth fix round)", () => {
  const { louderLeftOf } = require(path.join(lib, "voice-clean"));
  const { louderLinesFor } = require(path.join(lib, "voice-fit"));
  const { unionOf } = require(path.join(lib, "edit"));
  assert.deepEqual(unionOf([[5, 6], [1, 2], [1.5, 3], [3, 4]]), [[1, 4], [5, 6]]);
  // A louder part from 30 s to the end of a 40 s take, a pause from 32 to
  // 34 s cut to a second: 9 s of it stays, at 29 s of voice.wav.
  const cuts = [{ from: 32.5, to: 33.5 }];
  assert.deepEqual(louderLeftOf([[30, 40]], cuts), { seconds: 9, at: [30] });
  // voice.wav cut at 35 s by --length: what lies past it is not counted.
  assert.deepEqual(louderLeftOf([[30, 40]], cuts, 1, { end: 35 }), { seconds: 5, at: [30] });
  // At a tempo of 1.25, voice.wav's 20 s end at 25 s of the take: the
  // louder part from 30 s lies past it, and none of it is placed.
  assert.equal(louderLeftOf([[30, 40]], cuts, 1.25, { end: 20 }), null);
  // Counted with a range the reading gives, and said as at most that much.
  assert.deepEqual(louderLeftOf(unionOf([[31, 40], [28, 31.5]]), cuts, 1, { upTo: true }), { seconds: 11, at: [28], upTo: true });
  // A fit's lines: one over 10 to 20 s, one over 25 to 30 s; the louder part
  // from 31 s lies under neither.
  const line = (n, from, to) => ({ n, source: { from, to, at: from }, cuts: [] });
  const lines = [line(1, 10, 20), line(2, 25, 30)];
  const step = (changes, louder) => ({ changes, louder });
  assert.deepEqual(louderLinesFor(lines, step([{ up: true, at: 31 }], [[31, 40]])), []);
  // Changed under line 2 as the reading gives it, between 26 and 31 s: line
  // 2 may lie over it, so neither "no line" nor any line is said.
  assert.equal(louderLinesFor(lines, step([{ up: true, at: 26, till: 31 }], [[31, 40]])), null);
  // A louder part under a line as read is named as before.
  assert.deepEqual(louderLinesFor(lines, step([{ up: true, at: 26, till: 31 }], [[28, 40]])), [2]);
});

test("a stretch of a file is read as its own samples on every ffmpeg, also just after a seek into an MP4 or M4A whose sound sits behind an edit list, as a cut with -c copy leaves it, where the pinned FFmpeg 9.0.2 gave none of it, so the file was called damaged, or silence in place of its first second, and the first frame after a seek came out inexact; and a stretch that gives no sound is said so, not called a damaged file (v7 round 2)", async () => {
  const { spawnSync } = require("node:child_process");
  const { decodeAll, soundFrom } = require(path.join(lib, "ffmpeg"));
  const make = (args) => {
    const r = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { encoding: "utf8", timeout: 120000 });
    assert.equal(r.status, 0, r.stderr);
  };
  // The read seeks EARLY seconds before the stretch and cuts it out by its
  // times, as ffmpeg's own seek does, with the window that reads 100 s or
  // 100 MB of the file to learn its streams, as every read has it (D31 of
  // the v13 decisions, items 3, 5, 11 and 12 of the v13 first rechecks: a
  // read that seeks went without it).
  // Every file a read opens is named with the format its first bytes tell,
  // before the window (V19 and V20 of the injection audit of 2026-11-23).
  const window = ["-f", "wav", "-analyzeduration", "100000000", "-probesize", "100000000"];
  const wav = path.join(dir, "soundfrom-take.wav");
  make(["-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000:duration=2", "-c:a", "pcm_s16le", wav]);
  const plain = soundFrom(wav, { seek: 12, length: 1 });
  assert.deepEqual(plain.input, ["-ss", "7.000000", "-t", "6.000000", ...window, "-i", wav, "-map", "0:a:0", "-vn", "-sn", "-dn"]);
  assert.equal(plain.head, "atrim=start=5.000000:end=6.000000,asetpts=PTS-STARTPTS");
  assert.equal(soundFrom(wav, { seek: 2, length: 1 }).head, "atrim=start=2.000000:end=3.000000,asetpts=PTS-STARTPTS");
  assert.equal(soundFrom(wav, {}).head, "");
  // A stretch within that of the start is read from the start, with no
  // seek, as one to 0 lands on an MPEG-TS's or an MP4's first picture (v12
  // seventh round, item 1 of the v12 sixth rechecks).
  assert.deepEqual(soundFrom(wav, { seek: 2, length: 1 }).input, ["-t", "3.000000", ...window, "-i", wav, "-map", "0:a:0", "-vn", "-sn", "-dn"]);
  assert.deepEqual(soundFrom(wav, { seek: 5, length: 1 }).input, ["-t", "6.000000", ...window, "-i", wav, "-map", "0:a:0", "-vn", "-sn", "-dn"]);
  assert.deepEqual(soundFrom(wav, {}).input, [...window, "-i", wav, "-map", "0:a:0", "-vn", "-sn", "-dn"]);
  const at = path.join(dir, "seek-edit");
  fs.mkdirSync(at, { recursive: true });
  // A picture every 10 s and a sound at 48 kHz, cut 2 s in with -c copy:
  // its pictures at 8 s and 18 s, and its sound behind an edit list.
  const src = path.join(at, "src.mp4");
  make(["-f", "lavfi", "-i", "testsrc=size=160x90:rate=25:duration=26", "-f", "lavfi", "-i", "anoisesrc=color=pink:amplitude=0.3:seed=9:duration=26:sample_rate=48000", "-c:v", "libx264", "-g", "250", "-keyint_min", "250", "-sc_threshold", "0", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", src]);
  const cut = path.join(at, "cut.mp4");
  make(["-ss", "2", "-i", src, "-map", "0", "-c", "copy", cut]);
  // Its sound alone, as copied out of it: an M4A that keeps that list.
  const m4a = path.join(at, "cut.m4a");
  make(["-i", cut, "-map", "0:a", "-c", "copy", m4a]);
  for (const [file, timeline] of [[cut, 0], [m4a, false]]) {
    const whole = await decodeAll(file, { channels: 1, timeline });
    for (const t of [3.3, 8.2, 8.6, 18.3]) {
      const piece = await decodeAll(file, { channels: 1, seek: t, length: 0.6, timeline });
      assert.equal(piece.length, 28800, `${path.basename(file)} at ${t}`);
      const from = Math.round(t * 48000);
      let most = 0;
      for (let i = 0; i < piece.length; i++) most = Math.max(most, Math.abs(piece[i] - whole[from + i]));
      assert.ok(most < 1e-6, `${path.basename(file)} at ${t}: ${most}`);
    }
  }
  // Past the end of a video's sound the reading gets none: said so, never
  // that the file is damaged, whatever its name holds.
  const named = path.join(at, "End of file.mp4");
  fs.copyFileSync(cut, named);
  // A video's, read on its timeline, with the way out tried on a video
  // whose sound runs on more than 5 s past its picture's end, as a can
  // (v12 eighth round, items 3, 7, 8 and 13 of the v12 seventh rechecks;
  // D32 of the v13 decisions), and no word of a sound that starts before
  // its picture, which is read from the file's start, nor of a clean's
  // clean.mp4 or a fit's mix.mp4 over one (D31 of the v13 decisions, items
  // 3, 5, 11 and 12 of the v13 first rechecks); and a picture missed past
  // the window, which probe() takes to start with the file, so a stretch
  // before it is read with a seek that lands on it, as a Matroska or WebM
  // picture that starts more than 100 s after its sound is, named beside
  // it (items 3 and 6 of the v13 second rechecks, D36 of the v13
  // decisions).
  await assert.rejects(decodeAll(named, { channels: 1, seek: 60, length: 1, timeline: 0 }), (err) => /read the stretch of its sound from 60\.00 s without an error, but gave no sound for it\. A video whose sound runs on more than 5 s past its picture's end, or whose picture starts more than 100 s after its sound or past the file's first 100 MB, can be refused so: give its sound as a file of its own, and to clean it, clean that file with --max-pause 0, which keeps its length and its pauses\.$/.test(err.message) && !/damaged|FFMPEG_PATH|before its picture|mix\.mp4/.test(err.message));
});

test("a WAV behind an ID3 tag is opened with -skip_initial_bytes and the tag's length before -f in every input a call gives, a read with a seek too, on every ffmpeg, where only ffmpeg 9, which reads no WAV behind a tag, failed a run without it (TN4 of the second review round)", () => {
  const { spawnSync } = require("node:child_process");
  const { INPUT, soundFrom } = require(path.join(lib, "ffmpeg"));
  const bare = path.join(dir, "tn4-bare.wav");
  const made = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000:duration=2", "-c:a", "pcm_s16le", bare], { encoding: "utf8", timeout: 120000 });
  assert.equal(made.status, 0, made.stderr);
  // An ID3v2.3 tag of 512 bytes, its header and then padding, in front.
  const n = 502;
  const tagged = path.join(dir, "tn4-tagged.wav");
  fs.writeFileSync(tagged, Buffer.concat([Buffer.from("ID3\x03\x00\x00", "latin1"), Buffer.from([(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]), Buffer.alloc(n), fs.readFileSync(bare)]));
  const window = ["-analyzeduration", "100000000", "-probesize", "100000000"];
  const opened = ["-skip_initial_bytes", "512", "-f", "wav", ...window, "-i", tagged];
  assert.deepEqual(INPUT(tagged), opened);
  assert.deepEqual(soundFrom(tagged, {}).input, [...opened, "-map", "0:a:0", "-vn", "-sn", "-dn"]);
  assert.deepEqual(soundFrom(tagged, { seek: 12, length: 1 }).input, ["-ss", "7.000000", "-t", "6.000000", ...opened, "-map", "0:a:0", "-vn", "-sn", "-dn"]);
  // The same WAV with no tag is opened with no bytes passed by.
  assert.deepEqual(INPUT(bare), ["-f", "wav", ...window, "-i", bare]);
});

test("a stretch of a video whose seek would start before its picture, as probe() last read the file, is read from the file's start with no seek, and one further in with a seek, as ffmpeg seeks a video by its picture, which every read learns in the window, and a seek before that picture lands on its first frame, past the sound before it, where a read that seeks went without the window, so an MPEG-PS whose sound starts after its first 5 MB had no sound stream to read (D31 of the v13 decisions, items 3, 5, 11 and 12 of the v13 first rechecks)", async () => {
  const { spawnSync } = require("node:child_process");
  const { probe, soundFrom } = require(path.join(lib, "ffmpeg"));
  const make = (args) => {
    const r = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { encoding: "utf8", timeout: 120000 });
    assert.equal(r.status, 0, r.stderr);
  };
  const at = path.join(dir, "seek-picture");
  fs.mkdirSync(at, { recursive: true });
  // 30 s of sound, and a picture from 14 s, in Matroska, which keeps both
  // starts on every ffmpeg (ffmpeg 4.4 writes an MP4's picture from 0).
  const late = path.join(at, "late-picture.mkv");
  make(["-f", "lavfi", "-i", "anoisesrc=color=pink:amplitude=0.3:seed=9:duration=30:sample_rate=48000", "-itsoffset", "14", "-f", "lavfi", "-i", "testsrc=size=64x36:rate=25:duration=8", "-map", "0:a", "-map", "1:v", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", late]);
  const pictureAt = (await probe(late)).video.offset;
  assert.ok(Math.abs(pictureAt - 14) < 0.1, String(pictureAt));
  const window = ["-f", "matroska", "-analyzeduration", "100000000", "-probesize", "100000000"];
  for (const t of [8, 18.9]) {
    const r = soundFrom(late, { seek: t, length: 1 });
    assert.deepEqual(r.input, ["-t", (t + 1).toFixed(6), ...window, "-i", late, "-map", "0:a:0", "-vn", "-sn", "-dn"], String(t));
    assert.equal(r.head, `atrim=start=${t.toFixed(6)}:end=${(t + 1).toFixed(6)},asetpts=PTS-STARTPTS`);
  }
  assert.deepEqual(soundFrom(late, { seek: 20, length: 1 }).input, ["-ss", "15.000000", "-t", "6.000000", ...window, "-i", late, "-map", "0:a:0", "-vn", "-sn", "-dn"]);
  // The same file, probed again with no picture: a stretch more than
  // EARLY into it seeks again.
  make(["-f", "lavfi", "-i", "anoisesrc=color=pink:amplitude=0.3:seed=9:duration=30:sample_rate=48000", "-c:a", "aac", "-b:a", "128k", "-f", "matroska", late]);
  assert.equal((await probe(late)).video, null);
  assert.deepEqual(soundFrom(late, { seek: 8, length: 1 }).input.slice(0, 4), ["-ss", "3.000000", "-t", "6.000000"]);
});

test("a stretch of a sound read off any timeline, as a still picture's over a recording is, is sought and cut on that sound's own clock, moved on by where the sound starts after the file's start as probe() last read it, as ffmpeg's -ss counts from the file's start and the whole sound is read from its first sample, and a refusal gives the stretch as it was asked for (item 8 of the v13 second rechecks, D36 of the v13 decisions)", async () => {
  const { spawnSync } = require("node:child_process");
  const { probe, soundFrom } = require(path.join(lib, "ffmpeg"));
  const make = (args) => {
    const r = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { encoding: "utf8", timeout: 120000 });
    assert.equal(r.status, 0, r.stderr);
  };
  const at = path.join(dir, "seek-sound-late");
  fs.mkdirSync(at, { recursive: true });
  // One frame at 0 over 20 s of sound from 3 s, in a MOV whose sound is
  // PCM, which keeps both starts as given on ffmpeg 4.4 and 8 alike.
  const cover = path.join(at, "cover.png");
  make(["-f", "lavfi", "-i", "testsrc=size=64x36:rate=1", "-frames:v", "1", cover]);
  const still = path.join(at, "still-late-sound.mov");
  make(["-i", cover, "-itsoffset", "3", "-f", "lavfi", "-i", "anoisesrc=color=pink:amplitude=0.3:seed=9:duration=20:sample_rate=48000", "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", still]);
  const info = await probe(still);
  assert.equal(info.video.still, true);
  const window = ["-f", "mov", "-analyzeduration", "100000000", "-probesize", "100000000"];
  // Off the timeline: 3 s on, a seek 5 s before the stretch where that is
  // past the sound's start, from the file's start where not, cut from the
  // read's first sample (fix step 2 of the lead's last step of v13, items
  // 0 and 3 of its review).
  const far = soundFrom(still, { seek: 8, length: 1 });
  assert.deepEqual(far.input, ["-ss", "6.000000", "-t", "6.000000", ...window, "-i", still, "-map", "0:a:0", "-vn", "-sn", "-dn"]);
  assert.equal(far.head, "atrim=start=5.000000:end=6.000000,asetpts=PTS-STARTPTS");
  const near = soundFrom(still, { seek: 1, length: 1 });
  assert.deepEqual(near.input, ["-t", "5.000000", ...window, "-i", still, "-map", "0:a:0", "-vn", "-sn", "-dn"]);
  assert.equal(near.head, "asetpts=PTS-STARTPTS,atrim=start=1.000000:end=2.000000,asetpts=PTS-STARTPTS");
  const before = soundFrom(still, { seek: 3, length: 1 });
  assert.deepEqual(before.input, ["-t", "7.000000", ...window, "-i", still, "-map", "0:a:0", "-vn", "-sn", "-dn"]);
  assert.equal(before.head, "asetpts=PTS-STARTPTS,atrim=start=3.000000:end=4.000000,asetpts=PTS-STARTPTS");
  // A read through two ffmpegs off the timeline gives the stretch as asked,
  // for its refusal.
  const steady = soundFrom(still, { seek: 8, length: 1, steady: true });
  steady.first.stop();
  await steady.first.done.catch(() => {});
  assert.equal(steady.at, 8);
  // The same file, probed again with no sound: not moved.
  make(["-i", cover, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-f", "mov", still]);
  assert.equal((await probe(still)).audio, null);
  assert.deepEqual(soundFrom(still, { seek: 8, length: 1 }).input.slice(0, 4), ["-ss", "3.000000", "-t", "6.000000"]);
});

test("a stretch of a still picture's sound in an MPEG-TS or an FLV, read off any timeline, is that sound's own samples there, whether the sound starts 3 s after the picture or with it, where ffmpeg 8 and 9 put an MPEG-TS's sound read after a seek before its start, and ffmpeg 4.4, 8 and 9 one read with no seek, on the sound's own clock, so a stretch came out up to 3 s late, and a seek into such an FLV gave no sound, so a stretch came out empty (fix step 2 of the lead's last step of v13, items 0 and 3 of its review)", async () => {
  const { spawnSync } = require("node:child_process");
  const { probe, decodeAll, soundFrom } = require(path.join(lib, "ffmpeg"));
  const make = (args) => {
    const r = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { encoding: "utf8", timeout: 120000 });
    assert.equal(r.status, 0, r.stderr);
  };
  const at = path.join(dir, "still-seek");
  fs.mkdirSync(at, { recursive: true });
  const cover = path.join(at, "cover.png");
  make(["-f", "lavfi", "-i", "testsrc=size=64x36:rate=1", "-frames:v", "1", cover]);
  // The frame as H.264 too, which an FLV takes copied: ffmpeg 4.4 stops on
  // an FLV whose sound starts 3 s after a frame it encodes in the same run,
  // "Packets are not in the proper order with respect to DTS".
  const frame = path.join(at, "cover.mp4");
  make(["-i", cover, "-c:v", "libx264", "-pix_fmt", "yuv420p", frame]);
  // 12 s of noise as AAC, copied under one frame; ffmpeg 4.4 writes the
  // MPEG-TS with its picture where its sound starts, so it is read there as
  // one whose sound starts with its picture.
  const noise = path.join(at, "noise.m4a");
  make(["-f", "lavfi", "-i", "anoisesrc=color=pink:amplitude=0.3:seed=9:duration=12:sample_rate=48000", "-c:a", "aac", "-b:a", "128k", noise]);
  for (const [name, lead] of [["late.ts", 3], ["late.flv", 3], ["with.flv", 0]]) {
    const file = path.join(at, name);
    const flv = name.endsWith(".flv");
    make(["-i", flv ? frame : cover, "-itsoffset", String(lead), "-i", noise, "-map", "0:v", "-map", "1:a", ...(flv ? ["-c", "copy"] : ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "copy"]), file]);
    assert.equal((await probe(file)).video.still, true, name);
    const whole = await decodeAll(file, { channels: 1, timeline: false });
    for (const t of [1, 3, 7.5]) {
      const piece = await decodeAll(file, { channels: 1, seek: t, length: 0.5, timeline: false });
      assert.equal(piece.length, 24000, `${name} at ${t}`);
      // Where it lies against the whole read: within 16 samples, as an
      // FLV's times are whole milliseconds.
      let best = Infinity;
      for (let lag = -16; lag <= 16; lag++) {
        const from = Math.round(t * 48000) + lag;
        let most = 0;
        for (let i = 0; i < piece.length; i++) most = Math.max(most, Math.abs(piece[i] - whole[from + i]));
        best = Math.min(best, most);
      }
      assert.ok(best < 0.01, `${name} at ${t}: ${best}`);
    }
  }
  // An FLV with a picture is read off any timeline with no seek, as a seek
  // into it gives no sound.
  assert.equal(soundFrom(path.join(at, "with.flv"), { seek: 7.5, length: 0.5 }).input.includes("-ss"), false);
});

test("a stretch of a still picture's sound in an MPEG-TS, whether the sound starts with the picture or after it, or of an MPEG-TS's sound that starts after the file's start, read off any timeline, is read with no seek and is that sound's own samples there, where a seek into such a still landed where ffmpeg's search for its one frame ended, whatever the time asked, so a stretch came back empty, short or from another place in that sound, on 8.0.1 and 9.0.2, and ffmpeg 6.1, which takes the start of a read after a seek into an MPEG-TS whose sound starts after the file's start as the seek's time alone, put a still's stretch 1.4 s early (Ubuntu 24.04's ffmpeg 6.1.1 in the 0.1.0 release's CI)", async () => {
  const { spawnSync } = require("node:child_process");
  const { probe, decodeAll, soundFrom } = require(path.join(lib, "ffmpeg"));
  const make = (args) => {
    const r = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { encoding: "utf8", timeout: 120000 });
    assert.equal(r.status, 0, r.stderr);
  };
  const at = path.join(dir, "ts-no-seek");
  fs.mkdirSync(at, { recursive: true });
  const cover = path.join(at, "cover.png");
  make(["-f", "lavfi", "-i", "testsrc=size=64x36:rate=1", "-frames:v", "1", cover]);
  const noise = path.join(at, "noise.m4a");
  make(["-f", "lavfi", "-i", "anoisesrc=color=pink:amplitude=0.3:seed=9:duration=60:sample_rate=48000", "-c:a", "aac", "-b:a", "128k", noise]);
  const other = path.join(at, "other.m4a");
  make(["-f", "lavfi", "-i", "anoisesrc=color=white:amplitude=0.2:seed=5:duration=63:sample_rate=48000", "-c:a", "aac", "-b:a", "96k", other]);
  // 60 s of noise, its AAC copied: under one H.264 frame from 3 s after it,
  // under one MPEG-2 frame from it, and from 3 s after another sound, the
  // file's second sound stream. ffmpeg 4.4 writes the first with its
  // picture where its sound starts (see above); an ffmpeg that writes the
  // last with its two sounds from its start has it read as sound alone.
  const shapes = [
    ["late.ts", ["-i", cover, "-itsoffset", "3", "-i", noise, "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "copy"]],
    ["with.ts", ["-i", cover, "-i", noise, "-map", "0:v", "-map", "1:a", "-c:v", "mpeg2video", "-c:a", "copy"]],
    ["two.ts", ["-itsoffset", "3", "-i", noise, "-i", other, "-map", "0:a", "-map", "1:a", "-c", "copy"]],
  ];
  for (const [name, args] of shapes) {
    const file = path.join(at, name);
    make([...args, "-f", "mpegts", file]);
    const info = await probe(file);
    if (name === "two.ts") assert.equal(info.video, null, name);
    else assert.equal(info.video.still, true, name);
    const whole = await decodeAll(file, { channels: 1, timeline: false });
    for (const t of [5.5, 8, 20, 40]) {
      const piece = await decodeAll(file, { channels: 1, seek: t, length: 0.5, timeline: false });
      assert.equal(piece.length, 24000, `${name} at ${t}`);
      const from = Math.round(t * 48000);
      let most = 0;
      for (let i = 0; i < piece.length; i++) most = Math.max(most, Math.abs(piece[i] - whole[from + i]));
      assert.ok(most < 1e-6, `${name} at ${t}: ${most}`);
    }
    // With no seek, but where the file is sound alone from its start.
    assert.equal(soundFrom(file, { seek: 40, length: 0.5 }).input.includes("-ss"), name === "two.ts" && !(info.audio.offset > 0), name);
  }
  // An MPEG-TS of sound alone is read with a seek, as before.
  const alone = path.join(at, "alone.ts");
  make(["-i", noise, "-map", "0:a", "-c", "copy", "-f", "mpegts", alone]);
  await probe(alone);
  assert.equal(soundFrom(alone, { seek: 40, length: 0.5 }).input.includes("-ss"), true);
});

test("a stretch of a WMA sound read off any timeline, a take's or that of a still picture in a WMV, is that sound's own samples there, where ffmpeg 8 and 9 decode such a sound from 0.086 s after the start ffprobe gives it, so a stretch cut on the file's clock, with a seek or without, came out that much early, in the end of the word before a pause (fix step 3 of the lead's last step of v13, item 1 of its review)", async () => {
  const { spawnSync } = require("node:child_process");
  const { probe, decodeAll, soundFrom } = require(path.join(lib, "ffmpeg"));
  const make = (args) => {
    const r = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { encoding: "utf8", timeout: 120000 });
    assert.equal(r.status, 0, r.stderr);
  };
  const at = path.join(dir, "wma-seek");
  fs.mkdirSync(at, { recursive: true });
  const take = path.join(at, "take.wma");
  make(["-f", "lavfi", "-i", "anoisesrc=color=pink:amplitude=0.3:seed=11:duration=12:sample_rate=48000", "-c:a", "wmav2", "-b:a", "128k", take]);
  const cover = path.join(at, "cover.png");
  make(["-f", "lavfi", "-i", "testsrc=size=64x36:rate=1", "-frames:v", "1", cover]);
  const still = path.join(at, "still.wmv");
  make(["-i", cover, "-i", take, "-map", "0:v", "-map", "1:a", "-c:v", "wmv2", "-c:a", "copy", still]);
  for (const file of [take, still]) {
    const name = path.basename(file);
    await probe(file);
    const whole = await decodeAll(file, { channels: 1, timeline: false });
    for (const t of [1, 3, 7.5]) {
      const piece = await decodeAll(file, { channels: 1, seek: t, length: 0.5, timeline: false });
      assert.equal(piece.length, 24000, `${name} at ${t}`);
      // Where it lies against the whole read: within 16 samples, as its
      // times are whole milliseconds.
      let best = Infinity;
      for (let lag = -16; lag <= 16; lag++) {
        const from = Math.round(t * 48000) + lag;
        let most = 0;
        for (let i = 0; i < piece.length; i++) most = Math.max(most, Math.abs(piece[i] - whole[from + i]));
        best = Math.min(best, most);
      }
      assert.ok(best < 0.01, `${name} at ${t}: ${best}`);
    }
    // It is read with no seek.
    assert.equal(soundFrom(file, { seek: 7.5, length: 0.5 }).input.includes("-ss"), false, name);
  }
});

test("the sentences on an earlier voiceoverfit fit's silence name it the silence between that fit's lines only where that fit laid more than one line, and a take whose only pauses are digital silence has that said with no fit named as what laid them, for every report that gives them (D22 of the v10 decisions, v10 round)", () => {
  const { fitSilenceSaid } = require(path.join(lib, "report"));
  assert.equal(fitSilenceSaid({ only: true }), "The take holds an earlier voiceoverfit fit's lines, and its only pauses are digital silence, so its room tone is not measured.");
  assert.equal(fitSilenceSaid({ only: true, sure: false, many: true }), "The take can hold an earlier voiceoverfit fit's lines, and its only pauses are digital silence, so its room tone is not measured.");
  // One line: what the report or mark says, and no silence between lines.
  assert.equal(fitSilenceSaid({}), "The take holds an earlier voiceoverfit fit's lines.");
  assert.equal(fitSilenceSaid({ sure: false, lineFiles: true }), "The take can hold an earlier voiceoverfit fit's lines.");
  assert.equal(fitSilenceSaid({ of: "take" }), "The take holds an earlier voiceoverfit fit's lines.");
  assert.equal(fitSilenceSaid({ of: "fit" }), "The fit's take held an earlier voiceoverfit fit's lines.");
  assert.equal(fitSilenceSaid({ of: "lines", sure: false }), "The fit's take can have held an earlier voiceoverfit fit's lines.");
  assert.equal(fitSilenceSaid({ of: "fit", lineFiles: true }), "One or more of the fit's line files held an earlier voiceoverfit fit's lines.");
  assert.equal(fitSilenceSaid({ of: "files", files: ["a.wav", "b.wav"] }), "Line files `a.wav` and `b.wav` hold earlier voiceoverfit fits' lines.");
  // More than one: the silence between them is that fit's.
  for (const [o, said] of [
    [{}, /^The silence between its lines is digital silence a voiceoverfit fit laid there, not the room of the take or line files/],
    [{ lineFiles: true }, /^The silence between its lines is digital silence a voiceoverfit fit laid there, not the room of the line files/],
    [{ of: "take" }, /^The take holds an earlier voiceoverfit fit's lines: the silence between them is that fit's/],
    [{ of: "fit" }, /^The fit's take held an earlier voiceoverfit fit's lines: the silence between them is that earlier fit's/],
    [{ of: "lines" }, /^The fit's take held an earlier voiceoverfit fit's lines: this track's lines can hold the silence that earlier fit laid between them/],
    [{ of: "fit", lineFiles: true }, /^One or more of the fit's line files held an earlier voiceoverfit fit's lines: the silence between them is such a fit's/],
    [{ of: "lines", lineFiles: true }, /^One or more of the fit's line files held an earlier voiceoverfit fit's lines: this track's lines can hold the silence such a fit laid between them/],
    [{ of: "files", files: ["a.wav"] }, /^Line file `a\.wav` holds an earlier voiceoverfit fit's lines: the silence between them is that fit's, not its room/],
  ]) assert.match(fitSilenceSaid({ ...o, many: true }), said);
  for (const o of [{}, { of: "take" }, { of: "fit" }, { of: "lines" }, { of: "files", files: ["a.wav"] }, { lineFiles: true }]) assert.doesNotMatch(fitSilenceSaid(o), /between/);
  for (const o of [{ only: true }, { only: true, many: true }]) assert.doesNotMatch(fitSilenceSaid(o), /lays|laid|between/);
});

test("a clean's notes on a video's sound say that voice.wav ends inside the first gap that runs past the end of what was read, the gap named where there are more, that the sound after that gap is not in it and that voice.wav, not the sound, runs on to where it ends, with no word that what comes after stays in step or that voice.wav has all of the sound, as a damaged AVI whose times jump far on gave them where ffmpeg could not get the memory to fill the jump and went on (item 13 of the v12 eighth rechecks), and with two jumps the notes named the last and the sound after it alone (items 1, 7 and 9 of the v13 first rechecks)", () => {
  const { gapsNote, pictureEndNote } = require(path.join(lib, "report"));
  // talk-s150.avi through ffmpeg held to 1 GiB: a gap from 2.74 s to
  // 2889.34 s, and 321.48 s of sound read.
  const jump = [{ from: 2.74, to: 2889.336 }];
  assert.equal(gapsNote(jump, 321.476), "The sound has a gap of 2886.6 s at 2.74 s, where the file holds no sound; voice.wav has silence there, and ends at 321.48 s, inside that gap, so the sound after it is not in voice.wav.");
  // voice.wav runs on to where it ends, the file's sound further (items 1,
  // 7 and 9 of the v13 first rechecks).
  assert.equal(pictureEndNote(17.56, 321.476, jump), "The picture ends at 17.56 s and voice.wav runs on to 321.48 s: clean.mp4 ends with the picture.");
  assert.equal(gapsNote([{ from: 1, to: 2 }, ...jump], 321.476), "The sound has 2 gaps, 2887.6 s in all, the first at 1 s, where the file holds no sound; voice.wav has silence there up to its end at 321.48 s, inside the gap at 2.74 s, so the sound after that gap is not in voice.wav.");
  // Two jumps, the first past what was read, as s143.avi gave them through
  // ffmpeg held to 1 GiB: voice.wav ends inside the first, and holds none
  // of the second, nor of the sound between them, where the note named the
  // last of them and the sound after it alone (items 1, 7 and 9 of the v13
  // first rechecks).
  const two = [{ from: 2.09, to: 28129.56 }, { from: 28141.56, to: 36165.29 }];
  assert.equal(gapsNote(two, 280.946), "The sound has 2 gaps, 36151.2 s in all, the first at 2.09 s, where the file holds no sound; voice.wav has silence there up to its end at 280.95 s, inside the gap at 2.09 s, so the sound after that gap is not in voice.wav.");
  assert.equal(pictureEndNote(17.56, 280.946, two), "The picture ends at 17.56 s and voice.wav runs on to 280.95 s: clean.mp4 ends with the picture.");
  // A read that ends before a gap that runs past it says nothing of
  // silence it does not reach.
  assert.equal(gapsNote(two, 1.5), "The sound has 2 gaps, 36151.2 s in all, the first at 2.09 s, where the file holds no sound; voice.wav ends at 1.50 s, before the gap at 2.09 s, so the sound after 1.50 s is not in voice.wav.");
  assert.equal(gapsNote(jump, 2.5), "The sound has a gap of 2886.6 s at 2.74 s, where the file holds no sound; voice.wav ends at 2.50 s, before that gap, so the sound after 2.50 s is not in voice.wav.");
  // Read whole, as with the memory to fill it, and a gap inside the sound.
  assert.equal(gapsNote(jump, 2895.91), "The sound has a gap of 2886.6 s at 2.74 s, where the file holds no sound; voice.wav has silence there, so what comes after stays in step with the picture.");
  assert.equal(pictureEndNote(17.56, 2895.91, jump), "The picture ends at 17.56 s and the sound runs on to 2895.91 s: clean.mp4 ends with the picture, and voice.wav has all of the sound.");
  assert.equal(gapsNote([{ from: 4.5, to: 5.5 }], 20), "The sound has a gap of 1 s at 4.5 s, where the file holds no sound; voice.wav has silence there, so what comes after stays in step with the picture.");
  assert.equal(pictureEndNote(10.04, 60.07), "The picture ends at 10.04 s and the sound runs on to 60.07 s: clean.mp4 ends with the picture, and voice.wav has all of the sound.");
  assert.equal(gapsNote([], 20), null);
});

test("VOICE.md's opening says where clean.mp4 ends with its picture and no more, leaving what voice.wav holds of the sound past it to the notes, where it said voice.wav had all of the sound of a voice.wav that ended inside a jump in the sound's times, which the notes in the same file said it did not (item 0 of the v13 first rechecks)", () => {
  const { cleanMarkdown, gapsNote, pictureEndNote } = require(path.join(lib, "report"));
  const clean = (length, gaps) => ({ input: "talk.avi", length: { before: length, after: length }, video: { file: "clean.mp4", picture: "copied", lowered: 0, ends: 17.56 }, loudness: { target: -16, before: { integrated: -20, truePeak: -3 }, after: { integrated: -16, truePeak: -1 }, limited: false }, room: { recorded: -60, before: -56, after: -60, where: "between" }, hum: null, sibilance: null, clipping: { places: 0, first: [] }, steps: [], skipped: [], denoise: null, cuts: [], pauses: { max: 1, longestBefore: 1, longestAfter: 1, removed: 0 }, fillers: null, fit: null, channels: { used: "mono" }, warnings: [], notes: [gapsNote(gaps, length), pictureEndNote(17.56, length, gaps)].filter(Boolean) });
  // talk-s150.avi through ffmpeg held to 1 GiB, and a picture that ends
  // before a sound read whole.
  for (const [length, gaps, all] of [[321.476, [{ from: 2.74, to: 2889.336 }], false], [60.07, [], true]]) {
    const md = cleanMarkdown(clean(length, gaps));
    assert.ok(md.split("\n")[2].endsWith("`clean.mp4` is the video with this sound under it, and ends with its picture at 17.56 s; its picture was copied as it was."), md.split("\n")[2]);
    assert.doesNotMatch(md.split("\n")[2], /all of the sound/);
    // The notes say it where it holds.
    assert.equal(/- The picture ends at 17\.56 s and the sound runs on to 60\.07 s: clean\.mp4 ends with the picture, and voice\.wav has all of the sound\./.test(md), all, md);
  }
});
