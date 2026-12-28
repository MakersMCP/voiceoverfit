"use strict";

// check of what a clean with --cut, --keep, --words or --max-pause made, of a
// take and of a video: what it says of its timeline, and the clean it gives,
// run as it is written.

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const synth = require("./synth");
const { dir, CLI, run, take, read, rms, vouched, ffmpeg } = require("./helpers");
const { RATE, PLAIN, clean, at, kinds, about, numbered } = require("./cuts");

const SPANS = [[0.5, 3], [3.6, 6], [8, 11], [11.5, 14], [16, 20]];
const noisy = take("noisy.wav", { seconds: 21.5, spans: SPANS, noise: 0.012, seed: 21 });
const film = numbered("screen.mov", { sound: noisy, seconds: 21.5 });
// Words of that talk, an um among them.
const words = path.join(dir, "words.json");
fs.writeFileSync(words, JSON.stringify({ language: "en", words: [["So", 0.5, 1.6], ["now", 1.7, 3], ["um", 3.6, 5.92], ["look", 8, 9.4], ["here", 9.5, 11], ["at", 11.5, 12], ["this", 12.1, 14], ["part", 16, 20]].map(([word, start, end]) => ({ word, start, end })) }));

let checks = 0;
function check(file, more = []) {
  const out = path.join(dir, `check-${++checks}`);
  const r = run(["check", file, "--out", out, ...more]);
  assert.ok([0, 1].includes(r.status), r.stderr);
  return { c: read(path.join(out, "check.json")), md: fs.readFileSync(path.join(out, "CHECK.md"), "utf8"), row: (key) => read(path.join(out, "check.json")).checks.find((x) => x.key === key) };
}
const runsOf = (md) => [...md.matchAll(/`(\{"command":[^`\n]*\})`/g)].map((m) => JSON.parse(m[1])).filter((x) => x.film === undefined);
// A run as a report gives it, made from the folder the check was started in.
let given = 0;
function runGiven(p) {
  const file = path.join(dir, `given-run-${++given}.json`);
  fs.writeFileSync(file, JSON.stringify(p));
  const r = spawnSync(process.execPath, [CLI, "--params-once", file], { encoding: "utf8", cwd: dir, timeout: 300000 });
  assert.equal(r.status, 0, r.stderr);
}

test("the clean check gives for a take that --cut, --keep and --words shaped has all three, run as it is written", () => {
  const r = clean(noisy, ["--max-pause", "0.6", "--skip", "denoise", "--words", words, "--cut", "0:11.2-0:14.5", "--keep", "14.5-16"]);
  assert.deepEqual(kinds(r.c).sort(), ["asked", "filler", "head", "tail"]);
  const k = check(path.join(r.out, "voice.wav"), ["--lufs", "-14"]);
  const redo = runsOf(k.md).find((x) => path.basename(x.voice) === "noisy.wav");
  assert.ok(redo, k.md);
  assert.deepEqual([redo["max-pause"], redo.cut, redo.keep, path.basename(redo.words), redo.lufs, redo.skip], [0.6, "11.2-14.5", "14.5-16", "words.json", -14, undefined]);
  // The cuts of the same clean with the noise reduction put back, which
  // reads the pauses anew.
  runGiven(redo);
  const again = read(path.join(r.out, "clean.json"));
  assert.deepEqual(at(again.cuts), at(clean(noisy, ["--max-pause", "0.6", "--words", words, "--cut", "0:11.2-0:14.5", "--keep", "14.5-16"]).c.cuts));
  about(at(again.cuts).filter(([from]) => from > 11 && from < 14), [[11.2, 14.5]], 0.001);
  assert.equal(again.loudness.target, -14);
  // The pause that --keep holds is the longest left: said so beside the
  // clean that shortens the others.
  const long = check(path.join(r.out, "voice.wav"), ["--max-pause", "0.4"]);
  assert.equal(long.row("pause").status, "warn");
  assert.match(long.md, /A pause is longer than 0\.40 s; the clean `\{[^`]*"keep":"14\.5-16"[^`]*\}` shortens the pauses to that, but for the soft end of a word and what its `--keep` holds\./);
});

test("a video cut in time is checked as the sound of clean.mp4, not as in step with the video given, and the clean check gives makes the same cuts in both", () => {
  const r = clean(film, ["--max-pause", "0.6", "--skip", "denoise", "--words", words, "--cut", "0:11.2-0:14.5", "--keep", "0:14.5-0:15"]);
  assert.equal(r.c.video.cut, true);
  for (const name of ["voice.wav", "clean.mp4"]) {
    const k = check(path.join(r.out, name), ["--lufs", "-14"]);
    assert.match(k.md, /^It is the cleaned sound of a video, cut in time with its picture \(the clean\.json is next to it\), so its pauses are the cut video's and are not held against it\.$/m);
    assert.doesNotMatch(k.md, /keeps the video's tim/);
    assert.doesNotMatch(k.row("pause").found, /keeps the video's tim/);
    assert.equal(k.row("pause").status, "info");
    const redo = runsOf(k.md).find((x) => path.basename(x.voice) === "screen.mov");
    assert.ok(redo, k.md);
    assert.deepEqual([redo["max-pause"], redo.cut, redo.keep, path.basename(redo.words), redo.length], [0.6, "11.2-14.5", "14.5-15", "words.json", undefined]);
  }
  const k = check(path.join(r.out, "clean.mp4"), ["--lufs", "-14"]);
  runGiven(runsOf(k.md).find((x) => path.basename(x.voice) === "screen.mov"));
  const again = read(path.join(r.out, "clean.json"));
  assert.deepEqual(at(again.cuts), at(r.c.cuts));
  assert.equal(again.video.cut, true);
  // A copy known by its mark alone.
  const copy = path.join(dir, "copy.wav");
  fs.copyFileSync(path.join(r.out, "voice.wav"), copy);
  const c = check(copy);
  assert.match(c.md, /^It is the cleaned sound of a video, cut in time with its picture \(the mark voiceoverfit wrote on the file says so\)/m);
  assert.equal(c.row("pause").status, "info");
});

test("the clean of a video given none of the options is given back with none, and so is one whose clean.json is of a version that cut no video, while a bound given for its pauses comes back", () => {
  const r = clean(film, ["--skip", "denoise"]);
  assert.equal(r.c.settings.maxPause, null);
  const redoOf = (md) => runsOf(md).find((x) => path.basename(x.voice) === "screen.mov");
  const k = check(path.join(r.out, "clean.mp4"), ["--lufs", "-14"]);
  assert.match(k.md, /^It is the cleaned sound of a video \(the clean\.json is next to it\), so its pauses are the video's and are not held against it\.$/m);
  assert.match(k.row("pause").found, /, a pause in the video's own sound, which keeps the video's timing$/);
  const redo = redoOf(k.md);
  assert.ok(redo, k.md);
  assert.deepEqual(Object.keys(redo).sort(), ["command", "lufs", "out", "skip", "voice"]);
  const { cut, keep, ...settings } = r.c.settings;
  const { cut: _cut, rate, encoder, hdr, ...video } = r.c.video;
  const { asked, ...rest } = r.c;
  assert.equal(rest.pauses.max, null);
  fs.writeFileSync(path.join(r.out, "clean.json"), vouched(r.out, "clean.json", { ...rest, voiceoverfit: "0.2.10", video, settings: { ...settings, maxPause: 1 } }));
  const old = redoOf(check(path.join(r.out, "clean.mp4"), ["--lufs", "-14"]).md);
  assert.deepEqual(old, redo);
  // A bound that cut nothing, as pauses were left out or could not be told, is
  // given back all the same.
  const held = clean(film, ["--max-pause", "0.6", "--skip", "denoise,pauses"]);
  assert.deepEqual([held.c.pauses.max, held.c.video.cut], [null, false]);
  const again = redoOf(check(path.join(held.out, "clean.mp4"), ["--lufs", "-14"]).md);
  assert.deepEqual([again["max-pause"], again.skip], [0.6, "denoise,pauses"]);
});

test("check takes from a clean.json only stretches that the reader of --cut takes, and no pause bound of null but for a video", () => {
  const r = clean(noisy, ["--max-pause", "0.6", "--skip", "denoise", "--cut", "11.2-14.5"]);
  const given = (settings, more = {}) => {
    fs.writeFileSync(path.join(r.out, "clean.json"), vouched(r.out, "clean.json", { ...r.c, ...more, settings: { ...r.c.settings, ...settings } }));
    const k = check(path.join(r.out, "voice.wav"), ["--lufs", "-14"]);
    return { settings: k.c.madeBy.settings, redo: runsOf(k.md).find((x) => path.basename(x.voice) === "noisy.wav") };
  };
  // As the reader gives it back, whatever way it was written.
  assert.equal(given({ cut: "0:11.2 - 0:14.5,1:05\u20131:12" }).redo.cut, "11.2-14.5,65-72");
  for (const bad of [{ cut: "11.2-14.5\n`rm`" }, { cut: "9-3" }, { cut: "0:65-72" }, { cut: 5 }, { cut: ["11.2-14.5"] }, { cut: { from: 1, to: 2 } }, { cut: "" }, { keep: "--out /etc" }, { cut: "1-5", keep: "4-6" }, { cut: true }, { maxPause: null }, { cut: Array.from({ length: 1001 }, (_, i) => `${i}.1-${i}.2`).join(",") }]) {
    const k = given(bad);
    assert.equal(k.settings, null, JSON.stringify(bad).slice(0, 80));
    assert.equal(k.redo, undefined);
  }
});

test("a pause that a clean with that --max-pause or a smaller one left longer is no warning, and no clean is given for it, which would leave it again: the row says what kept it", () => {
  // Phrases that end in an f and a t, 30 dB under the voice.
  const phrases = [[0.4, 2.2], [3.4, 5.2], [6.4, 8.2], [9.4, 11.2]];
  const softly = path.join(dir, "softly.wav");
  const x = synth.addNoise(synth.voice(12, phrases, { seed: 13, esses: 0 }), { level: 0.0002 });
  const level = 10 ** ((rms(x, 0.5, 2.1) - 30) / 20) * Math.sqrt(3);
  let seed = 77;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (const [, end] of phrases) for (const [from, to] of [[end, end + 0.1], [end + 0.2, end + 0.24]]) for (let i = Math.round(from * RATE); i < to * RATE; i++) x[i] += rnd() * level;
  synth.wav(softly, [x]);
  const pauseOf = (more, most, file = softly) => {
    const k = check(path.join(clean(file, [...PLAIN, ...more]).out, "voice.wav"), ["--max-pause", most]);
    return { ...k.row("pause"), gave: runsOf(k.md).filter((r) => r["max-pause"]).length, warned: k.c.warnings.includes("longest pause"), md: k.md };
  };
  const HELD = "but for the soft end of a word beside one";
  // The end of a word, with that very bound and with a smaller one.
  for (const [more, most, to] of [[["--max-pause", "0.2"], "0.2", "0.20"], [["--max-pause", "0.15"], "0.2", "0.15"]]) {
    const p = pauseOf(more, most);
    assert.deepEqual([p.status, p.expected, p.gave, p.warned], ["info", "0.20 s or less", 0, false], p.md);
    assert.match(p.found, new RegExp(`^0\\.[234]\\d s at [\\d.]+ s; the clean that made it cut its pauses to ${to.replace(".", "\\.")} s, ${HELD}$`));
    assert.doesNotMatch(p.md, /A pause is longer/);
  }
  // What --keep holds, and pauses cut to fit --length, past the bound given.
  const kept = pauseOf(["--max-pause", "0.5", "--keep", "2.5-3.2"], "0.5");
  assert.equal(kept.status, "info");
  assert.match(kept.found, new RegExp(`^(0\\.[789]|1\\.[012])\\d s at [\\d.]+ s; the clean that made it cut its pauses to 0\\.50 s, ${HELD} and what its --keep holds$`));
  const fitted = pauseOf(["--length", "9.4", "--keep", "2.5-3.2"], "0.5");
  assert.equal(fitted.status, "info", fitted.found);
  assert.match(fitted.found, /; the clean that made it cut its pauses to 0\.\d\d s, but /);
  // A clean that left its pauses longer than asked for is given with that bound.
  const longer = pauseOf(["--max-pause", "0.6"], "0.2");
  assert.deepEqual([longer.status, longer.gave, longer.warned], ["warn", 1, true]);
  assert.match(longer.md, /A pause is longer than 0\.20 s; the clean `\{[^`]*"max-pause":0\.2[^`]*\}` shortens the pauses to that, but for the soft end of a word\. Leave a track /);
  // So is one that cut no pause, and one of a version that kept no soft end.
  const none = pauseOf(["--max-pause", "0"], "0.6");
  assert.deepEqual([none.status, none.gave], ["warn", 1]);
  const r = clean(softly, [...PLAIN, "--max-pause", "0.2"]);
  const { cut, keep, ...settings } = r.c.settings;
  fs.writeFileSync(path.join(r.out, "clean.json"), vouched(r.out, "clean.json", { ...r.c, voiceoverfit: "0.2.10", settings }));
  assert.equal(check(path.join(r.out, "voice.wav"), ["--max-pause", "0.2"]).row("pause").status, "warn");
});

test("where the clean of a cut video cannot be given whole, its loudness fix names what cut it, and a video that was not cut is cleaned again as it was", () => {
  // Into a folder that is not beside the video, so the check does not find it.
  const far = path.join(dir, "far");
  fs.mkdirSync(far);
  const made = (name, more) => {
    const out = path.join(far, name);
    const r = run(["clean", film, "--out", out, ...PLAIN, ...more]);
    assert.equal(r.status, 0, r.stderr);
    return out;
  };
  const said = (file) => {
    const k = check(file, ["--lufs", "-14"]);
    const [line] = k.md.split("\n").filter((l) => /, which changes only its level and keeps its timing\.$/.test(l));
    assert.ok(line, k.md);
    return line.replace(/`\{[^`]*\}`/, "{}");
  };
  const cut = made("cut", ["--max-pause", "0.6", "--words", words, "--cut", "0:11.2-0:14.5", "--keep", "0:14.5-0:15"]);
  for (const [name, is] of [["clean.mp4", "`clean.mp4` is a video, so the pauses and the length of its sound"], ["voice.wav", "`voice.wav` is a video's sound, so its pauses and its length"]]) {
    assert.equal(said(path.join(cut, name)), `- ${is} have to stay. Clean \`screen.mov\` again at -14 LUFS with \`--max-pause 0.6\`, the same \`--words\`, \`--cut 11.2-14.5\` and \`--keep 14.5-15\`, or the clean {}, which changes only its level and keeps its timing.`);
  }
  // So does the way out of a step it left out.
  assert.ok(check(path.join(cut, "voice.wav")).md.includes("(`--skip denoise`): clean what it was made from again without it, and with `--max-pause 0.6`, the same `--words`, `--cut 11.2-14.5` and `--keep 14.5-15`, unless that sound is music"));
  // Pauses that --skip left out cut nothing.
  assert.match(said(path.join(made("one", ["--cut", "0:11-0:14"]), "clean.mp4")), /again at -14 LUFS with `--cut 11-14`, or the clean/);
  const other = path.join(far, "skipped");
  assert.equal(run(["clean", film, "--out", other, "--skip", "highpass,hum,denoise,deess,compress,pauses", "--max-pause", "0.6", "--cut", "0:11-0:14"]).status, 0);
  assert.match(said(path.join(other, "clean.mp4")), /again at -14 LUFS with `--cut 11-14`, or the clean/);
  // A copy known by its mark alone, and one whose clean.json was changed.
  const copy = path.join(dir, "far-copy.wav");
  fs.copyFileSync(path.join(cut, "voice.wav"), copy);
  const SAME = "with the `--max-pause`, `--words`, `--cut` and `--keep` it was made with, or the clean {}";
  assert.ok(said(copy).includes(`Clean the video it was made from again at -14 LUFS ${SAME}`), said(copy));
  fs.writeFileSync(path.join(cut, "clean.json"), JSON.stringify({ ...read(path.join(cut, "clean.json")), settings: { ...read(path.join(cut, "clean.json")).settings, cut: "1-2" } }));
  assert.ok(said(path.join(cut, "voice.wav")).includes(`again at -14 LUFS ${SAME}`));
  // One left whole.
  assert.match(said(path.join(made("whole", []), "clean.mp4")), /Clean `screen\.mov` again at -14 LUFS, or the clean /);
});

test("CHECK.md says that a clean cut in time carries no mark of a recording's alone, as a cut video's sound carries one", () => {
  const r = clean(film, [...PLAIN, "--max-pause", "0.6"]);
  const copy = path.join(dir, "marked-copy.wav");
  fs.copyFileSync(path.join(r.out, "voice.wav"), copy);
  const { md } = check(copy);
  assert.match(md, /^It is the cleaned sound of a video, cut in time with its picture \(the mark/m);
  assert.ok(md.includes("or where it carries no mark, as what a clean cut in time made of a recording carries none, is read as a take."), md);
});
