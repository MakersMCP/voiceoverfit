"use strict";

// clean --cut and --keep on whole takes: what comes out of a take, what of
// the kit's own cuts a kept stretch holds, and what is said of both.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const synth = require("./synth");
const { dir, run, take, decode, rms, read } = require("./helpers");
const { RATE, PLAIN, clean, refuses, at, kinds, about, find } = require("./cuts");

// Every stretch of `spans` that the cuts leave whole is in voice.wav, sample
// for sample, where the cuts put it, and voice.wav is as long as that.
function stays(file, r, spans, cuts = at(r.c.cuts), tempo = 1) {
  const x = decode(file);
  const gone = cuts.reduce((s, [from, to]) => s + to - from, 0);
  const wanted = (x.length / RATE - gone) / tempo;
  assert.ok(Math.abs(r.x.length / RATE - wanted) < 0.002, `${r.x.length / RATE} s, not ${wanted}`);
  let whole = 0;
  for (const [from, to] of spans) {
    if (cuts.some(([a, b]) => a < to && b > from)) continue;
    const moved = cuts.reduce((s, [a, b]) => s + (b <= from ? b - a : 0), 0);
    const f = find(x, r.x, from, Math.min(to, from + 1), from - moved);
    assert.ok(f.like > 0.999 && Math.abs(f.at - (from - moved)) < 0.0015, `${from} to ${to}: ${JSON.stringify(f)}, not at ${from - moved}`);
    whole++;
  }
  return whole;
}

const SPANS = [[0.5, 3], [3.6, 6], [8, 11], [11.5, 14], [16, 20], [20.5, 24], [25.2, 28.5]];
// The words end a little before their spans do, as they read: at 2.99, 5.92,
// 10.93, 13.86, 19.93, 23.96 and 28.44 s, their soft ends 0.01 to 0.03 s later.
const talk = take("talk.wav", { seconds: 30, spans: SPANS, noise: 0.0004, seed: 21 });

test("a stretch asked out of a take goes, its edges in the pauses beside it, and all else stays as it was", () => {
  // 0:03 lies at the end of a sentence, 0:08 at the start of one.
  const r = clean(talk, [...PLAIN, "--max-pause", "0", "--cut", "0:03-0:08"]);
  about(at(r.c.cuts), [[3.17, 7.85]]);
  assert.deepEqual(kinds(r.c), ["asked"]);
  assert.equal(r.c.asked.length, 1);
  assert.deepEqual(r.c.asked[0].asked, { from: 3, to: 8 });
  about([[r.c.asked[0].from, r.c.asked[0].to]], [[3.17, 7.85]]);
  assert.deepEqual(r.c.asked[0].edges, {});
  assert.equal(r.c.settings.cut, "3-8");
  assert.equal(r.c.settings.keep, null);
  assert.equal(stays(talk, r, SPANS), 6);
  assert.deepEqual(r.c.length, { before: 30, after: Math.round((30 - (r.c.cuts[0].to - r.c.cuts[0].from)) * 1000) / 1000 });
});

test("a stretch at the start and one at the end take the silence outside of them too, and what is left begins and ends without a click", () => {
  const r = clean(talk, [...PLAIN, "--max-pause", "0", "--cut", "-0:07,0:22.5-"]);
  about(at(r.c.cuts), [[0, 7], [22.5, 30]], 0.021);
  assert.equal(r.c.asked[0].from, 0);
  assert.equal(r.c.asked[1].to, 30);
  assert.deepEqual(r.c.asked[1].asked, { from: 22.5, to: null });
  // 22.5 s is in the middle of a sentence, named so.
  assert.deepEqual(r.c.asked[1].edges, { from: "no pause" });
  assert.equal(stays(talk, r, SPANS), 3);
  // The last sentence is cut open: its last 10 ms fade out.
  const n = r.x.length;
  assert.ok(Math.abs(r.x[n - 1]) < 0.02 && Math.abs(r.x[0]) < 0.02);
  const loud = rms(r.x, n / RATE - 0.05, n / RATE - 0.012);
  assert.ok(rms(r.x, n / RATE - 0.002, n / RATE) < loud - 6, `${rms(r.x, n / RATE - 0.002, n / RATE)} after ${loud}`);
});

