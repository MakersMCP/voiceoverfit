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
const { dir, run, read } = require("./helpers");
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
  assert.match(c.stdout, /Hum {5}50 Hz, notched out/);
  const f = fit(file, "fit-hum-take", "--cues", "0,6,12,18,24", "--length", "31");
  const v = check(f.voice, "check-fit-hum-take");
  assert.equal(v.row("hum").status, "pass", v.row("hum").found);
  assert.equal(v.row("hum").found, "none: the fit notched out the 50 Hz hum it found in the take");
  assert.match(f.md, /\| 50 Hz hum \| -\d+ dBFS \| notched out \|/);
  assert.match(f.stdout, /Hum {6}50 Hz, notched out/);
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
  assert.match(f.md, /\| 50 Hz hum \| -\d+ dBFS \| left in \|/);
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

test("a hum under music with rests is found and notched out all the same, as no note sits on its lines, while the room stays not measured for the music (E7)", () => {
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
  assert.ok(c.notes.some((n) => /A hum was found under it all the same and notched out: a hum's lines hold to one frequency, as no note does\./.test(n)), c.notes.join(" "));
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
    assert.match(k.md, /`voiceoverfit clean [^`]*voice\.wav --max-pause 0` takes steady noise down/, name);
    assert.match(k.md, /Mains hum is in the track; `voiceoverfit clean [^`]*voice\.wav --max-pause 0` notches it out\./, name);
    assert.doesNotMatch(k.md, /cleaned it already|after the fit cleaned it/, name);
  }
  assert.equal(f.before.roomAfter, f.before.room, JSON.stringify(f.before));
  assert.match(f.md, /\| Room tone at the new loudness \| (-\d+ dBFS) \| \1 \|/);
  assert.match(markOf(f.voice), /; not cleaned$/);
});
