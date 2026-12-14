"use strict";

// Mains hum and music under the voice: where a hum is looked for and found,
// what clean and a fit do with it, what check says of a fit's voice.wav and
// of a copy of it, and what a fit says of a take with music under it, one
// test for each shape, the row of voiceoverfit's case table it stands for
// in brackets.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { dir, run, read, decode, ffmpeg, vouched, asGiven } = require("./helpers");
// A run CHECK.md gives, as its parameters (see report's params), with the
// test's whole paths in it given from the folder the run was started in,
// the tests' own (see helpers' asGiven).
const { params: reportParams } = require("../skills/voiceoverfit/scripts/lib/report");
const params = (object) => reportParams(asGiven(object));
const synth = require("./synth");

function check(file, name) {
  const r = run(["check", file, "--out", path.join(dir, name)]);
  assert.ok(r.status === 0 || r.status === 1, r.stderr);
  const k = read(path.join(dir, name, "check.json"));
  return { ...k, row: (key) => k.checks.find((c) => c.key === key), md: fs.readFileSync(path.join(dir, name, "CHECK.md"), "utf8") };
}

function clean(file, name, ...flags) {
  const r = run(["clean", file, "--out", path.join(dir, name), ...flags]);
  assert.equal(r.status, 0, r.stderr);
  return { ...read(path.join(dir, name, "clean.json")), stdout: r.stdout, voice: path.join(dir, name, "voice.wav") };
}