test("with a stretch out, what is left of the pause around it is one pause held to the bound like any other", () => {
  // 0.7 s out of the pause from 5.92 to 8 s leaves 1.38 s of it, brought to
  // 1 s, and the pause from 13.86 to 16 s is cut as in any clean.
  const r = clean(talk, [...PLAIN, "--cut", "6.5-7.2"]);
  assert.deepEqual(kinds(r.c), ["head", "asked", "pause", "pause", "tail"]);
  about(at(r.c.cuts).slice(1, 3), [[6.42, 7.5], [14.36, 15.5]]);
  about([[r.c.asked[0].from, r.c.asked[0].to]], [[6.5, 7.2]]);
  assert.equal(r.c.pauses.longestAfter, 1);
  stays(talk, r, SPANS);
});

test("of a silent part of half a minute twenty seconds asked out leave ten, and the bound takes the rest", () => {
  const spans = [[0.5, 4], [34, 38]];
  const file = take("silent-part.wav", { seconds: 38.6, spans, noise: 0.0004, seed: 5 });
  const whole = clean(file, [...PLAIN, "--max-pause", "0", "--cut", "0:08-0:28"]);
  about(at(whole.c.cuts), [[8, 28]]);
  assert.deepEqual(whole.c.asked[0].edges, {});
  assert.ok(Math.abs(whole.c.pauses.longestAfter - 10.05) < 0.06, String(whole.c.pauses.longestAfter));
  stays(file, whole, spans);
  const r = clean(file, [...PLAIN, "--cut", "0:08-0:28"]);
  assert.deepEqual(kinds(r.c), ["head", "asked", "tail"]);
  about([at(r.c.cuts)[1]], [[4.45, 33.5]], 0.06);
  about([[r.c.asked[0].from, r.c.asked[0].to]], [[8, 28]]);
  assert.equal(r.c.pauses.longestAfter, 1);
  stays(file, r, spans);
});

test("two stretches with a word between them leave the word, and two that touch are one", () => {
  // Rough times on both sides of the sentence from 11.5 to 14 s.
  const r = clean(talk, [...PLAIN, "--max-pause", "0", "--cut", "0:08-0:11,0:14-0:20"]);
  assert.equal(r.c.cuts.length, 2);
  about(at(r.c.cuts), [[7.85, 11.11], [14.02, 20.1]]);
  assert.equal(stays(talk, r, SPANS), 5);
  const one = clean(talk, [...PLAIN, "--max-pause", "0", "--cut", "8.0-14.0", "--cut", "14.0-20.2"]);
  assert.equal(one.c.asked.length, 1);
  about(at(one.c.cuts), [[7.85, 20.2]]);
  // As --cut takes it, exact as it was asked.
  assert.equal(one.c.settings.cut, "8-20.2");
});

test("stretches named one after the other by a player's clock leave nothing of the sentences between them", () => {
  // 0:06 to 0:09, 0:10 to 0:16 and 0:17 to 0:20 on that clock.
  const spans = [[0.4, 5.82], [6.09, 9.79], [10.66, 16.74], [17.61, 20.1], [20.4, 23.3]];
  const file = take("in-a-row.wav", { seconds: 24, spans, noise: 0.0004, seed: 23 });
  const r = clean(file, [...PLAIN, "--max-pause", "0", "--cut", "0:06-0:09,0:10-0:16,0:17-0:20"]);
  about(at(r.c.cuts), [[5.96, 9.85], [10, 16.91], [17, 20.26]], 0.02);
  assert.ok(r.c.asked.every((s) => !Object.keys(s.edges).length), JSON.stringify(r.c.asked));
  assert.equal(stays(file, r, spans), 2);
});

test("a second named that begins at the end of a pause and ends in a sentence takes what is said in it, not the rest of the pause", () => {
  // The pause from 2.99 to 3.6 s is the only one in reach of 0:04.
  const r = clean(talk, [...PLAIN, "--max-pause", "0", "--cut", "0:03-0:04"]);
  about(at(r.c.cuts), [[3.17, 4]], 0.0205);
  assert.deepEqual(r.c.asked[0].edges, { to: "no pause" });
});

test("a fraction makes its own stretch exact, and the ones beside it stay as a clock shows them", () => {
  const r = clean(talk, [...PLAIN, "--max-pause", "0", "--cut", "0:08-0:13,22.0-23"]);
  about(at(r.c.cuts), [[7.85, 14.02], [22, 23]], 0.0205);
  assert.deepEqual(r.c.asked.map((s) => s.edges), [{}, { from: "no pause", to: "no pause" }]);
  // Its text gives the same again, each as exact as it was.
  assert.equal(r.c.settings.cut, "8-13,22.0-23");
  assert.deepEqual(at(clean(talk, [...PLAIN, "--max-pause", "0", "--cut", r.c.settings.cut]).c.cuts), at(r.c.cuts));
});

test("two stretches with only a short pause between them come to touch, are cut as one, and VOICE.md says so", () => {
  const spans = [[0.5, 4], [4.2, 8], [9, 12]];
  const file = take("short-pause.wav", { seconds: 12.6, spans, noise: 0.0004, seed: 6 });
  const r = clean(file, [...PLAIN, "--max-pause", "0", "--cut", "0-4.02,4.18-8.4"]);
  assert.equal(r.c.asked.length, 2);
  assert.equal(r.c.cuts.length, 1);
  about(at(r.c.cuts), [[0, 8.4]], 0.02);
  assert.match(r.md, /with only silence between them[^\n]*one cut/);
  assert.equal(stays(file, r, spans), 1);
});

test("a stretch with nothing left of it is not cut: the report says so with the time asked and the pauses near it, and the run goes on", () => {
  const spans = [[0.5, 4], [4.2, 8], [9, 12]];
  const file = path.join(dir, "short-pause.wav");
  const r = clean(file, [...PLAIN, "--max-pause", "0", "--cut", "4.05-4.15,9.5-11"]);
  assert.deepEqual([r.c.asked[0].from, r.c.asked[0].to], [null, null]);
  assert.deepEqual(r.c.asked[0].asked, { from: 4.05, to: 4.15 });
  assert.equal(r.c.cuts.length, 1);
  assert.match(r.md, /^- Of 0:04\.05-0:04\.15 nothing was cut[^\n]*nearest pauses are 3\.98 s to 4\.20 s and /m);
  assert.equal(stays(file, r, spans), 2);
});

test("a cut in speech goes where it was asked, and VOICE.md, clean.json and the summary name its edges", () => {
  const out = path.join(dir, "in-speech");
  const r = run(["clean", talk, "--out", out, ...PLAIN, "--max-pause", "0", "--cut", "17.2-18.9"]);
  assert.equal(r.status, 0, r.stderr);
  const c = read(path.join(out, "clean.json"));
  assert.deepEqual(c.asked[0].edges, { from: "no pause", to: "no pause" });
  about([[c.asked[0].from, c.asked[0].to]], [[17.2, 18.9]], 0.0205);
  const md = fs.readFileSync(path.join(out, "VOICE.md"), "utf8");
  assert.match(md, /no pause was found within reach of [^\n]*17\.\d\d s[^\n]*listen there/);
  assert.match(r.stdout, /2 edges found no pause/);
  stays(talk, { c, x: decode(path.join(out, "voice.wav")) }, SPANS);
});