function fit(file, name, ...flags) {
  const out = path.join(dir, name);
  const r = run([file, ...flags, "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  return { ...read(path.join(out, "cues.json")), stdout: r.stdout, md: fs.readFileSync(path.join(out, "VOICE.md"), "utf8"), voice: path.join(out, "voice.wav") };
}

// The figure check of a voice.wav shows of the hum it hears, its reading
// rounded once, as its row gives it ("at -62 dBFS"), which a run's summary
// and VOICE.md show of that voice.wav: compared with it, not with the tenth
// the run's report keeps rounded again, which reads a dB apart where the
// reading lands near a half (v12 round, item 6 of the v11 second rechecks).
const shownOf = (found) => {
  const m = / at (-?\d+) dBFS/.exec(found);
  return m ? Number(m[1]) : null;
};
const shownHum = (voice) => shownOf(check(voice, `check-shown-${path.basename(path.dirname(voice))}`).row("hum").found);
// The Hum line of a clean's summary of a hum it notched, as check of the
// voice.wav it wrote reads it after (D27 of the v11 decisions): "notched
// out" only where check finds none there.
const humLine = (c) => `Hum     50 Hz, ${Number.isFinite(c.hum.after) ? `notched, ${shownHum(c.voice)} dBFS after` : c.hum.afterNotMeasured ? "notched, not measured after" : "notched out"}\n`;
// The same of a fit's summary, from its cues.json's `hum`, the hum found
// over line files together said so (`together`).
const fitHumLine = (f, together = false) => `Hum      50 Hz, ${together ? "found over the line files together, " : ""}${Number.isFinite(f.hum.after) ? `notched, ${shownHum(f.voice)} dBFS after` : f.hum.afterNotMeasured ? "notched, not measured after" : "notched out"}\n`;

// A copy of a fit's voice.wav in a folder of its own, known by its mark.
function copyOf(voice, name) {
  const to = path.join(dir, name);
  fs.mkdirSync(to, { recursive: true });
  fs.copyFileSync(voice, path.join(to, "voice.wav"));
  return path.join(to, "voice.wav");
}

const markOf = (file) => spawnSync("ffprobe", ["-v", "error", "-show_entries", "format_tags=comment", "-of", "default=noprint_wrappers=1:nokey=1", file], { encoding: "utf8" }).stdout.trim();

const write = (name, x) => {
  const file = path.join(dir, name);
  synth.wav(file, [x]);
  return file;
};

// Notes of a quarter second under a narration, soft for two seconds and
// twice as loud for two, with rests, as clean's own tests have them.
function addMusic(x, { level = 0.009, rests = [] } = {}) {
  const notes = [523, 587, 659, 784, 659, 587, 523, 440];
  for (let i = 0; i < x.length; i++) {
    const t = i / 48000;
    if (rests.some(([a, b]) => t >= a && t < b)) continue;
    const u = (t % 0.25) / 0.25;
    x[i] += level * (Math.floor(t / 2) % 2 ? 2 : 1) * Math.min(1, u * 20) * (1 - 0.6 * u) * Math.sin(2 * Math.PI * notes[Math.floor(t / 0.25) % notes.length] * t);
  }
  return x;
}

const SPANS = [[0.5, 2.6], [3.3, 5.8], [6.6, 8.1], [8.8, 11.4], [12.1, 14.2], [14.9, 17.4], [18.1, 19.6], [20.3, 22.8], [23.5, 25.6], [26.3, 28.8]];

// Speech with pauses of a second or so, for a 40 s take: a stretch of 2.4 s
// and a pause of 1.1 s, over and over.
const LONG = Array.from({ length: 11 }, (_, k) => [0.5 + 3.5 * k, 2.9 + 3.5 * k]);

test("a hum through a take with pauses is warned of and notched out by clean and a fit, whose VOICE.md and summary say so, and check of the fit's voice.wav says the fit notched it out (G1)", () => {
  const x = synth.voice(29.5, SPANS, { seed: 11 });
  synth.addNoise(x, { level: 0.0004, seed: 12 });
  synth.addHum(x, { base: 50, level: 0.006, lines: [1, 2, 3] });
  const file = write("hum-take.wav", x);
  const k = check(file, "check-hum-take");
  assert.equal(k.row("hum").status, "warn", k.row("hum").found);
  assert.match(k.row("hum").found, /^50 Hz hum with 3 lines \(50, 100 and 150 Hz\), at -\d+ dBFS$/);
  const c = clean(file, "clean-hum-take");
  assert.equal(c.hum.notched.length, 3, JSON.stringify(c.hum));
  assert.ok(c.stdout.includes(humLine(c)), c.stdout);
  const f = fit(file, "fit-hum-take", "--cues", "0,6,12,18,24", "--length", "31");
  const v = check(f.voice, "check-fit-hum-take");
  assert.equal(v.row("hum").status, "pass", v.row("hum").found);
  assert.equal(v.row("hum").found, "none: the fit notched out the 50 Hz hum it found in the take");
  // Its voice.wav column as check reads it, none found, the notch a step
  // (D27 of the v11 decisions, where it said notched out).
  assert.match(f.md, /\| 50 Hz hum \| -\d+ dBFS \| not found \|/);
  assert.match(f.md, /Cleaned the voice: [^\n]*notched out the 50 Hz hum/);
  assert.match(f.stdout, /Hum {6}50 Hz, notched out\n/);
});

test("a hum a little off 50 or 60 Hz, or one that drifts a little, is found and notched out on its own frequency (G2)", () => {
  const spans = SPANS.slice(0, 6);
  for (const [name, base, mains] of [["49.97", 49.97, 50], ["50.04", 50.04, 50], ["60.05", 60.05, 60]]) {
    const x = synth.voice(18, spans, { seed: 13 });
    synth.addNoise(x, { level: 0.0004, seed: 14 });
    synth.addHum(x, { base, level: 0.006, lines: [1, 2, 3] });
    const file = write(`off-hum-${name}.wav`, x);
    const k = check(file, `check-off-hum-${name}`);
    assert.equal(k.row("hum").status, "warn", `${name}: ${k.row("hum").found}`);
    assert.equal(k.audio.hum.base, mains, name);
    assert.ok(Math.abs(k.audio.hum.hz - base) <= 0.03, `${name}: ${k.audio.hum.hz}`);
    const c = clean(file, `clean-off-hum-${name}`);
    assert.equal(c.hum.notched.length, 3, JSON.stringify(c.hum));
    c.hum.notched.forEach((hz, i) => assert.ok(Math.abs(hz - (i + 1) * base) <= 0.03 * (i + 1) + 0.02, `${name}: line ${i + 1} at ${hz}`));
  }
  // A hum that drifts by a few hundredths of a hertz over the take.
  const x = synth.voice(18, spans, { seed: 15 });
  synth.addNoise(x, { level: 0.0004, seed: 16 });
  let phase = 0;
  for (let i = 0; i < x.length; i++) {
    const hz = 50 + 0.03 * Math.sin((2 * Math.PI * i) / (48000 * 11));
    phase += (2 * Math.PI * hz) / 48000;
    x[i] += 0.006 * (Math.sin(phase) + Math.sin(2 * phase + 1) / 2 + Math.sin(3 * phase + 2) / 3);
  }
  const drifting = write("drifting-hum.wav", x);
  const k = check(drifting, "check-drifting-hum");
  assert.equal(k.row("hum").status, "warn", k.row("hum").found);
  assert.equal(k.audio.hum.base, 50);
  assert.ok(Math.abs(k.audio.hum.hz - 50) <= 0.1, String(k.audio.hum.hz));
  const c = clean(drifting, "clean-drifting-hum");
  assert.ok(c.hum.notched.length >= 2, JSON.stringify(c.hum));
});

test("a hum that comes on 8 s into a take of 16 s whose pauses are short is found under its speech and notched out of all of the take (G5)", () => {
  const spans = [[0.1, 2.6], [2.82, 5.2], [5.42, 7.8], [8.02, 10.4], [10.62, 13.0], [13.22, 15.9]];
  const x = synth.voice(16, spans, { seed: 21 });
  synth.addNoise(x, { level: 0.0004, seed: 22 });
  synth.humPart(x, { from: 8, base: 50, level: 0.008, lines: [1, 2, 3] });
  const file = write("hum-half.wav", x);
  const k = check(file, "check-hum-half");
  assert.equal(k.row("hum").status, "warn", k.row("hum").found);
  const c = clean(file, "clean-hum-half");
  assert.ok(c.hum && c.hum.notched.length >= 1, JSON.stringify(c.hum));
});

test("a hum under a short take with little pause, 0.7 s of it, is found both in the pauses and under the speech, and the room is read under it as without it; with no hum, or a voice of its own at 100 Hz, none is found (G6)", () => {
  // 7 s of speech with two pauses, of 0.3 and 0.4 s.
  const spans = [[0.2, 3.0], [3.3, 5.0], [5.4, 6.9]];
  const make = (name, { hum = false, pitch = 120 } = {}) => {
    const x = synth.voice(7.1, spans, { seed: 31, pitch });
    synth.addNoise(x, { level: 0.001, seed: 32 });
    if (hum) synth.addHum(x, { base: 50, level: 0.0037, lines: [1, 3, 5, 9] });
    return write(name, x);
  };
  const humming = check(make("short-hum.wav", { hum: true }), "check-short-hum");
  const plain = check(make("short-plain.wav"), "check-short-plain");
  assert.equal(humming.row("hum").status, "warn", humming.row("hum").found);
  assert.match(humming.row("hum").found, /^50 Hz hum with \d lines/);
  assert.notEqual(humming.audio.room, null, humming.row("room").found);
  assert.ok(Math.abs(humming.audio.room - plain.audio.room) <= 2, `${humming.audio.room} against ${plain.audio.room}`);
  assert.equal(plain.row("hum").found, "none");
  const low = check(make("short-low-voice.wav", { pitch: 100 }), "check-short-low-voice");
  assert.equal(low.row("hum").found, "none");
  const c = clean(path.join(dir, "short-hum.wav"), "clean-short-hum");
  assert.ok(c.hum && c.hum.notched.length >= 1, JSON.stringify(c.hum));
});

test("a hum a fit left in on request is warned of beside the fit's cues.json and in a copy known by its mark, which count the same speech, with the fit run again as the fix; on cues that tighten its lines, the hum and the room are the fit's own reading, at the take's level; and clean of that voice.wav notches the hum out and says so in its mark (G7, G8, G9)", () => {
  // Five stretches of speech with pauses of 0.7 to 1.1 s between them, a
  // strong hum in a quiet room: a line each, with no pause inside a line.
  const spans = [[0.5, 2.58], [3.3, 5.74], [6.6, 8.08], [9.2, 11.39], [12.0, 13.47]];
  const x = synth.voice(14, spans, { seed: 41 });
  synth.addNoise(x, { level: 0.0003, seed: 42 });
  synth.addHum(x, { base: 50, level: 0.008, lines: [1, 2, 3, 5] });
  const file = write("hum-left.wav", x);
  // Cues each line fits on.
  const f = fit(file, "fit-hum-left", "--cues", "0,5,10,15,20", "--length", "25", "--skip", "hum");
  assert.ok(f.lines.every((l) => l.fit === "fits"), JSON.stringify(f.lines.map((l) => l.fit)));
  const beside = check(f.voice, "check-hum-left-beside");
  const copy = check(copyOf(f.voice, "hum-left-copy"), "check-hum-left-copy");
  assert.equal(copy.row("speech").found, beside.row("speech").found);
  assert.deepEqual(copy.audio.longestPause, beside.audio.longestPause);
  for (const [name, k] of [["beside", beside], ["copy", copy]]) {
    assert.equal(k.row("hum").status, "warn", `${name}: ${k.row("hum").found}`);
    assert.match(k.md, /Mains hum is in the track, and the fit left its notches out \(`--skip hum`\): run the fit again without it\./, name);
  }
  // Left in, as check of voice.wav hears it, at its level (D27 of the v11
  // decisions).
  assert.match(f.md, new RegExp(`\\| 50 Hz hum \\| -\\d+ dBFS \\| ${Number.isFinite(f.hum.after) ? `${shownOf(beside.row("hum").found)} dBFS` : "left in"} \\|`));
  assert.equal(f.hum.after, beside.audio.hum ? Math.round(beside.audio.hum.level * 10) / 10 : null);
  assert.match(f.stdout, /Hum {6}50 Hz, left in on request/);
  // Cues that tighten each line until its pauses are gone.
  const t = fit(file, "fit-hum-tight", "--cues", "0,2,4,6,8", "--length", "14", "--skip", "hum");
  const taken = t.before.hum.level;
  const tight = check(t.voice, "check-hum-tight");
  const hum = tight.row("hum");
  assert.equal(hum.status, "warn", hum.found);
  if (hum.byFit) assert.equal(hum.found, `50 Hz hum, as the fit read it in the take (${Math.round(taken)} dBFS there), which it left in`);
  else assert.ok(Math.abs(tight.audio.hum.level - taken) <= 6, `${tight.audio.hum.level} against ${taken}`);
  const room = tight.row("room");
  if (room.byFit) assert.match(room.found, /, as the fit read it in the take: a hum fills the quiet moments in the lines here, and no pause in them is long enough to hear the room apart from it$/);
  // Cleaned with its timing kept: the hum comes out, and the mark says so.
  const c = clean(f.voice, "clean-hum-left", "--max-pause", "0");
  assert.ok(c.hum && c.hum.notched.length >= 1, JSON.stringify(c.hum));
  const mark = markOf(c.voice);
  assert.match(mark, /^voiceoverfit fit: the voice alone, on the timeline of its cues; lines at /);
  assert.doesNotMatch(mark, /left out on request/);
  const after = check(c.voice, "check-clean-hum-left");
  assert.equal(after.row("hum").found, "none");
  assert.doesNotMatch(after.md, /Mains hum/);
});

test("check reads in a fit's cues.json whether its noise reduction ran and whether it notched a hum out, and its fixes say so (rules 11 and 16)", () => {
  const spans = [[0.5, 2.8], [3.6, 5.8], [6.6, 8.8]];
  const x = synth.voice(9.3, spans, { seed: 57 });
  synth.addNoise(x, { level: 0.01, seed: 58 });
  synth.addHum(x, { base: 50, level: 0.01, lines: [1, 2, 3, 5] });
  const at = path.join(dir, "fit-by-hand");
  fs.mkdirSync(at, { recursive: true });
  const voice = path.join(at, "voice.wav");
  synth.wav(voice, [x]);
  fs.writeFileSync(path.join(at, "cues.json"), vouched(at, "cues.json", { voiceoverfit: "0", kind: "fit", file: "voice.wav", lines: [{ start: 0.5, end: 8.8 }], loudness: { target: -14 }, before: {}, clean: { steps: ["Cut the rumble under 80 Hz."], skipped: [] } }));
  const k = check(voice, "check-fit-by-hand");
  assert.match(k.md, /and the fit took none of it out/);
  // The notches alone, at the loudness the fit gave the track, so nothing
  // else is done twice (C3).
  assert.match(k.md, /Mains hum is in the track, and the fit notched none out; the clean `\{"command":"clean","voice":"[^"`]*","max-pause":0,"skip":"highpass,denoise,deess,compress","lufs":-14\}` notches it out with nothing else done again\./);
});

test("a copy of a fit's voice.wav known by its mark alone, a hum in it, gets the clean with the notches alone at its own loudness, which the mark does not carry, and no word of what the fit's notches left, which the mark does not say (D5)", () => {
  const spans = [[0.5, 2.8], [3.6, 5.8], [6.6, 8.8]];
  const x = synth.voice(9.3, spans, { seed: 361 });
  synth.addNoise(x, { level: 0.0003, seed: 362 });
  synth.addHum(x, { base: 50, level: 0.01, lines: [1, 2, 3] });
  const plain = write("marked-copy-plain.wav", x);
  const at = path.join(dir, "marked-copy");
  fs.mkdirSync(at, { recursive: true });
  const copy = path.join(at, "vo.wav");
  ffmpeg(["-i", plain, "-af", "volume=-2dB", "-metadata", "comment=voiceoverfit fit: the voice alone, on the timeline of its cues; lines at 0.50-2.80, 3.60-5.80, 6.60-8.80", "-c:a", "pcm_s16le", copy]);
  const k = check(copy, "check-marked-copy");
  assert.equal(k.row("hum").status, "warn", k.row("hum").found);
  const own = Math.round(k.audio.integrated * 10) / 10;
  assert.ok(k.md.includes(`Mains hum is in the track after the fit cleaned it; the clean ${params({ command: "clean", voice: copy, "max-pause": 0, skip: "highpass,denoise,deess,compress", lufs: own })} notches it out with nothing else done again`), k.md);
  assert.doesNotMatch(k.md, /what its notches left/);
});

test("a clean of what a fit given --no-clean made takes \"not cleaned\" off the fit's mark once it ran a step (rule 9, H7)", () => {
  const x = synth.voice(9.3, [[0.5, 2.8], [3.6, 5.8], [6.6, 8.8]], { seed: 59 });
  synth.addNoise(x, { level: 0.002, seed: 60 });
  const f = fit(write("no-clean-marked.wav", x), "fit-no-clean-marked", "--cues", "0,3,6", "--length", "10", "--no-clean");
  assert.match(markOf(f.voice), /; not cleaned$/);
  const c = clean(f.voice, "clean-no-clean-marked", "--max-pause", "0");
  assert.doesNotMatch(markOf(c.voice), /not cleaned/);
});

test("a hum the fit left in, in lines with no pause and under 4 s of speech to look for one in, and the room a hum fills, are given as the fit read them in the take, the hum at the level in its cues.json (G8)", () => {
  const spans = [[0.5, 1.7], [2.5, 3.7], [4.5, 5.7]];
  const x = synth.voice(6.2, spans, { seed: 51 });
  synth.addNoise(x, { level: 0.0003, seed: 52 });
  synth.addHum(x, { base: 50, level: 0.008, lines: [1, 2, 3, 5] });
  const f = fit(write("hum-left-short.wav", x), "fit-hum-left-short", "--cues", "0,2,4", "--length", "6", "--skip", "hum");
  const k = check(f.voice, "check-hum-left-short");
  const hum = k.row("hum");
  assert.equal(hum.byFit, true, hum.found);
  assert.equal(hum.found, `50 Hz hum, as the fit read it in the take (${Math.round(f.before.hum.level)} dBFS there), which it left in`);
  const room = k.row("room");
  assert.equal(room.byFit, true, room.found);
  assert.match(room.found, /, as the fit read it in the take: a hum fills the quiet moments in the lines here, and no pause in them is long enough to hear the room apart from it$/);
  // A clean with too little of it to hear leaves the hum, and the fit's fix.
  const c = clean(f.voice, "clean-hum-left-short", "--max-pause", "0");
  assert.equal(c.hum, null, JSON.stringify(c.hum));
  const after = check(c.voice, "check-clean-hum-left-short");
  assert.equal(after.row("hum").status, "warn", after.row("hum").found);
  assert.match(after.md, /the fit left its notches out \(`--skip hum`\): run the fit again without it\./);
  assert.doesNotMatch(after.md, /after `voiceoverfit clean` cleaned it/);
});

test("check's fix for a take whose clean learned nothing, its pauses too uneven to learn from, says that (rule 13, A17)", () => {
  const at = path.join(dir, "made-uneven");
  fs.mkdirSync(at, { recursive: true });
  const x = synth.voice(9, [[0.5, 2.8], [3.6, 5.8], [6.6, 8.8]], { seed: 77 });
  synth.addNoise(x, { level: 0.01, seed: 78 });
  synth.wav(path.join(at, "voice.wav"), [x]);
  fs.writeFileSync(path.join(at, "clean.json"), vouched(at, "clean.json", { voiceoverfit: "0", kind: "clean", input: "take.wav", file: "voice.wav", skipped: [], denoise: null, hum: null, uneven: true, settings: { lufs: -16, maxPause: 1, length: null, maxSpeed: 1.1, words: null, out: null, skip: [] } }));
  const m = check(path.join(at, "voice.wav"), "check-made-uneven");
  assert.match(m.md, /took none of it out, since the take's pauses are too uneven to learn its sound from, as under a strong low rumble: a quieter room does more\./);
});

test("a fit of a take with music under the voice has its voice.wav and a copy of it checked with no room or hum measured, as the fit found the music, and a clean of it that keeps its timing says why it took no noise out, with no word of a room to record (E3, E4)", () => {
  const spans = [[0.5, 3.4], [4.3, 7.6], [8.5, 11.0], [12.1, 15.3], [16.2, 18.9], [19.9, 23.2], [24.1, 27.0], [28.0, 29.4]];
  const x = addMusic(synth.voice(30, spans, { seed: 71 }), { rests: [[11.3, 11.7], [23.4, 23.8]] });
  synth.addNoise(x, { level: 0.0002, seed: 72 });
  const file = write("music-fit.wav", x);
  const f = fit(file, "fit-music", "--cues", "0,4.1,8.3,11.9,16,19.7,23.9,27.8", "--length", "31");
  assert.ok(f.before.bed > 6, JSON.stringify(f.before));
  const beside = check(f.voice, "check-music-beside");
  const copy = check(copyOf(f.voice, "music-copy"), "check-music-copy");
  for (const [name, k] of [["beside", beside], ["copy", copy]]) {
    assert.equal(k.row("room").status, "info", name);
    assert.match(k.row("room").found, /^not measured: the fit found music or another sound under the voice in the take/, name);
    assert.equal(k.row("hum").found, "not measured: none was found, but the fit found music or another sound under the voice in the take, which can hide one", name);
    assert.doesNotMatch(k.md, /takes steady noise down|Mains hum is in the track/, name);
  }
  assert.match(beside.row("room").found, /, its quiet moments between the words \d+ dB apart$/);
  assert.match(markOf(f.voice), /; music or another sound under the voice$/);
  const c = clean(f.voice, "clean-music-fit", "--max-pause", "0");
  assert.equal(c.denoise, null);
  assert.ok(c.notes.some((n) => n.startsWith("The fit found music or another sound under the voice in the take, so no noise was taken out, which would take that sound down wherever it is soft.")), c.notes.join(" "));
  assert.ok(!c.notes.some((n) => /second of the room's own sound|No pause/.test(n)), c.notes.join(" "));
});

test("a hum under music with rests is found and notched out all the same, as notes seldom sit on its lines, while the room stays not measured for the music (E7)", () => {
  const spans = [[0.5, 3.4], [4.3, 7.6], [8.5, 11.0], [12.1, 15.3], [16.2, 18.9], [19.9, 23.2], [24.1, 27.0], [28.0, 29.4]];
  // The narration over music of clean's tests, the hum some 11 dB under the
  // music's quiet moments, in its rests too.
  const x = addMusic(synth.voice(30, spans, { seed: 71 }), { rests: [[11.3, 11.7], [23.4, 23.8]] });
  synth.addNoise(x, { level: 0.0002, seed: 72 });
  synth.addHum(x, { base: 50, level: 0.0025, lines: [1, 2, 3, 5] });
  const file = write("hum-music.wav", x);
  const k = check(file, "check-hum-music");
  assert.equal(k.row("room").status, "info", k.row("room").found);
  assert.match(k.row("room").found, /as music or another sound under the voice has them$/);
  assert.equal(k.row("hum").status, "warn", k.row("hum").found);
  assert.match(k.row("hum").found, /^50 Hz hum with \d lines/);
  const c = clean(file, "clean-hum-music");
  assert.ok(c.hum && c.hum.notched.length >= 2, JSON.stringify(c.hum));
  assert.equal(c.denoise, null);
  assert.ok(c.notes.some((n) => /A hum was found under it all the same and notched out: a hum's lines hold to one frequency, as notes seldom do\./.test(n)), c.notes.join(" "));
  // A softer hum, which no search under the words would hear, is found in
  // the quiet moments between them.
  const soft = addMusic(synth.voice(30, spans, { seed: 71 }), { rests: [[11.3, 11.7], [23.4, 23.8]] });
  synth.addNoise(soft, { level: 0.0002, seed: 72 });
  synth.addHum(soft, { base: 50, level: 0.0012, lines: [1, 2, 3, 5] });
  const s = check(write("hum-music-soft.wav", soft), "check-hum-music-soft");
  assert.match(s.row("hum").found, /^50 Hz hum with \d lines/);
});

test("a fit given --no-clean of a noisy, humming take gives the take's room in both of VOICE.md's columns, and check of its voice.wav and of a copy known by its mark give the clean that takes the room down and notches the hum out (H6, H7)", () => {
  const x = synth.voice(29.5, SPANS, { seed: 51 });
  synth.addNoise(x, { level: 0.01, seed: 52 });
  synth.addHum(x, { base: 50, level: 0.006, lines: [1, 2, 3, 5] });
  const file = write("raw-take.wav", x);
  const f = fit(file, "fit-raw", "--cues", "0,6,12,18,24", "--length", "31", "--no-clean");
  const copy = check(copyOf(f.voice, "raw-copy"), "check-raw-copy");
  const beside = check(f.voice, "check-raw-beside");
  for (const [name, k] of [["copy", copy], ["beside", beside]]) {
    assert.ok(["warn", "fail"].includes(k.row("room").status), `${name}: ${k.row("room").found}`);
    assert.equal(k.row("hum").status, "warn", `${name}: ${k.row("hum").found}`);
    assert.match(k.md, /The clean `\{"command":"clean","voice":"[^"`]*voice\.wav","max-pause":0\}` takes steady noise down/, name);
    assert.match(k.md, /Mains hum is in the track; the clean `\{"command":"clean","voice":"[^"`]*voice\.wav","max-pause":0\}` notches it out\./, name);
    assert.doesNotMatch(k.md, /cleaned it already|after the fit cleaned it/, name);
  }
  assert.equal(f.before.roomAfter, f.before.room, JSON.stringify(f.before));
  assert.match(f.md, /\| Room tone at the new loudness \| (-\d+ dBFS) \| \1 \|/);
  assert.match(markOf(f.voice), /; not cleaned$/);
});

test("a hum that comes on part way is found wherever it starts, at 50 or 60 Hz and at other levels, in a take of any length: in the pauses that sit over the room, or under the speech when those are few, and notched out of all of the take (G4, G5, G11)", () => {
  const x = synth.voice(40, LONG, { seed: 61 });
  synth.addNoise(x, { level: 0.0002, seed: 62 });
  const late = Float32Array.from(x);
  synth.humPart(late, { from: 25, base: 50, level: 0.006, lines: [1, 2, 3] });
  const k = check(write("hum-from25.wav", late), "check-hum-from25");
  assert.equal(k.row("hum").status, "warn", k.row("hum").found);
  assert.match(k.row("hum").found, /^50 Hz hum with 3 lines \(50, 100 and 150 Hz\), at -\d+ dBFS, in the pauses from (2[5-9]|3\d)\.\d\d s to (39\.\d\d|40\.00) s$/);
  const c = clean(write("hum-from25-2.wav", late), "clean-hum-from25", "--max-pause", "0");
  assert.ok(c.hum && c.hum.notched.length >= 2, JSON.stringify(c.hum));
  const f = fit(write("hum-from25-3.wav", late), "fit-hum-from25", "--cues", "0,10,20,30", "--length", "40");
  assert.match(f.md, /\| 50 Hz hum \| -\d+ dBFS \| not found \|/);
  assert.doesNotMatch(f.md, /heard in the pauses from/);
  assert.equal(check(f.voice, "check-fit-hum-from25").row("hum").found, "none: the fit notched out the 50 Hz hum it found in the take");
  // Left in, it stays the hum the fit read in the take: no search of the
  // fit's voice.wav overrules that with one part of it.
  const kept = fit(write("hum-from25-4.wav", late), "fit-hum-from25-kept", "--cues", "0,10,20,30", "--length", "40", "--skip", "hum");
  const left = check(kept.voice, "check-fit-hum-from25-kept").row("hum");
  assert.equal(left.byFit, true, left.found);
  assert.match(left.found, /^50 Hz hum, as the fit read it in the take \(-\d+ dBFS there\), which it left in$/);
  // The middle of the take, at 60 Hz, and louder.
  const mid = Float32Array.from(x);
  synth.humPart(mid, { from: 12, to: 28, base: 60, level: 0.012, lines: [1, 2, 3] });
  const m = check(write("hum-mid.wav", mid), "check-hum-mid");
  assert.equal(m.row("hum").status, "warn", m.row("hum").found);
  assert.equal(m.audio.hum.base, 60);
  // The start of a 15 s take alone: under the speech, so little of it pauses.
  const y = synth.voice(15, [[0.1, 2.5], [2.8, 5.2], [5.5, 7.9], [8.2, 10.6], [10.9, 13.3], [13.6, 14.9]], { seed: 63 });
  synth.addNoise(y, { level: 0.0002, seed: 64 });
  synth.humPart(y, { to: 6, base: 50, level: 0.006, lines: [1, 2, 3] });
  const s = check(write("hum-start.wav", y), "check-hum-start");
  assert.equal(s.row("hum").status, "warn", s.row("hum").found);
  assert.equal(s.audio.hum.base, 50);
  // None of it in a take with no hum.
  const none = check(write("hum-none-long.wav", Float32Array.from(x)), "check-hum-none-long");
  assert.equal(none.row("hum").found, "none");
});

test("a hum under a take whose pauses a noise gate left silent, or a suppressor left near it, is looked for under its speech and notched out; check of a fit of it says so; where there are under 4 s of speech it is not looked for (G12, D4)", () => {
  // Words over a 50 Hz hum, the pauses zeroed or left at -85 dBFS.
  const gatedTake = (floor, level = 0.008) => {
    const x = synth.voice(30, LONG.slice(0, 8), { seed: 71 });
    synth.addHum(x, { base: 50, level, lines: [1, 2, 3] });
    const room = new Float32Array(x.length);
    if (floor) synth.addNoise(room, { level: 10 ** (floor / 20), seed: 72 });
    const open = new Uint8Array(x.length);
    for (const [a, b] of LONG.slice(0, 8)) open.fill(1, Math.round((a - 0.02) * 48000), Math.round((b + 0.02) * 48000));
    for (let i = 0; i < x.length; i++) if (!open[i]) x[i] = room[i];
    return x;
  };
  for (const [name, floor] of [["gated", 0], ["suppressed", -85]]) {
    const file = write(`hum-${name}.wav`, gatedTake(floor));
    const k = check(file, `check-hum-${name}`);
    assert.equal(k.row("hum").status, "warn", `${name}: ${k.row("hum").found}`);
    assert.match(k.row("hum").found, /^50 Hz hum with 3 lines/, name);
    const c = clean(file, `clean-hum-${name}`, "--max-pause", "0");
    assert.equal(c.hum.notched.length, 3, JSON.stringify(c.hum));
  }
  // A softer one is looked for under the speech at once, the silence
  // passed over, and read as a hum of the whole take.
  const soft = check(write("hum-gated-soft.wav", gatedTake(0, 0.002)), "check-hum-gated-soft");
  assert.match(soft.row("hum").found, /^50 Hz hum with 2 lines \(50 and 100\.\d Hz\), at -\d+ dBFS$/);
  const f = fit(write("hum-gated-fit.wav", gatedTake(0)), "fit-hum-gated", "--cues", "0,10,20", "--length", "30");
  assert.match(f.md, new RegExp(`\\| 50 Hz hum \\| -\\d+ dBFS \\| ${Number.isFinite(f.hum.after) ? `${shownHum(f.voice)} dBFS` : f.hum.afterNotMeasured ? "not measured" : "not found"} \\|`));
  // A gated line of under 4 s of speech: none can be looked for.
  const y = synth.voice(3.4, [[0.4, 2.9]], { seed: 73 });
  synth.addHum(y, { base: 50, level: 0.008, lines: [1, 2, 3] });
  y.fill(0, 0, Math.round(0.38 * 48000));
  y.fill(0, Math.round(2.92 * 48000));
  assert.match(check(write("hum-gated-short.wav", y), "check-hum-gated-short").row("hum").found, /^(none|not measured: no pause is long enough to listen for a hum in, and under 4 s of speech is too little to tell one from the voice's own lines)$/);
});

test("a hum found under the speech, the one pause too short to look in, has the room read through its notches in that pause, as without it (G15)", () => {
  const spans = [[0.05, 5.5], [5.74, 11.5]];
  const take = (name, humming) => {
    const x = synth.voice(11.6, spans, { seed: 75 });
    synth.addNoise(x, { level: 0.0006, seed: 76 });
    if (humming) synth.addHum(x, { base: 50, level: 0.012, lines: [1, 2, 3] });
    return check(write(`${name}.wav`, x), `check-${name}`);
  };
  const humming = take("hum-one-short-pause", true);
  const quiet = take("no-hum-one-short-pause", false);
  assert.match(humming.row("hum").found, /^50 Hz hum/);
  assert.ok(Math.abs(humming.audio.room - quiet.audio.room) <= 4, `${humming.audio.room} against ${quiet.audio.room}`);
});

test("a hum under the speech is looked for where the speech is: at its own stretches, not the middle of the file, so a take that starts late or has an edit left silent has it found (A9, G14)", () => {
  // 12 s of speech with no pause at the start of a 26 s file, and the same
  // speech split by 14 s of silence an edit left.
  const words = () => {
    const x = synth.voice(12, [[0.05, 11.95]], { seed: 81 });
    return synth.addHum(x, { base: 50, level: 0.006, lines: [1, 2, 3] });
  };
  const split = synth.pad(words(), 0, 14);
  const k = check(write("hum-then-silence.wav", split), "check-hum-then-silence");
  assert.equal(k.row("hum").status, "warn", k.row("hum").found);
  // Too little speech, padded: not measured, as without the zeros.
  const short = synth.pad(synth.addHum(synth.voice(2.5, [[0.05, 2.45]], { seed: 83 }), { base: 50, level: 0.007, lines: [1, 2, 3] }), 1.5, 1.5);
  const s = check(write("hum-short-padded.wav", short), "check-hum-short-padded");
  assert.equal(s.row("hum").status, "info", s.row("hum").found);
  assert.match(s.row("hum").found, /^not measured: no pause is long enough to listen for a hum in, and under 4 s of speech/);
});

test("a hum read through its notches leaves the room read under it as without it, in check and in clean's numbers, where the spectrum's floor sat on its skirts (G13, the room under a hum)", () => {
  const take = (level) => {
    const x = synth.voice(12, [[0.3, 2.6], [3.3, 5.8], [6.6, 8.1], [9.2, 11.4]], { seed: 91 });
    synth.addNoise(x, { level: 0.00002, seed: 92 });
    if (level) synth.addHum(x, { base: 50, level, lines: [1, 2, 3] });
    return x;
  };
  const plain = check(write("room-no-hum.wav", take(0)), "check-room-no-hum");
  for (const [name, level] of [["soft", 0.006], ["loud", 0.03]]) {
    const k = check(write(`room-hum-${name}.wav`, take(level)), `check-room-hum-${name}`);
    assert.equal(k.row("hum").status, "warn", `${name}: ${k.row("hum").found}`);
    assert.ok(k.audio.room <= plain.audio.room + 18, `${name}: ${k.audio.room} against ${plain.audio.room}`);
  }
});

test("what notches leave of a hum, or a hum 50 dB or more under the voice, passes, and when clean notched it says a trace is left with no fix; a hum nearer the voice still warns (G13, I1)", () => {
  const take = (level) => {
    const x = synth.voice(24, LONG.slice(0, 6), { seed: 101 });
    synth.addNoise(x, { level: 0.0001, seed: 102 });
    synth.addHum(x, { base: 50, level, lines: [1, 2, 3] });
    return x;
  };
  // A hum at about -72 dBFS, some 52 dB under the voice: passes, no fix.
  const file = write("hum-trace.wav", take(0.00045));
  const k = check(file, "check-hum-trace");
  assert.equal(k.row("hum").status, "pass", k.row("hum").found);
  assert.match(k.row("hum").found, /^50 Hz hum, at -\d+ dBFS, 5\d dB under the voice$/);
  assert.doesNotMatch(k.md, /Mains hum/);
  // The same beside a clean.json that says clean notched a hum out of it.
  const at = path.join(dir, "made-trace");
  fs.mkdirSync(at, { recursive: true });
  fs.copyFileSync(file, path.join(at, "voice.wav"));
  fs.writeFileSync(path.join(at, "clean.json"), vouched(at, "clean.json", { voiceoverfit: "0", kind: "clean", input: "take.wav", file: "voice.wav", skipped: [], denoise: null, hum: { base: 50, notched: [50, 100, 150] }, settings: { lufs: -16, maxPause: 1, length: null, maxSpeed: 1.1, words: null, out: null, skip: [] } }));
  const m = check(path.join(at, "voice.wav"), "check-made-trace");
  assert.equal(m.row("hum").status, "pass", m.row("hum").found);
  assert.match(m.row("hum").found, /^a trace of the 50 Hz hum after the notches, at -\d+ dBFS, 5\d dB under the voice$/);
  assert.doesNotMatch(m.md, /Mains hum/);
  // Beside a clean.json whose clean notched a 60 Hz hum out of it, the
  // 50 Hz hum is no trace of that one: given as a hum, where it was given as
  // a trace after the notches (v11 round, beside item 0 of its first
  // rechecks).
  const other = path.join(dir, "made-other-trace");
  fs.mkdirSync(other, { recursive: true });
  fs.copyFileSync(file, path.join(other, "voice.wav"));
  fs.writeFileSync(path.join(other, "clean.json"), vouched(other, "clean.json", { voiceoverfit: "0", kind: "clean", input: "take.wav", file: "voice.wav", skipped: [], denoise: null, hum: { base: 60, notched: [60, 120, 180] }, settings: { lufs: -16, maxPause: 1, length: null, maxSpeed: 1.1, words: null, out: null, skip: [] } }));
  const o = check(path.join(other, "voice.wav"), "check-made-other-trace");
  assert.equal(o.row("hum").status, "pass", o.row("hum").found);
  assert.match(o.row("hum").found, /^50 Hz hum, at -\d+ dBFS, 5\d dB under the voice$/);
  // The same beside a fit's cues.json, by the hum its cleaning names.
  for (const [base, want] of [[50, /^a trace of the 50 Hz hum after the notches, at -\d+ dBFS, 5\d dB under the voice$/], [60, /^50 Hz hum, at -\d+ dBFS, 5\d dB under the voice$/]]) {
    const at2 = path.join(dir, `fit-trace-${base}`);
    fs.mkdirSync(at2, { recursive: true });
    fs.copyFileSync(file, path.join(at2, "voice.wav"));
    fs.writeFileSync(path.join(at2, "cues.json"), vouched(at2, "cues.json", { voiceoverfit: "0", kind: "fit", file: "voice.wav", mix: null, video: null, lines: [{ n: 1, start: 0, end: 24 }], before: { loudness: -20, truePeak: -3, room: -70, roomAfter: -72, hum: { base, level: -40, notched: true } }, clean: { steps: [`Notched out the ${base} Hz hum.`], skipped: [], hum: `${base} Hz` } }));
    const t = check(path.join(at2, "voice.wav"), `check-fit-trace-${base}`);
    assert.equal(t.row("hum").status, "pass", `${base}: ${t.row("hum").found}`);
    assert.match(t.row("hum").found, want);
  }
  // Nearer the voice, as a hum at -44 dBFS is: a warning.
  assert.equal(check(write("hum-near.wav", take(0.006)), "check-hum-near").row("hum").status, "warn");
});

test("a fit of a take with music and a hum says what became of the hum in check of its voice.wav and in a clean of it: notched out, or left in on request, what the notches left not measured under the music (E7, E3, rule 11, G16)", () => {
  const spans = [[0.5, 3.4], [4.3, 7.6], [8.5, 11.0], [12.1, 15.3], [16.2, 18.9], [19.9, 23.2], [24.1, 27.0], [28.0, 29.4]];
  const x = addMusic(synth.voice(30, spans, { seed: 71 }), { rests: [[11.3, 11.7], [23.4, 23.8]] });
  synth.addNoise(x, { level: 0.0002, seed: 72 });
  synth.addHum(x, { base: 50, level: 0.0025, lines: [1, 2, 3, 5] });
  const file = write("hum-music-fit.wav", x);
  const cues = ["--cues", "0,8.3,16,23.9", "--length", "31"];
  const f = fit(file, "fit-hum-music", ...cues);
  assert.ok(f.before.hum && f.before.hum.notched, JSON.stringify(f.before));
  const v = check(f.voice, "check-fit-hum-music");
  // Not measured, as the music under the take can hide what the notches
  // left (v11 round, item 3 of the v10 second rechecks: it passed none
  // there, as How it was measured says none found under music is not).
  assert.equal(v.row("hum").status, "info", v.row("hum").found);
  assert.equal(v.row("hum").found, "not measured: the fit notched out the 50 Hz hum it found in the take, and found music or another sound under the voice there, which can hide what is left");
  const c = clean(f.voice, "clean-fit-hum-music", "--max-pause", "0");
  assert.ok(c.notes.some((n) => / The fit notched out the hum it found under that sound\.$/.test(n)), c.notes.join(" "));
  const left = fit(file, "fit-hum-music-left", ...cues, "--skip", "hum");
  const l = check(left.voice, "check-fit-hum-music-left");
  assert.equal(l.row("hum").status, "warn", l.row("hum").found);
  assert.match(l.row("hum").found, /^50 Hz hum, as the fit read it in the take \(-\d+ dBFS there\), which it left in$/);
  assert.match(l.md, /Mains hum is in the track, and the fit left its notches out \(`--skip hum`\): run the fit again without it\./);
});

test("a hum a fit left in on tightened lines keeps the fit's fix after a clean that could not hear it, and a hum clean left in on request is said in plain words (G9, CHECK.md's table)", () => {
  const spans = [[0.5, 2.58], [3.3, 5.74], [6.6, 8.08], [9.2, 11.39], [12.0, 13.47]];
  const x = synth.voice(14, spans, { seed: 41 });
  synth.addNoise(x, { level: 0.0003, seed: 42 });
  synth.addHum(x, { base: 50, level: 0.008, lines: [1, 2, 3, 5] });
  const file = write("hum-left-2.wav", x);
  const t = fit(file, "fit-hum-tight-2", "--cues", "0,2,4,6,8", "--length", "14", "--skip", "hum");
  const c = clean(t.voice, "clean-hum-tight-2", "--max-pause", "0");
  // That clean notched the hum, so what it made holds none to warn of.
  assert.ok(c.hum && c.hum.notched.length, JSON.stringify(c.hum));
  const after = check(c.voice, "check-clean-hum-tight-2");
  assert.doesNotMatch(after.md, /after `voiceoverfit clean` cleaned it/);
  // A voice.wav beside a clean.json of a hum left in on request.
  const at = path.join(dir, "made-left");
  fs.mkdirSync(at, { recursive: true });
  const plain = synth.voice(14, spans, { seed: 43 });
  synth.addNoise(plain, { level: 0.0003, seed: 44 });
  synth.wav(path.join(at, "voice.wav"), [plain]);
  fs.writeFileSync(path.join(at, "clean.json"), vouched(at, "clean.json", { voiceoverfit: "0", kind: "clean", input: "take.wav", file: "voice.wav", skipped: ["hum"], denoise: null, hum: { base: 50, before: -46, notched: [] }, settings: { lufs: -16, maxPause: 1, length: null, maxSpeed: 1.1, words: null, out: null, skip: ["hum"] } }));
  const m = check(path.join(at, "voice.wav"), "check-made-left");
  assert.equal(m.row("hum").found, "50 Hz hum, as voiceoverfit clean read it in the take (-46 dBFS there), which it left in");
  assert.match(m.md, /\| hum \| warn \| no mains hum \| 50 Hz hum, as voiceoverfit clean read it in the take \(-46 dBFS there\), which it left in \|/);
});

test("a lone line on 50 or 60 Hz in a short take with few pauses is found both ways, and with no hum none is (G3, G19)", () => {
  // Two pauses of 0.4 s: under four parts of pause, 0.6 s of it or more. The
  // line stands 15 to 25 dB out under the speech, where the blocks' search
  // takes a first line alone only from 25 dB out.
  const spans = [[0.05, 6.0], [6.4, 12.0], [12.4, 13.45]];
  for (const [base, name, level] of [[50, "lone50", 0.001], [60, "lone60", 0.0015]]) {
    const x = synth.voice(13.5, spans, { seed: 201 });
    synth.addNoise(x, { level: 0.0005, seed: 202 });
    const plain = Float32Array.from(x);
    synth.addHum(x, { base, level, lines: [1] });
    const file = write(`${name}-short.wav`, x);
    const k = check(file, `check-${name}-short`);
    assert.equal(k.row("hum").status, "warn", k.row("hum").found);
    assert.match(k.row("hum").found, new RegExp(`^${base} Hz hum with 1 line`));
    const c = clean(file, `clean-${name}-short`, "--max-pause", "0");
    assert.equal(c.hum.notched.length, 1, JSON.stringify(c.hum));
    assert.equal(check(write(`${name}-plain.wav`, plain), `check-${name}-plain`).row("hum").found, "none");
  }
});

test("a mains hum 12 to 15 dB under the voice of a take with no pause, under a gate's words or in short line files is a hum, its strongest line holding from one part of the speech to the next where a held voice's swings with its syllables (rule 10, G22, G24)", () => {
  // No pause at all, the hum at 15 and at 12 dB under the voice.
  for (const level of [0.03, 0.045]) {
    const x = synth.voice(20, [[0.2, 19.8]], { seed: 71 });
    synth.addNoise(x, { level: 0.0005, seed: 72 });
    synth.addHum(x, { base: 50, level, lines: [1, 2, 3] });
    const file = write(`loud-hum-nopause-${level}.wav`, x);
    const k = check(file, `check-loud-hum-nopause-${level}`);
    assert.match(k.row("hum").found, /^50 Hz hum with 3 lines \(50, 100 and 150 Hz\), at -\d+ dBFS$/);
    assert.ok(k.audio.voice - k.audio.hum.level < 16, `${k.audio.voice} and ${k.audio.hum.level}`);
    const c = clean(file, `clean-loud-hum-nopause-${level}`);
    assert.ok(c.stdout.includes(humLine(c)), c.stdout);
    // One reading of the voice.wav it wrote: its hum after is what check of
    // that voice.wav hears, where the clean's own search of it can hear none
    // in a take with no pause (v11 round, item 9 of the v10 second
    // rechecks: no test held that of a clean whose own search differs).
    const kc = check(c.voice, `check-clean-loud-hum-nopause-${level}`);
    assert.equal(c.hum.after, kc.audio.hum && !kc.audio.hum.byClean ? kc.audio.hum.level : null, JSON.stringify([c.hum, kc.audio.hum, kc.row("hum").found]));
  }
  // A gate: digital silence between the words, the hum under them alone.
  const spans = [[0.3, 3.1], [3.8, 6.9], [7.6, 10.2], [10.9, 14.0], [14.7, 17.5], [18.2, 21.6]];
  const g = synth.voice(22, spans, { seed: 73 });
  synth.addNoise(g, { level: 0.0005, seed: 74 });
  synth.addHum(g, { base: 50, level: 0.03, lines: [1, 2, 3] });
  for (let i = 0; i < g.length; i++) if (!spans.some(([a, b]) => i >= a * 48000 && i < b * 48000)) g[i] = 0;
  const gated = check(write("loud-hum-gated.wav", g), "check-loud-hum-gated");
  assert.match(gated.row("hum").found, /^50 Hz hum with 3 lines/);
  // Line files of 2.6 s each with no pause, looked at together.
  const at = path.join(dir, "loud-hum-lines");
  fs.mkdirSync(at, { recursive: true });
  for (let k = 0; k < 5; k++) {
    const x = synth.voice(2.6, [[0.1, 2.5]], { seed: 81 + k });
    synth.addNoise(x, { level: 0.0005, seed: 91 + k });
    synth.addHum(x, { base: 50, level: 0.03, lines: [1, 2, 3] });
    synth.wav(path.join(at, `0${k + 1}.wav`), [x]);
  }
  const f = fit(at, "fit-loud-hum-lines", "--cues", "0,4,8,12,16", "--length", "20");
  assert.ok(f.stdout.includes(fitHumLine(f, true)), f.stdout);
});

test("a hum heard under the speech, where the voice hides one of its first three lines, is notched on all three, and clean says which stood out (rule 10, G25)", () => {
  // A gate's silence between the words, a voice at 150 Hz over the hum's third line.
  const spans = [[0.3, 3.1], [3.8, 6.9], [7.6, 10.2], [10.9, 14.0], [14.7, 17.5], [18.2, 21.6]];
  const x = synth.voice(22, spans, { seed: 73, pitch: 150 });
  synth.addNoise(x, { level: 0.0005, seed: 74 });
  synth.addHum(x, { base: 50, level: 0.006, lines: [1, 2, 3] });
  for (let i = 0; i < x.length; i++) if (!spans.some(([a, b]) => i >= a * 48000 && i < b * 48000)) x[i] = 0;
  const c = clean(write("hum-third-hidden.wav", x), "clean-hum-third-hidden");
  assert.deepEqual(c.hum.lines.map((h) => h.k), [1, 2]);
  assert.equal(c.hum.notched.length, 3);
  assert.ok(Math.abs(c.hum.notched[2] - 3 * c.hum.hz) < 0.05, JSON.stringify(c.hum));
  assert.match(c.stdout, /Notched out the 50 Hz hum \(3 lines from 50 to 150 Hz, of which under the speech only those at 50 and 100 Hz stood out\)/);
});

test("where a hum found in the take's own quiet is heard is read in one pass over the take, so a hum that comes on late costs no more ffmpeg runs than one that comes on early, one for every quiet stretch before it (rule 10, R3)", () => {
  const spans = [];
  for (let t = 0.4; t < 59; t += 2.0) spans.push([t, t + 1.4]);
  const calls = (from) => {
    const x = synth.voice(60, spans, { seed: 341 });
    synth.addNoise(x, { level: 0.0004, seed: 342 });
    synth.humPart(x, { from, to: 60, level: 0.01, lines: [1, 2, 3] });
    const log = path.join(dir, `ffmpeg-late-${from}.log`);
    const r = run(["check", write(`late-hum-${from}.wav`, x), "--out", path.join(dir, `check-late-hum-${from}`)], { env: { ...process.env, FFMPEG_PATH: path.join(__dirname, "fixtures", "logged", "ffmpeg"), FFMPEG_LOG: log } });
    assert.ok(r.status === 0 || r.status === 1, r.stderr);
    const k = read(path.join(dir, `check-late-hum-${from}`, "check.json"));
    assert.match(k.checks.find((c) => c.key === "hum").found, new RegExp(`^50 Hz hum with 3 lines \\(50, 100 and 150 Hz\\), at -\\d+ dBFS, in the pauses from ${from}\\.00 s to 60\\.00 s$`));
    return fs.readFileSync(log, "utf8").trim().split("\n").length;
  };
  const early = calls(10);
  const late = calls(50);
  assert.ok(Math.abs(late - early) <= 3, `${early} ffmpeg runs for a hum from 10 s, ${late} for one from 50 s`);
  // Not one for each of its 29 quiet stretches either: about 43 in all.
  assert.ok(Math.max(early, late) <= 55, `${early} and ${late} ffmpeg runs`);
});

test("a hum loud enough to fill the levels above 80 Hz hides none of the speech it is looked for under: a take with no pause, and short line files looked at together, are read above 300 Hz for where the voice speaks (rule 10, rule 12, D10)", () => {
  const x = synth.voice(12, [[0.2, 11.8]], { seed: 77 });
  synth.addNoise(x, { level: 0.0005, seed: 78 });
  synth.addHum(x, { base: 50, level: 0.1, lines: [1, 2, 3] });
  const k = check(write("hum-hides-speech.wav", x), "check-hum-hides-speech");
  // Read above 80 Hz, the hum fills the levels, and under half of the take
  // reads as speech there; check's speech row reads it over the hum, 12 dB
  // under the voice, as clean cuts its pauses.
  assert.match(k.row("hum").found, /^50 Hz hum with 3 lines \(50, 100 and 150 Hz\)/);
  const at = path.join(dir, "hum-hides-lines");
  fs.mkdirSync(at, { recursive: true });
  for (let n = 0; n < 5; n++) {
    const y = synth.voice(2.6, [[0.1, 2.5]], { seed: 81 + n });
    synth.addNoise(y, { level: 0.0005, seed: 91 + n });
    synth.addHum(y, { base: 50, level: 0.1, lines: [1, 2, 3] });
    synth.wav(path.join(at, `0${n + 1}.wav`), [y]);
  }
  const f = fit(at, "fit-hum-hides-lines", "--cues", "0,4,8,12,16", "--length", "20");
  assert.ok(f.stdout.includes(fitHumLine(f, true)), f.stdout);
  assert.ok(!f.notes.some((n) => /none was looked for/.test(n)), f.notes.join("\n"));
});

test("what a clean's notches left of a loud hum gets the clean of the track with its notches alone, at the loudness that clean gave it, and only what that leaves gets the recording made again (rule 16, G14, G26)", () => {
  const spans = [[0.5, 2.6], [3.3, 5.8], [6.6, 8.1], [8.8, 11.4], [12.1, 14.2], [14.9, 17.4], [18.1, 19.6], [20.3, 22.8]];
  const x = synth.voice(23.5, spans, { seed: 101 });
  synth.addNoise(x, { level: 0.0004, seed: 102 });
  synth.addHum(x, { base: 50, level: 0.06, lines: [1, 2, 3, 4, 5, 6, 7] });
  const c = clean(write("loud-hum-left.wav", x), "clean-loud-hum-left", "--lufs", "-14");
  const k = check(c.voice, "check-loud-hum-left");
  assert.equal(k.row("hum").status, "warn", k.row("hum").found);
  const fix = /the clean `(\{"command":[^`]*\})` notches that out with nothing else done again/.exec(k.md);
  assert.ok(fix, k.md);
  assert.deepEqual(JSON.parse(fix[1]), asGiven({ command: "clean", voice: c.voice, "max-pause": 0, skip: "highpass,denoise,deess,compress", lufs: -14 }));
  assert.doesNotMatch(k.md, /cleaned it: what is left needs the recording made again/);
  // That clean takes it out; a hum over what it made gets the recording.
  // The hum is added to what that clean wrote and its clean.json given the
  // size and hash of the file as it is then (`job.outputSum`), as if that
  // clean had written it so: a voice.wav changed after its clean is read
  // as a take (the twentieth fix round).
  const asWritten = (voice) => {
    const at = path.join(path.dirname(voice), "clean.json");
    const c = JSON.parse(fs.readFileSync(at, "utf8"));
    c.job.outputSum = require("../skills/voiceoverfit/scripts/lib/cues").wholeSumOf(voice);
    // So does the sum it keeps of every file the clean wrote (`sums`), and
    // of itself, as a clean.json edited since vouches for nothing.
    c.sums = { ...c.sums, "voice.wav": c.job.outputSum };
    c.sums["clean.json"] = require("../skills/voiceoverfit/scripts/lib/out").sealOf(c, "clean.json");
    fs.writeFileSync(at, JSON.stringify(c));
  };
  const again = clean(c.voice, "clean-loud-hum-again", "--max-pause", "0", "--skip", "highpass,denoise,deess,compress", "--lufs", "-14");
  assert.ok(again.stdout.includes(humLine(again)), again.stdout);
  assert.notEqual(check(again.voice, "check-loud-hum-again").row("hum").status, "warn");
  const y = decode(again.voice);
  synth.addHum(y, { base: 50, level: 0.02, lines: [1, 2, 3] });
  synth.wav(again.voice, [y, y]);
  asWritten(again.voice);
  assert.match(check(again.voice, "check-loud-hum-again-2").md, /Mains hum is in the track after a `voiceoverfit clean` that did nothing but notch it: what is left needs the recording made again away from what hums\./);
  // A hum clean found none of: the same clean, at the loudness that clean gave it.
  const plain = synth.voice(23.5, spans, { seed: 103 });
  synth.addNoise(plain, { level: 0.0004, seed: 104 });
  const none = clean(write("no-hum-14.wav", plain), "clean-no-hum-14", "--lufs", "-14");
  const z = decode(none.voice);
  synth.addHum(z, { base: 50, level: 0.01, lines: [1, 2] });
  synth.wav(none.voice, [z, z]);
  asWritten(none.voice);
  assert.match(check(none.voice, "check-no-hum-14").md, /found none to notch out; the clean `\{"command":"clean","voice":"[^"`]*","max-pause":0,"skip":"highpass,denoise,deess,compress","lufs":-14\}` notches it out\./);
});

test("a file of more than two channels, a film's 5.1 with the voice and its hum in the centre, has its room and hum read as the same sound in stereo, through the same downmix as the scan's (rule 1, G27)", () => {
  const x = synth.voice(23.5, [[0.5, 2.6], [3.3, 5.8], [6.6, 8.1], [8.8, 11.4], [12.1, 14.2], [14.9, 17.4], [18.1, 19.6], [20.3, 22.8]], { seed: 105 });
  synth.addNoise(x, { level: 0.0006, seed: 106 });
  synth.addHum(x, { base: 60, level: 0.006, lines: [1, 3] });
  const mono = write("centre-mono.wav", x);
  const film = path.join(dir, "centre-51.wav");
  ffmpeg(["-i", mono, "-af", "pan=5.1|FC=c0", "-c:a", "pcm_s16le", film]);
  const stereo = check(mono, "check-centre-mono");
  const k = check(film, "check-centre-51");
  assert.match(k.row("room").found, /^-\d+ dBFS, \d+ dB under the voice$/);
  assert.match(k.row("hum").found, /^60 Hz hum with/);
  assert.ok(Math.abs(k.audio.room - stereo.audio.room) <= 3, `${k.audio.room} against ${stereo.audio.room}`);
});

test("steady notes on whole multiples of 50 Hz with none on 50 Hz itself are notched as a hum, and clean says --skip hum keeps them if they are music; a hum on its own fundamental with a quiet room gets no such note (rule 10, G22)", () => {
  const spans = [[0.5, 2.6], [3.3, 5.8], [6.6, 8.1], [8.8, 11.4], [12.1, 14.2], [14.9, 17.4], [18.1, 19.6], [20.3, 22.8]];
  const x = synth.voice(23.5, spans, { seed: 107 });
  synth.addNoise(x, { level: 0.0004, seed: 108 });
  synth.addHum(x, { base: 50, level: 0.006, lines: [2, 4, 6] });
  const c = clean(write("tuned-bed.wav", x), "clean-tuned-bed");
  assert.ok(c.stdout.includes(humLine(c)), c.stdout);
  assert.ok(c.notes.some((n) => /^Notes of music, or a machine's own lines, on whole multiples of 50 Hz read as a hum and are notched out with it: if what was notched is not a hum, run it again with --skip hum to keep it\.$/.test(n)), c.notes.join(" "));
  const y = synth.voice(23.5, spans, { seed: 107 });
  synth.addNoise(y, { level: 0.0004, seed: 108 });
  synth.addHum(y, { base: 50, level: 0.006, lines: [1, 2, 3] });
  const h = clean(write("plain-hum.wav", y), "clean-plain-hum");
  assert.ok(!h.notes.some((n) => /^Notes of music/.test(n)), h.notes.join(" "));
});

test("a voice held on one pitch near a multiple of 50 or 60 Hz, its lines under the speech alone, is no hum, in a take and in short line files looked at together (rule 10, rule 12, G22)", () => {
  // A sawtooth at one pitch through two vowel filters, syllable after
  // syllable, in groups `rest` seconds apart (the least, and how much more
  // at random).
  const robot = (seconds, pitch, { seed = 3, lead = 0.3, end = 0.4, rest = [0.3, 0.5] } = {}) => {
    let s = seed;
    const rnd = () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;
    const res = (f, q) => {
      const w = (2 * Math.PI * f) / 48000;
      const a = Math.sin(w) / (2 * q);
      const a0 = 1 + a;
      const [b0, b2, a1, a2] = [a / a0, -a / a0, (-2 * Math.cos(w)) / a0, (1 - a) / a0];
      let [x1, x2, y1, y2] = [0, 0, 0, 0];
      return (x) => {
        const y = b0 * x + b2 * x2 - a1 * y1 - a2 * y2;
        x2 = x1;
        x1 = x;
        y2 = y1;
        y1 = y;
        return y;
      };
    };
    const out = new Float32Array(Math.round(seconds * 48000));
    const vowels = [[730, 1090], [270, 2290], [530, 1840], [570, 840], [440, 1020]];
    for (let t = lead; t < seconds - end; ) {
      const syllables = 2 + Math.floor(rnd() * 5);
      for (let k = 0; k < syllables && t < seconds - end; k++) {
        const len = 0.14 + rnd() * 0.14;
        const [f1, f2] = vowels[Math.floor(rnd() * 5)];
        const [r1, r2] = [res(f1, 6), res(f2, 8)];
        const a = Math.round(t * 48000);
        const m = Math.min(Math.round(len * 48000), out.length - a);
        let ph = 0;
        for (let i = 0; i < m; i++) {
          ph = (ph + pitch / 48000) % 1;
          const src = 2 * ph - 1;
          out[a + i] += (r1(src) + 0.6 * r2(src)) * Math.sin(Math.PI * Math.min(1, (i / m) * 1.15)) ** 0.6;
        }
        t += len;
      }
      t += rest[1] ? rest[0] + rnd() * rest[1] : rest[0];
    }
    const top = out.reduce((p, v) => Math.max(p, Math.abs(v)), 0);
    return out.map((v) => (v * 0.5) / top);
  };
  for (const pitch of [100, 120]) {
    const k = check(write(`held-${pitch}.wav`, robot(25, pitch)), `check-held-${pitch}`);
    assert.equal(k.audio.hum, null, k.row("hum").found);
  }
  // Five line files of 2.6 s at 120 Hz, each too short to look in alone: its
  // lines on multiples of 60 Hz swing with its syllables over all of them.
  const at = path.join(dir, "held-lines");
  fs.mkdirSync(at, { recursive: true });
  for (let k = 0; k < 5; k++) {
    const x = robot(2.6, 120, { seed: 3 + k, lead: 0.1, end: 0.15, rest: [0.12, 0] });
    synth.addNoise(x, { level: 0.0005, seed: 91 + k });
    synth.wav(path.join(at, `0${k + 1}.wav`), [x]);
  }
  const f = fit(at, "fit-held-lines", "--cues", "0,4,8,12,16", "--length", "20");
  assert.equal(f.clean.hum, null, f.stdout);
  assert.doesNotMatch(f.stdout, /^\s*Hum /m);
});

test("a hum over most of a take, or one that ends part way, is no music: the room is read, the hum is notched and where it is heard is given (G20, C8)", () => {
  // Eleven stretches of 2.6 s with pauses of 0.7 s under the hum, then two
  // short ones with pauses of 0.5 s after it stops: the take's quietest 5 %
  // sits at the hum, and the two pauses after it, more than 6 dB under it,
  // lie together at the end, as a hum that stops part way leaves them.
  const spans = Array.from({ length: 11 }, (_, k) => [0.3 + 3.3 * k, 2.9 + 3.3 * k]);
  spans.push([36.4, 37.4], [37.9, 39.5]);
  const x = synth.voice(39.8, spans, { seed: 205 });
  synth.addNoise(x, { level: 0.0008, seed: 206 });
  synth.addHum(x, { base: 50, level: 0.006, lines: [1, 2, 3], from: 0, to: 35.9 });
  const file = write("hum-most.wav", x);
  const k = check(file, "check-hum-most");
  assert.equal(k.row("hum").status, "warn", k.row("hum").found);
  assert.match(k.row("hum").found, /in the pauses from 0\.00 s to 3\d\.\d+ s$/, k.row("hum").found);
  assert.doesNotMatch(k.row("room").found, /not measured/, k.row("room").found);
  const c = clean(file, "clean-hum-most", "--max-pause", "0");
  assert.ok(c.hum && c.hum.notched.length >= 2, JSON.stringify(c.hum));
  assert.equal(c.room.bed, undefined, JSON.stringify(c.room));
});

test("a hum found at once in a take's quiet stretches is given its place when the first or last of them does not hold it, and none when it runs through (G11, rule 10)", () => {
  // The hum comes on late in the first pause, which holds the room alone
  // in most of it; the five after it hold the hum, so the search of the
  // pauses finds it at once, and the first pause says where it starts.
  const spans = [[0.1, 2.5], [3.2, 5.4], [6.1, 8.2], [8.9, 11.0], [11.7, 13.7], [14.4, 16.5], [17.2, 19.9]];
  const take = (from) => {
    const x = synth.voice(20, spans, { seed: 207 });
    synth.addNoise(x, { level: 0.0002, seed: 208 });
    synth.addHum(x, { base: 60, level: 0.006, lines: [1, 2, 3], from });
    return x;
  };
  const a = check(write("found-part.wav", take(3.0)), "check-found-part");
  assert.match(a.row("hum").found, /in the pauses from 5\.\d+ s to 1[6-9]\.\d+ s$/, a.row("hum").found);
  const b = check(write("found-all.wav", take(0)), "check-found-all");
  assert.doesNotMatch(b.row("hum").found, /pauses from/, b.row("hum").found);
});

test("a hum that comes on part way in a take whose pauses are short is heard in the quiet stretches over the room, 0.02 s off their ends (rule 10, G11)", () => {
  // Stretches of 1.5 s with pauses of 0.27 s: 0.05 s off each end, as the
  // search of the room's own pauses takes, would leave each under the 0.2 s
  // a piece needs.
  const spans = [];
  for (let t = 0.3; t + 1.5 < 30; t += 1.5 + 0.27) spans.push([t, t + 1.5]);
  const x = synth.voice(spans[spans.length - 1][1] + 0.3, spans, { seed: 221 });
  synth.addNoise(x, { level: 0.0005, seed: 222 });
  synth.addHum(x, { base: 50, level: 0.004, lines: [1, 2, 3], from: 15 });
  const k = check(write("short-pauses-part.wav", x), "check-short-pauses-part");
  assert.match(k.row("hum").found, /^50 Hz hum with 3 lines \(.*\), at -\d+ dBFS, in the pauses from 1[5-7]\.\d+ s to (2[89]|3\d)\.\d+ s$/, k.row("hum").found);
});

test("the times of a hum under the speech of a long take are walked out from the block that held it, to the second (G11)", () => {
  const spans = [[0.2, 200]];
  const x = synth.voice(200.5, spans, { seed: 209 });
  synth.addNoise(x, { level: 0.0008, seed: 210 });
  synth.addHum(x, { base: 50, level: 0.008, lines: [1, 2, 3], from: 85, to: 115 });
  const k = check(write("long-part.wav", x), "check-long-part");
  const m = /under the speech from (\d+\.\d+) s to (\d+\.\d+) s/.exec(k.row("hum").found);
  assert.ok(m, k.row("hum").found);
  assert.ok(Math.abs(Number(m[1]) - 85) <= 2.5 && Math.abs(Number(m[2]) - 115) <= 2.5, k.row("hum").found);
});

test("a short gated line, a line of text to speech and what a clean made of a gated take have their hum not measured where no search could run, given as info, whatever this reading takes their silence for, and so does a fit of a gated take on one cue; none is given only where a search ran and heard none (rule 11, G12, G23, the v9 round, D24 of the v10 decisions)", () => {
  // Four words, three silent pauses: under 4 s of speech, a gate's silence.
  // The gate opens in 5 ms where the voice is over a threshold, holds 60 ms
  // and closes in 30 ms, so the voice falls away into its silence, which is
  // the room, and the hum is under the words alone.
  const spans = [[0.1, 0.9], [1.25, 2.05], [2.4, 3.2], [3.55, 4.35]];
  const x = synth.voice(4.5, spans, { seed: 211 });
  const key = Float32Array.from(x);
  synth.addNoise(x, { level: 0.001, seed: 212 });
  synth.addHum(x, { base: 50, level: 0.01, lines: [1, 2, 3] });
  const open = Array.from({ length: Math.floor(x.length / 480) }, (_, k) => Math.sqrt(key.subarray(k * 480, (k + 1) * 480).reduce((s, v) => s + v * v, 0) / 480) > 0.01);
  const held = open.map((_, k) => open.slice(Math.max(0, k - 5), k + 1).some(Boolean));
  let g = 0;
  for (let i = 0; i < x.length; i++) {
    g = held[Math.min(held.length - 1, Math.floor(i / 480))] ? Math.min(1, g + 1 / 240) : Math.max(0, g - 1 / 1440);
    x[i] *= g;
  }
  const k = check(write("gated-short.wav", x), "check-gated-short");
  assert.equal(k.row("room").found, "digital silence between the words, so no room can be heard in it");
  assert.match(k.row("hum").found, /^not measured/, k.row("hum").found);
  // A model's silence around a line of the same length: not measured too,
  // as info, since no search ran, whatever this reading takes the silence
  // for (D24 of the v10 decisions: it passed "none" over a silence it took
  // for a model's, which a gate's release that lets the voice fade makes as
  // well, over a mains hum under the words).
  const tts = synth.ttsLine(2.6, 0.25, 2.35);
  const ttsFile = write("tts-short.wav", tts);
  const t = check(ttsFile, "check-tts-short");
  assert.equal(t.row("hum").status, "info", t.row("hum").found);
  assert.match(t.row("hum").found, /^not measured/, t.row("hum").found);
  // Seven short words, a 50 Hz hum and a little noise under them, a gate's
  // digital silence between them, fitted on one cue: the fit's line lies on
  // that silence, which check of the fit's track cannot tell from a
  // model's, and its search finds no hum under under 2 s of speech: not
  // measured, as for the take, where it gave none (v9 round).
  const words = [];
  for (let at = 0.2; at + 0.3 <= 3.4; at += 0.55) words.push([at, at + 0.3]);
  const z = synth.voice(3.6, words, { seed: 73 });
  synth.addNoise(z, { level: 0.002, seed: 74 });
  synth.addHum(z, { base: 50, level: 0.008, lines: [1, 2, 3] });
  for (let i = 0; i < z.length; i++) if (!words.some(([a, b]) => i / 48000 >= a - 0.003 && i / 48000 < b + 0.04)) z[i] = 0;
  const gated = write("gated-words.wav", z);
  const kg = check(gated, "check-gated-words");
  assert.equal(kg.row("room").found, "digital silence between the words, so no room can be heard in it");
  assert.match(kg.row("hum").found, /^not measured/, kg.row("hum").found);
  const f = fit(gated, "fit-gated-words", "--cues", "0", "--length", "4");
  const kf = check(f.voice, "check-fit-gated-words");
  assert.equal(kf.row("room").status, "info", kf.row("room").found);
  assert.equal(kf.row("hum").status, "info", kf.row("hum").found);
  assert.match(kf.row("hum").found, /^not measured/);
  // What a clean made of the gated take, whose high-pass and compression
  // soften the gate's cut into a fade: not measured, where it passed "none"
  // over the 50 Hz hum still under its words (D24 of the v10 decisions,
  // item 15 of the v9 rechecks).
  const cg = path.join(dir, "clean-gated-words");
  assert.equal(run(["clean", gated, "--out", cg]).status, 0);
  const kc = check(path.join(cg, "voice.wav"), "check-clean-gated-words");
  assert.equal(kc.row("hum").status, "info", kc.row("hum").found);
  assert.match(kc.row("hum").found, /^not measured/, kc.row("hum").found);
  // CHECK.md's How it was measured says so.
  for (const md of [kf.md, kc.md, t.md]) {
    assert.ok(md.includes("None found there, what is left of a hum a fit notched out of a take with such a sound under the voice, or nothing to look in, is not measured, over digital silence too, whatever made it: none is given only where a search ran and heard none, also beside a hum a fit notched out, and a hum a fit notched out of only some of its line files, as its cues.json says, is not measured, or given at the level it is heard at, the others named."), md);
    assert.ok(md.includes("and in a fit's voice.wav under its lines, where what it listens to there holds 4 s of speech or more."), md);
    assert.doesNotMatch(md, /a model leaves|as a model's does/);
  }
  assert.equal(read(path.join(cg, "clean.json")).room.model, undefined);
  // Nor does a clean of the line of text to speech, whose silence this
  // reading takes for a model's: clean.json keeps no such guess, which
  // check gave "none" by (D24 of the v10 decisions).
  const ct = path.join(dir, "clean-tts-short");
  assert.equal(run(["clean", ttsFile, "--out", ct]).status, 0);
  assert.equal(read(path.join(ct, "clean.json")).room.model, undefined);
});

test("check's hum row gives as the reason no hum was measured that no pause is long enough to listen for one in and that under 4 s of speech is too little only where its own rows hold both, no pause of 0.25 s or more between the words, or inside a line of a fit's track, and under 4 s of speech as its voice row counts it, and not measured alone elsewhere, as the room row gives a room it does not measure; a fit says no more of line files none was looked for in where one holds such a pause, or where check reads 4 s of speech or more in them together (v9 round: check gave that reason beside a longest pause of 3.07 s, and beside 88 % of 5.02 s of speech)", () => {
  // Two sentences 0.4 s apart over a quiet room, 2.4 s of speech: the
  // room is read in that pause, too short a piece to listen for a hum in.
  const x = synth.addNoise(synth.voice(3.4, [[0.3, 1.5], [1.9, 3.1]], { seed: 223 }), { level: 0.0008, seed: 224 });
  const k = check(write("short-paused.wav", x), "check-short-paused");
  assert.match(k.row("pause").found, /^0\.(2[5-9]|[3-9]\d) s at /);
  assert.equal(k.row("hum").status, "info", k.row("hum").found);
  assert.equal(k.row("hum").found, "not measured");
  // Words with no pause between them: the reason holds, and is given.
  const y = synth.addNoise(synth.voice(2.6, [[0.1, 2.5]], { seed: 225 }), { level: 0.0008, seed: 226 });
  const n = check(write("short-unpaused.wav", y), "check-short-unpaused");
  assert.equal(n.row("hum").found, "not measured: no pause is long enough to listen for a hum in, and under 4 s of speech is too little to tell one from the voice's own lines");
  // 3.5 s of words with no pause, with a recorder's near silence at -85
  // dBFS for 1.5 s before and after them, which is no part of the sound:
  // the voice row gives 97 % of its sound as speech, the near silence left
  // out, as the code counts it, and the reason holds, 3.5 s of speech and
  // no pause (v10 round: the row said 97 % of the track, and the speech was
  // counted as 97 % of its 6.6 s, which dropped the reason).
  const words = synth.addNoise(synth.voice(3.6, [[0.05, 3.55]], { seed: 251 }), { level: 0.0015, seed: 252 });
  const z = new Float32Array(Math.round(6.6 * 48000));
  const rnd = synth.random(253);
  for (let i = 0; i < z.length; i++) z[i] = 10 ** (-85 / 20) * Math.sqrt(3) * (rnd() * 2 - 1);
  z.set(words, Math.round(1.5 * 48000));
  const e = check(write("short-near-ends.wav", z), "check-short-near-ends");
  assert.match(e.row("speech").found, /^9\d % of the track's sound is speech, in 1 stretch; the near silence at its ends is left out$/);
  // A room 15 dB louder before the first word, the reading with one room
  // there giving the speech: that share counts every frame, near silence
  // too, and is of all of the track, where the row called 67 % of it 67 %
  // of its sound with the near silence left out (v10 round).
  const body = synth.voice(30, [[6, 11], [13, 17.4], [19.4, 24], [26, 29.2]], { seed: 291 });
  synth.addPink(body, { level: 0.001, seed: 292 });
  const fan = synth.addPink(new Float32Array(5 * 48000), { level: 0.006, seed: 293 });
  for (let i = 0; i < fan.length; i++) body[i] += fan[i];
  const ends = new Float32Array(body.length + 3 * 48000);
  const hiss = synth.random(294);
  for (let i = 0; i < ends.length; i++) ends[i] = 10 ** (-85 / 20) * Math.sqrt(3) * (hiss() * 2 - 1);
  ends.set(body, 1.5 * 48000);
  const louder = check(write("louder-start-near-ends.wav", ends), "check-louder-start-near-ends");
  assert.match(louder.row("speech").found, /^\d+ % of the track is speech, in \d+ stretch(es)?$/, louder.row("speech").found);
  assert.ok(Math.abs(louder.audio.speechShare * 100 - Number(louder.row("speech").found.split(" ")[0])) <= 1, louder.row("speech").found);
  assert.equal(e.row("pause").found, "no pause between words");
  assert.equal(e.row("hum").found, "not measured: no pause is long enough to listen for a hum in, and under 4 s of speech is too little to tell one from the voice's own lines");
  assert.match(n.row("speech").found, /^\d+ % of the track is speech, in 1 stretch$/);
  // As line files, under 4 s of speech together: the fit says none was
  // looked for in them, and why only where neither holds such a pause.
  const lines = path.join(dir, "short-paused-lines");
  fs.mkdirSync(lines, { recursive: true });
  synth.wav(path.join(lines, "01.wav"), [synth.addNoise(synth.voice(1.6, [[0.05, 0.6], [1.0, 1.55]], { seed: 227 }), { level: 0.0008, seed: 228 })]);
  synth.wav(path.join(lines, "02.wav"), [synth.addNoise(synth.voice(1.6, [[0.05, 1.55]], { seed: 229 }), { level: 0.0008, seed: 230 })]);
  const f = fit(lines, "fit-short-paused-lines", "--cues", "0,3", "--length", "6");
  assert.ok(f.notes.includes("Line files 01.wav and 02.wav: no hum was looked for in them."), f.notes.join("\n"));
  assert.ok(!f.notes.some((note) => /long enough to look for a hum in/.test(note)), f.notes.join("\n"));
  // Line files with near silence at their ends, which is no part of their
  // sound, no pause and 3.8 s of speech together, as check counts it: the
  // reason holds and is given (v10 round: each one's share was taken of
  // all of its length, which counted over 4 s and dropped the reason).
  const near = path.join(dir, "short-near-lines");
  fs.mkdirSync(near, { recursive: true });
  for (const [name, seed] of [["01.wav", 261], ["02.wav", 263]]) {
    const words = synth.addNoise(synth.voice(2.0, [[0.05, 1.95]], { seed }), { level: 0.0015, seed: seed + 1 });
    const w = new Float32Array(Math.round(4.0 * 48000));
    const noise = synth.random(seed + 2);
    for (let i = 0; i < w.length; i++) w[i] = 10 ** (-85 / 20) * Math.sqrt(3) * (noise() * 2 - 1);
    w.set(words, Math.round(1.0 * 48000));
    synth.wav(path.join(near, name), [w]);
  }
  const k1 = check(path.join(near, "01.wav"), "check-short-near-01");
  assert.match(k1.row("speech").found, /^9\d % of the track's sound is speech, in 1 stretch; the near silence at its ends is left out$/);
  assert.match(k1.row("hum").found, /^not measured: no pause is long enough to listen for a hum in/);
  const g = fit(near, "fit-short-near-lines", "--cues", "0,5", "--length", "10");
  assert.ok(g.notes.includes("Line files 01.wav and 02.wav: none has a pause long enough to look for a hum in, and together they hold under 4 s of speech, too little to tell a hum from the voice's own lines, so none was looked for."), g.notes.join("\n"));
  // Two lines of text to speech fitted on two cues, no pause inside either
  // and under 4 s of speech: the reason is given, of the pauses inside a
  // line, the gap between them of over 2 s being the fit's.
  const tts = path.join(dir, "short-tts-lines");
  fs.mkdirSync(tts, { recursive: true });
  synth.wav(path.join(tts, "01.wav"), [synth.ttsLine(2.2, 0.25, 1.95, { seed: 31 })]);
  synth.wav(path.join(tts, "02.wav"), [synth.ttsLine(2.2, 0.25, 1.95, { seed: 32 })]);
  const t = fit(tts, "fit-short-tts-lines", "--cues", "0,4", "--length", "8");
  const kt = check(t.voice, "check-fit-short-tts-lines");
  assert.match(kt.row("pause").found, /, a gap between lines where the fit placed them$/);
  assert.equal(kt.row("hum").found, "not measured: no pause inside a line is long enough to listen for a hum in, and under 4 s of speech is too little to tell one from the voice's own lines");
});

test("a hum the search under the speech in blocks finds, in a dense take where it comes on part way, is notched on its first three lines whether each stood out or not, as one found under the speech at once is (rule 10, G25 through the blocks)", () => {
  const x = synth.voice(30, [[0.3, 29.7]], { seed: 381 });
  synth.humPart(x, { base: 50, lines: [1], level: 0.01, from: 20, to: 30 });
  synth.addNoise(x, { level: 0.002, seed: 382 });
  const c = clean(write("blocks-hum.wav", x), "clean-blocks-hum");
  assert.equal(c.hum.part.words, true, JSON.stringify(c.hum.part));
  assert.deepEqual(c.hum.notched.map(Math.round), [50, 100, 150]);
  assert.ok(c.steps.some((s) => /^Notched out the 50 Hz hum \(3 lines from 50 to 150 Hz, of which under the speech only /.test(s)), c.steps.join(" "));
});

test("a hum found over short line files looked at together is heard under their speech, where the voice hides all but its strongest lines, and is notched on its first three lines (rule 12, G25 over line files)", async () => {
  const { analyse, settings } = require("../skills/voiceoverfit/scripts/lib/clean");
  const { humAcross } = require("../skills/voiceoverfit/scripts/lib/voice-fit");
  const reads = [];
  for (let n = 0; n < 5; n++) {
    const y = synth.voice(2.5, [[0.1, 2.4]], { seed: 391 + n });
    synth.addHum(y, { base: 50, lines: [1, 2], level: 0.01 });
    synth.addNoise(y, { level: 0.002, seed: 401 + n });
    reads.push(await analyse(write(`words-lines-0${n + 1}.wav`, y)));
  }
  const across = await humAcross(reads);
  assert.ok(across && across.together && across.hum, JSON.stringify(across && { together: across.together, looked: across.looked }));
  assert.equal(across.hum.words, true);
  const st = settings({ ...reads[0], hum: { ...across.hum, found: true } }, { fit: true });
  assert.deepEqual(st.notches.map(Math.round), [50, 100, 150]);
});

test("a real hum under a room within 30 dB of the voice gets the note that notes of music on the mains' multiples read as a hum, since such a room may be music, and --skip hum keeps them (rule 13, G22)", () => {
  const x = synth.voice(16, [[0.5, 3.0], [3.8, 6.4], [7.2, 9.9], [10.7, 13.1], [13.9, 15.6]], { seed: 411 });
  synth.addNoise(x, { level: 0.012, seed: 412 });
  synth.addHum(x, { base: 50, lines: [1, 2, 3], level: 0.03 });
  const c = clean(write("hum-loud-room.wav", x), "clean-hum-loud-room");
  assert.ok(c.hum && c.hum.notched.length, JSON.stringify(c.hum));
  assert.ok(c.notes.some((n) => /^Notes of music, or a machine's own lines, on whole multiples of 50 Hz read as a hum and are notched out with it/.test(n)), c.notes.join("\n"));
});

test("a hum that comes on part way over a room whose noise is taken down, which can read as the louder part of a room that changes level, is notched, and clean.json says nothing of the room changing level, so check of what clean made gives no fix for a room learned in one part (rule 15, the twelfth fix round)", () => {
  // LONG's sentences over a room about 46 dB under the voice, a 50 Hz hum
  // at about -44 dBFS from 25 s on, as the part-way fixture of G4 has it.
  const x = synth.voice(40, LONG, { seed: 61 });
  synth.addNoise(x, { level: 0.001, seed: 62 });
  synth.humPart(x, { from: 25, base: 50, level: 0.006, lines: [1, 2, 3] });
  const c = clean(write("hum-from25-room.wav", x), "clean-hum-from25-room");
  assert.ok(c.hum && c.hum.part && c.hum.notched.length >= 2, JSON.stringify(c.hum));
  assert.ok(c.denoise, JSON.stringify(c.steps));
  assert.equal(c.room.changesAt, undefined, JSON.stringify(c.room));
});

test("check of a fit's voice.wav gives its hum none only from a search that counts: under the lines only where what it listened to held 4 s of speech or more, and beside a hum the fit notched out only where a search ran, else not measured, as info; and the fit names every line file no search heard, one whose silence the reading takes for a model's among them (rule 11, rule 12, D24 of the v10 decisions, v10 round: two gated line files with 1.4 s of words each over a 50 Hz hum passed none, and the note named the one whose gate shut at once alone, and a squeezed hummed line no search listened in passed none beside the fit's notch)", () => {
  // Two line files of four words each over a 50 Hz hum and a little
  // noise, a gate's digital silence between the words: 01's gate lets the
  // voice fade into its silence over 15 ms, as a model's words do, 02's
  // shuts at once.
  const gate = (x, key, tau) => {
    const open = Array.from({ length: Math.floor(x.length / 480) }, (_, k) => Math.sqrt(key.subarray(k * 480, (k + 1) * 480).reduce((s, v) => s + v * v, 0) / 480) > 0.01);
    const held = open.map((_, k) => open.slice(Math.max(0, k - 5), k + 1).some(Boolean));
    const fall = Math.exp(-1 / (48 * tau));
    let g = 0;
    for (let i = 0; i < x.length; i++) {
      g = held[Math.min(held.length - 1, Math.floor(i / 480))] ? Math.min(1, Math.max(g, 1e-4) * 1.05) : g * fall;
      if (g < 1e-4) g = 0;
      x[i] *= g;
    }
    return x;
  };
  const files = path.join(dir, "gated-hum-files");
  fs.mkdirSync(files, { recursive: true });
  for (const [name, seed, tau] of [["01.wav", 231, 15], ["02.wav", 233, 0.4]]) {
    const x = synth.voice(3.5, [[0.2, 0.75], [1.1, 1.6], [1.95, 2.5], [2.85, 3.3]], { seed });
    const key = Float32Array.from(x);
    synth.addNoise(x, { level: 0.001, seed: seed + 1 });
    synth.addHum(x, { base: 50, level: 0.004, lines: [1, 2, 3] });
    synth.wav(path.join(files, name), [gate(x, key, tau)]);
  }
  const f = fit(files, "fit-gated-hum-files", "--cues", "0,5", "--length", "10");
  assert.ok(f.notes.includes("Line files 01.wav and 02.wav: no hum was looked for in them."), f.notes.join("\n"));
  const kf = check(f.voice, "check-fit-gated-hum-files");
  assert.equal(kf.row("room").found, "digital silence between the words, so no room can be heard in it");
  assert.equal(kf.row("hum").status, "info", kf.row("hum").found);
  assert.match(kf.row("hum").found, /^not measured/, kf.row("hum").found);
  // A line of words with no pause over a 50 Hz hum, squeezed into 4 s: the
  // fit notched the hum it found in the take, and its track holds under 4
  // s of speech, too little to listen in.
  const x = synth.voice(4.5, [[0.1, 4.4]], { seed: 241 });
  synth.addNoise(x, { level: 0.0005, seed: 242 });
  synth.addHum(x, { base: 50, level: 0.02, lines: [1, 2, 3] });
  const s = fit(write("squeezed-hum.wav", x), "fit-squeezed-hum", "--cues", "0", "--length", "4");
  assert.equal(s.before.hum.notched, true, JSON.stringify(s.before));
  const ks = check(s.voice, "check-fit-squeezed-hum");
  assert.equal(ks.row("hum").status, "info", ks.row("hum").found);
  assert.equal(ks.row("hum").found, "not measured: the fit notched out the 50 Hz hum it found in the take");
  // The fit's own reports give that hum as check of its voice.wav does, not
  // measured, the notch a step (D27 of the v11 decisions, where its hum row
  // and summary said notched out).
  assert.equal(s.hum.afterNotMeasured, true, JSON.stringify(s.hum));
  assert.match(s.md, /\| 50 Hz hum \| -\d+ dBFS \| not measured \|/);
  assert.match(s.stdout, /Hum {6}50 Hz, notched, not measured after\n/);
  assert.match(s.md, /Cleaned the voice: [^\n]*notched out the 50 Hz hum/);
});

test("a hum found over line files together is said as what the fit did: notched out of the files it was looked for in, which the step and the summary name and cues.json keeps, the file a search over them leaves out said to keep it, and check of the fit's track gives the hum as not measured, naming that file, where it passed none (D28 of the v11 decisions)", () => {
  // Two line files of 2.4 s of words with no pause over a 50 Hz hum, too
  // short to look in alone and 4.8 s of speech together, and a third over
  // the same hum whose gate lets the voice fade into its silence over 15
  // ms, as a model's words do, which that search leaves out.
  const gate = (x, key, tau) => {
    const open = Array.from({ length: Math.floor(x.length / 480) }, (_, k) => Math.sqrt(key.subarray(k * 480, (k + 1) * 480).reduce((t, v) => t + v * v, 0) / 480) > 0.01);
    const held = open.map((_, k) => open.slice(Math.max(0, k - 5), k + 1).some(Boolean));
    const fall = Math.exp(-1 / (48 * tau));
    let g = 0;
    for (let i = 0; i < x.length; i++) {
      g = held[Math.min(held.length - 1, Math.floor(i / 480))] ? Math.min(1, Math.max(g, 1e-4) * 1.05) : g * fall;
      if (g < 1e-4) g = 0;
      x[i] *= g;
    }
    return x;
  };
  const files = path.join(dir, "d28-lines");
  fs.mkdirSync(files, { recursive: true });
  for (const [name, seed] of [["01.wav", 251], ["02.wav", 253]]) synth.wav(path.join(files, name), [synth.addHum(synth.addNoise(synth.voice(2.5, [[0.05, 2.45]], { seed }), { level: 0.0004, seed: seed + 1 }), { base: 50, level: 0.007, lines: [1, 2, 3] })]);
  const g = synth.voice(3.5, [[0.2, 0.75], [1.1, 1.6], [1.95, 2.5], [2.85, 3.3]], { seed: 231 });
  const key = Float32Array.from(g);
  synth.addNoise(g, { level: 0.001, seed: 232 });
  synth.addHum(g, { base: 50, level: 0.004, lines: [1, 2, 3] });
  synth.wav(path.join(files, "03.wav"), [gate(g, key, 15)]);
  const f = fit(files, "fit-d28-lines", "--cues", "0,4,8", "--length", "12");
  assert.equal(f.clean.hum, "50 Hz", JSON.stringify(f.clean));
  assert.deepEqual(f.clean.humLines, [1, 2], JSON.stringify(f.clean));
  assert.match(f.md, /Cleaned the voice: [^\n]*notched out the 50 Hz hum in line files 01\\\.wav and 02\\\.wav;/);
  assert.match(f.stdout, /Hum {6}50 Hz, found over line files 01\.wav and 02\.wav together, notched out of them, not measured after\n/);
  assert.ok(f.notes.includes("Line file 03.wav: no hum was looked for in it, and the hum found in the others was not notched out of it."), f.notes.join("\n"));
  const k = check(f.voice, "check-fit-d28-lines");
  assert.equal(k.row("hum").status, "info", k.row("hum").found);
  assert.equal(k.row("hum").found, "not measured: the fit notched out the 50 Hz hum it found in the line files, but not out of line file 03.wav");
  assert.deepEqual(k.row("hum").unnotched, [3]);
  assert.equal(f.hum.afterNotMeasured, true, JSON.stringify(f.hum));
  // A line file left out whose name check will not write as it is, as a |
  // would end a cell of CHECK.md's table, is named by its line (v11 round,
  // item 6 of its first rechecks: no test held that guard).
  const odd = path.join(dir, "d28-odd");
  fs.mkdirSync(odd, { recursive: true });
  for (const [from, to] of [["01.wav", "01.wav"], ["02.wav", "02.wav"], ["03.wav", "03 | pass | x.wav"]]) fs.copyFileSync(path.join(files, from), path.join(odd, to));
  const fo = fit(odd, "fit-d28-odd", "--cues", "0,4,8", "--length", "12");
  assert.deepEqual(fo.clean.humLines, [1, 2], JSON.stringify(fo.clean));
  assert.equal(check(fo.voice, "check-fit-d28-odd").row("hum").found, "not measured: the fit notched out the 50 Hz hum it found in the line files, but not out of the file of line 3");
  // Notched out of every line file, the step, the summary and check say no
  // more than before, and cues.json keeps no lines.
  const all = path.join(dir, "d28-all");
  fs.mkdirSync(all, { recursive: true });
  for (const n of ["01.wav", "02.wav"]) fs.copyFileSync(path.join(files, n), path.join(all, n));
  const a = fit(all, "fit-d28-all", "--cues", "0,4", "--length", "8");
  assert.equal(a.clean.humLines, undefined, JSON.stringify(a.clean));
  assert.match(a.md, /Cleaned the voice: [^\n]*notched out the 50 Hz hum;/);
  assert.doesNotMatch(a.md, /notched out the 50 Hz hum in line/);
});

test("line files on two mains, one hummed at 50 Hz and one at 60 Hz, have each hum's step name the files it was notched out of where it was not all of them, the summary give both hums and check's reading after with the base it hears, cues.json keep both, and check of the fit's track give the hum as not measured naming a file left out, where the step named both files under the last one's hum, the summary gave check's trace of the 60 Hz hum as the 50 Hz hum's level after and check named the 60 Hz hum alone; and a line file left out beside one whose own search found the hum is told that hum was not notched out of it (v11 round, items 0 and 1 of its first rechecks)", () => {
  const gate = (x, key, tau) => {
    const open = Array.from({ length: Math.floor(x.length / 480) }, (_, k) => Math.sqrt(key.subarray(k * 480, (k + 1) * 480).reduce((t, v) => t + v * v, 0) / 480) > 0.01);
    const held = open.map((_, k) => open.slice(Math.max(0, k - 5), k + 1).some(Boolean));
    const fall = Math.exp(-1 / (48 * tau));
    let g = 0;
    for (let i = 0; i < x.length; i++) {
      g = held[Math.min(held.length - 1, Math.floor(i / 480))] ? Math.min(1, Math.max(g, 1e-4) * 1.05) : g * fall;
      if (g < 1e-4) g = 0;
      x[i] *= g;
    }
    return x;
  };
  // Three sentences with pauses over a 50 Hz hum, and three over a 60 Hz
  // one, each found in its own pauses, whose upper lines leave a trace of
  // it after the notches; and a gated line over a 50 Hz hum whose voice
  // fades into the gate's silence as a model's words do, which no search
  // looks in.
  const hummed = (base, seed) => synth.addHum(synth.addNoise(synth.voice(8, [[0.3, 2.4], [3.1, 5.2], [5.9, 7.7]], { seed }), { level: 0.0004, seed: seed + 1 }), { base, level: 0.02, lines: [1, 2, 3, 5, 7] });
  const g = synth.voice(3.5, [[0.2, 0.75], [1.1, 1.6], [1.95, 2.5], [2.85, 3.3]], { seed: 231 });
  const key = Float32Array.from(g);
  synth.addNoise(g, { level: 0.001, seed: 232 });
  synth.addHum(g, { base: 50, level: 0.004, lines: [1, 2, 3] });
  const gated = gate(g, key, 15);
  const folder = (name, files) => {
    const at = path.join(dir, name);
    fs.mkdirSync(at, { recursive: true });
    for (const [file, x] of files) synth.wav(path.join(at, file), [x]);
    return at;
  };
  const f = fit(folder("two-mains", [["01.wav", hummed(50, 271)], ["02.wav", hummed(60, 273)], ["03.wav", gated]]), "fit-two-mains", "--cues", "0,10,20", "--length", "30");
  assert.equal(f.clean.hum, "50 and 60 Hz", JSON.stringify(f.clean));
  assert.deepEqual(f.clean.humLines, [1, 2], JSON.stringify(f.clean));
  assert.match(f.md, /Cleaned the voice: [^\n]*notched out the 50 Hz hum in line file 01\\\.wav/);
  assert.match(f.md, /Cleaned the voice: [^\n]*notched out the 60 Hz hum in line file 02\\\.wav/);
  assert.doesNotMatch(f.md, /hum in line files 01\.wav and 02\.wav/);
  assert.ok(f.notes.includes("Line file 03.wav: no hum was looked for in it, and the hums found in the others were not notched out of it."), f.notes.join("\n"));
  // A trace of a hum after the notches is not measured beside a file left
  // out, where it passed; a hum check warns of stays its warning, its level
  // after said with its base.
  const k = check(f.voice, "check-two-mains");
  const left = k.audio.hum && Number.isFinite(k.audio.hum.level) ? k.audio.hum : null;
  if (k.row("hum").status === "warn") {
    assert.equal(f.hum.afterBase, left.base, JSON.stringify(f.hum));
    assert.match(f.stdout, new RegExp(`Hum {6}50 and 60 Hz, notched out of line files 01\\.wav and 02\\.wav, the ${left.base} Hz hum at ${Math.round(left.level)} dBFS after\n`));
  } else {
    assert.equal(k.row("hum").status, "info", k.row("hum").found);
    assert.equal(k.row("hum").found, "not measured: the fit notched out the 50 and 60 Hz hums it found in the line files, but not out of line file 03.wav");
    assert.equal(f.hum.afterNotMeasured, true, JSON.stringify(f.hum));
    assert.match(f.stdout, /Hum {6}50 and 60 Hz, notched out of line files 01\.wav and 02\.wav, not measured after\n/);
  }
  // Notched out of both: each hum's step as it was, cues.json keeping no
  // lines, and the summary giving what check of voice.wav reads after, with
  // the base of a hum it hears.
  // Notched out of both, each hum out of one: each step names its file,
  // where both named none and read as if each hum was notched out of every
  // line file (v12 round, items 5 and 9 of the v11 second rechecks).
  const a = fit(folder("two-mains-all", [["01.wav", hummed(50, 271)], ["02.wav", hummed(60, 273)]]), "fit-two-mains-all", "--cues", "0,10", "--length", "20");
  assert.equal(a.clean.hum, "50 and 60 Hz", JSON.stringify(a.clean));
  assert.equal(a.clean.humLines, undefined, JSON.stringify(a.clean));
  assert.match(a.md, /notched out the 50 Hz hum in line file 01\\\.wav[;.]/);
  assert.match(a.md, /notched out the 60 Hz hum in line file 02\\\.wav[;.]/);
  const ka = check(a.voice, "check-two-mains-all");
  const heard = ka.audio.hum && Number.isFinite(ka.audio.hum.level) ? ka.audio.hum : null;
  if (heard) {
    assert.equal(a.hum.afterBase, heard.base, JSON.stringify(a.hum));
    assert.match(a.stdout, new RegExp(`Hum {6}50 and 60 Hz, notched, the ${heard.base} Hz hum at ${Math.round(heard.level)} dBFS after\n`));
    assert.match(ka.row("hum").found, new RegExp(`${heard.base} Hz hum`));
  } else if (/^none/.test(ka.row("hum").found)) {
    assert.equal(ka.row("hum").found, "none: the fit notched out the 50 and 60 Hz hums it found in the line files");
    assert.match(a.stdout, /Hum {6}50 and 60 Hz, notched out\n/);
  } else assert.match(a.stdout, /Hum {6}50 and 60 Hz, notched, not measured after\n/);
  // A line file left out beside one whose own search found the hum.
  const one = fit(folder("one-hummed", [["01.wav", hummed(50, 271)], ["02.wav", gated]]), "fit-one-hummed", "--cues", "0,10", "--length", "14");
  assert.deepEqual(one.clean.humLines, [1], JSON.stringify(one.clean));
  assert.ok(one.notes.includes("Line file 02.wav: no hum was looked for in it, and the hum found in the other line file was not notched out of it."), one.notes.join("\n"));
  assert.equal(check(one.voice, "check-one-hummed").row("hum").found, "not measured: the fit notched out the 50 Hz hum it found in the line files, but not out of line file 02.wav");
  // A file too short to look in alone, given the first file's 60 Hz hum
  // beside a file whose own search found a 50 Hz one: each step names its
  // files, and a note names the short file and whose hum it was given, as
  // its own can be the other mains', where nothing said which line that
  // was (v12 round, item 16 of the v11 second rechecks).
  const short = synth.addHum(synth.addNoise(synth.voice(2.5, [[0.05, 2.45]], { seed: 275 }), { level: 0.0004, seed: 276 }), { base: 50, level: 0.007, lines: [1, 2, 3] });
  const m5 = fit(folder("two-mains-short", [["01.wav", hummed(60, 273)], ["02.wav", hummed(50, 271)], ["03.wav", short]]), "fit-two-mains-short", "--cues", "0,10,20", "--length", "26");
  assert.equal(m5.clean.hum, "50 and 60 Hz", JSON.stringify(m5.clean));
  assert.match(m5.md, /notched out the 50 Hz hum in line file 02\\\.wav[;.]/);
  assert.match(m5.md, /notched out the 60 Hz hum in line files 01\\\.wav and 03\\\.wav[;.]/);
  assert.ok(m5.notes.includes("Line file 03.wav: no hum was looked for in it alone, as it is too short, and it was given the 60 Hz hum found in line file 01.wav, while the line files hold hums on 50 and 60 Hz: a hum of its own can be the other one and stay in its line."), m5.notes.join("\n"));
  // On one mains, a short file given another's hum gets no such note.
  const m1 = fit(folder("one-mains-short", [["01.wav", hummed(50, 271)], ["02.wav", short]]), "fit-one-mains-short", "--cues", "0,10", "--length", "16");
  assert.ok(!m1.notes.some((n) => /looked for in it alone/.test(n)), m1.notes.join("\n"));
  // Line files no hum was notched out of, whose hum check hears in the
  // fit's track: the row gives its level and names them, and the fix says
  // what cues.json says, the fit notched none out of them, naming no cause,
  // where it called that hum what the fit's notches left of a louder one
  // and sent it to be recorded again (D30 of the v12 decisions).
  const loud = (seed) => {
    const x = synth.voice(3.5, [[0.2, 0.75], [1.1, 1.6], [1.95, 2.5], [2.85, 3.3]], { seed });
    const k = Float32Array.from(x);
    synth.addNoise(x, { level: 0.001, seed: seed + 1 });
    synth.addHum(x, { base: 50, level: 0.01, lines: [1, 2, 3] });
    return gate(x, k, 15);
  };
  const some = fit(folder("some-hummed", [["01.wav", hummed(50, 271)], ["02.wav", loud(231)], ["03.wav", loud(233)], ["04.wav", loud(235)]]), "fit-some-hummed", "--cues", "0,10,15,20", "--length", "25");
  assert.deepEqual(some.clean.humLines, [1], JSON.stringify(some.clean));
  const ks = check(some.voice, "check-some-hummed");
  assert.equal(ks.row("hum").status, "warn", ks.row("hum").found);
  assert.match(ks.row("hum").found, /^50 Hz hum with \d lines \([^)]*\), at -\d+ dBFS; the fit notched out the 50 Hz hum it found in the line files, but not out of line files 02\.wav, 03\.wav and 04\.wav$/);
  assert.deepEqual(ks.row("hum").unnotched, [2, 3, 4]);
  assert.ok(ks.md.includes(`- Mains hum is in the track, and the fit notched none out of line files 02\\.wav, 03\\.wav and 04\\.wav, as its cues.json says; the clean ${params({ command: "clean", voice: some.voice, "max-pause": 0, skip: "highpass,denoise,deess,compress" })} notches it out with nothing else done again.`), ks.md);
  assert.doesNotMatch(ks.md, /louder hum|recording made again/);
  assert.ok(ks.md.includes("a hum a fit notched out of only some of its line files, as its cues.json says, is not measured, or given at the level it is heard at, the others named."), ks.md);
  // A trace passes but beside such line files, as the row gives it there
  // (v12 third round, item 8 of the v12 second rechecks).
  assert.ok(ks.md.includes("and a hum 50 dB or more under the voice passes, a trace of one after the notches included, but beside line files a fit's cues.json says it notched none out of, where it is not measured."), ks.md);
});

test("a take over a 50 Hz hum and a quieter 60 Hz one, whose clean and fit notch the 50 Hz hum and leave the other, has the 60 Hz hum check hears after given with its base in the clean's summary, VOICE.md and clean.json and in the fit's VOICE.md, as the fit's summary and cues.json give it, where those gave check's 60 Hz hum as the 50 Hz hum's level after (v11 round, beside item 0 of its first rechecks)", () => {
  const x = synth.voice(12, [[0.5, 3.6], [4.5, 7.4], [8.4, 11.6]], { seed: 91 });
  synth.addNoise(x, { level: 0.0005, seed: 92 });
  synth.addHum(x, { base: 50, level: 0.02, lines: [1, 2, 3] });
  synth.addHum(x, { base: 60, level: 0.006, lines: [1, 2, 3] });
  const file = write("two-hums.wav", x);
  const k = clean(file, "clean-two-hums");
  assert.equal(k.hum.base, 50, JSON.stringify(k.hum));
  const kc = check(k.voice, "check-clean-two-hums");
  assert.equal(kc.audio.hum.base, 60, kc.row("hum").found);
  const at = Math.round(kc.audio.hum.level);
  assert.equal(k.hum.afterBase, 60, JSON.stringify(k.hum));
  assert.match(k.stdout, new RegExp(`Hum {5}50 Hz, notched, the 60 Hz hum at ${at} dBFS after\n`));
  assert.match(fs.readFileSync(path.join(dir, "clean-two-hums", "VOICE.md"), "utf8"), new RegExp(`\\| 50 Hz hum \\| -\\d+ dBFS \\| 60 Hz hum at ${at} dBFS \\|`));
  // Check's fix names the hum it hears beside the one notched, no residue
  // of those notches, where it called it what the notches left of a louder
  // hum.
  assert.equal(kc.row("hum").status, "warn", kc.row("hum").found);
  assert.match(kc.md, /Mains hum is in the track after `voiceoverfit clean` cleaned it, a 60 Hz hum where it notched out the 50 Hz one; the clean `[^`]+` notches it out with nothing else done again\./);
  assert.doesNotMatch(kc.md, /louder hum/);
  const f = fit(file, "fit-two-hums", "--cues", "0", "--length", "13");
  const fc = check(f.voice, "check-fit-two-hums");
  assert.equal(fc.audio.hum.base, 60, fc.row("hum").found);
  const fat = Math.round(fc.audio.hum.level);
  assert.equal(f.hum.afterBase, 60, JSON.stringify(f.hum));
  assert.match(f.stdout, new RegExp(`Hum {6}50 Hz, notched, the 60 Hz hum at ${fat} dBFS after\n`));
  assert.match(f.md, new RegExp(`\\| 50 Hz hum \\| -\\d+ dBFS \\| 60 Hz hum at ${fat} dBFS \\|`));
  assert.equal(fc.row("hum").status, "warn", fc.row("hum").found);
  assert.match(fc.md, /Mains hum is in the track after the fit cleaned it, a 60 Hz hum where it notched out the 50 Hz one; the clean `[^`]+` notches it out with nothing else done again\./);
  // The 60 Hz hum 50 dB or more under the voice after passes as a hum, no
  // trace of the notches, which were the 50 Hz hum's alone, where check
  // passed it as a trace of the 60 Hz hum after the notches.
  const y = synth.voice(12, [[0.5, 3.6], [4.5, 7.4], [8.4, 11.6]], { seed: 91 });
  synth.addNoise(y, { level: 0.0005, seed: 92 });
  synth.addHum(y, { base: 50, level: 0.02, lines: [1, 2, 3] });
  synth.addHum(y, { base: 60, level: 0.0003, lines: [1, 2, 3] });
  const quiet = write("two-hums-quiet.wav", y);
  for (const made of [clean(quiet, "clean-two-hums-quiet"), fit(quiet, "fit-two-hums-quiet", "--cues", "0", "--length", "13")]) {
    const q = check(made.voice, `check-${path.basename(path.dirname(made.voice))}`);
    assert.equal(q.audio.hum.base, 60, q.row("hum").found);
    assert.equal(q.row("hum").status, "pass", q.row("hum").found);
    assert.match(q.row("hum").found, /^60 Hz hum, at -\d+ dBFS, \d+ dB under the voice$/);
    assert.match(made.stdout, new RegExp(`Hum {5,6}50 Hz, notched, the 60 Hz hum at ${Math.round(q.audio.hum.level)} dBFS after\n`));
  }
});

test("a take no hum search listened in, a gate's four words over a 50 Hz hum or 3 s of words with no pause, has that said in the note of a fit of it and of a clean of it, as a fit says it of line files, with why only where no pause of 0.25 s or more lies between its words, and with --skip hum nothing, where both said nothing of a hum beside check's not measured (v11 round, item 19 of the v10 second rechecks)", () => {
  const gate = (x, key) => {
    const open = Array.from({ length: Math.floor(x.length / 480) }, (_, k) => Math.sqrt(key.subarray(k * 480, (k + 1) * 480).reduce((t, v) => t + v * v, 0) / 480) > 0.01);
    const held = open.map((_, k) => open.slice(Math.max(0, k - 5), k + 1).some(Boolean));
    for (let i = 0; i < x.length; i++) if (!held[Math.min(held.length - 1, Math.floor(i / 480))]) x[i] = 0;
    return x;
  };
  const g = synth.voice(3.5, [[0.2, 0.75], [1.1, 1.6], [1.95, 2.5], [2.85, 3.3]], { seed: 261 });
  const key = Float32Array.from(g);
  synth.addNoise(g, { level: 0.001, seed: 262 });
  synth.addHum(g, { base: 50, level: 0.004, lines: [1, 2, 3] });
  const gated = write("d19-gated.wav", gate(g, key));
  const k = check(gated, "check-d19-gated");
  assert.match(k.row("hum").found, /^not measured/, k.row("hum").found);
  const plain = "No hum was looked for in the take.";
  const f = fit(gated, "fit-d19-gated", "--cues", "0", "--length", "5");
  assert.ok(f.notes.includes(plain), f.notes.join("\n"));
  assert.match(f.stdout, /Note {5}No hum was looked for in the take\.\n/);
  const c = clean(gated, "clean-d19-gated");
  assert.ok(c.notes.includes(plain), c.notes.join("\n"));
  assert.ok(fs.readFileSync(path.join(dir, "clean-d19-gated", "VOICE.md"), "utf8").includes(`- ${plain}`));
  // A clean of that fit's track, whose fit read no hum, says so too, as no
  // search listened there either, where it said nothing of a hum beside
  // check's not measured of what it made (v11 round, item 5 of its first
  // rechecks: the note was left out of every fit's track).
  assert.equal(f.before.hum, null, JSON.stringify(f.before));
  const kf = clean(f.voice, "clean-d19-gated-fit", "--max-pause", "0");
  assert.ok(kf.notes.includes(plain), kf.notes.join("\n"));
  assert.match(check(kf.voice, "check-clean-d19-gated-fit").row("hum").found, /^not measured/);
  // No pause, and under 4 s of speech: why, as check's hum row gives it.
  const y = synth.voice(3.2, [[0.1, 3.1]], { seed: 263 });
  synth.addNoise(y, { level: 0.001, seed: 264 });
  const dense = write("d19-dense.wav", y);
  const why = "No hum was looked for in the take: it has no pause long enough to look for one in, and under 4 s of speech is too little to tell one from the voice's own lines.";
  assert.equal(check(dense, "check-d19-dense").row("hum").found, "not measured: no pause is long enough to listen for a hum in, and under 4 s of speech is too little to tell one from the voice's own lines");
  assert.ok(clean(dense, "clean-d19-dense").notes.includes(why));
  assert.ok(fit(dense, "fit-d19-dense", "--cues", "0", "--length", "4").notes.includes(why));
  // Its hum step left out, nothing is said of a search.
  for (const said of [clean(gated, "clean-d19-skip", "--skip", "hum").notes, fit(gated, "fit-d19-skip", "--cues", "0", "--length", "5", "--skip", "hum").notes]) assert.ok(!said.some((n) => /No hum was looked for/.test(n)), said.join("\n"));
});

test("the hum a clean or a fit gives of what it wrote, in VOICE.md, its summary and its report, is check's hum row for that file by check's own gate: the level the notches left of a loud hum, not measured under music, the notch a step; check of a fit's track whose take had music under it gives what the fit's notches left as not measured too (D27 of the v11 decisions: a fit's hum row and both summaries said notched out of a voice.wav whose check found the hum at -62 dBFS, a clean gave not found beside check's not measured, and check passed none under music)", () => {
  // A hum whose notches leave its upper lines, as a loud hum's do: check of
  // what the clean and the fit made finds it, at its level.
  const x = synth.voice(12, [[0.5, 3.6], [4.5, 7.4], [8.4, 11.6]], { seed: 91 });
  synth.addNoise(x, { level: 0.0005, seed: 92 });
  synth.addHum(x, { base: 50, level: 0.05, lines: [1, 2, 3, 5, 7, 9] });
  const file = write("d27-hum-left.wav", x);
  const c = clean(file, "d27-clean");
  assert.ok(c.hum && c.hum.notched.length, JSON.stringify(c.hum));
  const kc = check(c.voice, "check-d27-clean");
  // Check of what it wrote finds what the notches left, warning of it on
  // ffmpeg 8 and 9 and passing it as a trace on 4.4, whose noise reduction
  // leaves the room louder; either way the clean gives that level.
  assert.ok(kc.audio.hum && Number.isFinite(kc.audio.hum.level), kc.row("hum").found);
  assert.equal(c.hum.after, kc.audio.hum.level, JSON.stringify([c.hum, kc.audio.hum]));
  const level = `${Math.round(c.hum.after)} dBFS`;
  assert.ok(fs.readFileSync(path.join(dir, "d27-clean", "VOICE.md"), "utf8").includes(`| 50 Hz hum | ${Math.round(c.hum.before)} dBFS | ${level} |`));
  assert.match(c.stdout, new RegExp(`Hum {5}50 Hz, notched, ${level} after\n`));
  const f = fit(file, "d27-fit", "--cues", "0", "--length", "13");
  const kf = check(f.voice, "check-d27-fit");
  // The fit gives what check of its voice.wav hears: the level it finds,
  // not measured where its row says so, or not found where a search that
  // counts heard none, notched out staying a step then.
  const heard = kf.audio.hum && Number.isFinite(kf.audio.hum.level) ? Math.round(kf.audio.hum.level * 10) / 10 : null;
  const unmeasured = /^not measured/.test(kf.row("hum").found);
  assert.equal(f.hum.after, heard, JSON.stringify([f.hum, kf.audio.hum, kf.row("hum").found]));
  assert.equal(Boolean(f.hum.afterNotMeasured), heard === null && unmeasured, JSON.stringify([f.hum, kf.row("hum").found]));
  // Shown as check's row shows it, rounded once from its own reading, as
  // cues.json keeps it to the tenth (v11 round, item 2 of its first
  // rechecks).
  const after = heard !== null ? `${Math.round(kf.audio.hum.level)} dBFS` : unmeasured ? "not measured" : "not found";
  assert.match(f.md, new RegExp(`\\| 50 Hz hum \\| -\\d+ dBFS \\| ${after} \\|`));
  assert.match(f.stdout, new RegExp(`Hum {6}50 Hz, ${heard === null && !unmeasured ? "notched out" : `notched, ${after} after`}\n`));
  assert.match(f.md, /Cleaned the voice: [^\n]*notched out the 50 Hz hum/);
  for (const said of heard === null && !unmeasured ? [c.stdout, f.md] : [c.stdout, f.stdout, f.md]) assert.doesNotMatch(said, /Hum {5,6}50 Hz, notched out|\| notched out \|/);
  // Under music with rests a hum is found and notched, and check gives
  // what is left as not measured, as music can hide it: so do the clean's
  // VOICE.md, clean.json and summary, and the fit's.
  const spans = [[0.5, 3.4], [4.3, 7.6], [8.5, 11.0], [12.1, 15.3], [16.2, 18.9], [19.9, 23.2], [24.1, 27.0], [28.0, 29.4]];
  const y = addMusic(synth.voice(30, spans, { seed: 71 }), { rests: [[11.3, 11.7], [23.4, 23.8]] });
  synth.addNoise(y, { level: 0.0002, seed: 72 });
  synth.addHum(y, { base: 50, level: 0.0025, lines: [1, 2, 3, 5] });
  const music = write("d27-hum-music.wav", y);
  const m = clean(music, "d27-clean-music");
  assert.ok(m.hum && m.hum.notched.length, JSON.stringify(m.hum));
  const km = check(m.voice, "check-d27-clean-music");
  assert.match(km.row("hum").found, /^not measured: none was found, but the clean that made it found music or another sound under the voice in the take, which can hide one$/);
  assert.equal(m.hum.after, null, JSON.stringify(m.hum));
  assert.equal(m.hum.afterNotMeasured, true, JSON.stringify(m.hum));
  assert.ok(fs.readFileSync(path.join(dir, "d27-clean-music", "VOICE.md"), "utf8").includes(`| 50 Hz hum | ${Math.round(m.hum.before)} dBFS | not measured |`));
  assert.match(m.stdout, /Hum {5}50 Hz, notched, not measured after\n/);
  const fm = fit(music, "d27-fit-music", "--cues", "0,8.3,16,23.9", "--length", "31");
  assert.ok(fm.before.bed !== undefined && fm.before.hum && fm.before.hum.notched, JSON.stringify(fm.before));
  const kfm = check(fm.voice, "check-d27-fit-music");
  assert.equal(kfm.row("hum").status, "info", kfm.row("hum").found);
  assert.equal(kfm.row("hum").found, "not measured: the fit notched out the 50 Hz hum it found in the take, and found music or another sound under the voice there, which can hide what is left");
  assert.equal(fm.hum.afterNotMeasured, true, JSON.stringify(fm.hum));
  assert.match(fm.md, /\| 50 Hz hum \| -\d+ dBFS \| not measured \|/);
  assert.match(fm.stdout, /Hum {6}50 Hz, notched, not measured after\n/);
});

test("the hum a clean gives after, in VOICE.md and clean.json, is what check of the voice.wav it wrote hears, not measured where that check can listen nowhere, where the clean's own search of what it made gave not found (D23 of the v10 decisions, v10 round)", () => {
  // Two short sentences 1.5 s apart over a 50 Hz hum, found in that pause
  // and notched; cut to 0.3 s, the pause and 3.2 s of speech leave a check
  // of the voice.wav nothing to listen in.
  const x = synth.voice(5.2, [[0.3, 1.9], [3.4, 5.0]], { seed: 79 });
  synth.addNoise(x, { level: 0.0005, seed: 80 });
  synth.addHum(x, { base: 50, level: 0.01, lines: [1, 2, 3] });
  const c = clean(write("hum-pause-cut.wav", x), "clean-hum-pause-cut", "--max-pause", "0.3");
  assert.equal(c.hum.notched.length, 3, JSON.stringify(c.hum));
  const k = check(c.voice, "check-clean-hum-pause-cut");
  assert.equal(k.row("hum").found, "not measured");
  assert.equal(c.hum.after, null, JSON.stringify(c.hum));
  assert.equal(c.hum.afterNotMeasured, true, JSON.stringify(c.hum));
  assert.ok(fs.readFileSync(path.join(dir, "clean-hum-pause-cut", "VOICE.md"), "utf8").includes(`| 50 Hz hum | ${Math.round(c.hum.before)} dBFS | not measured |`));
  // Its summary gives that after too, the notch a step (D27 of the v11
  // decisions, where it said notched out).
  assert.match(c.stdout, /Hum {5}50 Hz, notched, not measured after\n/);
});