test("an edge that went more than a tenth of a second is given with both times in VOICE.md and counted in the summary", () => {
  const out = path.join(dir, "moved");
  const r = run(["clean", talk, "--out", out, ...PLAIN, "--max-pause", "0", "--cut", "0:03-0:08"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /2 edges moved to a pause/);
  const md = fs.readFileSync(path.join(out, "VOICE.md"), "utf8");
  const row = md.split("\n").find((l) => l.includes("| asked"));
  assert.match(row, /asked as 0:03-0:08/);
  assert.match(row, /3\.00 s[^|]*3\.17 s/);
  assert.match(row, /8\.00 s[^|]*7\.85 s/);
});

test("--length counts from what stays: its pauses, its tempo and its minute of silence", () => {
  // 30 s less the 9 or so asked out and the pauses over a second: 18.4 s.
  const r = clean(talk, [...PLAIN, "--cut", "0:16-0:25", "--length", "15"]);
  assert.equal(r.c.length.after, 15);
  assert.equal(r.x.length, 15 * RATE);
  assert.ok(r.c.fit.pauses < 1 && r.c.fit.pauses >= 0.25, JSON.stringify(r.c.fit));
  assert.equal(r.c.warnings.length, 0, r.c.warnings.join(" "));
  // A length over what stays by more than a minute, though not over the take
  // by as much.
  const long = take("long-tail.wav", { seconds: 90, spans: [[0.5, 8], [80, 88]], noise: 0.0004, seed: 8 });
  refuses(long, ["--cut", "0:10-", "--length", "100"], /^voiceoverfit: --length 100\.00 s is more than a minute longer than what --cut leaves of long-tail\.wav \(10\.\d\d s\)/m);
  assert.equal(clean(long, [...PLAIN, "--cut", "0:10-", "--length", "60"]).c.length.after, 60);
});

test("a run whose --cut leaves too little is refused before the folder is touched, and so is one that begins past the end", () => {
  refuses(talk, ["--cut", "0:31-"], /^voiceoverfit: --cut 0:31- begins after the end of talk\.wav, which is 30 s long/m);
  refuses(talk, ["--cut", "1:00-1:05"], /^voiceoverfit: --cut 1:00-1:05 begins after the end of talk\.wav/m);
  refuses(talk, ["--keep", "1:00-1:05"], /^voiceoverfit: --keep 1:00-1:05 begins after the end of talk\.wav/m);
  refuses(talk, ["--cut", "0-"], /^voiceoverfit: --cut leaves nothing of talk\.wav/m);
  refuses(talk, ["--cut", "0.7-"], /^voiceoverfit: --cut leaves 0\.\d+ s of talk\.wav, and a clean needs a second of it/m);
  // Two seconds of the room between two sentences stay, and no word.
  refuses(talk, ["--cut", "0.0-6.1,7.9-"], /^voiceoverfit: --cut leaves no voice in talk\.wav/m);
  // An end past the take's end is its end.
  assert.equal(clean(talk, [...PLAIN, "--cut", "0:24-5:00"]).c.asked[0].to, 30);
});

test("a loud clipped part asked out leaves the numbers of a take that never had it", () => {
  const spans = [[0.5, 3], [3.8, 6.5], [8.5, 10.8], [13, 15.5], [16.2, 19], [20, 22]];
  const x = synth.addNoise(synth.voice(22.8, spans, { seed: 31, peak: 0.12 }), { level: 0.0012 });
  for (let i = 8 * RATE; i < 11.5 * RATE; i++) x[i] = Math.max(-1, Math.min(1, x[i] * 14));
  const file = path.join(dir, "loud-part.wav");
  synth.wav(file, [x]);
  const never = path.join(dir, "never.wav");
  const [a, b] = [Math.round(7.5 * RATE), 12 * RATE];
  const y = new Float32Array(x.length - (b - a));
  y.set(x.subarray(0, a));
  y.set(x.subarray(b), a);
  synth.wav(never, [y]);
  const all = clean(file);
  const r = clean(file, ["--cut", "7.5-12.0"]);
  const n = clean(never);
  assert.ok(all.c.clipping.places > 0, "the loud part is clipped");
  assert.equal(r.c.clipping.places, 0);
  for (const of of [(c) => c.loudness.before.integrated, (c) => c.loudness.before.truePeak, (c) => c.voiceLevel, (c) => c.room.recorded, (c) => c.denoise.nr, (c) => c.compress, (c) => c.loudness.after.truePeak]) {
    if (of(n.c) === undefined) continue;
    assert.ok(Math.abs(of(r.c) - of(n.c)) <= 0.11, `${of}: ${of(r.c)}, not ${of(n.c)}`);
  }
  assert.ok(Math.abs(all.c.voiceLevel - n.c.voiceLevel) > 3, `${all.c.voiceLevel} beside ${n.c.voiceLevel}`);
  assert.equal(r.x.length, n.x.length);
  // The cuts after it are given in the take's own time.
  about(at(r.c.cuts.filter((c) => c.kind === "tail")), at(n.c.cuts.filter((c) => c.kind === "tail")).map(([p, q]) => [p + 4.5, q + 4.5]));
  assert.match(r.md, /Before is what `--cut` left of the take/);
});

// A talk whose every word is known: [word, from, to]. Between two words of a
// sentence there are 0.09 s, between two sentences a pause.
const WORDS = [
  ["So", 0.6, 1], ["this", 1.09, 1.5], ["is", 1.59, 1.9], ["um", 2.7, 3.05], ["one", 3.8, 4.3], ["take", 4.39, 5],
  ["with", 6.8, 7.2], ["two", 7.29, 7.7], ["mistakes", 7.79, 8.6], ["Uh,", 9.4, 9.7], ["and", 10.5, 10.9], ["then", 10.99, 11.5], ["more", 11.59, 12.1],
  ["words", 14, 14.6], ["to", 14.69, 15], ["say", 15.09, 15.7],
];
const said = path.join(dir, "said.wav");
synth.wav(said, [synth.addNoise(synth.voice(17, WORDS.map(([, from, to]) => [from, to]), { seed: 9, esses: 0 }), { level: 0.0004 })]);
function wordsFile(name, words, extra = {}) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, JSON.stringify({ ...extra, words: words.map(([word, start, end]) => ({ word, start, end })) }));
  return file;
}
const saidWords = wordsFile("said.json", WORDS);

// Each word of a clean's clean-words.json lies where its sound does in voice.wav.
function heard(r, words = WORDS, from = said) {
  const x = decode(from);
  const left = read(path.join(r.out, "clean-words.json"));
  let last = 0;
  for (const w of left.words) {
    const was = words.find(([text, start], i) => text === w.word && i >= last && start >= w.start - 0.01);
    last = words.indexOf(was) + 1;
    const f = find(x, r.x, was[1], was[2], w.start);
    assert.ok(f.like > 0.99 && Math.abs(f.at - w.start) < 0.002, `${w.word} at ${w.start}: ${JSON.stringify(f)}`);
    assert.ok(Math.abs(w.end - w.start - (was[2] - was[1])) < 0.0015, JSON.stringify([w, was]));
  }
  return left;
}

test("with --words and --cut the ums and the stretches asked out go, and clean-words.json has every word that stays where it is said", () => {
  const r = clean(said, [...PLAIN, "--words", saidWords, "--cut", "6.0-9.2"]);
  assert.equal(r.c.words, "clean-words.json");
  assert.ok(r.c.files.includes("clean-words.json"));
  assert.deepEqual(r.c.fillers.cut.map((f) => f.text), ["um", "Uh,"]);
  // The um's own times are the take's, after a stretch that went too.
  about(r.c.fillers.cut.map((f) => [f.from, f.to]), [[2.7, 3.05], [9.4, 9.7]], 0.09);
  const left = heard(r);
  assert.equal(left.language, "en");
  assert.deepEqual(left.words.map((w) => w.word), ["So", "this", "is", "one", "take", "and", "then", "more", "words", "to", "say"]);
  assert.match(r.md, /`clean-words\.json` has the words that stay/);
  // What was left of the pauses on both sides of the cut, and of the um in
  // it, is one pause held to the bound.
  assert.ok(r.c.pauses.longestAfter <= 1.01, String(r.c.pauses.longestAfter));
});

test("a words file whose words run on to the next, or that lacks one, puts the edges in the pauses all the same, and takes the same words out", () => {
  // Each word ends where the next begins, as a speech-to-text model gives them.
  const runOn = wordsFile("run-on.json", WORDS.map(([w, from, to], i) => [w, from, i + 1 < WORDS.length ? WORDS[i + 1][1] : to]));
  const lacks = wordsFile("lacks.json", WORDS.filter(([w]) => w !== "two" && w !== "then"));
  for (const [file, words] of [[runOn, ["with", "two", "mistakes"]], [lacks, ["with", "mistakes"]]]) {
    const r = clean(said, [...PLAIN, "--max-pause", "0", "--words", file, "--cut", "6.9-8.7"]);
    about([[r.c.asked[0].from, r.c.asked[0].to]], [[6.65, 8.75]], 0.06, file);
    assert.deepEqual(r.c.asked[0].edges, {});
    const left = read(path.join(r.out, "clean-words.json")).words.map((w) => w.word);
    assert.ok(words.every((w) => !left.includes(w)) && left.includes("take") && left.includes("and"), left.join(" "));
  }
  // Deep in a pause longer than the word before it, which runs on over all of
  // it in the file: the edge stays where it was asked, and so does the word.
  const deep = clean(said, [...PLAIN, "--max-pause", "0", "--words", runOn, "--cut", "5.5-8.9"]);
  about([[deep.c.asked[0].from, deep.c.asked[0].to]], [[5.5, 8.9]]);
  assert.ok(read(path.join(deep.out, "clean-words.json")).words.some((w) => w.word === "take"));
  // The word the file lacks, by itself, in the middle of a sentence.
  const two = clean(said, [...PLAIN, "--max-pause", "0", "--words", lacks, "--cut", "7.25-7.75"]);
  about([[two.c.asked[0].from, two.c.asked[0].to]], [[7.25, 7.75]], 0.0205);
});

test("words asked out in the middle of a sentence go beside other stretches as they do by themselves, with a words file and without", () => {
  // Words of half a second, one after the other, in every sentence.
  const words = SPANS.flatMap(([from, to], k) => Array.from({ length: Math.floor((to - from) / 0.5) }, (_, i) => [`w${k}${i}`, from + i / 2, from + (i + 1) / 2]));
  const asked = [[8.5, 9.5], [18.5, 20.2], [22, 23]];
  const texts = asked.map(([from, to]) => `${from.toFixed(1)}-${to.toFixed(1)}`).join(",");
  for (const more of [[], ["--words", wordsFile("in-runs.json", words)]]) {
    const r = clean(talk, [...PLAIN, "--max-pause", "0", ...more, "--cut", texts]);
    about(r.c.asked.map((s) => [s.from, s.to]), asked, 0.0205, more.join(" "));
    assert.equal(stays(talk, r, SPANS), 4);
  }
});

test("a words file with a stray space before one word has its ums cut all the same, and one of a model's marks alone is refused by its name", () => {
  const stray = wordsFile("stray-space.json", WORDS.map(([w, ...times]) => [w === "take" ? " take" : w, ...times]));
  const r = clean(said, [...PLAIN, "--words", stray]);
  assert.deepEqual(r.c.fillers.cut.map((f) => f.text), ["um", "Uh,"]);
  assert.deepEqual(heard(r).words.map((w) => w.word), WORDS.map(([w]) => w).filter((w) => !/^u/i.test(w)));
  const marks = path.join(dir, "marks.json");
  const mark = (text, at) => ({ text, offsets: { from: at, to: at } });
  fs.writeFileSync(marks, JSON.stringify({ transcription: [{ offsets: { from: 0, to: 9000 }, text: "", tokens: [mark("[_BEG_]", 0), mark("[_TT_450]", 9000)] }] }));
  refuses(said, ["--words", marks], /^voiceoverfit: marks\.json holds no words with times: a speech-to-text JSON with a start and an end for each word/m);
});

test("clean-words.json is written only where a word went or moved, and only from words with a time each", () => {
  const plain = wordsFile("no-um.json", WORDS.filter(([w]) => !/^u/i.test(w)), { language: "de" });
  const still = clean(said, [...PLAIN, "--max-pause", "0", "--words", plain]);
  assert.ok(!fs.existsSync(path.join(still.out, "clean-words.json")) && !("words" in still.c), "nothing moved");
  // Of any language: its words move with the cuts, though no um is cut.
  const moved = clean(said, [...PLAIN, "--words", plain]);
  assert.equal(heard(moved).language, "de");
  assert.deepEqual(moved.c.fillers.cut, []);
  // A faster tempo moves words too.
  const fast = clean(said, [...PLAIN, "--max-pause", "0", "--words", plain, "--length", "9.5", "--max-speed", "1.2"]);
  assert.ok(fast.c.fit.tempo > 1);
  const last = read(path.join(fast.out, "clean-words.json")).words.pop();
  assert.ok(last.end <= 9.5 && last.end > 9, JSON.stringify(last));
  const srt = path.join(dir, "said.srt");
  fs.writeFileSync(srt, "1\n00:00:00,600 --> 00:00:05,000\nSo this is one take\n\n2\n00:00:06,800 --> 00:00:15,700\nwith two mistakes and then more words to say\n");
  const captions = clean(said, [...PLAIN, "--words", srt]);
  assert.ok(captions.c.cuts.length && !fs.existsSync(path.join(captions.out, "clean-words.json")));
});

test("what --keep holds is cut by nothing of clean's own: not a pause, nor an um that touches it, nor the ends", () => {
  const none = clean(said, [...PLAIN, "--max-pause", "0.4", "--words", saidWords]);
  const cuts = at(none.c.cuts);
  assert.deepEqual(kinds(none.c), ["head", "filler", "pause", "filler", "pause", "tail"]);
  // The start, the um, a part of the pause from 5 to 6.8 s, and the last second.
  const r = clean(said, [...PLAIN, "--max-pause", "0.4", "--words", saidWords, "--keep", "-0:00.1,2.9-2.95", "--keep", "5.8-6.1,16.6-"]);
  assert.equal(r.c.settings.keep, "0-0.1,2.9-2.95,5.8-6.1,16.6-");
  const kept = [[0, 0.1], [2.9, 2.95], [5.8, 6.1], [16.6, 17]];
  for (const [from, to] of at(r.c.cuts)) for (const [p, q] of kept) assert.ok(to <= p + 1e-6 || from >= q - 1e-6, `${from} to ${to} goes into ${p} to ${q}`);
  assert.deepEqual(r.c.fillers.cut.map((f) => f.text), ["Uh,"]);
  // Of the pause only what lies outside of the kept part goes, as far as it
  // would have gone.
  const pause = cuts.find(([from, to]) => from > 5 && to < 6.8);
  about(at(r.c.cuts).filter(([from]) => from > 5 && from < 6.8), [[pause[0], 5.8], [6.1, pause[1]]]);
  about([at(r.c.cuts)[0]], [[0.1, cuts[0][1]]]);
  about([at(r.c.cuts).pop()], [[cuts[cuts.length - 1][0], 16.6]]);
  assert.match(r.md, /Held 4 stretches from 0:00-0:00\.1 to 0:16\.6- whole, as `--keep` asked/);
  // The um stays where it was said, between its pauses.
  assert.ok(find(decode(said), r.x, 2.7, 3.05, 2.7 - at(r.c.cuts).reduce((s, [from, to]) => s + (to <= 2.7 ? to - from : 0), 0)).like > 0.999);
});

test("a stretch --keep names by a player's clock is held to the end of the second it ends in, and is named as it was given", () => {
  // In the pauses from 5.92 to 8 s and from 13.86 to 16 s, each cut from
  // 0.25 s after its start to 0.25 s before its end where nothing holds it.
  const inside = (r, from, to) => at(r.c.cuts).filter(([p, q]) => p > from && q < to);
  const bound = [...PLAIN, "--max-pause", "0.5"];
  const r = clean(talk, [...bound, "--keep", "0:06-0:07,14.0-15.0"]);
  assert.deepEqual(inside(r, 5.5, 8.5), []);
  // With a fraction it is held as it is written.
  about(inside(r, 13.5, 16.5), [[15, 15.75]]);
  assert.equal(r.c.settings.keep, "6-7,14.0-15");
  assert.match(r.md, /Held 0:06-0:07 and 0:14-0:15 whole, as `--keep` asked/);
  // No further than a stretch of --cut begins, be it at the very same time.
  const beside = clean(talk, [...bound, "--keep", "0:06-0:07,0:14-0:15", "--cut", "0:07-0:11,15.4-20.2"]);
  about(beside.c.asked.map((s) => [s.from, s.to]), [[7, 11.11], [15.4, 20.2]], 0.0205);
  assert.ok(!beside.c.cuts.some((c) => (c.from < 6.999 && c.to > 5.92) || (c.from < 15.399 && c.to > 14)), JSON.stringify(beside.c.cuts));
  // A warning that names it does so by the end that was given.
  const end = clean(said, [...PLAIN, "--length", "6", "--keep", "14-15"]);
  assert.ok(end.c.warnings.some((w) => / with what lies there of 0:14-0:15 that --keep names\.$/.test(w)), end.c.warnings.join("\n"));
});

test("--length takes nothing out of what --keep holds: the other pauses go further, and an end that has to go says what it held", () => {
  // The pauses are 1.7, 1.8, 2.3 and 1.9 s long, with the ums in them.
  const free = clean(said, [...PLAIN, "--max-pause", "0", "--length", "13"]);
  const r = clean(said, [...PLAIN, "--max-pause", "0", "--length", "13", "--keep", "5.0-6.8"]);
  assert.equal(r.c.length.after, 13);
  assert.equal(r.c.fit.tempo, 1);
  assert.ok(r.c.fit.pauses < free.c.fit.pauses - 0.05, `${r.c.fit.pauses} beside ${free.c.fit.pauses}`);
  assert.ok(!r.c.cuts.some((c) => c.from < 6.8 && c.to > 5.0), JSON.stringify(r.c.cuts));
  assert.deepEqual(r.c.warnings, []);
  assert.equal(r.c.fit.padded, 0);
  // Too short by far: the end goes, with the kept words in it.
  const out = clean(said, [...PLAIN, "--length", "6", "--keep", "14-15.8"]);
  assert.ok(out.c.warnings.some((w) => /^voice\.wav was cut at 6 s, so its last [\d.]+ s are missing, with what lies there of 0:14-0:15\.8 that --keep names\.$/.test(w)), out.c.warnings.join("\n"));
});

test("--keep in a run that cuts nothing by itself is a note, and --cut beside it cuts all the same", () => {
  const r = clean(said, [...PLAIN, "--max-pause", "0", "--cut", "6.0-9.2", "--keep", "9.2-10"]);
  assert.equal(r.c.cuts.length, 1);
  assert.ok(r.c.notes.some((n) => /^--keep holds stretches out of what clean cuts by itself, and this run cuts no pause and no filler, so it changed nothing\.$/.test(n)), r.c.notes.join("\n"));
  // An edge goes no further than the border of what is kept.
  assert.ok(r.c.asked[0].to <= 9.2 + 1e-6, JSON.stringify(r.c.asked));
  // Where it held the only um there was, it did what it was given for.
  const held = clean(said, [...PLAIN, "--max-pause", "0", "--words", saidWords, "--cut", "9.2-10", "--keep", "2.6-3.1"]);
  assert.deepEqual([held.c.fillers.found, held.c.fillers.cut], [2, []]);
  assert.ok(!held.c.notes.some((n) => /--keep/.test(n)), held.c.notes.join("\n"));
});

// A word that ends in an f and a t, 30 dB under the voice, which is over at
// 2.44 s.
const softly = path.join(dir, "softly.wav");
const SOFT = [2.46, 2.72];
{
  const x = synth.addNoise(synth.voice(9, [[0.4, 2.6], [4.2, 5.2], [7.3, 8.6]], { seed: 13, esses: 0 }), { level: 0.0002 });
  const hiss = synth.voice(9, [[0.4, 2.6]], { seed: 13, esses: 0 });
  const level = 10 ** (rms(hiss, 0.5, 2.5) / 20) * 10 ** (-30 / 20);
  let s = 77;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (const [from, to] of [[SOFT[0], 2.56], [2.68, SOFT[1]]]) for (let i = Math.round(from * RATE); i < to * RATE; i++) x[i] += rnd() * level * Math.sqrt(3);
  synth.wav(softly, [x]);
}
const { analyse } = require("../skills/voiceoverfit/scripts/lib/clean");
const { pauseCutsTo } = require("../skills/voiceoverfit/scripts/lib/voice-clean");

test("the soft end of a word stays where a cut that went by the pause's edge alone would take it, and at a second the cuts are the same", async () => {
  const a = await analyse(softly);
  const pause = a.spoken.pauses[0];
  // The reading ends the word before its f and t.
  assert.ok(pause.from < SOFT[0] + 0.03, JSON.stringify(a.spoken.pauses));
  const byEdge = (max) => at(pauseCutsTo(a.spoken, a.duration, { max }));
  const [first] = byEdge(0.3).filter(([from]) => from > 1);
  assert.ok(first[0] < SOFT[1] - 0.03, `${first[0]} cuts into the t`);
  const r = clean(softly, [...PLAIN, "--max-pause", "0.3"]);
  const [cut] = at(r.c.cuts).filter(([from]) => from > 1);
  assert.ok(cut[0] >= SOFT[1] + 0.04 && cut[0] <= SOFT[1] + 0.08, JSON.stringify(cut));
  assert.ok(Math.abs(cut[1] - first[1]) < 0.011, JSON.stringify([cut, first]));
  const head = at(r.c.cuts)[0];
  assert.ok(find(decode(softly), r.x, 2.2, SOFT[1] + 0.03, 2.2 - (head[1] - head[0])).like > 0.999);
  assert.ok(r.c.pauses.longestAfter > 0.35 && r.c.pauses.longestAfter < 0.5, String(r.c.pauses.longestAfter));
  assert.match(r.md, /Shortened 2 pauses to 0\.3 s, or as near to it as the soft end of a word beside one lets it come, keeping half/);
  // At the default a cut keeps half a second at either side already.
  about(at(clean(softly, PLAIN).c.cuts), byEdge(1), 0.0006);
});
