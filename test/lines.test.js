"use strict";

// The room and a hum in a fit's voice.wav: line files, text to speech, and
// a dense take whose lines were tightened, as the fit writes them and as
// check and clean read them again, one test for each shape, the row of
// voiceoverfit's case table it stands for in brackets.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { dir, run, read, decode, rms, ffmpeg, pngPixels, musicfitEnv, asGiven } = require("./helpers");
// A run VOICE.md gives, as its parameters (see report's params), with the
// test's whole paths in it given from the folder the run was started in,
// the tests' own (see helpers' asGiven).
const { params: reportParams } = require("../skills/voiceoverfit/scripts/lib/report");
const params = (object) => reportParams(asGiven(object));
const synth = require("./synth");

const write = (name, x) => {
  const file = path.join(dir, name);
  synth.wav(file, [x]);
  return file;
};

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

function fit(inputs, name, ...flags) {
  // Options for the run, as the last argument, where it is an object.
  const options = flags.length && typeof flags[flags.length - 1] === "object" ? flags.pop() : {};
  const out = path.join(dir, name);
  const r = run([...inputs, ...flags, "--out", out], options);
  assert.equal(r.status, 0, r.stderr);
  return { ...read(path.join(out, "cues.json")), stdout: r.stdout, md: fs.readFileSync(path.join(out, "VOICE.md"), "utf8"), voice: path.join(out, "voice.wav") };
}

function copyOf(voice, name) {
  const to = path.join(dir, name);
  fs.mkdirSync(to, { recursive: true });
  fs.copyFileSync(voice, path.join(to, "voice.wav"));
  return path.join(to, "voice.wav");
}

// A folder of line files, each written from its samples.
function lineFiles(name, list) {
  const at = path.join(dir, name);
  fs.mkdirSync(at, { recursive: true });
  list.forEach((x, i) => synth.wav(path.join(at, `0${i + 1}.wav`), [x]));
  return at;
}

test("line files cut from one noisy take, each keeping its pauses, have the room read in the lines of the fit's voice.wav, beside its cues.json and in a copy, and with --skip denoise the room is warned of and the fit runs again without it (D1)", () => {
  const spans = [[0.4, 2.5], [3.2, 5.6], [6.3, 8.0], [8.7, 11.2], [11.9, 14.0], [14.7, 17.2], [17.9, 19.6], [20.3, 22.8]];
  const x = synth.voice(23.4, spans, { seed: 11 });
  synth.addNoise(x, { level: 0.002, seed: 12 });
  const cut = (a, b) => x.slice(Math.round(a * 48000), Math.round(b * 48000));
  const lines = lineFiles("noisy-lines", [cut(0, 5.9), cut(5.9, 11.55), cut(11.55, 17.55), cut(17.55, 23.4)]);
  for (const [name, flags] of [["clean", []], ["kept", ["--skip", "denoise"]]]) {
    const f = fit([lines], `fit-noisy-lines-${name}`, "--cues", "0,7,14,21", "--length", "28", ...flags);
    for (const [how, voice] of [["beside", f.voice], ["copy", copyOf(f.voice, `noisy-lines-${name}-copy`)]]) {
      const k = check(voice, `check-noisy-lines-${name}-${how}`);
      const room = k.row("room");
      assert.ok(k.audio.room !== null && !room.byFit, `${name} ${how}: ${room.found}`);
      if (name === "clean") assert.equal(room.status, "pass", `${how}: ${room.found}`);
      else {
        assert.ok(["warn", "fail"].includes(room.status), `${how}: ${room.found}`);
        assert.match(k.md, /, and the fit left its noise reduction out \(`--skip denoise`\): run the fit again without it/, how);
      }
    }
  }
});

test("a noisy take fitted on cues that keep its pauses checks in VOICE.md's band, beside its cues.json and as a copy; with --skip denoise it is warned of and the fit runs again without it; a clean that keeps its timing takes the room down, and check of it reads clean's After (H1, H2, H8)", () => {
  // Pauses of a second, as a reader leaves them.
  const spans = [[0.4, 2.5], [3.5, 5.9], [6.9, 8.6], [9.6, 12.1], [13.1, 15.2], [16.2, 18.7], [19.7, 21.4], [22.4, 24.9], [25.9, 28.0], [29.0, 31.5], [32.5, 34.2], [35.2, 37.7]];
  const x = synth.voice(38.5, spans, { seed: 21 });
  synth.addNoise(x, { level: 0.002, seed: 22 });
  const file = path.join(dir, "noisy-wide.wav");
  synth.wav(file, [x]);
  const f = fit([file], "fit-noisy-wide", "--cues", "0,13,26,39", "--length", "52");
  const band = f.before.roomAfter;
  for (const [how, voice] of [["beside", f.voice], ["copy", copyOf(f.voice, "noisy-wide-copy")]]) {
    const k = check(voice, `check-noisy-wide-${how}`);
    assert.equal(k.row("room").status, "pass", `${how}: ${k.row("room").found}`);
    assert.ok(Math.abs(k.audio.room - band) <= 6, `${how}: ${k.audio.room} against ${band}`);
  }
  const s = fit([file], "fit-noisy-wide-sd", "--cues", "0,13,26,39", "--length", "52", "--skip", "denoise");
  const kept = check(s.voice, "check-noisy-wide-sd");
  assert.equal(kept.row("room").status, "warn", kept.row("room").found);
  assert.match(kept.md, /, and the fit left its noise reduction out \(`--skip denoise`\): run the fit again without it\./);
  const c = clean(s.voice, "clean-noisy-wide-sd", "--max-pause", "0");
  assert.ok(c.denoise && c.denoise.roomDown >= 2, JSON.stringify(c.denoise));
  const after = check(c.voice, "check-clean-noisy-wide-sd");
  assert.notEqual(after.audio.room, null, after.row("room").found);
  // One reading of one file: the clean's After is check's (D23 of the v10
  // decisions).
  assert.equal(after.audio.room, c.room.after);
});

test("line files too short to look for a hum in alone, with no pause, have their hum looked for over all of them together and notched out of every line, which VOICE.md, the summary and cues.json say, and check of the fit's voice.wav says the fit notched it out; with --skip hum it is warned of and the fit runs again without it; files with too little speech together say none was looked for (D2, D3)", () => {
  const spans = [[0.05, 2.45]];
  const humming = (seed) => synth.addHum(synth.addNoise(synth.voice(2.5, spans, { seed }), { level: 0.0004, seed: seed + 1 }), { base: 50, level: 0.007, lines: [1, 2, 3] });
  const lines = lineFiles("hum-lines", [11, 13, 15, 17, 19].map(humming));
  const f = fit([lines], "fit-hum-lines", "--cues", "0,4,8,12,16", "--length", "20");
  const v = check(f.voice, "check-fit-hum-lines");
  assert.equal(v.row("hum").status, "pass", v.row("hum").found);
  assert.equal(v.row("hum").found, "none: the fit notched out the 50 Hz hum it found in the line files");
  assert.equal(f.clean.hum, "50 Hz");
  assert.match(f.md, /Cleaned the voice: [^\n]*notched out the 50 Hz hum/);
  assert.match(f.stdout, /Hum {6}50 Hz, found over the line files together, notched out/);
  const s = fit([lines], "fit-hum-lines-kept", "--cues", "0,4,8,12,16", "--length", "20", "--skip", "hum");
  const k = check(s.voice, "check-fit-hum-lines-kept");
  assert.equal(k.row("hum").status, "warn", k.row("hum").found);
  assert.match(k.md, /Mains hum is in the track, and the fit left its notches out \(`--skip hum`\): run the fit again without it\./);
  assert.doesNotMatch(k.md, /after the fit cleaned it/);
  // Two files of 1.5 s: 3 s of speech between them.
  const few = lineFiles("hum-lines-few", [21, 23].map((seed) => synth.addHum(synth.addNoise(synth.voice(1.6, [[0.05, 1.55]], { seed }), { level: 0.0004, seed: seed + 1 }), { base: 50, level: 0.007, lines: [1, 2, 3] })));
  const n = fit([few], "fit-hum-lines-few", "--cues", "0,3", "--length", "6");
  assert.ok(n.notes.includes("Line files 01.wav and 02.wav: none has a pause long enough to look for a hum in, and together they hold under 4 s of speech, too little to tell a hum from the voice's own lines, so none was looked for."), n.notes.join("\n"));
});

test("a line file too short to look for a hum in takes the hum another line file found, with no note that none was looked for (rule 12, D2)", () => {
  const hum = (x) => synth.addHum(x, { base: 50, level: 0.007, lines: [1, 2, 3] });
  const long = hum(synth.addNoise(synth.voice(6.4, [[0.1, 2.3], [3.2, 6.3]], { seed: 31 }), { level: 0.0004, seed: 32 }));
  const short = (seed) => hum(synth.addNoise(synth.voice(1.6, [[0.05, 1.55]], { seed }), { level: 0.0004, seed: seed + 1 }));
  const lines = lineFiles("hum-lines-taken", [long, short(33), short(35)]);
  const f = fit([lines], "fit-hum-lines-taken", "--cues", "0,8,12", "--length", "16");
  assert.ok(!f.notes.some((n) => /none was looked for/.test(n)), f.notes.join("\n"));
  const v = check(f.voice, "check-fit-hum-lines-taken");
  assert.equal(v.row("hum").status, "pass", v.row("hum").found);
});

test("line files brought to one loudness are measured against their room at that loudness, so a line placed is as long as the line cut (rule 15)", () => {
  // A quiet recording, its room 30 dB under its voice, with a breath just
  // before the first word that the room and the voice put among the words.
  const quiet = (seed) => {
    const x = synth.voice(6.2, [[0.6, 2.9], [3.5, 5.6]], { seed, peak: 0.05 });
    synth.addNoise(x, { level: 0.0006, seed: seed + 1 });
    const rnd = synth.random(seed + 2);
    for (let i = Math.round(0.45 * 48000); i < Math.round(0.6 * 48000); i++) x[i] += 0.00144 * (rnd() * 2 - 1);
    return x;
  };
  const lines = lineFiles("quiet-lines", [41, 44].map(quiet));
  const f = fit([lines], "fit-quiet-lines", "--cues", "0,8", "--length", "16", "--no-clean");
  const { measure } = require("../skills/voiceoverfit/scripts/lib/place");
  f.lines.forEach((l, i) => {
    const own = measure(decode(path.join(lines, `0${i + 1}.wav`)));
    assert.ok(Math.abs(l.length - (own.to - own.from)) <= 0.03, `line ${l.n}: ${l.length} placed, ${own.to - own.from} cut`);
  });
});

test("one humming line file of 2.5 s with no pause, checked alone, has its hum not measured, never none (D4)", () => {
  const x = synth.addHum(synth.addNoise(synth.voice(2.5, [[0.05, 2.45]], { seed: 31 }), { level: 0.0004, seed: 32 }), { base: 50, level: 0.007, lines: [1, 2, 3] });
  const file = path.join(dir, "hum-line.wav");
  synth.wav(file, [x]);
  const k = check(file, "check-hum-line");
  assert.equal(k.row("hum").status, "info", k.row("hum").found);
  assert.equal(k.row("hum").found, "not measured: no pause is long enough to listen for a hum in, and under 4 s of speech is too little to tell one from the voice's own lines");
  assert.equal(k.audio.hum, null);
});

test("recorded line files with a room under their words and no pause, padded with digital silence, get the note that names them and says no pause is long enough to hear the room in (D5)", () => {
  const padded = (seed) => synth.pad(synth.addNoise(synth.voice(3, [[0.05, 2.95]], { seed }), { level: 0.006, seed: seed + 1 }), 0.4, 0.4);
  const lines = lineFiles("padded-lines", [41, 43, 45, 47].map(padded));
  const f = fit([lines], "fit-padded-lines", "--cues", "0,5,10,15", "--length", "20");
  assert.ok(f.notes.some((n) => /^Line files 01\.wav, 02\.wav, 03\.wav and 04\.wav: no pause between the words is long enough to hear the room in or learn its sound from, and the stretches before the first word and after the last were not read as its room, so no noise reduction ran\./.test(n)), f.notes.join("\n"));
  assert.doesNotMatch(f.md, /\| Room tone/);
  // Two of them under one name, line.wav in two folders: named with their
  // lines, as cues.json keeps them, where "Line files line.wav and
  // line.wav" said neither which (v8 round).
  const shared = ["a", "b"].map((k, i) => {
    fs.mkdirSync(path.join(dir, "padded-shared", k), { recursive: true });
    fs.copyFileSync(path.join(lines, `0${i + 1}.wav`), path.join(dir, "padded-shared", k, "line.wav"));
    return path.join(dir, "padded-shared", k, "line.wav");
  });
  const s = fit(shared, "fit-padded-shared", "--cues", "0,5", "--length", "10");
  assert.deepEqual(s.before.unmeasured, ["line.wav", "line.wav"]);
  assert.deepEqual(s.before.unmeasuredLines, [1, 2]);
  assert.ok(s.notes.some((n) => n.startsWith("Line files line.wav (line 1) and line.wav (line 2): no pause between the words is long enough to hear the room in")), s.notes.join("\n"));
  assert.ok(s.md.includes("Line files `line.wav` (line 1) and `line.wav` (line 2) have no pause between their words long enough to hear the room in"), s.md);
  assert.doesNotMatch(s.md, /line\.wav and line\.wav/);
});

test("line files of text to speech, each silent at both ends, give the fit's VOICE.md a Quiet stretches row of digital silence, with what check of voice.wav reads after, and a sentence that their words lie on digital silence, whoever made it, and check of its voice.wav that silence as info, as the fit read it in the line files, a copy not measured; recorded line files with no pause have it not measured, with no word of a room VOICE.md does not give (D6, D23 of the v10 decisions)", () => {
  const lines = lineFiles("tts-line-files", [51, 52, 53].map((seed) => synth.ttsLine(2.6, 0.25, 2.35, { seed })));
  const f = fit([lines], "fit-tts-line-files", "--cues", "0,3,6", "--length", "9");
  // Named for where it lies, with what check of voice.wav reads after, and
  // no room tone called digital silence (D17 of the v9 decisions, D23 of
  // the v10: it gave none measured where check gave digital silence).
  assert.match(f.md, /\| Quiet stretches \| digital silence \| digital silence \|/);
  assert.equal(f.room, -120);
  // The sentence a fit of text to speech's line files keeps, which no test
  // held (v8 round), in words that call it no room (D17), nor text to
  // speech's, which a noise gate's reads as (v9 round).
  assert.ok(f.md.includes("Every line file's words lie on digital silence, in which no room can be heard."), f.md);
  assert.doesNotMatch(f.md, /as text to speech leaves/);
  assert.doesNotMatch(f.md, /Room tone at the new loudness|for its room/);
  const v = check(f.voice, "check-fit-tts-line-files");
  assert.equal(v.row("room").status, "info", v.row("room").found);
  assert.match(v.row("room").found, /^digital silence, so no room can be heard in it, as the fit read it in the line files: /);
  assert.equal(v.audio.room, f.room);
  const copy = check(copyOf(f.voice, "tts-line-files-copy"), "check-tts-line-files-copy");
  assert.match(copy.row("room").found, /^not measured: no pause inside a line here is long enough to hear the room in, and the gaps between the lines are silence the fit laid$/);
  const busy = lineFiles("busy-line-files", [54, 55].map((seed) => synth.addNoise(synth.voice(3, [[0.05, 2.95]], { seed }), { level: 0.006, seed: seed + 1 })));
  const b = fit([busy], "fit-busy-line-files", "--cues", "0,4", "--length", "8");
  const k = check(b.voice, "check-fit-busy-line-files");
  assert.equal(k.row("room").found, "not measured: no pause inside a line here is long enough to hear the room in, and the gaps between the lines are silence the fit laid");
  // A fit that laid one line laid no gaps between lines, and the row says
  // none (v11 round, item 18 of the v10 second rechecks: it said the gaps
  // between the lines are silence the fit laid of a fit on one cue).
  const single = fit([path.join(busy, "01.wav")], "fit-busy-one", "--cues", "0", "--length", "4");
  assert.equal(single.lines.length, 1);
  const one = check(copyOf(single.voice, "busy-one-copy"), "check-busy-one-copy");
  assert.equal(one.row("room").found, "not measured: no pause inside a line here is long enough to hear the room in");
  // In its rows and fixes: How it was measured says what clean's VOICE.md
  // gives after of a gate's silence (D23 of the v10 decisions).
  assert.doesNotMatch(k.md.split("## How it was measured")[0], /VOICE\.md gives/);
});

test("line files one of which has music under the voice give that file's note the loud room and the music, and check of the fit's voice.wav reads the room in the other lines (D7)", () => {
  const spans = [[0.4, 2.6], [3.3, 5.8], [6.5, 8.2], [8.9, 11.4]];
  const plain = synth.addNoise(synth.voice(12, spans, { seed: 61 }), { level: 0.0004, seed: 62 });
  // A held chord under the second file's voice, steady in its pauses as a
  // room would be, some 20 dB under the voice.
  const music = synth.voice(12, spans, { seed: 63 });
  for (let i = 0; i < music.length; i++) {
    const t = i / 48000;
    music[i] += 0.012 * (Math.sin(2 * Math.PI * 220 * t) + Math.sin(2 * Math.PI * 277.2 * t) + Math.sin(2 * Math.PI * 329.6 * t));
  }
  const other = synth.addNoise(synth.voice(12, spans, { seed: 64 }), { level: 0.0004, seed: 65 });
  const lines = lineFiles("music-line-files", [plain, music, other]);
  const f = fit([lines], "fit-music-line-files", "--cues", "0,13,26", "--length", "40");
  assert.ok(f.notes.some((n) => /^Line file 02\.wav: the room is loud, \d+ dB under the voice\. If that is music or another sound under the voice/.test(n)), f.notes.join("\n"));
  const v = check(f.voice, "check-fit-music-line-files");
  assert.ok(v.audio.room !== null, v.row("room").found);
});

test("a text-to-speech take silent between its words, fitted on cues that leave its lines no pause, has digital silence in VOICE.md and in check as the fit read it in the take, and a copy has it not measured (B2)", () => {
  // Three stretches of 3 s of words, 0.7 s apart, nothing between them.
  const spans = [[0.3, 3.3], [4.0, 7.0], [7.7, 10.7]];
  const file = path.join(dir, "tts-no-pause.wav");
  synth.wav(file, [synth.voice(11, spans, { seed: 75 })], { float: true });
  const f = fit([file], "fit-tts-no-pause", "--cues", "0,4,8", "--length", "12");
  assert.match(f.md, /\| Quiet stretches \| digital silence \| digital silence \|/);
  const v = check(f.voice, "check-fit-tts-no-pause");
  assert.equal(v.row("room").status, "info", v.row("room").found);
  assert.equal(v.row("room").found, "digital silence, so no room can be heard in it, as the fit read it in the take: no pause inside a line here is long enough to hear the room in");
  assert.equal(v.row("hum").found, "none");
  const copy = check(copyOf(f.voice, "tts-no-pause-copy"), "check-tts-no-pause-copy");
  assert.equal(copy.row("room").found, "not measured: no pause inside a line here is long enough to hear the room in, and the gaps between the lines are silence the fit laid");
});

test("a text-to-speech take whose pauses hold a model's floor, its words dipping to digital silence for 150 ms inside a line, fitted on cues that leave its lines no pause, checks with its room in dBFS as the fit read it, never digital silence, and a copy has it not measured (B4)", () => {
  // Two lines of 3 s of words, 1.4 s apart, a model's floor at -85 dBFS
  // under all of it, a decay into that floor around each line's words, as
  // a model's sounds have, and in the middle of the second line's words
  // 150 ms of digital silence, as a model leaves between two sounds. The
  // margins the fit keeps around the words hold the decays, not the floor.
  const spans = [[1.0, 4.0], [5.4, 8.4]];
  const x = synth.voice(9.4, spans, { seed: 71 });
  const rnd = synth.random(72);
  const floor = 10 ** (-85 / 20) * Math.sqrt(3);
  const near = (t) => Math.min(...spans.flat().map((e) => Math.abs(t - e)));
  for (let i = Math.round(0.6 * 48000); i < Math.round(8.9 * 48000); i++) x[i] += (rnd() * 2 - 1) * (floor + 0.02 * Math.exp(-near(i / 48000) / 0.05));
  x.fill(0, Math.round(6.825 * 48000), Math.round(6.975 * 48000));
  const file = path.join(dir, "tts-floor.wav");
  synth.wav(file, [x], { float: true });
  const f = fit([file], "fit-tts-floor", "--cues", "0,2.8", "--length", "5.8");
  assert.ok(f.lines.every((l) => l.speed > 1), JSON.stringify(f.lines.map((l) => [l.fit, l.tightened, l.speed])));
  assert.ok(f.before.roomAfter > -100, JSON.stringify(f.before));
  const v = check(f.voice, "check-fit-tts-floor");
  assert.doesNotMatch(v.row("room").found, /digital silence/);
  assert.ok(Math.abs(v.audio.room - f.before.roomAfter) <= 3, `${v.audio.room} against ${f.before.roomAfter}: ${v.row("room").found}`);
  const copy = check(copyOf(f.voice, "tts-floor-copy"), "check-tts-floor-copy");
  assert.doesNotMatch(copy.row("room").found, /digital silence/);
});

// A take whose pauses between its stretches of speech are 0.2 to 0.4 s,
// over a drone 15 dB under the voice, as a dense narration over a steady
// bed is: the gaps between stretches, and where the lines split.
function droneTake(seconds, { level = -33 } = {}) {
  const spans = [];
  const steps = [0.42, 0.25, 0.33, 0.22, 0.38, 0.3, 0.28, 0.36];
  for (let t = 0.3, k = 0; t < seconds - 3; k++) {
    spans.push([t, t + 2.4]);
    t += 2.4 + (k % 3 === 2 ? 1.0 : steps[k % steps.length]);
  }
  const x = synth.voice(seconds, spans, { seed: 81 });
  // Where the voice itself is silent, between its words and its stretches,
  // from its first word to its last (seconds).
  let free = 0;
  for (let i = Math.round(spans[0][0] * 48000); i < Math.round(spans[spans.length - 1][1] * 48000); i++) if (x[i] === 0) free++;
  const bed = synth.drone(seconds, { level });
  for (let i = 0; i < x.length; i++) x[i] += bed[i];
  synth.addNoise(x, { level: 0.0003, seed: 82 });
  return { x, spans, free: free / 48000 };
}

test("a fit of a dense take over a steady bed, its lines tightened until their pauses are gone, checks with the room as the fit read it and the speech it placed, a copy alike, and a clean of it that keeps its timing learns no noise inside a line's words (H4, H5)", () => {
  const { x } = droneTake(45);
  const file = path.join(dir, "dense-bed.wav");
  synth.wav(file, [x]);
  const f = fit([file], "fit-dense-bed", "--cues", "0,6,12,18,24", "--length", "31");
  assert.ok(f.lines.every((l) => l.tightened > 0), JSON.stringify(f.lines.map((l) => [l.fit, l.tightened])));
  const placed = f.lines.filter((l) => l.start !== null).reduce((s, l) => s + Math.min(f.length, l.end) - l.start, 0) / f.length;
  const beside = check(f.voice, "check-dense-bed");
  const copy = check(copyOf(f.voice, "dense-bed-copy"), "check-dense-bed-copy");
  for (const [name, k] of [["beside", beside], ["copy", copy]]) assert.ok(Math.abs(k.audio.speechShare - placed) <= 0.05, `${name}: ${k.audio.speechShare} against ${placed.toFixed(2)}`);
  const room = beside.row("room");
  assert.ok(room.byFit || Math.abs(beside.audio.room - f.before.roomAfter) <= 3, `${room.found} against ${f.before.roomAfter}`);
  // VOICE.md's figure for voice.wav is check's (D23 of the v10 decisions).
  assert.equal(f.room, beside.audio.room);
  if (room.byFit) assert.match(room.found, /, as the fit read it in the take: no pause inside a line here is long enough to hear the room in$/);
  // The lines hold no steady pause: nothing to learn the noise from, and
  // nothing learned from a line's soft words.
  const c = clean(f.voice, "clean-dense-bed", "--max-pause", "0");
  assert.equal(c.denoise, null, JSON.stringify(c.denoise));
  assert.ok(c.notes.includes("No pause inside a line here is long enough to learn the room's sound from, so no noise reduction ran."), c.notes.join(" "));
  assert.doesNotMatch(c.notes.join(" "), /kept too little|cleaned before the fit/);
  // The fit read the take's room in dBFS: the clean gives no digital
  // silence for it, as it does for a fit of text to speech (H29).
  assert.ok(!(c.room && (c.room.byFit || c.room.after === -120)), JSON.stringify(c.room));
});

test("a fit of a dense take over a loud, steady bed left in, 9 dB under its words, as ffmpeg 4.4's noise reduction leaves such a bed, tightens no more of its lines than their pauses hold, and lays every line in its place, none over another (H4)", () => {
  const { x, free } = droneTake(45, { level: -27 });
  const file = path.join(dir, "dense-bed-kept.wav");
  synth.wav(file, [x]);
  const f = fit([file], "fit-dense-bed-kept", "--cues", "0,6,12,18,24", "--length", "31", "--skip", "denoise");
  // What the lines lose when tightened is where the voice is silent, never
  // its words: no more than all of that time.
  const tightened = f.lines.reduce((s, l) => s + l.tightened, 0);
  assert.ok(tightened <= free, `${tightened.toFixed(2)} s tightened, the voice silent for ${free.toFixed(2)} s`);
  const heard = f.lines.filter((l) => l.start !== null);
  for (let i = 1; i < heard.length; i++) assert.ok(heard[i].start >= heard[i - 1].end, `line ${heard[i].n} at ${heard[i].start} starts before line ${heard[i - 1].n} ends at ${heard[i - 1].end}`);
  // Check reads a pause in the lines as the fit does, 12 dB under the voice:
  // the speech it counts is what the fit placed, the bed under it or not.
  const placed = heard.reduce((sum, l) => sum + Math.min(f.length, l.end) - l.start, 0) / f.length;
  const k = check(f.voice, "check-dense-bed-kept");
  assert.ok(Math.abs(k.audio.speechShare - placed) <= 0.1, `${k.audio.speechShare} against ${placed.toFixed(2)}`);
  const voice = decode(f.voice);
  for (let i = 1; i < heard.length; i++) {
    const from = heard[i - 1].end + 0.3;
    const to = heard[i].start - 0.1;
    if (to - from > 0.05) assert.ok(rms(voice, from, to) < -80, `sound from ${from.toFixed(2)} to ${to.toFixed(2)} s, before line ${heard[i].n}`);
  }
});

test("line files that hum and begin with a little of their room, too short to look in alone, have the room read again under the hum found over all of them: no note calls it loud, and the noise reduction takes no words down (D2, D8)", () => {
  const humming = (seed) => {
    const x = synth.voice(3.4, [[0.4, 3.3]], { seed });
    synth.addNoise(x, { level: 0.0002, seed: seed + 1 });
    return synth.addHum(x, { base: 50, level: 0.012, lines: [1, 2, 3] });
  };
  const lines = lineFiles("hum-lead-line-files", [11, 13, 15, 17, 19].map(humming));
  const f = fit([lines], "fit-hum-lead", "--cues", "0,5,10,15,20", "--length", "25");
  assert.equal(f.clean.hum, "50 Hz");
  assert.ok(!f.notes.some((n) => /the room is loud|If that is music/.test(n)), f.notes.join("\n"));
  const voice = decode(f.voice);
  // The words keep their level: none taken down where the room's level, with
  // the hum in it, was mistaken for noise to learn.
  const line = f.lines[0];
  assert.ok(rms(voice, line.start + 0.2, line.end - 0.2) > -30, `${rms(voice, line.start + 0.2, line.end - 0.2)} dB`);
});

test("short humming line files padded with digital silence are too short to look in alone, counted by their speech as the same files without the zeros, and are looked at together (A13 x D2), and one alone says the hum is not measured (A13 x D4)", () => {
  const humming = (seed) => synth.pad(synth.addHum(synth.addNoise(synth.voice(2.5, [[0.05, 2.45]], { seed }), { level: 0.0004, seed: seed + 1 }), { base: 50, level: 0.007, lines: [1, 2, 3] }), 1.5, 1.5);
  const lines = lineFiles("hum-padded-lines", [31, 33, 35, 37, 39].map(humming));
  const f = fit([lines], "fit-hum-padded", "--cues", "0,4,8,12,16", "--length", "20");
  assert.match(f.stdout, /Hum {6}50 Hz, found over the line files together, notched out/);
  assert.equal(f.clean.hum, "50 Hz");
  const one = check(path.join(lines, "01.wav"), "check-hum-padded-01");
  assert.equal(one.row("hum").status, "info", one.row("hum").found);
  assert.match(one.row("hum").found, /^not measured: no pause is long enough to listen for a hum in, and under 4 s of speech/);
});

test("line files have the noise reduction's drop given over all of them in one step of VOICE.md, as far as it is known (I1, the fit's line files)", () => {
  const spans = [[0.4, 2.5], [3.2, 5.6], [6.3, 8.0], [8.7, 11.2]];
  const files = lineFiles("noisy-drop-lines", [41, 43, 45].map((seed) => synth.addNoise(synth.voice(11.8, spans, { seed }), { level: 0.003, seed: seed + 1 })));
  const f = fit([files], "fit-noisy-drop", "--cues", "0,13,26", "--length", "40");
  assert.ok(f.clean.steps.some((s) => /^Took the room noise down by \d+( to \d+)? dB(, running up to (twice|\d+ times) over its own output in a line file \(ffmpeg 4\.4's denoiser takes out less in one run, and each run takes words said a few dB over the room further down\))?(, and in (one line file|\d+ line files) the room tone is no quieter after it)?\.$/.test(s)), f.clean.steps.join(" "));
  assert.ok(Number.isFinite(f.clean.roomDown), JSON.stringify(f.clean));
  assert.match(f.md, /took the room noise down by \d+( to \d+)? dB/);
  // What a noise reduction does with a room that changes level, as a take's VOICE.md says it.
  assert.match(f.md, /Each line file's room is read near its quietest moments, and its noise is learned in one stretch of it, so where a room changes level during a file, the part it was learned in and the other come down by different amounts\./);
});

test("a fit of a take over a loud steady sound split by its pauses with one line of most of it and another under a second, a pause left inside the long line near those it was cut at, says the split may be off, and points to the word times; the same take in a quiet room says nothing, since a script can have such lines (the split under a loud bed, R4, the ninth fix round)", () => {
  const spans = [[0.3, 0.9], [1.7, 8.0], [8.6, 15.0], [15.6, 22.0], [22.8, 23.5], [24.2, 24.9]];
  const x = synth.voice(25.2, spans, { seed: 51 });
  const quiet = Float32Array.from(x);
  synth.addNoise(quiet, { level: 0.002, seed: 52 });
  const d = synth.drone(25.2, { level: -32 });
  for (let i = 0; i < x.length; i++) x[i] += d[i];
  const loud = fit([write("skewed-split.wav", x)], "fit-skewed", "--cues", "0,6,12,18", "--length", "26");
  assert.ok(loud.notes.some((n) => /^Line \d+ holds \d+ % of the [\d.]+ s the lines hold, and line \d+ is under a second: the pauses the split went by may not be where the lines end/.test(n) && /--script/.test(n) && /--words/.test(n)), loud.notes.join("\n"));
  const plain = fit([write("skewed-split-quiet.wav", quiet)], "fit-skewed-quiet", "--cues", "0,6,12,18", "--length", "26");
  assert.ok(!plain.notes.some((n) => /may not be where the lines end/.test(n)), plain.notes.join("\n"));
});

test("line files of text to speech short enough to look for no hum in are left out of those looked at together, since their silence holds none to look for, and the note names them with the other files no search heard, as that guess about their silence stands for no measurement (rule 12, D3; D24 of the v10 decisions)", () => {
  const files = [write("tts-a.wav", synth.ttsLine(2.2, 0.25, 1.95, { seed: 221 })), write("tts-b.wav", synth.ttsLine(2.2, 0.25, 1.95, { seed: 222 }))];
  const f = fit(files, "fit-tts-short", "--cues", "0,4", "--length", "8");
  // Named, where the note said nothing of them (v10 round).
  assert.ok(f.notes.some((n) => /^Line files tts-a\.wav and tts-b\.wav: none has a pause long enough to look for a hum in, and together they hold under 4 s of speech, too little to tell a hum from the voice's own lines, so none was looked for\.$/.test(n)), f.notes.join(" "));
  // Left out of the search together: two longer ones, under 4 s of speech
  // each, hold 4.6 s together, which a search over them together would
  // listen in, and none ran.
  const longer = [227, 228].map((seed) => write(`tts-${seed}.wav`, synth.ttsLine(3.2, 0.25, 2.95, { seed })));
  const t = fit(longer, "fit-tts-longer", "--cues", "0,4", "--length", "8");
  assert.ok(t.notes.includes("Line files tts-227.wav and tts-228.wav: no hum was looked for in them."), t.notes.join(" "));
  // Recorded lines of that length get the note.
  const rec = (name, seed) => {
    const x = synth.voice(2.2, [[0.2, 2.0]], { seed });
    synth.addNoise(x, { level: 0.002, seed: seed + 1 });
    return write(name, x);
  };
  const g = fit([rec("rec-a.wav", 223), rec("rec-b.wav", 225)], "fit-rec-short", "--cues", "0,4", "--length", "8");
  assert.ok(g.notes.some((n) => /none was looked for/.test(n)), g.notes.join(" "));
});

test("a line cut from a take that shows no speech of its own is kept whole with a note, and the run ends with the lines placed (H4, the limit on ffmpeg 4.4)", () => {
  // A loud drone under all of it: words well over it, then a stretch of words
  // not 8 dB over it, then words again.
  const seconds = 27;
  const x = synth.drone(seconds, { level: -26 });
  const loud = synth.voice(seconds, [[0.4, 2.6], [3.3, 5.5], [6.2, 8.4], [18.4, 20.6], [21.3, 23.5], [24.2, 26.4]], { seed: 231, peak: 0.6 });
  const weak = synth.voice(seconds, [[9.2, 17.8]], { seed: 232, peak: 0.06 });
  for (let i = 0; i < x.length; i++) x[i] += loud[i] + weak[i];
  synth.addNoise(x, { level: 0.0004, seed: 234 });
  const file = write("flat-middle.wav", x);
  const script = path.join(dir, "flat-middle.md");
  fs.writeFileSync(script, "alpha beta gamma\ndelta epsilon zeta\neta theta iota\n");
  const words = path.join(dir, "flat-middle.json");
  const at = [[0.5, 2.5, "alpha"], [3.4, 5.4, "beta"], [6.3, 8.3, "gamma"], [9.3, 12, "delta"], [12.2, 14.8, "epsilon"], [15, 17.7, "zeta"], [18.5, 20.5, "eta"], [21.4, 23.4, "theta"], [24.3, 26.3, "iota"]];
  fs.writeFileSync(words, JSON.stringify({ words: at.map(([start, end, word]) => ({ word, start, end })) }));
  const f = fit([file], "fit-flat-middle", "--cues", "0,10,20", "--length", "30", "--script", script, "--words", words, "--skip", "denoise");
  assert.equal(f.lines.length, 3);
  assert.ok(f.lines.every((l) => l.start !== null), JSON.stringify(f.lines));
  assert.ok(f.notes.some((n) => /^Line 2 \(.*\) shows no speech that stands out from the sound under it, so where its words start and end is not known: all of that stretch of the take was laid as the line\.$/.test(n)), f.notes.join(" "));
});

test("a fit given --no-clean over a DC offset finds the speech the scan found above 80 Hz, with one cue and with two (R10)", () => {
  const x = synth.voice(13, [[0.5, 6.0], [6.8, 12.4]], { seed: 241 });
  synth.addNoise(x, { level: 0.0005, seed: 242 });
  for (let i = 0; i < x.length; i++) x[i] += 0.1;
  const file = write("dc-take.wav", x);
  const one = fit([file], "fit-dc-one", "--cues", "0", "--length", "13", "--no-clean");
  assert.equal(one.lines.length, 1);
  const two = fit([file], "fit-dc-two", "--cues", "0,6", "--length", "13", "--no-clean");
  assert.equal(two.lines.length, 2);
  for (const f of [one, two]) assert.ok(!f.notes.some((n) => /laid as the line/.test(n)), f.notes.join(" "));
  // A pause inside a line over that offset is found, and a line too long
  // for its room is tightened there, where the offset would hide it.
  const y = synth.voice(13, [[0.5, 3.0], [3.7, 6.0], [6.8, 12.4]], { seed: 241 });
  synth.addNoise(y, { level: 0.0005, seed: 242 });
  for (let i = 0; i < y.length; i++) y[i] += 0.1;
  const tight = fit([write("dc-pause.wav", y)], "fit-dc-pause", "--cues", "0,4.6", "--length", "13", "--no-clean");
  assert.ok(tight.lines[0].tightened > 0.3, JSON.stringify(tight.lines[0]));
  assert.notEqual(tight.lines[0].fit, "over");
});

test("a take whose pauses leave no speech between them for every line says so, in the words of any refusal to split it (rule 15, E14)", () => {
  // Two stretches of words, and six blips of 60 ms each 0.4 s apart between them.
  const x = new Float32Array(12 * 48000);
  for (let i = 0; i < x.length; i++) {
    const t = i / 48000;
    if ((t >= 0.5 && t < 4) || (t >= 8.2 && t < 11.5)) x[i] = 0.3 * Math.sin(2 * Math.PI * 200 * t) * (0.7 + 0.3 * Math.sin(2 * Math.PI * 3 * t));
  }
  synth.addNoise(x, { level: 0.0002, seed: 252 });
  for (let k = 0; k < 6; k++) {
    const at = Math.round((4.6 + 0.5 * k) * 48000);
    for (let i = 0; i < 0.06 * 48000; i++) x[at + i] += 0.2 * Math.sin((2 * Math.PI * 300 * i) / 48000);
  }
  const r = run([write("blips.wav", x), "--cues", "0,1,2,3,4,5,6,7", "--length", "12", "--out", path.join(dir, "fit-blips")]);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /pauses for 8 lines, too few with speech between them to split it\. Give one file per line/);
  // With no script, word times go with the script's words, which --words is refused without.
  assert.match(r.stderr, /a take with a clear pause between lines, or the script with --script, and with it the word times with --words\n/);
  const script = path.join(dir, "blips.md");
  fs.writeFileSync(script, `${["One.", "Two.", "Three.", "Four.", "Five.", "Six.", "Seven.", "Eight."].join("\n")}\n`);
  const s = run([path.join(dir, "blips.wav"), "--cues", "0,1,2,3,4,5,6,7", "--length", "12", "--script", script, "--out", path.join(dir, "fit-blips-script")]);
  assert.equal(s.status, 1, s.stdout);
  assert.match(s.stderr, /a take with a clear pause between lines, or word times with --words\n/);
});

test("a take over a loud steady sound split by its script and word times lays each line as long as its words at the least, whole with a note where its words do not stand out from that sound, never a stray syllable of it (H12, the blocker)", () => {
  const spans = [[0.3, 7.6], [8.3, 15.6], [16.3, 23.6], [24.3, 31.6]];
  const x = synth.voice(32.5, spans, { seed: 61 });
  synth.addPink(x, { level: 0.05, seed: 62 });
  const file = write("words-over-pink.wav", x);
  // Fourteen words to a line, evenly over its speech, as a speech-to-text model would time them.
  const said = "the board shows every card one place and how work moves along this week".split(" ");
  const words = [];
  const script = spans.map(([a, b], line) => {
    const t = [];
    for (let k = 0; k < 14; k++) {
      const from = a + (k / 14) * (b - a);
      const text = said[(line * 14 + k) % said.length];
      t.push(text);
      words.push({ word: text, start: Number(from.toFixed(3)), end: Number((from + ((b - a) / 14) * 0.8).toFixed(3)) });
    }
    return `${t.join(" ")}.`;
  });
  fs.writeFileSync(path.join(dir, "words-over-pink.md"), `${script.join("\n")}\n`);
  fs.writeFileSync(path.join(dir, "words-over-pink.json"), JSON.stringify({ words }));
  const f = fit([file], "fit-words-over-pink", "--cues", "0,8,16,24", "--length", "33", "--script", path.join(dir, "words-over-pink.md"), "--words", path.join(dir, "words-over-pink.json"), "--skip", "denoise");
  f.lines.forEach((l, i) => {
    const words = spans[i][1] - spans[i][0];
    assert.ok(l.end - l.start >= 0.8 * words, `line ${l.n}: ${l.start} to ${l.end} for ${words} s of words`);
  });
  // Lines whose words do not stand out are laid whole and named.
  const whole = f.notes.filter((n) => /^Line \d \([^)]*\) shows no speech that stands out from the sound under it/.test(n));
  assert.ok(whole.length >= 1, f.notes.join("\n"));
});

test("a split by pauses over a loud steady sound that gave one line most of the take and another far under an even share says so once the lines are measured, though every part is a second long or more (rule 15, H4 on ffmpeg 4.4)", () => {
  const spans = [[0.3, 1.6], [2.3, 3.6], [4.3, 14.0], [14.6, 24.5], [25.1, 35.0], [35.7, 37.0], [37.7, 39.0], [39.7, 41.0]];
  const x = synth.voice(41.5, spans, { seed: 63 });
  const d = synth.drone(41.5, { level: -32 });
  for (let i = 0; i < x.length; i++) x[i] += d[i];
  const f = fit([write("one-long-line.wav", x)], "fit-one-long-line", "--cues", "0,5,10,15,20,25", "--length", "60");
  assert.ok(f.notes.some((n) => /^Line 3 holds \d+ % of the [\d.]+ s the lines hold, and line \d (holds only \d+(\.\d)? s|is under a second): the pauses the split went by may not be where the lines end/.test(n)), f.notes.join("\n"));
  // The line that runs over and the lines it pushes are not told to be
  // shortened first: the split may have given them other lines' words.
  assert.ok(f.lines.some((l) => l.fit === "over"), JSON.stringify(f.lines.map((l) => l.fit)));
  assert.ok(!f.warnings.some((w) => /[Ss]horten (the line|line \d|lines)/.test(w)), f.warnings.join("\n"));
  assert.ok(f.warnings.some((w) => /^Line 3 needs [\d.]+ s and has [\d.]+ s .*: it runs [\d.]+ s over\. The split may have given it words of another line, as a note says: give the script with --script before shortening it\.$/.test(w)), f.warnings.join("\n"));
  assert.ok(f.warnings.some((w) => /^Line [4-6] starts [\d.]+ s late, after line \d, which runs over, .* The split may have given (line \d|lines [\d, and]+) words of (another line|other lines), as a note says: give the script with --script before shortening (it|them)\.$/.test(w)), f.warnings.join("\n"));
  // On a shorter timeline the lines it pushes past the end are not heard,
  // and their warning says the same.
  const g = fit([path.join(dir, "one-long-line.wav")], "fit-one-long-line-short", "--cues", "0,5,10,15,20,25", "--length", "38");
  assert.ok(g.lines.some((l) => l.fit === "lost"), JSON.stringify(g.lines.map((l) => l.fit)));
  assert.ok(g.warnings.some((w) => /starts? after the end of the timeline, at 38 s, and (is|are) not heard: .* The split may have given the lines before (it|them) words of other lines, as a note says: give the script with --script before shortening them, or hold the last scenes longer\.$/.test(w)), g.warnings.join("\n"));
});

test("a split by pauses over a steady sound that stays under the words, whose note says the split can go by the wrong pauses, tells a line that runs over and the lines it pushes to give the script, or its word times, before shortening them, as the other notes on a split do (rule 15, the seventh fix round)", () => {
  // Three sentences of 4 s over a drone 16 dB under the voice, left under
  // them with --skip denoise, on cues too close for them: no line holds more
  // than an even share of the take, so only that note says the split may be off.
  const x = synth.voice(14.5, [[0.4, 4.4], [5.2, 9.2], [10.0, 14.0]], { seed: 971 });
  const d = synth.drone(14.5, { level: -32 });
  for (let i = 0; i < x.length; i++) x[i] += d[i];
  const file = write("stays-split.wav", x);
  const script = path.join(dir, "stays-split.md");
  fs.writeFileSync(script, "The first sentence of this take.\nThe second sentence of this take.\nThe third sentence of this take.\n");
  for (const [name, extra, way] of [["fit-stays-split", [], "the script with --script"], ["fit-stays-split-script", ["--script", script], "the word times with --words"]]) {
    const f = fit([file], name, "--cues", "0,3,6", "--length", "16", "--skip", "denoise", ...extra);
    assert.ok(f.notes.some((n) => /and the split can go by the wrong pauses\./.test(n)), f.notes.join("\n"));
    assert.ok(!f.notes.some((n) => /^Line \d (took|holds)/.test(n)), f.notes.join("\n"));
    assert.ok(f.lines.some((l) => l.fit === "over"), JSON.stringify(f.lines.map((l) => l.fit)));
    assert.ok(!f.warnings.some((w) => /[Ss]horten (the line|line \d|lines)/.test(w)), f.warnings.join("\n"));
    assert.ok(f.warnings.some((w) => w.includes(`as a note says: give ${way} before shortening`)), f.warnings.join("\n"));
  }
});

test("word times that give a line a tenth of a second of the take's room leave it no speech, and the fit says so and what to give instead (rule 15)", () => {
  const x = synth.voice(7.4, [[0.3, 3.0], [4.2, 7.0]], { seed: 251 });
  synth.addNoise(x, { level: 0.001, seed: 252 });
  const file = write("sliver.wav", x);
  const script = path.join(dir, "sliver.md");
  fs.writeFileSync(script, "One two three four.\nGo.\nFive six seven eight.\n");
  // Each word over most of its share of the speech, and the second line's
  // one word in the pause between.
  const timed = (a, b, list) => list.map((word, k) => ({ word, start: Number((a + ((b - a) * k) / list.length).toFixed(3)), end: Number((a + ((b - a) * (k + 0.8)) / list.length).toFixed(3)) }));
  const words = path.join(dir, "sliver.json");
  fs.writeFileSync(words, JSON.stringify({ words: [...timed(0.3, 3.0, ["one", "two", "three", "four"]), { word: "go", start: 3.55, end: 3.65 }, ...timed(4.2, 7.0, ["five", "six", "seven", "eight"])] }));
  const r = run([file, "--cues", "0,4,8", "--length", "12", "--script", script, "--words", words, "--out", path.join(dir, "fit-sliver")]);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /Line 2 \(3\.55 to 3\.65 s in the take\) is too short to hold speech: the split left it none\. The word times in sliver\.json put it where the take has no speech: check that they are this take's and that line's times, or give one file per line\n/);
});

// A take of three lines over a drone 16 dB under the voice, or over pink
// noise (`pink`, its level), the last 40 % of each line said 8 dB softer, as
// a reader lets a sentence fall: where each line's words are, and the
// script and the word times for them.
function fallingTake(name, { soft = 8, drone = -34, head = false, pink = null, shift = 0, extra = null, spans: given = null } = {}) {
  const spans = (given || [[0.6, 6.6], [7.6, 12.6], [13.6, 17.8]]).map(([a, b]) => [a + shift, b + shift]);
  const x = synth.voice(18.4 + shift, spans, { seed: 271 });
  const g = 10 ** (-soft / 20);
  for (const [a, b] of spans) {
    const from = head ? a : a + 0.6 * (b - a);
    const to = head ? a + 0.4 * (b - a) : b;
    for (let i = Math.round(from * 48000); i < Math.round(to * 48000); i++) x[i] *= g;
  }
  if (pink) synth.addPink(x, { level: pink, seed: 272 });
  else {
    const d = synth.drone(18.4 + shift, { level: drone });
    for (let i = 0; i < x.length; i++) x[i] += d[i];
  }
  if (extra) extra(x);
  const file = write(`${name}.wav`, x);
  const said = "the board shows every card in one place and how the work moves along this week when each team tells how much was done".split(" ");
  const words = [];
  let k = 0;
  const script = spans.map(([a, b]) => {
    const n = Math.round((b - a) / 0.33);
    const line = [];
    for (let j = 0; j < n; j++) {
      const w = said[k++ % said.length];
      line.push(w);
      words.push({ word: w, start: Number((a + (j * (b - a)) / n + 0.02).toFixed(3)), end: Number((a + ((j + 1) * (b - a)) / n - 0.02).toFixed(3)) });
    }
    return `${line.join(" ")}.`;
  });
  fs.writeFileSync(path.join(dir, `${name}.md`), `${script.join("\n")}\n`);
  fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ words }));
  return { file, spans, script: path.join(dir, `${name}.md`), words: path.join(dir, `${name}.json`) };
}

// How much of a stretch of the take each line of a fit left out of voice.wav.
const leftOut = (f, spans) => f.lines.map((l, i) => Math.max(0, l.source.from - spans[i][0]) + Math.max(0, spans[i][1] - l.source.to));

test("over a steady sound the noise reduction leaves, lines whose last words fall a few dB over it keep them: split by the word times, by the pauses and the script, and as one line, with --skip denoise (rule 15, R1)", () => {
  for (const head of [false, true]) {
    const t = fallingTake(`falling-${head ? "head" : "tail"}`, { head });
    const words = fit([t.file], `fit-falling-words-${head}`, "--cues", "0,8,16", "--length", "24", "--script", t.script, "--words", t.words, "--skip", "denoise");
    leftOut(words, t.spans).forEach((lost, i) => assert.ok(lost < 0.05, `by words, ${head ? "head" : "tail"}, line ${i + 1}: ${JSON.stringify(words.lines[i].source)} for ${t.spans[i]}`));
    const pauses = fit([t.file], `fit-falling-pauses-${head}`, "--cues", "0,8,16", "--length", "24", "--script", t.script, "--skip", "denoise");
    leftOut(pauses, t.spans).forEach((lost, i) => assert.ok(lost < 0.25, `by pauses, ${head ? "head" : "tail"}, line ${i + 1}: ${JSON.stringify(pauses.lines[i].source)} for ${t.spans[i]}`));
  }
  const t = fallingTake("falling-one");
  const one = fit([t.file], "fit-falling-one", "--cues", "0", "--length", "24", "--skip", "denoise");
  const s = one.lines[0].source;
  assert.ok(s.from <= t.spans[0][0] + 0.1 && s.to >= t.spans[2][1] - 0.25, JSON.stringify(s));
  // Words said 16 dB softer sink into the drone; with their times, the one
  // line keeps them all the same.
  const soft = fallingTake("falling-one-soft", { soft: 16 });
  const timed = fit([soft.file], "fit-falling-one-words", "--cues", "0", "--length", "24", "--words", soft.words, "--skip", "denoise");
  assert.ok(timed.lines[0].source.to >= soft.spans[2][1], JSON.stringify(timed.lines[0].source));
});

test("over pink noise kept with --skip denoise, lines split by their pauses and their script keep their last words said 16 dB softer, read as the take was recorded: the room's swings there are those of the room as recorded, no noise reduction's (rule 15, H16, the eighth fix round)", () => {
  // The words 16 dB softer stand a few dB over the noise and come and go
  // over it: read as a noise reduction leaves a room, those that stand apart
  // from the louder words pass for its swings, and the lines lost up to 2.2 s
  // of them.
  const t = fallingTake("falling-pink", { soft: 16, pink: 0.01 });
  const f = fit([t.file], "fit-falling-pink", "--cues", "0,8,16", "--length", "24", "--script", t.script, "--skip", "denoise");
  leftOut(f, t.spans).forEach((lost, i) => assert.ok(lost < 0.2, `line ${i + 1}: ${JSON.stringify(f.lines[i].source)} for ${t.spans[i]}`));
});

test("line files whose last words fall a few dB over a steady sound under them keep them, with --skip denoise (rule 15, R1)", () => {
  const files = [];
  for (let n = 0; n < 3; n++) {
    const x = synth.voice(5.2, [[0.5, 4.7]], { seed: 281 + n });
    for (let i = Math.round(3.0 * 48000); i < Math.round(4.7 * 48000); i++) x[i] *= 10 ** (-12 / 20);
    const d = synth.drone(5.2, { level: -34 });
    for (let i = 0; i < x.length; i++) x[i] += d[i];
    files.push(x);
  }
  const f = fit([lineFiles("falling-lines", files)], "fit-falling-lines", "--cues", "0,6,12", "--length", "18", "--skip", "denoise");
  f.lines.forEach((l) => assert.ok(l.source.from <= 0.55 && l.source.to >= 4.6, `line ${l.n}: ${JSON.stringify(l.source)}`));
});

test("a take fitted as one line whose voice rises under 10 dB over a loud steady sound once cleaned, a drone kept with --skip denoise, is laid whole with the note, never cut to a few bursts, and one over pink noise a little more than 10 dB under it is laid by its reading, which covers it (rule 15, H18)", () => {
  const drone = synth.voice(12, [[0.4, 11.4]], { seed: 291 });
  const d = synth.drone(12, { level: -24 });
  for (let i = 0; i < drone.length; i++) drone[i] += d[i];
  const pink = synth.voice(12, [[0.4, 11.4]], { seed: 291 });
  synth.addPink(pink, { level: 0.044, seed: 292 });
  for (const [name, x, said] of [["drone", drone, true], ["pink", pink, false]]) {
    const f = fit([write(`one-${name}.wav`, x)], `fit-one-${name}`, "--cues", "0", "--length", "14", "--skip", "denoise");
    const s = f.lines[0].source;
    assert.ok(s.from <= 0.45 && s.to >= 11.35, `${name}: ${JSON.stringify(s)}`);
    assert.equal(f.notes.some((n) => /^Line 1 \([^)]*\) shows no speech that stands out from the sound under it/.test(n)), said, `${name}: ${f.notes.join("\n")}`);
  }
  // Given as a line file, it is laid whole too.
  const lines = lineFiles("one-drone-lines", [drone, synth.voice(4, [[0.3, 3.7]], { seed: 293 })]);
  const g = fit([lines], "fit-one-drone-lines", "--cues", "0,14", "--length", "20", "--skip", "denoise");
  assert.ok(g.lines[0].source.from <= 0.45 && g.lines[0].source.to >= 11.35, JSON.stringify(g.lines[0].source));
  assert.ok(g.notes.some((n) => /^Line 1 \(01\.wav\) shows no speech that stands out from the sound under it, so where its words start and end is not known: all of the file's sound was laid as the line\.$/.test(n)), g.notes.join("\n"));
});

test("word times that start a short line early in a silent pause, as a speech-to-text model can, leave the line where its voice is heard on a quiet room, with no note that its words are not known (rule 15, C1)", () => {
  // Line 2's word is 0.9 s of speech after a pause of 2.5 s of a quiet room.
  const x = synth.voice(9.6, [[0.3, 2.6], [5.1, 6.0], [6.8, 9.2]], { seed: 301 });
  synth.addNoise(x, { level: 0.0004, seed: 302 });
  const file = write("early-word.wav", x);
  fs.writeFileSync(path.join(dir, "early-word.md"), "One two three four.\nNow.\nFive six seven eight.\n");
  const timed = (a, b, list) => list.map((word, k) => ({ word, start: Number((a + ((b - a) * k) / list.length).toFixed(3)), end: Number((a + ((b - a) * (k + 0.8)) / list.length).toFixed(3)) }));
  // The word "now" timed from 3.2 s, 1.9 s before it is said.
  fs.writeFileSync(path.join(dir, "early-word.json"), JSON.stringify({ words: [...timed(0.3, 2.6, ["one", "two", "three", "four"]), { word: "now", start: 3.2, end: 6.0 }, ...timed(6.8, 9.2, ["five", "six", "seven", "eight"])] }));
  const f = fit([file], "fit-early-word", "--cues", "0,4,8", "--length", "12", "--script", path.join(dir, "early-word.md"), "--words", path.join(dir, "early-word.json"));
  const l = f.lines[1];
  assert.ok(l.source.from >= 4.9, JSON.stringify(l.source));
  assert.ok(!f.notes.some((n) => /^Line 2 .*shows no speech that stands out/.test(n)), f.notes.join("\n"));
});

test("a take over a steady sound the noise reduction leaves, split by its pauses and its script, goes by the pauses between its sentences, not by a pause inside one that its soft last words lengthen (rule 15, H16)", () => {
  // Three sentences over a drone 16 dB under the voice, the last 40 % of each
  // said 8 dB softer, the first with a pause of its own of half a second.
  const lines = [[[0.6, 3.4], [3.9, 6.6]], [[7.6, 12.6]], [[13.6, 17.8]]];
  const x = synth.voice(18.4, lines.flat(), { seed: 431 });
  for (const parts of lines) {
    const a = parts[0][0];
    const b = parts[parts.length - 1][1];
    for (let i = Math.round((a + 0.6 * (b - a)) * 48000); i < Math.round(b * 48000); i++) x[i] *= 10 ** (-8 / 20);
  }
  const d = synth.drone(18.4, { level: -34 });
  for (let i = 0; i < x.length; i++) x[i] += d[i];
  const file = write("inner-pause.wav", x);
  const script = path.join(dir, "inner-pause.md");
  fs.writeFileSync(script, "The board shows every card in one place, and how the work moves along.\nEach team tells how much was done this week.\nSo the chart can grow again next week.\n");
  const f = fit([file], "fit-inner-pause", "--cues", "0,8,16", "--length", "24", "--script", script, "--skip", "denoise");
  const spans = lines.map((parts) => [parts[0][0], parts[parts.length - 1][1]]);
  leftOut(f, spans).forEach((lost, i) => assert.ok(lost < 0.25, `line ${i + 1}: ${JSON.stringify(f.lines[i].source)} for ${spans[i]}`));
});

test("a take over a loud steady sound split right by its pauses and its script, a long line beside a one-word one, gets no note on the split, each line holding about its share of the script's letters; without the script the same split gets none either, cut at pauses far longer than any left inside its lines, and gets it where a pause left inside the long line is near those (rule 15, H20, the ninth fix round)", () => {
  const x = synth.voice(20, [[0.4, 12.9], [13.8, 14.3], [15.2, 19.4]], { seed: 441 });
  const d = synth.drone(20, { level: -36 });
  for (let i = 0; i < x.length; i++) x[i] += d[i];
  const file = write("drone-long-short.wav", x);
  const script = path.join(dir, "drone-long-short.md");
  fs.writeFileSync(script, "So the board shows every card in one place, and how the work moves along this week when each team tells how much was done.\nOkay.\nThen the chart grows again, week by week.\n");
  const note = /may not be where the lines end/;
  const f = fit([file], "fit-drone-long-short", "--cues", "0,15,18", "--length", "26", "--script", script, "--skip", "denoise");
  assert.ok(f.lines[0].source.to < 13.3 && f.lines[1].source.from > 13.4 && f.lines[1].source.to < 14.8 && f.lines[2].source.from > 14.8, JSON.stringify(f.lines.map((l) => l.source)));
  assert.ok(!f.notes.some((n) => note.test(n)), f.notes.join("\n"));
  const plain = fit([file], "fit-drone-long-short-plain", "--cues", "0,15,18", "--length", "26", "--skip", "denoise");
  assert.ok(!plain.notes.some((n) => note.test(n)), plain.notes.join("\n"));
  // The long sentence with two pauses of its own near those between the
  // sentences: the split may be off, and says so.
  const y = synth.voice(20, [[0.4, 4.4], [5.1, 8.9], [9.6, 12.9], [13.8, 14.3], [15.2, 19.4]], { seed: 441 });
  for (let i = 0; i < y.length; i++) y[i] += d[i];
  const doubt = fit([write("drone-long-short-doubt.wav", y)], "fit-drone-long-short-doubt", "--cues", "0,15,18", "--length", "26", "--skip", "denoise");
  assert.ok(doubt.notes.some((n) => note.test(n)), doubt.notes.join("\n"));
});

test("a take over a loud steady room kept with --skip denoise, split by its pauses with no script, goes by the pauses between its sentences, which each sentence's last sound fading into them lengthens, not by the longer quiet inside a sentence (rule 15, G7)", () => {
  // Five sentences of two parts with 0.85 s of the room between the parts;
  // each sentence ends in a sound 6 dB over the room for 0.3 s, then 0.75 s
  // of the room alone. The room sits 24 dB under the voice.
  const sentences = [];
  let t = 0.4;
  for (let k = 0; k < 5; k++) {
    sentences.push([[t, t + 1.6], [t + 2.45, t + 4.0]]);
    t += 4.0 + 0.3 + 0.75;
  }
  const seconds = t;
  const x = synth.voice(seconds, sentences.flat(), { seed: 461 });
  synth.addNoise(x, { level: 0.017, seed: 462 });
  const tail = synth.addNoise(new Float32Array(x.length), { level: 0.029, seed: 463 });
  for (const parts of sentences) {
    const end = parts[1][1];
    for (let i = Math.round(end * 48000); i < Math.round((end + 0.3) * 48000); i++) x[i] += tail[i];
  }
  const file = write("fading-ends.wav", x);
  const f = fit([file], "fit-fading-ends", "--cues", "0,5,10,15,20", "--length", String(Math.ceil(seconds) + 1), "--skip", "denoise");
  f.lines.forEach((l, i) => assert.ok(l.source.from > sentences[i][0][0] - 0.3 && l.source.to < sentences[i][1][1] + 0.6, `line ${i + 1}: ${JSON.stringify(l.source)} for ${JSON.stringify(sentences[i])}`));
});

test("on a quiet room a line split by its word times keeps the sound those times reach into past its reading, a word said far softer than the rest as a noise reduction leaves one, and gains nothing where they reach into silence (rule 15, H19)", () => {
  // Three lines in a quiet room; the last 1.2 s of line 2 said 36 dB softer,
  // under the reading's threshold 30 dB under the voice but well over the room.
  const spans = [[0.4, 3.2], [4.0, 8.0], [8.8, 11.6]];
  const x = synth.voice(12.2, spans, { seed: 471 });
  for (let i = Math.round(6.8 * 48000); i < Math.round(8.0 * 48000); i++) x[i] *= 10 ** (-36 / 20);
  synth.addNoise(x, { level: 0.00005, seed: 472 });
  const file = write("quiet-soft-end.wav", x);
  const script = path.join(dir, "quiet-soft-end.md");
  fs.writeFileSync(script, "One two three four.\nFive six seven eight nine ten.\nEleven twelve thirteen.\n");
  const timed = (a, b, list) => list.map((word, k) => ({ word, start: Number((a + ((b - a) * k) / list.length).toFixed(3)), end: Number((a + ((b - a) * (k + 0.9)) / list.length).toFixed(3)) }));
  const words = path.join(dir, "quiet-soft-end.json");
  fs.writeFileSync(words, JSON.stringify({ words: [...timed(0.4, 3.2, ["one", "two", "three", "four"]), ...timed(4.0, 8.0, ["five", "six", "seven", "eight", "nine", "ten"]), ...timed(8.8, 11.6, ["eleven", "twelve", "thirteen"])] }));
  const f = fit([file], "fit-quiet-soft-end", "--cues", "0,5,10", "--length", "16", "--script", script, "--words", words);
  assert.ok(f.lines[1].source.to >= 7.9, JSON.stringify(f.lines[1].source));
});

test("a take whose steady sound within 30 dB of the voice the noise reduction took down, its soft words with it, keeps each line's words by their word times, at a line's end or its start, split by them or fitted as one line (rule 15, H16)", () => {
  for (const head of [false, true]) {
    // Words said 16 dB softer, a few dB over a drone 16 dB under the voice.
    const t = fallingTake(`taken-down-${head ? "head" : "tail"}`, { soft: 16, head });
    const words = fit([t.file], `fit-taken-down-${head}`, "--cues", "0,8,16", "--length", "24", "--script", t.script, "--words", t.words);
    leftOut(words, t.spans).forEach((lost, i) => assert.ok(lost < 0.05, `by words, ${head ? "head" : "tail"}, line ${i + 1}: ${JSON.stringify(words.lines[i].source)} for ${t.spans[i]}`));
    const one = fit([t.file], `fit-taken-down-one-${head}`, "--cues", "0", "--length", "24", "--words", t.words);
    const s = one.lines[0].source;
    assert.ok(s.from <= t.spans[0][0] && s.to >= t.spans[2][1], `as one line, ${head ? "head" : "tail"}: ${JSON.stringify(s)}`);
  }
});

// Whether a fit's noise reduction took the room down 10 dB or more, as
// ffmpeg 8's takes a drone down; ffmpeg 4.4's leaves one as it was, and soft
// words within about 4 dB of it with it, a limit README's Limits states.
const tookDown = (f) => f.before.room - f.before.roomAfter >= 10;

test("a take whose steady sound within 30 dB of the voice the noise reduction took down, split by its pauses and its script, keeps the soft words that went down with it at each line's end or start (rule 15, H16)", (ctx) => {
  for (const head of [false, true]) {
    // Words said 16 dB softer, a few dB over a drone 20 dB under the voice.
    const t = fallingTake(`taken-down-pauses-${head ? "head" : "tail"}`, { soft: 16, drone: -38, head });
    const f = fit([t.file], `fit-taken-down-pauses-${head}`, "--cues", "0,8,16", "--length", "24", "--script", t.script);
    if (!tookDown(f)) {
      ctx.diagnostic(`the noise reduction left the drone at ${f.before.roomAfter} dBFS, as ffmpeg 4.4's does: the soft words stay within about 4 dB of it`);
      continue;
    }
    leftOut(f, t.spans).forEach((lost, i) => assert.ok(lost < 0.1, `${head ? "head" : "tail"}, line ${i + 1}: ${JSON.stringify(f.lines[i].source)} for ${t.spans[i]}`));
  }
});

test("a line played faster to fit keeps its soft words in its length: from a take whose steady sound within 30 dB of the voice the noise reduction took down, its edges moving with the speed, by its word times or its pauses, and on a quiet room where its word times reached past its reading (rule 15, H16)", (ctx) => {
  // By word times, words a few dB over a drone 16 dB under the voice; by
  // the pauses and the script, over one 20 dB under it, which they stand
  // 4 dB or more over once cleaned. Two lines have too little room, and
  // with their pauses kept they play faster.
  for (const [by, drone] of [["words", -34], ["pauses", -38]]) {
    const t = fallingTake(`faster-${by}`, { soft: 16, drone });
    const f = fit([t.file], `fit-faster-${by}`, "--cues", "0,5.2,10.2", "--length", "14.4", "--script", t.script, "--skip", "pauses", ...(by === "words" ? ["--words", t.words] : []));
    if (by === "pauses" && !tookDown(f)) {
      ctx.diagnostic(`the noise reduction left the drone at ${f.before.roomAfter} dBFS, as ffmpeg 4.4's does: the soft words stay within about 4 dB of it`);
      continue;
    }
    const faster = f.lines.filter((l) => l.speed > 1.001);
    assert.ok(faster.length >= 2, JSON.stringify(f.lines.map((l) => [l.speed, l.length])));
    for (const l of faster) {
      const said = t.spans[l.n - 1][1] - t.spans[l.n - 1][0];
      assert.ok(l.length >= said / l.speed - 0.15, `by ${by}, line ${l.n}: ${l.length} s at ${l.speed} for ${said} s of words`);
    }
  }
  // A quiet room, the last 1.2 s of line 2 said 36 dB softer, which only
  // its word times reach.
  const spans = [[0.4, 3.2], [4.0, 8.0], [8.8, 11.6]];
  const x = synth.voice(12.2, spans, { seed: 471 });
  for (let i = Math.round(6.8 * 48000); i < Math.round(8.0 * 48000); i++) x[i] *= 10 ** (-36 / 20);
  synth.addNoise(x, { level: 0.00005, seed: 472 });
  const file = write("faster-quiet.wav", x);
  const script = path.join(dir, "faster-quiet.md");
  fs.writeFileSync(script, "One two three four.\nFive six seven eight nine ten.\nEleven twelve thirteen.\n");
  const timed = (a, b, list) => list.map((word, k) => ({ word, start: Number((a + ((b - a) * k) / list.length).toFixed(3)), end: Number((a + ((b - a) * (k + 0.9)) / list.length).toFixed(3)) }));
  const words = path.join(dir, "faster-quiet.json");
  fs.writeFileSync(words, JSON.stringify({ words: [...timed(0.4, 3.2, ["one", "two", "three", "four"]), ...timed(4.0, 8.0, ["five", "six", "seven", "eight", "nine", "ten"]), ...timed(8.8, 11.6, ["eleven", "twelve", "thirteen"])] }));
  const q = fit([file], "fit-faster-quiet", "--cues", "0,3.4,7.2", "--length", "11", "--script", script, "--words", words, "--skip", "pauses");
  const l = q.lines[1];
  assert.ok(l.speed > 1.001 && l.length >= 4.0 / l.speed - 0.15, `${l.length} s at ${l.speed}`);
});

// How much of each stretch of speech no line holds, in seconds.
const heldBy = (f, spans) => spans.map(([a, b]) => {
  let held = 0;
  for (const l of f.lines) if (l.source) held += Math.max(0, Math.min(b, l.source.to) - Math.max(a, l.source.from));
  return b - a - held;
});

test("a take over a steady sound 14 dB under the voice that stays under the words, split by its pauses with no script, keeps every sentence in its lines, the pauses held to that sound as with a script, and the notes say the room is loud and stays and that words within about 4 dB of it can be lost, which word times prevent (rule 15, the blocker of the fifth fix round)", () => {
  // Three sentences over a drone 14 dB under the voice, the first 40 % of
  // each said 10 dB softer: the plain reading's threshold, 8 dB over the
  // drone, takes a sentence's soft start for a pause.
  const t = fallingTake("near-no-script", { soft: 10, drone: -32, head: true });
  const f = fit([t.file], "fit-near-no-script", "--cues", "0,8,16", "--length", "24", "--skip", "denoise");
  heldBy(f, t.spans).forEach((lost, i) => assert.ok(lost < 0.3, `sentence ${i + 1} (${t.spans[i]}): ${JSON.stringify(f.lines.map((l) => l.source))}`));
  assert.ok(f.notes.some((n) => /^The room is loud, \d+ dB under the voice, and stays under the words: --skip denoise left the noise reduction out\.$/.test(n)), f.notes.join("\n"));
  const near = f.notes.findIndex((n) => /^Words within about 4 dB of the steady sound under this take cannot be told from it, so a line can lose them at its start or end, and the split can go by the wrong pauses\. Listen at the lines' edges in wave\.png, and give the script with --script, and its word times with --words, to keep every word\.$/.test(n));
  assert.ok(near > f.notes.findIndex((n) => /^The room is loud/.test(n)), f.notes.join("\n"));
  assert.equal(f.before.edgesNear, true);
  const md = fs.readFileSync(path.join(dir, "fit-near-no-script", "VOICE.md"), "utf8");
  assert.match(md, /Starts and ends are where the words stand out from the steady sound under the take: softer words, within about 4 dB of it, can be left out at a line's start or end, as a note says\./);
  // Split by the word times, a line keeps its words, and nothing is said of them.
  const w = fit([t.file], "fit-near-words", "--cues", "0,8,16", "--length", "24", "--script", t.script, "--words", t.words, "--skip", "denoise");
  assert.ok(!w.notes.some((n) => /^Words within about 4 dB/.test(n)), w.notes.join("\n"));
  assert.ok(!w.before.edgesNear);
  // With --no-clean the loud room is said too, as the take was left.
  const nc = fit([t.file], "fit-near-no-clean", "--cues", "0,8,16", "--length", "24", "--script", t.script, "--no-clean");
  assert.ok(nc.notes.some((n) => /^The room is loud, \d+ dB under the voice, and stays under the words: --no-clean left the take as it was\.$/.test(n)), nc.notes.join("\n"));
  assert.ok(nc.notes.some((n) => /^Words within about 4 dB of the steady sound under this take cannot be told from it, so a line can lose them .*give the script's word times with --words to keep every word\.$/.test(n)), nc.notes.join("\n"));
  // As one line, with no word times: the note for its edges.
  const one = fit([t.file], "fit-near-one", "--cues", "0", "--length", "24", "--skip", "denoise");
  assert.ok(one.notes.some((n) => /^Words within about 4 dB of the steady sound under this take cannot be told from it, so the line can lose them at its start or end\. Listen at its edges in wave\.png, and give the word times with --words to keep every word\.$/.test(n)), one.notes.join("\n"));
});

test("over a steady sound 20 dB under the voice that the noise reduction takes down past 30 dB under it, nothing is said of words within 4 dB of a sound that stays, and the note on the room is the music caveat's; where it leaves the sound as it was, the note comes (rule 15)", async (ctx) => {
  const t = fallingTake("near-taken", { soft: 10, drone: -38, head: true });
  const f = fit([t.file], "fit-near-taken", "--cues", "0,8,16", "--length", "24", "--script", t.script);
  // ffmpeg 8's noise reduction takes the drone down; 4.4's leaves it.
  const older = (await require("../skills/voiceoverfit/scripts/lib/clean").floorOffset()) !== 0;
  assert.equal(tookDown(f), !older, JSON.stringify(f.before));
  assert.equal(f.clean.steps.some((x) => /^Left out the noise reduction/.test(x)), older, f.clean.steps.join("\n"));
  if (!tookDown(f)) {
    ctx.diagnostic(`the noise reduction left the drone at ${f.before.roomAfter} dBFS, as ffmpeg 4.4's does: it is left out, and the note comes`);
    assert.ok(f.notes.some((n) => /^Words within about 4 dB/.test(n)), f.notes.join("\n"));
    return;
  }
  assert.ok(!f.notes.some((n) => /^Words within about 4 dB|stays under the words/.test(n)), f.notes.join("\n"));
  assert.ok(!f.before.edgesNear);
});

// A narration over plucked music with two rests, as room.test.js's music
// take, the music `scale` times as loud, with `lead` seconds of the music
// alone before the first word and after the last.
function overMusic(name, { lead = 0, scale = 1 } = {}) {
  const spans = [[0.5, 3.4], [4.3, 7.6], [8.5, 11.0], [12.1, 15.3], [16.2, 18.9], [19.9, 23.2], [24.1, 27.0], [28.0, 29.4]].map(([a, b]) => [a + lead, b + lead]);
  const x = synth.voice(30 + 2 * lead, spans, { seed: 71 });
  const notes = [523, 587, 659, 784, 659, 587, 523, 440];
  const rests = [[11.3, 11.7], [23.4, 23.8]].map(([a, b]) => [a + lead, b + lead]);
  for (let i = 0; i < x.length; i++) {
    const t = i / 48000;
    if (rests.some(([a, b]) => t >= a && t < b)) continue;
    const u = (t % 0.25) / 0.25;
    x[i] += scale * 0.009 * (Math.floor(t / 2) % 2 ? 2 : 1) * Math.min(1, u * 20) * (1 - 0.6 * u) * Math.sin(2 * Math.PI * notes[Math.floor(t / 0.25) % notes.length] * t);
  }
  synth.addNoise(x, { level: 0.0002, seed: 72 });
  return { file: write(`${name}.wav`, x), spans };
}

test("a line file over music, two seconds of the music alone before its first word and after its last, is laid from that word to the last, its notes read as they come and none taken for a word as over a steady sound (rule 15, the fifth fix round)", () => {
  const m = overMusic("music-line-lead", { lead: 2, scale: 2 });
  const plain = write("music-line-plain.wav", synth.voice(10, [[0.3, 9.6]], { seed: 691 }));
  const at = lineFiles("music-lead-lines", [plain, m.file].map((f) => decode(f)));
  const f = fit([at], "fit-music-lead-lines", "--cues", "0,12", "--length", "50");
  const s = f.lines[1].source;
  assert.ok(s.from > 1.5 && s.to < 33, JSON.stringify(s));
});

test("line files whose soft ends went down with a steady sound within 30 dB of the voice that the noise reduction took down keep them, held to what it left as a take's lines are (rule 15, H16, the fifth fix round)", (ctx) => {
  // Three files of a sentence each, its last 40 % said 12 dB softer, 6 dB
  // over a drone 18 dB under the voice.
  const files = [];
  for (let k = 0; k < 3; k++) {
    const x = synth.voice(5.6, [[0.4, 5.0]], { seed: 701 + k });
    for (let i = Math.round((0.4 + 0.6 * 4.6) * 48000); i < Math.round(5.0 * 48000); i++) x[i] *= 10 ** (-12 / 20);
    const d = synth.drone(5.6, { level: -36 });
    for (let i = 0; i < x.length; i++) x[i] += d[i];
    files.push(x);
  }
  const at = lineFiles("taken-soft-lines", files);
  const f = fit([at], "fit-taken-soft-lines", "--cues", "0,7,14", "--length", "21");
  if (!/^Took the room noise down/.test(f.clean.steps.find((x) => /noise/.test(x)) || "")) ctx.diagnostic(`the noise reduction: ${f.clean.steps.join(" | ")}`);
  // Each line to its last word, at 5 s, and the decay after it.
  f.lines.forEach((l, i) => assert.ok(l.source.to >= 5.04, `line ${i + 1}: ${JSON.stringify(l.source)}`));
});

test("line files over a steady sound 14 to 17 dB under the voice that stays under their words, their last 40 % said 12 dB softer, each start at their first word and run on to the file's last sound, which keeps those words, and the notes and VOICE.md say so; with --no-clean each file also gets the note that the room is loud and stays, and check of the fit's voice.wav reads that room in the lines (rule 15, the line files of the sixth and seventh fix rounds)", () => {
  // As the recheck's softlines-32-12: a sentence from 0.4 to 5.0 s in each
  // file of 5.6 s, its soft end about 2 dB over a drone at -32 dBFS.
  const files = [];
  for (let k = 0; k < 3; k++) {
    const x = synth.voice(5.6, [[0.4, 5.0]], { seed: 701 + k });
    for (let i = Math.round((0.4 + 0.6 * 4.6) * 48000); i < Math.round(5.0 * 48000); i++) x[i] *= 10 ** (-12 / 20);
    const d = synth.drone(5.6, { level: -32 });
    for (let i = 0; i < x.length; i++) x[i] += d[i];
    files.push(x);
  }
  const at = lineFiles("stays-soft-lines", files);
  for (const flag of ["--skip", "--no-clean"]) {
    const f = fit([at], `fit-stays-soft-lines${flag}`, "--cues", "0,7,14", "--length", "21", ...(flag === "--skip" ? ["--skip", "denoise"] : ["--no-clean"]));
    f.lines.forEach((l, i) => assert.ok(l.source.from >= 0.25 && l.source.from <= 0.4 && l.source.to >= 5.55, `${flag}, line ${i + 1}: ${JSON.stringify(l.source)}`));
    assert.ok(f.notes.some((n) => /^Line files 01\.wav, 02\.wav and 03\.wav: words within about 4 dB of the steady sound under their voices cannot be told from it\. Each line starts at its file's first word that stands out from that sound, so a softer word before it can be lost, and runs on after the last such word to its file's last sound, which keeps softer words at its end; a line gives that stretch up first where it is too long for its time, and its captions end at that last word\. A file with more than its words in it can be trimmed to them\.$/.test(n)), f.notes.join("\n"));
    assert.equal(f.before.edgesNear, true);
    assert.match(f.md, /\nStarts and ends are where the first word starts and the last one ends, but for a line file whose words sit over a steady sound that stays under them: words within about 4 dB of that sound cannot be told from it, so that line starts at its first word that stands out from it and runs on after its last such word to its file's last sound where it has the time, as a note says, and its captions end at that word\.\n/);
    const loud = f.notes.filter((n) => /^Line files? .*: the room is loud, \d+ dB under the voice, and stays under the words: /.test(n));
    if (flag === "--no-clean") {
      assert.ok(loud.length >= 1 && loud.every((n) => /--no-clean left it as it was\.$/.test(n)), f.notes.join("\n"));
      assert.equal(loud.reduce((s, n) => s + (n.match(/\d+\.wav/g) || []).length, 0), 3, f.notes.join("\n"));
      const k = check(f.voice, "check-stays-soft-lines-nc");
      assert.equal(k.row("room").status, "fail", JSON.stringify(k.row("room")));
    } else assert.ok(loud.every((n) => /--skip denoise left the noise reduction out\.$/.test(n)) && loud.length >= 1, f.notes.join("\n"));
  }
  // By default the line keeps its soft end on any ffmpeg: run on to the
  // file's last sound where the noise reduction leaves the sound, as ffmpeg
  // 4.4's does and is left out for, else held to what it left.
  const d = fit([at], "fit-stays-soft-lines-default", "--cues", "0,7,14", "--length", "21");
  d.lines.forEach((l, i) => assert.ok(l.source.to >= 5.04, `default, line ${i + 1}: ${JSON.stringify(l.source)}`));
});

test("a take whose sentences each end in a sound a few dB over a room 22 dB under the voice, fitted by its pauses with no script and the noise reduction run, either goes by the pauses between its sentences or says the split may be off once a line runs over beside one under half of an even share, with no advice to shorten that line; with the script every line is one sentence (rule 15, the sixth fix round)", () => {
  // lines.test.js's fading-ends take, as the recheck made it, the room at
  // 0.017: 22 dB under the voice as read.
  const sentences = [];
  let t = 0.4;
  for (let k = 0; k < 5; k++) {
    sentences.push([[t, t + 1.6], [t + 2.45, t + 4.0]]);
    t += 4.0 + 0.3 + 0.75;
  }
  const x = synth.voice(t, sentences.flat(), { seed: 461 });
  synth.addNoise(x, { level: 0.017, seed: 462 });
  const tail = synth.addNoise(new Float32Array(x.length), { level: 0.029, seed: 463 });
  for (const parts of sentences) {
    const end = parts[1][1];
    for (let i = Math.round(end * 48000); i < Math.round((end + 0.3) * 48000); i++) x[i] += tail[i];
  }
  const file = write("fading-ends-nr.wav", x);
  // Each line all of its own sentence and none of the next one or the one
  // before: on ffmpeg 4.4, whose noise reduction takes the room down less, a
  // line keeps the sound fading after its sentence and ends up to 0.66 s
  // after its last word, short of the next sentence.
  const right = (f) => f.lines.every((l, i) => l.source && l.source.from > (i ? sentences[i - 1][1][1] : 0) && l.source.from <= sentences[i][0][0] + 0.05 && l.source.to >= sentences[i][1][1] - 0.05 && l.source.to < (i + 1 < sentences.length ? sentences[i + 1][0][0] : t));
  // On cues that give each line time and on cues that do not: where the
  // split went inside a sentence, the note says so, whether or not a line
  // then runs over, and no line is told to be shortened.
  for (const [cues, length] of [["0,5,10,15,20", Math.ceil(t) + 2], ["0,7,14,21,28", 36]]) {
    const f = fit([file], `fit-fading-ends-nr-${cues.length}`, "--cues", cues, "--length", String(length));
    // ffmpeg 4.4's step says how often it ran the denoiser, with no drop.
    assert.ok(/^Took the room noise down(?:, running (?:twice|\d+ times) over its own output \([^)]*\))?\./.test(f.clean.steps.find((s) => /noise/.test(s)) || ""), f.clean.steps.join(" | "));
    if (right(f)) continue;
    assert.ok(f.notes.some((n) => /^Line \d holds [\d.]+ s, more than an even share of the [\d.]+ s the lines hold, while line \d holds only [\d.]+ s, under half of one: the pauses the split went by may not be where the lines end\./.test(n)), f.notes.join("\n"));
    assert.ok(!f.warnings.some((w) => /[Ss]horten (the line|line \d|lines)/.test(w)), f.warnings.join("\n"));
    if (f.lines.some((l) => l.fit === "over")) assert.ok(f.warnings.some((w) => /The split may have given (it|line \d|lines [\d, and]+) words of (another line|other lines), as a note says: give the script with --script before shortening (it|them)\./.test(w)), f.warnings.join("\n"));
    // On ffmpeg 4.4, whose runs over their own output leave the room
    // swinging, a line too long for its cue is tightened by its pauses
    // where the take reads them as recorded: once cleaned, the sound a
    // sentence ends in stands over what the runs left of the room, and the
    // pause after it reads shorter (H28; tightened by 0.81 s, it ran 0.53 s
    // over where 1.38 s let it fit).
    if (cues === "0,5,10,15,20" && /over its own output/.test(f.clean.steps.join(" "))) {
      assert.ok(f.lines.some((l) => l.tightened >= 1.3), f.lines.map((l) => `${l.n}: ${l.tightened}`).join(" "));
      // And a note says a sentence's soft end inside such a line can go
      // with the pause after it (the ninth fix round).
      assert.ok(f.notes.some((n) => /^Lines? [\d, and]+ (was|were) tightened by (its|their) pauses as the take was recorded, since ffmpeg 4\.4's runs of the noise reduction leave the room swinging: a sentence's soft end inside a line reads as part of the pause after it there, and can go with that pause\./.test(n)), f.notes.join("\n"));
    }
  }
  const script = path.join(dir, "fading-ends-nr.md");
  fs.writeFileSync(script, ["One two three four five six.", "Seven eight nine ten eleven twelve.", "Thirteen fourteen fifteen sixteen.", "Seventeen eighteen nineteen twenty.", "Twenty one twenty two twenty three."].join("\n") + "\n");
  const s = fit([file], "fit-fading-ends-nr-script", "--cues", "0,5,10,15,20", "--length", String(Math.ceil(t) + 2), "--script", script);
  assert.ok(right(s), s.lines.map((l) => JSON.stringify(l.source)).join(" "));
});

test("a clean of the voice.wav of a fit of text-to-speech line files, whose lines hold no pause to hear the room in, gives the room as the fit read it, digital silence before and after, as check of it and check of what the clean made do, and so does a clean of a text-to-speech take's fit (D6, H29, the sixth fix round)", () => {
  const lines = lineFiles("tts-lines-cleaned", [61, 62, 63].map((seed) => synth.ttsLine(2.6, 0.25, 2.35, { seed })));
  const f = fit([lines], "fit-tts-lines-cleaned", "--cues", "0,3,6", "--length", "9");
  const c = clean(f.voice, "clean-tts-lines-cleaned", "--max-pause", "0");
  assert.deepEqual(c.room, { recorded: -120, before: -120, cleanedTake: -120, after: -120, where: "lines", byFit: "line files" });
  // This clean read none of it: no Room line, no row and no figure after,
  // where it gave the fit's reading as the room before and after (D17 of
  // the v9 decisions); VOICE.md says what this clean read, and not how the
  // fit read the line files (D21 of the v10 decisions).
  assert.doesNotMatch(c.stdout, /\n  Room /);
  const md = fs.readFileSync(path.join(dir, "clean-tts-lines-cleaned", "VOICE.md"), "utf8");
  assert.doesNotMatch(md, /Room tone at the new loudness|Quiet stretches|so the room is the digital silence/);
  assert.ok(md.includes("No pause inside a line here is long enough to hear the room in, so the room tone is not measured."), md);
  assert.doesNotMatch(md, /the fit read/);
  // Check of what that clean made reads its room as that fit read it, as
  // that clean's clean.json keeps it, as info.
  const k = check(c.voice, "check-clean-tts-lines-cleaned");
  assert.equal(k.row("room").status, "info", k.row("room").found);
  assert.equal(k.row("room").found, "digital silence, so no room can be heard in it, as the fit read it in the line files: no pause inside a line here is long enough to hear the room in");
  // A take of text to speech, its words in one line each with no pause.
  const take = write("tts-take-cleaned.wav", Float32Array.from([...synth.ttsLine(2.6, 0.25, 2.35, { seed: 64 }), ...synth.ttsLine(2.6, 0.25, 2.35, { seed: 65 })]));
  const g = fit([take], "fit-tts-take-cleaned", "--cues", "0,3", "--length", "6");
  const t = clean(g.voice, "clean-tts-take-cleaned", "--max-pause", "0");
  assert.equal(t.room.after, -120, JSON.stringify(t.room));
  assert.ok(fs.readFileSync(path.join(dir, "clean-tts-take-cleaned", "VOICE.md"), "utf8").includes("No pause inside a line here is long enough to hear the room in, so the room tone is not measured."));
  assert.equal(check(t.voice, "check-clean-tts-take-cleaned").row("room").found, "digital silence, so no room can be heard in it, as the fit read it in the take: no pause inside a line here is long enough to hear the room in");
});

test("line files over a steady sound that stays, with the near silence a recorder leaves before the room starts or after it stops, a little over digital silence, are laid from their first word to where that sound stops, and check of the fit's voice.wav, and of what a clean of it made, read the room there, never that near silence, with the noise reduction left out and with it run (rule 15, I4's long-lines, the sixth fix round)", () => {
  // Four phrases from 0.4 to 9.0 s with pauses of 0.6 s, the last 40 % of
  // them 12 dB softer, over a drone at -32 dBFS, with noise alone at about
  // -85 dBFS, 50 dB under the file's room and over digital silence's -90:
  // 0.3 s of it before the first file's drone, 0.3 s after the second's,
  // 0.2 s before and after the third's. Under a twentieth of each file, so
  // the room is read between the words, as in long 4min's first 40 s.
  const near = (n, seed) => synth.addNoise(new Float32Array(Math.round(n * 48000)), { level: 10 ** (-85 / 20) / 0.606, seed });
  const files = [[0.3, 0], [0, 0.3], [0.2, 0.2]].map(([before, after], k) => {
    const x = synth.voice(9.6, [[0.4, 2.4], [3.0, 5.0], [5.6, 7.6], [8.2, 9.0]], { seed: 711 + k });
    for (let i = Math.round((0.4 + 0.6 * 8.6) * 48000); i < Math.round(9.0 * 48000); i++) x[i] *= 10 ** (-12 / 20);
    const d = synth.drone(9.6, { level: -32 });
    for (let i = 0; i < x.length; i++) x[i] += d[i];
    const lead = near(before, 721 + k);
    const tail = near(after, 731 + k);
    const y = new Float32Array(lead.length + x.length + tail.length);
    y.set(lead, 0);
    y.set(x, lead.length);
    y.set(tail, lead.length + x.length);
    return y;
  });
  const at = lineFiles("near-silent-edge-lines", files);
  const f = fit([at], "fit-near-silent-edges", "--cues", "0,11,22", "--length", "33", "--skip", "denoise");
  assert.equal(f.before.edgesNear, true);
  // Each line from its first word, 0.4 s after its drone starts, less the
  // 0.08 s kept ahead of a line, to where its drone stops, and no further
  // than the 0.15 s kept after a line.
  [[0.7, 9.9], [0.4, 9.6], [0.6, 9.8]].forEach(([from, to], i) => {
    const s = f.lines[i].source;
    assert.ok(s.from >= from - 0.15 && s.from <= from && s.to >= to - 0.05 && s.to <= to + 0.2, `line ${i + 1}: ${JSON.stringify(s)}`);
  });
  const k = check(f.voice, "check-near-silent-edges");
  assert.equal(k.row("room").status, "fail", JSON.stringify(k.row("room")));
  // What a clean made of it with its noise reduction left out, as ffmpeg
  // 4.4's is for leaving such a room as it was: its room as the clean's
  // After gives it.
  const c = clean(f.voice, "clean-near-silent-edges", "--max-pause", "0", "--skip", "denoise");
  const kc = check(c.voice, "check-clean-near-silent-edges");
  assert.equal(kc.row("room").status, "fail", JSON.stringify(kc.row("room")));
  assert.ok(Number.isFinite(c.room.after) && kc.audio.room === c.room.after, `${kc.audio.room} against ${JSON.stringify(c.room)}`);
  // With the noise reduction run, which takes that near silence under
  // digital silence's -90 and the drone down within 30 dB of the voice on
  // ffmpeg 8 (on 4.4 it is left out, as above): the room as it left it,
  // never digital silence, which the near silence became.
  const d = fit([at], "fit-near-silent-edges-default", "--cues", "0,11,22", "--length", "33");
  const kd = check(d.voice, "check-near-silent-edges-default");
  assert.ok(kd.audio.room > -60 && ["warn", "fail"].includes(kd.row("room").status), JSON.stringify(kd.row("room")));
});

test("line files and a take fitted as one line with a second and a half of their room before and after their words, a pink room 24 dB under the voice, start at their first word and end at their last, where ffmpeg 4.4's runs of its noise reduction leave that room swinging as on any ffmpeg; with --skip denoise, the room staying, each starts at its first word too and runs on to its file's last sound, its captions ending at its last word (rule 15, the seventh fix round)", () => {
  // Three sentences of a reader with pauses of their own, from 1.5 s to 8 s
  // of each file of 9.5 s.
  const lead = (k) => {
    const x = synth.voice(9.5, [[1.5, 3.4], [3.75, 5.3], [5.7, 8.0]], { seed: 801 + k });
    synth.addPink(x, { level: 0.006, seed: 811 + k });
    return x;
  };
  const at = lineFiles("pink-lead-lines", [0, 1, 2].map(lead));
  const words = (l, i, tail = 0.4) => assert.ok(l.source.from >= 1.3 && l.source.from <= 1.5 && l.source.to <= 8.0 + tail, `line ${i + 1}: ${JSON.stringify(l.source)}`);
  const f = fit([at], "fit-pink-lead-lines", "--cues", "0,9,18", "--length", "27");
  f.lines.forEach((l, i) => words(l, i));
  const one = fit([write("pink-lead-take.wav", lead(0))], "fit-pink-lead-one", "--cues", "0", "--length", "9");
  words(one.lines[0], 0);
  // The three as one take, split by its script: its first line starts and
  // its last ends where the take was split, by its words.
  const takes = [0, 1, 2].map(lead);
  const joined = new Float32Array(takes.reduce((n, x) => n + x.length, 0));
  takes.reduce((at, x) => (joined.set(x, at), at + x.length), 0);
  const scriptOf = path.join(dir, "pink-lead-take3.md");
  fs.writeFileSync(scriptOf, "First sentence of the take.\nSecond sentence of the take.\nThird sentence of the take.\n");
  const t = fit([write("pink-lead-take3.wav", joined)], "fit-pink-lead-take3", "--cues", "0,9,18", "--length", "27", "--script", scriptOf);
  t.lines.forEach((l, i) => assert.ok(l.source.from >= 9.5 * i + 1.3 && l.source.from <= 9.5 * i + 1.5 && l.source.to <= 9.5 * i + 8.4, `take, line ${i + 1}: ${JSON.stringify(l.source)}`));
  // With the room left under the words, and the script for captions.
  const script = path.join(dir, "pink-lead-lines.md");
  fs.writeFileSync(script, "First sentence of the take.\nThe second sentence of the take.\nThe third.\n");
  const s = fit([at], "fit-pink-lead-lines-sd", "--cues", "0,9,18", "--length", "27", "--skip", "denoise", "--script", script);
  assert.equal(s.before.edgesNear, true);
  s.lines.forEach((l, i) => {
    words(l, i, 1.6);
    assert.ok(Math.abs(l.start - (l.cueTime + 0.2)) < 0.01, `line ${i + 1} starts at ${l.start}`);
  });
  const phrases = read(path.join(dir, "fit-pink-lead-lines-sd", "phrases.json")).phrases;
  s.lines.forEach((l, i) => {
    const p = phrases.find((x) => x.line === l.n);
    // Its words from 1.5 to 8.0 s of its file, laid from its start.
    const wordsEnd = l.start + (8.0 - (l.source.from + 0.08));
    assert.ok(Math.abs(p.start - l.start) < 0.01 && p.end <= wordsEnd + 0.1 && p.end >= wordsEnd - 0.3, `line ${i + 1}: ${JSON.stringify({ phrase: [p.start, p.end], line: [l.start, l.end], wordsEnd })}`);
  });
});

test("a take split by its script, three sentences with a second and a half of ffmpeg's own pink noise before and after each, starts its first line at its first word, where one run of the noise reduction leaves 50 ms of that room 5 dB over its quietest moments 0.7 s before it, which a reading held to the room around each frame took for a word (rule 15, the seventh fix round)", () => {
  // Each sentence in three parts, under the pink noise of its own seed, as
  // the run recheck's take-p20 was made; the first seed's noise is the one
  // whose cleaned room swings 0.7 s in.
  const lengths = [9.72, 10.3, 6.93];
  const parts = lengths.map((d, k) => {
    const v = write(`swing-take-v${k}.wav`, synth.voice(d, [[1.5, 1.5 + (d - 3) * 0.3], [1.85 + (d - 3) * 0.3, 1.5 + (d - 3) * 0.6], [1.9 + (d - 3) * 0.6, d - 1.5]], { seed: 801 + k }));
    const out = path.join(dir, `swing-take-${k}.wav`);
    ffmpeg(["-i", v, "-f", "lavfi", "-i", `anoisesrc=color=pink:amplitude=0.06:seed=${21 + k}:r=48000`, "-filter_complex", "[0][1]amix=inputs=2:duration=first:normalize=0", "-c:a", "pcm_s16le", out]);
    return out;
  });
  const file = path.join(dir, "swing-take.wav");
  ffmpeg(["-i", parts[0], "-i", parts[1], "-i", parts[2], "-filter_complex", "[0][1][2]concat=n=3:v=0:a=1", "-c:a", "pcm_s16le", file]);
  const script = path.join(dir, "swing-take.md");
  fs.writeFileSync(script, "First sentence of the take.\nSecond sentence of the take.\nThe third sentence.\n");
  const f = fit([file], "fit-swing-take", "--cues", "0,10,20", "--length", "30", "--script", script);
  // Each sentence from 1.5 s into its part to 1.5 s before its end.
  let at = 0;
  f.lines.forEach((l, i) => {
    assert.ok(l.source.from >= at + 1.3 && l.source.from <= at + 1.5 && l.source.to <= at + lengths[i] - 1.5 + 0.4, `line ${i + 1}: ${JSON.stringify(l.source)}`);
    at += lengths[i];
  });
});

test("a line file over a steady sound its voice rises under 10 dB over, laid whole, is all of its sound past the near silence a recorder leaves before it, and check of the fit's voice.wav reads the room there, never that near silence; one of a sentence with no pause over a drone, that near silence before it, has its room not measured, where it passed as -85 dBFS (rule 15, rule 5, the seventh fix round)", () => {
  const near = (n, seed) => synth.addNoise(new Float32Array(Math.round(n * 48000)), { level: 10 ** (-85 / 20) / 0.606, seed });
  const after = (lead, x) => {
    const y = new Float32Array(lead.length + x.length);
    y.set(lead, 0);
    y.set(x, lead.length);
    return y;
  };
  // Four phrases from 0.4 to 9.0 s over a drone at -26 dBFS, the last 40 %
  // 12 dB softer, 0.3 s of noise at -85 dBFS before the drone starts.
  const files = [0, 1, 2].map((k) => {
    const x = synth.voice(9.6, [[0.4, 2.4], [3.0, 5.0], [5.6, 7.6], [8.2, 9.0]], { seed: 711 + k });
    for (let i = Math.round((0.4 + 0.6 * 8.6) * 48000); i < Math.round(9.0 * 48000); i++) x[i] *= 10 ** (-12 / 20);
    const d = synth.drone(9.6, { level: -26 });
    for (let i = 0; i < x.length; i++) x[i] += d[i];
    return after(near(0.3, 721 + k), x);
  });
  const f = fit([lineFiles("whole-near-lines", files)], "fit-whole-near-lines", "--cues", "0,11,22", "--length", "34", "--skip", "denoise");
  const whole = f.lines.filter((l, i) => f.notes.some((n) => n.startsWith(`Line ${i + 1} (`) && /all of the file's sound was laid as the line\.$/.test(n)));
  assert.ok(whole.length >= 1, f.notes.join("\n"));
  whole.forEach((l) => assert.ok(l.source.from >= 0.2, JSON.stringify(l.source)));
  // The others start at their first word, at 0.7 s, the near silence no
  // room for their reading either, which else takes the drone for words.
  f.lines.filter((l) => !whole.includes(l)).forEach((l) => assert.ok(l.source.from >= 0.55 && l.source.from <= 0.7, JSON.stringify(l.source)));
  // The second fitted as one line starts at its first word too, the
  // compressed words within 12 dB of the drone leaving the reading of the
  // cleaned take no pause before them.
  assert.ok(!whole.includes(f.lines[1]), f.notes.join("\n"));
  const oneOf = fit([write("whole-near-one.wav", files[1])], "fit-whole-near-one", "--cues", "0", "--length", "11", "--skip", "denoise");
  assert.ok(oneOf.lines[0].source.from >= 0.55 && oneOf.lines[0].source.from <= 0.7, JSON.stringify(oneOf.lines[0].source));
  const k = check(f.voice, "check-whole-near-lines");
  assert.notEqual(k.row("room").status, "pass", JSON.stringify(k.row("room")));
  // A sentence from 0.2 to 6.2 s over a drone at -28 dBFS, 0.45 s of that
  // noise before it.
  const one = (k, level = -28) => {
    const x = synth.voice(6.4, [[0.2, 6.2]], { seed: 901 + k });
    const d = synth.drone(6.4, { level });
    for (let i = 0; i < x.length; i++) x[i] += d[i];
    return after(near(0.45, 911 + k), x);
  };
  const c = check(write("near-one.wav", one(0)), "check-near-one");
  assert.equal(c.row("room").status, "info", JSON.stringify(c.row("room")));
  assert.match(c.row("room").found, /^not measured: no pause between the words is long enough/);
  const g = fit([lineFiles("near-one-lines", [0, 1, 2].map((k) => one(k)))], "fit-near-one-lines", "--cues", "0,7,14", "--length", "21", "--skip", "denoise");
  // Each line past that near silence, which a reading of the cleaned file,
  // its room not read, would take for the room and the drone for words.
  g.lines.forEach((l) => assert.ok(l.source.from >= 0.35, JSON.stringify(l.source)));
  // Over a drone 9 dB under the voice the cleaned reading finds no word past
  // that near silence: each file is laid whole, all of its sound, where the
  // fit stopped saying it held no speech.
  const h = fit([lineFiles("near-loud-lines", [0, 1, 2].map((k) => one(k, -25)))], "fit-near-loud-lines", "--cues", "0,7,14", "--length", "21", "--skip", "denoise");
  h.lines.forEach((l) => assert.ok(l.source.from >= 0.35 && l.source.to >= 6.8, JSON.stringify(l.source)));
  assert.ok(h.notes.some((n) => /^Line 1 \(01\.wav\) shows no speech that stands out from the sound under it, so where its words start and end is not known: all of the file's sound was laid as the line\.$/.test(n)), h.notes.join("\n"));
  const kg = check(g.voice, "check-near-one-lines");
  assert.ok(!(kg.row("room").status === "pass" && kg.audio.room < -60), JSON.stringify(kg.row("room")));
});

test("a line whose softer last words sit within about 4 dB of a drone, the drone alone for 0.5 s before its first word, has its noise learned there, never in those words, and a clean keeps them (rule 6, the seventh fix round)", () => {
  const x = synth.voice(5.8, [[0.5, 5.2]], { seed: 931 });
  for (let i = Math.round(3.6 * 48000); i < Math.round(5.2 * 48000); i++) x[i] *= 10 ** (-18 / 20);
  const d = synth.drone(5.8, { level: -34 });
  for (let i = 0; i < x.length; i++) x[i] += d[i];
  const c = clean(write("soft-end-lead.wav", x), "clean-soft-end-lead");
  assert.ok(c.steps.some((s) => /noise reduction learned from the quiet stretch at 0\.0\d s|room noise down where the room tone was read, in the quiet stretch before the first word or after the last, learned from the quiet stretch at 0\.0\d s/.test(s)), c.steps.join("\n"));
  // Where the noise reduction took the drone down, as ffmpeg 6 or newer's
  // does, the clean keeps those words. ffmpeg 4.4's leaves this drone as it
  // was, wherever it learns it, and is left out: the cut of the silence at
  // the end can then take them, and a note says so.
  if (c.steps.some((s) => /^Took the room noise down/.test(s))) assert.ok(c.length.after >= 5.2, JSON.stringify(c.length));
  else assert.ok(c.notes.some((n) => /^Words within about 4 dB of the steady sound under this take cannot be told from it, and the cut of the silence at its start or end can take them with it: .*--max-pause 0, which keeps that silence\.$/.test(n)), c.notes.join("\n"));
});

test("a take fitted as one line whose voice rises under 10 dB over a drone, laid whole, starts past the near silence a recorder leaves before it; a line file whose words run to its end is no longer than the file; line files over white noise 20 dB under the voice, which the noise reduction takes past 30 dB under it, are laid by their words with no note of a sound that stays, and quiet line files given --no-clean get no note of a loud room (rule 15, the tests of the sixth fix round's changes)", () => {
  // H18's drone take, as the test of H18 makes it, after 0.45 s of noise at
  // -85 dBFS.
  const near = synth.addNoise(new Float32Array(Math.round(0.45 * 48000)), { level: 10 ** (-85 / 20) / 0.606, seed: 941 });
  const x = synth.voice(12, [[0.4, 11.4]], { seed: 291 });
  const d = synth.drone(12, { level: -24 });
  for (let i = 0; i < x.length; i++) x[i] += d[i];
  const y = new Float32Array(near.length + x.length);
  y.set(near, 0);
  y.set(x, near.length);
  const one = fit([write("near-whole-one.wav", y)], "fit-near-whole-one", "--cues", "0", "--length", "14", "--skip", "denoise");
  assert.ok(one.notes.some((n) => /^Line 1 \([^)]*\) shows no speech that stands out from the sound under it/.test(n)), one.notes.join("\n"));
  assert.ok(one.lines[0].source.from >= 0.36, JSON.stringify(one.lines[0].source));
  // Words to 2.95 s of a file of 3 s.
  const end = fit([lineFiles("words-to-end", [synth.voice(3, [[0.3, 2.95]], { seed: 943 }), synth.voice(3, [[0.3, 2.6]], { seed: 944 })])], "fit-words-to-end", "--cues", "0,4", "--length", "8");
  assert.ok(end.lines[0].source.to <= 3, JSON.stringify(end.lines[0].source));
  // White noise 20 dB under the voice, a second and a half of it before and
  // after the words.
  const white = [0, 1, 2].map((k) => {
    const w = synth.voice(9.5, [[1.5, 3.4], [3.75, 5.3], [5.7, 8.0]], { seed: 951 + k });
    synth.addNoise(w, { level: 0.012, seed: 961 + k });
    return w;
  });
  const f = fit([lineFiles("white-lines", white)], "fit-white-lines", "--cues", "0,9,18", "--length", "27");
  assert.ok(!f.before.edgesNear && !f.notes.some((n) => /cannot be told from it/.test(n)), f.notes.join("\n"));
  // By their words, to 8.0 s and the 0.15 s kept after a line, not to the
  // files' last sound at 9.5 s; on ffmpeg 4.4, whose runs leave the noise
  // swinging, a line read as recorded can keep a third of a second of it
  // past its last word, where it reaches over what the runs left of it
  // there (see heldAsRecorded).
  f.lines.forEach((l, i) => assert.ok(l.source.to <= 8.6, `line ${i + 1}: ${JSON.stringify(l.source)}`));
  // A quiet room, kept as it was with --no-clean.
  const quiet = [0, 1].map((k) => {
    const q = synth.voice(4, [[0.4, 3.6]], { seed: 971 + k });
    synth.addNoise(q, { level: 0.0005, seed: 981 + k });
    return q;
  });
  const nc = fit([lineFiles("quiet-lines-nc", quiet)], "fit-quiet-lines-nc", "--cues", "0,5", "--length", "10", "--no-clean");
  assert.ok(!nc.notes.some((n) => /the room is loud/.test(n)), nc.notes.join("\n"));
});

// A pink room, ffmpeg's own pink noise, whose level swings `depth` at `hz`
// (tremolo), as traffic or a fan that varies swings, under `voice` (a file).
function swinging(voice, out, { seed, hz = 0.5, depth = 0.4, amplitude = 0.06 } = {}) {
  ffmpeg(["-i", voice, "-f", "lavfi", "-i", `anoisesrc=color=pink:amplitude=${amplitude}:seed=${seed}:r=48000`, "-filter_complex", `[1]tremolo=f=${hz}:d=${depth}[n];[0][n]amix=inputs=2:duration=first:normalize=0`, "-c:a", "pcm_s16le", out]);
  return out;
}

test("line files, a take on one cue and a take split by its script, each sentence with a second and a half of a pink room 24 dB under the voice before and after it, the room's level swinging 5 dB at half a hertz as traffic or a fan that varies does, start at their first word and end at their last; clean cuts the pauses and the room at either end, and check of the take and of what clean made read the pauses so (rule 15, the eighth fix round)", () => {
  // Three sentences from 1.5 s to 1.5 s before each file's end.
  const lengths = [9.5, 10.3, 7.0];
  const files = lengths.map((d, k) => swinging(write(`swing-v${k}.wav`, synth.voice(d, [[1.5, 1.5 + (d - 3) * 0.45], [1.85 + (d - 3) * 0.45, d - 1.5]], { seed: 1001 + k })), path.join(dir, `swing-${k}.wav`), { seed: 91 + k }));
  const at = path.join(dir, "swing-lines");
  fs.mkdirSync(at, { recursive: true });
  files.forEach((f, i) => fs.copyFileSync(f, path.join(at, `0${i + 1}.wav`)));
  const starts = (l, at, i) => assert.ok(l.source.from >= at + 1.3 && l.source.from <= at + 1.5, `line ${i + 1}: ${JSON.stringify(l.source)}`);
  const f = fit([at], "fit-swing-lines", "--cues", "0,10,20", "--length", "30");
  f.lines.forEach((l, i) => {
    starts(l, 0, i);
    assert.ok(l.source.to <= lengths[i] - 1.5 + 0.5, `line ${i + 1}: ${JSON.stringify(l.source)}`);
  });
  const one = fit([files[0]], "fit-swing-one", "--cues", "0", "--length", "10");
  starts(one.lines[0], 0, 0);
  const take = path.join(dir, "swing-take.wav");
  ffmpeg(["-i", files[0], "-i", files[1], "-i", files[2], "-filter_complex", "[0][1][2]concat=n=3:v=0:a=1", "-c:a", "pcm_s16le", take]);
  const script = path.join(dir, "swing-take.md");
  fs.writeFileSync(script, "First sentence of the take.\nSecond sentence of the take.\nThe third sentence.\n");
  const t = fit([take], "fit-swing-take", "--cues", "0,10,20", "--length", "30", "--script", script);
  let from = 0;
  t.lines.forEach((l, i) => {
    starts(l, from, i);
    from += lengths[i];
  });
  // The take's pauses between its sentences, 3 s of that room, as check of
  // it reads them, and cut to a second by clean, at its ends too.
  const k = check(take, "check-swing-take");
  assert.ok(k.audio.longestPause.seconds >= 2.8, JSON.stringify(k.row("pause")));
  const c = clean(take, "clean-swing-take");
  assert.ok(c.length.after < c.length.before - 5, JSON.stringify(c.length));
  assert.ok(c.cuts.some((x) => x.kind === "head") && c.cuts.filter((x) => x.kind === "pause").length >= 2, JSON.stringify(c.cuts));
  const kc = check(c.voice, "check-swing-take-clean");
  assert.ok(kc.audio.longestPause.seconds <= 1.1, JSON.stringify(kc.row("pause")));
  // Where the room left under the words swings past 6 dB, the notes say
  // that words within that of it can be cut or left out (the ninth fix
  // round).
  const swingNote = /^The room left under the (words|lines) swings (up to )?\d+ dB over its quietest moments, as a room that varies does, or as ffmpeg 4\.4's runs of the noise reduction leave one, so words said within that of it cannot be told from it/;
  assert.equal(c.notes.some((n) => swingNote.test(n)), c.room.rise > 6, `${JSON.stringify(c.room)} ${c.notes.join("\n")}`);
  assert.ok(c.room.rise > 6 || !c.notes.some((n) => swingNote.test(n)));
  assert.ok(f.notes.some((n) => swingNote.test(n)), f.notes.join("\n"));
});

test("a take that is a video with moving pictures, given with no video, is laid on the timeline of the cues alone with a note that says so and how to have it under that video (the ninth fix round)", () => {
  const v = path.join(dir, "narr-voice.wav");
  synth.wav(v, [synth.voice(9, [[0.4, 2.5], [3.2, 5.6], [6.3, 8.4]], { seed: 1501 })]);
  const narr = path.join(dir, "narr.mp4");
  ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=160x120:r=15:d=9", "-i", v, "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", narr]);
  const f = fit([narr], "fit-narr-novideo", "--cues", "0,3,6");
  assert.ok(f.notes.some((n) => /^narr\.mp4 has moving pictures, and no video was given, so voice\.wav is on the timeline of the cues alone, ending half a second after its last line, and no mix was made\. Give that video as --video too to have/.test(n)), f.notes.join("\n"));
  // VOICE.md no longer says it goes under the video as it is (the tenth
  // fix round).
  assert.match(f.md, /It is on the cues' timeline alone, not on that of `narr\.mp4`, the video the voice comes from, as a note below says\./);
  // The fit again with it as its video too is given as its parameters.
  assert.ok(f.md.includes(`- \`voice.wav\` follows the cues' timeline, not \`narr.mp4\`'s: fit again with it as the video too, the fit ${params({ command: "fit", voice: narr, cues: "0,3,6", video: narr, out: path.join(dir, "fit-narr-novideo") })}, before laying it under that video.`), f.md);
  assert.doesNotMatch(f.md, /goes under it as it is|exactly as long as the timeline/);
  const g = fit([narr], "fit-narr-video", "--cues", "0,3,6", "--video", narr);
  assert.ok(!g.notes.some((n) => /has moving pictures, and no video was given/.test(n)), g.notes.join("\n"));
  // With --length the note gives that length and says to leave it out with
  // the video, and a line that ends past the end of narr.mp4 is warned of;
  // with --music the note says what mix.wav holds (the tenth fix round: it
  // said voice.wav ends with its last line, and that no mix was made).
  const h = fit([narr], "fit-narr-length", "--cues", "0,3,7.5", "--length", "12");
  assert.ok(h.notes.some((n) => /^narr\.mp4 has moving pictures, and no video was given, so voice\.wav is on the timeline of the cues alone, as long as --length asks, 12 s, and no mix was made\. Give that video as --video too, and leave out --length, to have/.test(n)), h.notes.join("\n"));
  assert.ok(h.warnings.some((w) => /^Line 3 ends \d+\.\d\d s past the end of narr\.mp4, the video the voice comes from; give it as --video to fit the lines to it\.$/.test(w)), h.warnings.join("\n"));
  assert.ok(!f.warnings.some((w) => /past the end of narr\.mp4/.test(w)), f.warnings.join("\n"));
  // On the cues of that fit's cues.json, which states the length, voice.wav
  // is as long as it says (the eleventh fix round).
  const c = fit([narr], "fit-narr-cuesfile", "--cues", path.join(dir, "fit-narr-length", "cues.json"));
  assert.ok(c.notes.some((n) => /^narr\.mp4 has moving pictures, and no video was given, so voice\.wav is on the timeline of the cues alone, as long as cues\.json says, 12 s, and no mix was made\./.test(n)), c.notes.join("\n"));
  const track = path.join(dir, "narr-music.wav");
  synth.wav(track, [Float32Array.from({ length: 48000 * 20 }, (_, i) => 0.1 * Math.sin((2 * Math.PI * 220 * i) / 48000))]);
  const m = fit([narr], "fit-narr-music", "--cues", "0,3,6", "--music", track, { env: musicfitEnv() });
  assert.ok(m.notes.some((n) => /^narr\.mp4 has moving pictures, and no video was given, so voice\.wav is on the timeline of the cues alone, ending half a second after its last line, and mix\.wav has the voice over the music alone, with no mix\.mp4\./.test(n)), m.notes.join("\n"));
  assert.match(m.md, /- `mix\.wav` follows the cues' timeline, not `narr\.mp4`'s/);
});

test("line files with a second and a half of their pink room before and after their words, 23 dB under the voice, and 0.3 s of the near silence a recorder leaves at each end, over a twentieth of the file, are read as the same files without it: check fails that room, and a fit and a clean run their noise reduction and say the room is loud; a sentence with no pause over a drone after such near silence, at -85 or -77 dBFS, has its room not measured, and a clean of it, a fit of it on one cue and a fit of three such line files say why no noise reduction ran, VOICE.md naming the line files whose room was not measured (rule 5, rule 13, the eighth fix round)", () => {
  const noise = (n, seed, level = -85) => synth.addNoise(new Float32Array(Math.round(n * 48000)), { level: 10 ** (level / 20) / 0.606, seed });
  const around = (a, x, b) => {
    const y = new Float32Array(a.length + x.length + b.length);
    y.set(a, 0);
    y.set(x, a.length);
    y.set(b, a.length + x.length);
    return y;
  };
  const files = [0, 1, 2].map((k) => {
    const x = synth.voice(9.5, [[1.5, 3.4], [3.75, 5.3], [5.7, 8.0]], { seed: 801 + k });
    synth.addPink(x, { level: 0.006, seed: 811 + k });
    return around(noise(0.3, 911 + k), x, noise(0.3, 921 + k));
  });
  const at = lineFiles("near30-lines", files);
  const k = check(path.join(at, "01.wav"), "check-near30-01");
  assert.equal(k.row("room").status, "fail", JSON.stringify(k.row("room")));
  const f = fit([at], "fit-near30-lines", "--cues", "0,10,20", "--length", "30");
  assert.ok(f.clean.steps.some((s) => /^Took the room noise down/.test(s)), f.clean.steps.join(" "));
  assert.ok(f.notes.some((n) => /the room is loud, \d+ dB under the voice/.test(n)), f.notes.join("\n"));
  f.lines.forEach((l, i) => assert.ok(l.source.from >= 1.6 && l.source.from <= 1.8, `line ${i + 1}: ${JSON.stringify(l.source)}`));
  const c = clean(path.join(at, "01.wav"), "clean-near30-01");
  assert.ok(c.steps.some((s) => /^Took the room noise down/.test(s)), c.steps.join(" "));
  // One sentence with no pause over a drone at -28 dBFS, after 0.45 s of
  // near silence at -85 dBFS, and at -77.
  const one = (k, level) => {
    const x = synth.voice(6.4, [[0.2, 6.2]], { seed: 901 + k });
    const d = synth.drone(6.4, { level: -28 });
    for (let i = 0; i < x.length; i++) x[i] += d[i];
    return around(noise(0.45, 911 + k, level), x, new Float32Array(0));
  };
  for (const level of [-85, -77]) {
    const file = write(`near-one${-level}.wav`, one(0, level));
    const r = check(file, `check-near-one${-level}`);
    assert.match(r.row("room").found, /^not measured: no pause between the words is long enough to hear the room in, and the stretches before the first word and after the last were not read as its room$/, `${level}: ${JSON.stringify(r.row("room"))}`);
    const n = clean(file, `clean-near-one${-level}`);
    assert.ok(n.notes.some((x) => /^No pause between the words is long enough to hear the room in/.test(x)), `${level}: ${n.notes.join("\n")}`);
    const o = fit([file], `fit-near-one${-level}`, "--cues", "0", "--length", "8");
    assert.ok(o.notes.some((x) => /^No pause between the words is long enough to hear the room in/.test(x)), `${level}: ${o.notes.join("\n")}`);
  }
  const g = fit([lineFiles("near-one-lines8", [0, 1].map((k) => one(k, -85)))], "fit-near-one-lines8", "--cues", "0,7", "--length", "14");
  assert.ok(g.notes.some((x) => /^Line files 01\.wav and 02\.wav: no pause between the words is long enough to hear the room in/.test(x)), g.notes.join("\n"));
  assert.match(g.md, /Line files `01\.wav` and `02\.wav` have no pause between their words long enough to hear the room in, and the stretches before their first word and after their last were not read as their room, so their room tone is not measured\./);
});

test("a line file, or a take on one cue, in which no word rises 10 dB over a loud steady sound under it, though its sound rises over that sound in places, is laid whole with the notes that say so, and check and clean say no voice stands out in it; a take to be split shows no pause and is refused, saying so (rule 15, H18, the eighth fix round); two such files of one name are told apart by their lines, where check said every line of that name was laid whole (v8 round)", () => {
  const v = write("faint-voice.wav", synth.voice(8, [[1.5, 3.4], [3.75, 6.5]], { seed: 1401 }));
  // ffmpeg's brown noise, loud above 80 Hz too: 12 dB under the voice, and
  // 6 dB under it, where nothing rises 10 dB over it.
  const over = (amplitude, name) => {
    const out = path.join(dir, name);
    ffmpeg(["-i", v, "-f", "lavfi", "-i", `anoisesrc=color=brown:amplitude=${amplitude}:seed=1402:r=48000`, "-filter_complex", "[0][1]amix=inputs=2:duration=first:normalize=0", "-c:a", "pcm_s16le", out]);
    return out;
  };
  const clear = over(0.3, "faint-clear.wav");
  const faint = over(0.45, "faint-faint.wav");
  const at = path.join(dir, "faint-lines");
  fs.mkdirSync(at, { recursive: true });
  fs.copyFileSync(clear, path.join(at, "01.wav"));
  fs.copyFileSync(faint, path.join(at, "02.wav"));
  const f = fit([at], "fit-faint-lines", "--cues", "0,9", "--length", "18");
  assert.ok(f.notes.some((n) => /^Line 2 \(02\.wav\) shows no speech that stands out from the sound under it, so where its words start and end is not known: all of the file's sound was laid as the line\.$/.test(n)), f.notes.join("\n"));
  assert.ok(f.notes.some((n) => /^Line file 02\.wav: no voice in the take rises 10 dB over the steady sound under it/.test(n)), f.notes.join("\n"));
  assert.match(f.md, /Line file `02\.wav` has no voice that rises 10 dB over the steady sound under it, so its room tone is not measured\./);
  // Check of the fit's track says the line laid whole holds no voice that
  // stands out, where it passed the track (the ninth fix round).
  const cf = check(f.voice, "check-fit-faint-lines");
  assert.equal(cf.row("speech").status, "warn", cf.row("speech").found);
  assert.match(cf.row("speech").found, /, but line 2 \(02\.wav\) holds no voice that stands out from the steady sound under it, as the fit read it, and was laid whole$/);
  assert.match(cf.md, /- Line 2, `02\.wav`, holds no voice that rises 10 dB over the steady sound under it, so the fit laid all of its sound as the line/);
  // A name with a backtick goes into the fix as the row and VOICE.md write
  // it, escaped, where the fix wrote it as it is and a name with two
  // backticks turned part of the sentence into code (item 8 of the v8
  // rechecks, kit-lessons 3.18).
  const tick = path.join(dir, "faint-tick");
  fs.mkdirSync(tick, { recursive: true });
  fs.copyFileSync(clear, path.join(tick, "01.wav"));
  fs.copyFileSync(faint, path.join(tick, "o`k.wav"));
  const ft = fit([path.join(tick, "01.wav"), path.join(tick, "o`k.wav")], "fit-faint-tick", "--cues", "0,9", "--length", "18");
  const ct = check(ft.voice, "check-fit-faint-tick");
  assert.ok(ct.md.includes("- Line 2, ``o`k.wav``, holds no voice that rises 10 dB over the steady sound under it"), ct.md);
  assert.ok(!ct.md.includes("Line 2, o`k.wav,"), ct.md);
  // Too long for its cue, the line laid whole is told to be trimmed to its
  // words first, the sound before and after them in it.
  const tight = fit([at], "fit-faint-lines-tight", "--cues", "0,10", "--length", "16");
  assert.ok(tight.warnings.some((w) => /^Line 2 needs [\d.]+ s and has [\d.]+ s[^:]*: it runs [\d.]+ s over\. 02\.wav was laid whole, the sound before and after its words with them: trim it to its words, or record it where the voice stands out from the sound under it, before shortening the line, or give its cue more time\.$/.test(w)), tight.warnings.join("\n"));
  const one = fit([faint], "fit-faint-one", "--cues", "0", "--length", "9");
  assert.ok(one.notes.some((n) => /shows no speech that stands out from the sound under it/.test(n)), one.notes.join("\n"));
  const two = run([faint, "--cues", "0,4", "--length", "9", "--out", path.join(dir, "fit-faint-two")]);
  assert.equal(two.status, 1);
  assert.match(two.stderr, /\nvoiceoverfit: faint-faint\.wav holds no voice that stands out: nothing in it rises 10 dB over the steady sound under it/);
  const k = check(faint, "check-faint");
  assert.equal(k.row("speech").found, "none that stands out: nothing in it rises 10 dB over the steady sound under it");
  assert.match(k.md, /- No voice stands out: `faint-faint\.wav` is not silent \([^)]*\), and its sound rises over the steady sound under it in places/);
  assert.doesNotMatch(k.md, /check that this is the right file and that its sound is not muted/);
  const c = run(["clean", faint, "--out", path.join(dir, "clean-faint")]);
  assert.equal(c.status, 1);
  assert.match(c.stderr, /holds no voice that stands out: nothing in it rises 10 dB over the steady sound under it/);
  // The same two files under one name, line.wav in two folders: cues.json
  // keeps the line laid whole by its number, VOICE.md and the notes name
  // each file with its line, and check names line 2 alone, where it said
  // lines 1 and 2 were laid whole, line 1 by the name it shares (v8 round).
  for (const [k, from] of [["a", clear], ["b", faint]]) {
    fs.mkdirSync(path.join(dir, "faint-shared", k), { recursive: true });
    fs.copyFileSync(from, path.join(dir, "faint-shared", k, "line.wav"));
  }
  const sf = fit(["a", "b"].map((k) => path.join(dir, "faint-shared", k, "line.wav")), "fit-faint-shared", "--cues", "0,9", "--length", "18");
  assert.deepEqual(sf.before.faint, ["line.wav"]);
  assert.deepEqual(sf.before.faintLines, [2]);
  assert.match(sf.md, /Line file `line\.wav` \(line 2\) has no voice that rises 10 dB over the steady sound under it, so its room tone is not measured\./);
  assert.ok(sf.notes.some((n) => /^Line file line\.wav \(line 2\): no voice in the take rises 10 dB over the steady sound under it/.test(n)), sf.notes.join("\n"));
  assert.ok(sf.notes.some((n) => /^Line file line\.wav \(line 2\): no pause in it is long enough to look for a hum in/.test(n)), sf.notes.join("\n"));
  const sc = check(sf.voice, "check-fit-faint-shared");
  assert.match(sc.row("speech").found, /, but line 2 \(line\.wav\) holds no voice that stands out from the steady sound under it, as the fit read it, and was laid whole$/);
  assert.deepEqual(sc.row("speech").faintLines, [{ n: 2, file: "line.wav" }]);
  assert.match(sc.md, /- Line 2, `line\.wav`, holds no voice that rises 10 dB over the steady sound under it, so the fit laid all of its sound as the line/);
  assert.doesNotMatch(sc.md, /[Ll]ines 1 and 2/);
  // A cues.json that keeps no such lines, as one written before them, gives
  // no line a name two files share: the line laid whole is counted, as
  // VOICE.md names its file.
  const cues = path.join(dir, "fit-faint-shared", "cues.json");
  const r0 = read(cues);
  delete r0.before.faintLines;
  fs.writeFileSync(cues, JSON.stringify(r0, null, 2) + "\n");
  const sn = check(sf.voice, "check-fit-faint-shared-nolines");
  assert.match(sn.row("speech").found, /, but a line whose file its VOICE\.md names holds no voice that stands out from the steady sound under it, as the fit read it, and was laid whole$/);
  assert.match(sn.md, /- A line whose file its VOICE\.md names holds no voice that rises 10 dB over the steady sound under it, so the fit laid all of its sound as the line/);
  assert.doesNotMatch(sn.md, /[Ll]ines? 1/);
  // Both files of that name laid whole, as such a cues.json keeps them with
  // no lines: counted, where the count of more than one ran in no test
  // (item 4 of the v8 rechecks).
  r0.before.faint = ["line.wav", "line.wav"];
  fs.writeFileSync(cues, JSON.stringify(r0, null, 2) + "\n");
  const s2 = check(sf.voice, "check-fit-faint-shared-two");
  assert.match(s2.row("speech").found, /, but 2 lines whose files its VOICE\.md names hold no voice that stands out from the steady sound under them, as the fit read it, and were laid whole$/);
  assert.match(s2.md, /- 2 lines whose files its VOICE\.md names hold no voice that rises 10 dB over the steady sound under them, so the fit laid all of their sound as the lines/);
});

test("lines a line that runs over pushes in turn are told of the line that ran over on its own cue, which pushes the lines after it, never of the line just before them, which only that one pushed (the eighth fix round)", () => {
  const long = synth.voice(8.6, [[0.3, 8.3]], { seed: 1411 });
  const short = (k) => synth.voice(1.6, [[0.2, 1.4]], { seed: 1412 + k });
  [long, short(0), short(1), short(2)].forEach((x) => synth.addNoise(x, { level: 0.0004, seed: 1420 }));
  const f = fit([lineFiles("chain-lines", [long, short(0), short(1), short(2)])], "fit-chain-lines", "--cues", "0,2,4,6", "--length", "16");
  const of = (n) => f.warnings.find((w) => w.startsWith(`Line ${n} `)) || "";
  assert.match(of(2), /^Line 2 starts [\d.]+ s late, after line 1, which runs over, and runs [\d.]+ s over\. Started on its cue, it would fit\. Shorten line 1, or give its cue more time\.$/);
  assert.match(of(3), /^Line 3 starts [\d.]+ s late, after line 1, which runs over and pushes the lines after it, and runs [\d.]+ s over\. Started on its cue, it would fit\. Shorten line 1, or give its cue more time\.$/, f.warnings.join("\n"));
  // Line 2 of 3.2 s runs over from its own cue as well: the lines after it
  // are told of both, since shortening line 1 would leave line 2 pushing
  // them (the ninth fix round).
  const longer = synth.voice(3.6, [[0.2, 3.4]], { seed: 1430 });
  synth.addNoise(longer, { level: 0.0004, seed: 1420 });
  const g = fit([lineFiles("chain2-lines", [long, longer, short(1), short(2)])], "fit-chain2-lines", "--cues", "0,2,4,6", "--length", "16");
  const of2 = (n) => g.warnings.find((w) => w.startsWith(`Line ${n} `)) || "";
  assert.match(of2(2), /^Line 2 starts [\d.]+ s late, after line 1, which runs over, and runs [\d.]+ s over\. Started on its cue, it would need [\d.]+ s and have [\d.]+ s before cue 3[^:]*: [\d.]+ s too little\. Shorten lines 1 and 2, or give their cues more time\.$/, g.warnings.join("\n"));
  assert.match(of2(3), /^Line 3 starts [\d.]+ s late, after line 2, which runs over, as line 1 does, and runs [\d.]+ s over\. Started on its cue, it would fit\. Shorten lines 1 and 2, or give their cues more time\.$/, g.warnings.join("\n"));
});

test("a take over a pink room 20 dB under the voice that the noise reduction takes down has the note on the loud room say that words said softer than it went down with it, and VOICE.md say its lines start and end where the words stand out from what the noise reduction left; a clean of it says so of its sentences (rule 13, the eighth fix round)", () => {
  const x = synth.voice(12, [[0.6, 3.6], [4.4, 7.5], [8.4, 11.4]], { seed: 1431 });
  synth.addPink(x, { level: 0.008, seed: 1432 });
  const file = write("soft-down.wav", x);
  const f = fit([file], "fit-soft-down", "--cues", "0,4,8", "--length", "12");
  assert.ok(f.notes.some((n) => /^The room is loud, \d+ dB under the voice\. .* Words said softer than that room, as a reader can let a line's end fall, went down with it too: listen at the lines' ends in wave\.png\.$/.test(n)), f.notes.join("\n"));
  assert.equal(f.before.softDown, true);
  assert.match(f.md, /Starts and ends are where the words stand out from what the noise reduction left of the loud room under them: words said softer than that room went down with it, as a note says\./);
  const c = clean(file, "clean-soft-down");
  assert.ok(c.notes.some((n) => /Words said softer than that room, as a reader can let a sentence's end fall, went down with it too: listen at the ends of its sentences in wave\.png\.$/.test(n)), c.notes.join("\n"));
});

test("line files over a steady sound that stays, too long for their cues, give up the stretch after their last word that stands out first, and cues.json, VOICE.md and the summary say how much of each went, its source ending that much sooner (rule 15, the eighth fix round)", () => {
  const lead = (k) => {
    const x = synth.voice(9.5, [[1.5, 3.4], [3.75, 5.3], [5.7, 8.0]], { seed: 801 + k });
    synth.addPink(x, { level: 0.006, seed: 811 + k });
    return x;
  };
  const f = fit([lineFiles("endcut-lines", [0, 1, 2].map(lead))], "fit-endcut-lines", "--cues", "0,7.5,15", "--length", "22", "--skip", "denoise");
  const cut = f.lines.filter((l) => l.endCut > 0.3);
  assert.ok(cut.length >= 1, JSON.stringify(f.lines.map((l) => [l.n, l.endCut, l.source])));
  for (const l of cut) {
    // From its file's last sound, 9.5 s, that much sooner, with the 0.15 s
    // kept after a line.
    assert.ok(Math.abs(l.source.to - (9.5 - l.endCut + 0.15)) < 0.05, JSON.stringify(l));
    assert.match(f.md, new RegExp(`\\| ${l.n} \\|[^\\n]*its end ${l.endCut.toFixed(2)} s sooner, past its last word that stands out`));
    assert.match(f.stdout, new RegExp(`its end ${l.endCut.toFixed(2)} s sooner, past its last word that stands out`));
  }
});

test("where a note says the split by pauses can go by the wrong pauses, the last line cut at the end of the timeline is told to give the script before shortening it where it holds more than its share of the lines' speech, and to hold the last scene longer or shorten it where it holds less (rule 15, the ninth fix round)", () => {
  // Over a drone 16 dB under the voice that --skip denoise keeps, split with
  // no script: the note on words within about 4 dB of that sound says the
  // split can go by the wrong pauses. Its last line, 4.2 s beside 6 and 5 s,
  // holds less than its share.
  const t = fallingTake("cut-last", {});
  const f = fit([t.file], "fit-cut-last", "--cues", "0,7,14", "--length", "16", "--skip", "denoise");
  assert.ok(f.notes.some((n) => /the split can go by the wrong pauses/.test(n)), f.notes.join("\n"));
  assert.ok(f.warnings.some((w) => /^The last line's words run [\d.]+ s past the end of the timeline and were cut there\. Hold the last scene longer, or shorten the line\.$/.test(w)), f.warnings.join("\n"));
  // The same sentences the other way round, the last of 6 s beside 5 and
  // 4.2 s: more than its share.
  const u = fallingTake("cut-last-turned", { spans: [[0.6, 4.8], [5.8, 10.8], [11.8, 17.8]] });
  const g = fit([u.file], "fit-cut-last-turned", "--cues", "0,5,11", "--length", "16", "--skip", "denoise");
  assert.ok(g.notes.some((n) => /the split can go by the wrong pauses/.test(n)), g.notes.join("\n"));
  assert.ok(g.warnings.some((w) => /^The last line's words run [\d.]+ s past the end of the timeline and were cut there\. The split may have given it words of another line, as a note says: give the script with --script before shortening it, or hold the last scene longer\.$/.test(w)), g.warnings.join("\n"));
  // Three short lines before a long one that starts after the end: they hold
  // less than their share, and are told to be shortened or the scenes held
  // longer.
  const v = fallingTake("cut-last-lost", { spans: [[0.6, 2.6], [3.6, 5.6], [6.6, 8.6], [9.6, 17.8]] });
  const h = fit([v.file], "fit-cut-last-lost", "--cues", "0,1.6,3.2,4.9", "--length", "5", "--skip", "denoise");
  assert.ok(h.notes.some((n) => /the split can go by the wrong pauses/.test(n)), h.notes.join("\n"));
  assert.ok(h.warnings.some((w) => /starts? after the end of the timeline, at 5 s, and (is|are) not heard: .* Hold the last scenes longer, or shorten the lines before (it|them)\.$/.test(w)), h.warnings.join("\n"));
});

test("a double click of a mouse before the first word of a take over a drone sets no swing of the room, which held a reader's soft words for the room through all of the take: split by its pauses and script, each line keeps its words, by default and with --skip denoise (rule 15, the ninth fix round)", () => {
  // H16's take, the last 40 % of each sentence said 8 dB softer over a drone
  // 16 dB under the voice, its first word after a second of the drone and
  // the click 0.9 s before it.
  const t = fallingTake("falling-clicked", { shift: 0.4, extra: (x) => synth.clicks(x, [0.1, 0.19]) });
  for (const flags of [["--skip", "denoise"], []]) {
    const f = fit([t.file], `fit-falling-clicked${flags.length ? "-sd" : ""}`, "--cues", "0,8,16", "--length", "24", "--script", t.script, ...flags);
    leftOut(f, t.spans).forEach((lost, i) => assert.ok(lost < 0.25, `${flags.join(" ") || "default"}, line ${i + 1}: ${JSON.stringify(f.lines[i].source)} for ${t.spans[i]}`));
  }
});

test("a breath before the first word of a take over a steady pink room, a lone stretch of noise in a room whose sound holds, sets no swing of that room: split by its pauses and script with --skip denoise, each line keeps its last words said 16 dB softer (rule 15, the ninth fix round)", () => {
  const t = fallingTake("falling-pink-breath", {
    soft: 16,
    pink: 0.01,
    shift: 1,
    extra: (x) => {
      const n = synth.addPink(new Float32Array(Math.round(0.35 * 48000)), { level: 0.016, seed: 79 });
      const a = Math.round(0.4 * 48000);
      for (let i = 0; i < n.length; i++) x[a + i] += n[i] * Math.sin((Math.PI * i) / n.length);
    },
  });
  const f = fit([t.file], "fit-falling-pink-breath", "--cues", "0,8,16", "--length", "24", "--script", t.script, "--skip", "denoise");
  // As much of each line as without the breath, within a frame or two: with
  // it, the breath held a reader's soft last words for the room, and lines
  // 1 and 3 lost 1.6 and 0.3 s more of them.
  const u = fallingTake("falling-pink-unbreathed", { soft: 16, pink: 0.01, shift: 1 });
  const g = fit([u.file], "fit-falling-pink-unbreathed", "--cues", "0,8,16", "--length", "24", "--script", u.script, "--skip", "denoise");
  const plain = leftOut(g, u.spans);
  leftOut(f, t.spans).forEach((lost, i) => assert.ok(lost <= plain[i] + 0.05, `line ${i + 1}: ${JSON.stringify(f.lines[i].source)} for ${t.spans[i]}, ${lost} s lost against ${plain[i]} without the breath`));
});

test("a line that starts or ends with a sound half a second or more apart from the rest of its words, a breath or a keystroke that reads as a word, is said so in a note, in its row of VOICE.md and in cues.json (rule 15, the ninth fix round)", () => {
  // A breath, band-passed noise 18 dB over a pink room 23 dB under the
  // voice, 0.8 s before each file's first word.
  const file = (k) => {
    const x = synth.voice(9.5, [[1.5, 3.4], [3.75, 5.3], [5.7, 8.0]], { seed: 1450 + k });
    synth.addPink(x, { level: 0.006, seed: 1460 + k });
    const n = synth.addNoise(new Float32Array(Math.round(0.35 * 48000)), { level: 0.08, seed: 1470 + k });
    const a = Math.round(0.35 * 48000);
    for (let i = 0; i < n.length; i++) x[a + i] += n[i] * Math.sin((Math.PI * i) / n.length);
    return x;
  };
  const f = fit([lineFiles("breath-lines", [0, 1, 2].map(file))], "fit-breath-lines", "--cues", "0,10,20", "--length", "30");
  const apart = f.lines.filter((l) => l.apart && l.apart.first >= 0.5);
  assert.ok(apart.length >= 1, JSON.stringify(f.lines.map((l) => [l.n, l.apart, l.source])));
  assert.ok(f.notes.some((n) => /^Lines? \d.* starts? with a sound [\d.]+ s before the rest of its words.*: a breath, a click or a keystroke reads as a word where it holds 40 ms over the sound around it, as a word on its own does, so listen there in wave\.png, and trim the file to its words where that sound is none\.$/.test(n)), f.notes.join("\n"));
  for (const l of apart) assert.match(f.md, new RegExp(`\\| ${l.n} \\|[^\\n]*starts with a sound ${l.apart.first.toFixed(2)} s before the rest of its words`));
  // VOICE.md's sentence on where lines start and end says such a line
  // starts at that sound (the tenth fix round).
  assert.match(f.md, /(Starts and ends are where the first word starts and the last one ends, or, where a row says so, at a short sound apart from them\.|Where a row says so, a line starts or ends at a short sound apart from its words, as a note says\.)/);
  // A breath after the last word alone: the note says the line ends with a
  // sound, never "with one", which then refers to nothing (the tenth fix
  // round).
  const after = (k) => {
    const x = synth.voice(10, [[1.0, 3.4], [3.75, 5.3], [5.7, 7.5]], { seed: 1510 + k });
    synth.addPink(x, { level: 0.006, seed: 1520 + k });
    const n = synth.addNoise(new Float32Array(Math.round(0.35 * 48000)), { level: 0.08, seed: 1530 + k });
    const a = Math.round(8.3 * 48000);
    for (let i = 0; i < n.length; i++) x[a + i] += n[i] * Math.sin((Math.PI * i) / n.length);
    return x;
  };
  const t = fit([lineFiles("breath-after-lines", [0, 1, 2].map(after))], "fit-breath-after-lines", "--cues", "0,10,20", "--length", "30");
  const ends = t.lines.filter((l) => l.apart && l.apart.last >= 0.5 && !l.apart.first);
  assert.ok(ends.length >= 1, JSON.stringify(t.lines.map((l) => [l.n, l.apart, l.source])));
  assert.ok(t.notes.some((n) => new RegExp(`^Lines? .*${ends[0].n} ends with a sound ${ends[0].apart.last.toFixed(2)} s after the rest of its words`).test(n)), t.notes.join("\n"));
  assert.ok(!t.notes.some((n) => /ends with one [\d.]+ s after the rest/.test(n)), t.notes.join("\n"));
  // A phrase of two seconds before a pause of 0.8 s of its own is no such
  // sound: the line is not flagged.
  const phrase = (k) => {
    const x = synth.voice(9.5, [[1.5, 3.5], [4.3, 8.0]], { seed: 1455 + k });
    synth.addPink(x, { level: 0.006, seed: 1465 + k });
    return x;
  };
  const g = fit([lineFiles("phrase-lines", [0, 1].map(phrase))], "fit-phrase-lines", "--cues", "0,10", "--length", "20");
  assert.ok(!g.lines.some((l) => l.apart), JSON.stringify(g.lines.map((l) => [l.n, l.apart])));
  // Nor is a word said at the line's own level before a pause of its own,
  // as a reader's "So" or "Hello" can be: 0.4 s, then 0.6 s of the room.
  const word = (k) => {
    const x = synth.voice(9.5, [[1.5, 1.9], [2.5, 8.0]], { seed: 1475 + k });
    synth.addPink(x, { level: 0.006, seed: 1485 + k });
    return x;
  };
  const w = fit([lineFiles("word-lines", [0, 1].map(word))], "fit-word-lines", "--cues", "0,10", "--length", "20");
  assert.ok(!w.lines.some((l) => l.apart), JSON.stringify(w.lines.map((l) => [l.n, l.apart])));
  // Nor a phrase of 1.5 s said 10 dB softer than the rest, before a pause of
  // 0.8 s of its own: longer than a breath or keystrokes.
  const aside = (k) => {
    const x = synth.voice(9.5, [[1.5, 3.0], [3.8, 8.0]], { seed: 1495 + k });
    for (let i = Math.round(1.5 * 48000); i < Math.round(3.0 * 48000); i++) x[i] *= 10 ** (-10 / 20);
    synth.addPink(x, { level: 0.006, seed: 1505 + k });
    return x;
  };
  const v = fit([lineFiles("aside-lines", [0, 1].map(aside))], "fit-aside-lines", "--cues", "0,10", "--length", "20");
  assert.ok(!v.lines.some((l) => l.apart), JSON.stringify(v.lines.map((l) => [l.n, l.apart])));
});

test("a line file over a loud steady sound that stays, kept with --skip denoise, whose sound's crests reach its first word one from the next, says how long before that word its line starts (rule 15, the ninth fix round)", () => {
  // ffmpeg's brown noise 12 dB under a voice with a second and a half of it
  // before the first word.
  const v = write("crest-voice.wav", synth.voice(9.5, [[1.5, 3.4], [3.75, 5.3], [5.7, 8.0]], { seed: 1481 }));
  const out = path.join(dir, "crest-lines");
  fs.mkdirSync(out, { recursive: true });
  for (const [k, seed] of [[1, 1482], [2, 1483]]) ffmpeg(["-i", v, "-f", "lavfi", "-i", `anoisesrc=color=brown:amplitude=0.3:seed=${seed}:r=48000`, "-filter_complex", "[0][1]amix=inputs=2:duration=first:normalize=0", "-c:a", "pcm_s16le", path.join(out, `0${k}.wav`)]);
  const f = fit([out], "fit-crest-lines", "--cues", "0,10", "--length", "20", "--skip", "denoise");
  const early = f.lines.filter((l) => l.early);
  for (const l of f.lines) {
    // Laid from more than half a second before the first word, where it
    // says so.
    if (l.source.from + 0.08 < 1.5 - 0.5) assert.ok(l.early >= 0.5, JSON.stringify(l));
  }
  for (const l of early) {
    // Its note on the early start accounts for that start: no start with a
    // sound apart is said of it as well (the tenth fix round).
    assert.ok(!(l.apart && l.apart.first), JSON.stringify(l));
    assert.match(f.md, new RegExp(`\\| ${l.n} \\|[^\\n]*starts ${l.early.toFixed(2)} s before its first word that stands out clearly`));
    assert.ok(f.notes.some((n) => new RegExp(`starts ${l.early.toFixed(2)} s before that word all the same`).test(n)), f.notes.join("\n"));
  }
  // The same two files under one name, line.wav in two folders: the note
  // names each with its line, and a line that starts early by its line
  // (v8 round).
  const shared = ["a", "b"].map((k, i) => {
    fs.mkdirSync(path.join(dir, "crest-shared", k), { recursive: true });
    fs.copyFileSync(path.join(out, `0${i + 1}.wav`), path.join(dir, "crest-shared", k, "line.wav"));
    return path.join(dir, "crest-shared", k, "line.wav");
  });
  const s = fit(shared, "fit-crest-shared", "--cues", "0,10", "--length", "20", "--skip", "denoise");
  const near = s.notes.find((n) => /words within about 4 dB of the steady sound/.test(n));
  assert.ok(near && near.startsWith("Line files line.wav (line 1) and line.wav (line 2): words within about 4 dB of the steady sound under their voices"), s.notes.join("\n"));
  const sEarly = s.lines.filter((l) => l.early);
  assert.ok(sEarly.length >= 1, JSON.stringify(s.lines.map((l) => [l.n, l.early])));
  assert.ok(near.includes(`Line ${sEarly[0].n} starts ${sEarly[0].early.toFixed(2)} s before that word all the same`), near);
  for (const l of sEarly.slice(1)) assert.ok(near.includes(`line ${l.n}'s ${l.early.toFixed(2)} s`), near);
  assert.doesNotMatch(near, /line\.wav's|line\.wav and line\.wav/);
});

test("a take split right by its pauses with no script, a long sentence, an \"Okay.\" and a short sentence cut at pauses far longer than any left inside them, gets no note that the split may be off, even with one line over half of the speech the lines hold beside one under a second (rule 15, the ninth fix round)", () => {
  const x = synth.voice(15, [[0.5, 2.3], [2.5, 4.4], [4.6, 6.5], [6.7, 8.5], [9.7, 10.3], [11.5, 12.6], [12.8, 14.5]], { seed: 1491 });
  synth.addPink(x, { level: 0.006, seed: 1492 });
  const f = fit([write("okay-split.wav", x)], "fit-okay-split", "--cues", "0,9,11", "--length", "15");
  assert.equal(f.lines.length, 3);
  assert.ok(!f.notes.some((n) => /may not be where the lines end/.test(n)), f.notes.join("\n"));
});

test("over a room that steps up 6 dB part way, as when an air conditioner comes on, which the noise reduction leaves in its louder part, a fit by the script lays each line from its words, and clean cuts the louder part's pause as the others; where even so the pauses are too few, the refusal says the room changes level (rule 15, the tenth and eleventh fix rounds)", () => {
  // Three sentences 3 s apart over pink noise at -42 dBFS that rises 6 dB
  // from 12 s on, in the second sentence, or from 9 s on, in the first
  // pause.
  const stepped = (name, at, spans = [[1.6, 7.6], [10.6, 15.6], [18.6, 22.8]]) => {
    const x = synth.voice(24.4, spans, { seed: 271 });
    const room = synth.addPink(new Float32Array(x.length), { level: 0.01, seed: 272 });
    for (let i = 0; i < x.length; i++) x[i] += room[i] * (i >= at * 48000 ? 2 : 1);
    return write(`${name}.wav`, x);
  };
  const script = path.join(dir, "stepped.md");
  fs.writeFileSync(script, "The board shows every card in one place and how the work moves along.\nThis week each team tells how much was done.\nSo the chart can grow again next week.\n");
  // Refused on ffmpeg 8 before this round: "1 pause for 3 lines".
  const mid = stepped("stepped-mid", 12);
  const f = fit([mid], "fit-stepped-mid", "--cues", "0,8,16", "--length", "24", "--script", script);
  const sentences = [[1.6, 7.6], [10.6, 15.6], [18.6, 22.8]];
  f.lines.forEach((l, i) => {
    assert.ok(l.source.from <= sentences[i][0] && l.source.from >= sentences[i][0] - 0.3, `line ${l.n}: ${JSON.stringify(l.source)}`);
    assert.ok(l.source.to >= sentences[i][1] - 0.05 && l.source.to <= sentences[i][1] + 0.5, `line ${l.n}: ${JSON.stringify(l.source)}`);
  });
  // Clean cuts the louder part's 3 s pause as it cuts the others, where it
  // kept that pause whole while VOICE.md gave a second, and check of what
  // it made reads it so. The room after the last word it cuts no further
  // than a reading with one room takes for silence, as it does any sound
  // there, and that reading, its words where the take as recorded has them,
  // takes the louder room there for silence: cut as before, where a reading
  // of the cleaned take alone kept 1.1 s of it (the twelfth fix round).
  const c = clean(mid, "clean-stepped-mid");
  assert.ok(c.cuts.some((k) => k.kind === "pause" && k.from > 15.5 && k.to < 18.7 && k.to - k.from > 1.5), JSON.stringify(c.cuts));
  assert.ok(c.cuts.some((k) => k.kind === "tail"), JSON.stringify(c.cuts));
  assert.ok(c.length.after < 19, JSON.stringify(c.length));
  const k = check(c.voice, "check-stepped-mid-clean");
  assert.ok(k.audio.longestPause.seconds <= 1.1, JSON.stringify(k.row("pause")));
  // Where the room rises in a pause, each line starts at its words, where
  // read against the take's 5 % the part of that pause after the rise read
  // as speech, and line 2 started 1.4 s before its words (the eleventh fix
  // round).
  const early = stepped("stepped-early", 9);
  const g = fit([early], "fit-stepped-early", "--cues", "0,8,16", "--length", "24", "--script", script);
  g.lines.forEach((l, i) => assert.ok(l.source.from >= sentences[i][0] - 0.3 && l.source.from <= sentences[i][0] + 0.05 && l.source.to >= sentences[i][1] - 0.05, `line ${l.n}: ${JSON.stringify(l.source)}`));
  // The room 12 dB louder from the first pause on, within 7 dB of the
  // voice, which reads as speech as recorded: the noise reduction takes it
  // down, and the cleaned take's pauses are read against the room there,
  // each line holding its sentence (the eleventh fix round: refused before).
  const loud = (() => {
    const x = synth.voice(24.4, sentences, { seed: 271 });
    const room = synth.addPink(new Float32Array(x.length), { level: 0.01, seed: 272 });
    for (let i = 0; i < x.length; i++) x[i] += room[i] * (i >= 9 * 48000 ? 4 : 1);
    return write("stepped-loud.wav", x);
  })();
  const h = fit([loud], "fit-stepped-loud-cleaned", "--cues", "0,8,16", "--length", "24", "--script", script);
  h.lines.forEach((l, i) => assert.ok(l.source.from >= sentences[i][0] - 0.3 && l.source.from <= sentences[i][0] + 0.1 && l.source.to >= sentences[i][1] - 0.2 && l.source.to <= sentences[i][1] + 0.5, `line ${l.n}: ${JSON.stringify(l.source)}`));
  // Check of that take reads the louder part's pauses as speech, and says so
  // on its longest pause row, its room row giving the louder part's level
  // and check.json both (the twelfth fix round).
  const kc = check(loud, "check-stepped-loud");
  assert.match(kc.row("pause").found, /; in the louder part of the room, within about 12 dB of the voice, a pause can read as speech, so a longer one there can go unread$/);
  assert.match(kc.row("room").found, /; the room changes level part way, and its louder part sits at about -\d+ dBFS, \d+ dB under the voice$/);
  assert.ok(Number.isFinite(kc.audio.roomChanges.louder) && kc.audio.roomChanges.louder > kc.audio.room + 6, JSON.stringify(kc.audio));
  // Clean keeps that part's pauses, which its reading, a pause 12 dB under
  // the voice, cannot tell from the words there, and says so.
  const kl = clean(loud, "clean-stepped-loud");
  assert.ok(kl.notes.includes("The room changes level part way, as when an air conditioner comes on, and in its louder part it sits within about 12 dB of the voice, where a pause cannot be told from the words, so the pauses there were kept, and the longest pause, before and after, is that of the rest of the take."), kl.notes.join("\n"));
  assert.ok(!c.notes.some((n) => /so the pauses there were kept/.test(n)), c.notes.join("\n"));
  // Kept with --skip denoise, that room stays within 7 dB of the voice and
  // its pauses read as speech: the split by pauses can go inside a sentence,
  // and a note says the room changes level and gives the word times.
  const kept = fit([loud], "fit-stepped-loud-kept", "--cues", "0,8,16", "--length", "24", "--script", script, "--skip", "denoise");
  assert.ok(kept.notes.some((n) => /^The take's room changes level part way, as when an air conditioner comes on, and where it is loud near the voice its pauses can read as speech, so the split and a line's start or end can go by the wrong ones: give word times with --words to split it by the words\.$/.test(n)), kept.notes.join("\n"));
  // The room 12 dB louder from the middle of the second pause on, kept with
  // --skip denoise: the split by the script looks right, line 3 running from
  // the rise to the take's end, and the note says the room changes level all
  // the same, where it said nothing (the eleventh fix round).
  const late3 = (() => {
    const x = synth.voice(24.4, sentences, { seed: 271 });
    const room = synth.addPink(new Float32Array(x.length), { level: 0.01, seed: 272 });
    for (let i = 0; i < x.length; i++) x[i] += room[i] * (i >= 16.6 * 48000 ? 4 : 1);
    return write("stepped-late3.wav", x);
  })();
  const k3 = fit([late3], "fit-stepped-late3-kept", "--cues", "0,8,16", "--length", "24", "--script", script, "--skip", "denoise");
  assert.ok(k3.notes.some((n) => /^The take's room changes level part way/.test(n)), k3.notes.join("\n"));
  // Words only after the room rises within 7 dB of the voice, kept with
  // --skip denoise, where the louder room fills every gap between them: too
  // few pauses, said with the level change and the word times as the way
  // out.
  const late = (() => {
    const x = synth.voice(24.4, [[10.6, 22.8]], { seed: 273 });
    const room = synth.addPink(new Float32Array(x.length), { level: 0.01, seed: 274 });
    for (let i = 0; i < x.length; i++) x[i] += room[i] * (i >= 9 * 48000 ? 4 : 1);
    return write("stepped-late.wav", x);
  })();
  const r = run([late, "--cues", "0,8,16", "--length", "24", "--script", script, "--skip", "denoise", "--out", path.join(dir, "fit-stepped-late")]);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /The take has 0 pauses for 3 lines, too few to split it: its room changes level part way, as when an air conditioner comes on, and the pauses of its louder part can read as speech\. Give word times with --words, or one file per line/);
  // Over a room that changes level far under the voice, a take with too few
  // pauses for its words is split or refused as any is: the room is not why.
  // On ffmpeg 8 the script splits it at a pause inside its long sentence, and
  // ffmpeg 4.4 refuses it for too few pauses.
  const one = (() => {
    const x = synth.voice(24.4, [[1.6, 7.6], [10.6, 22.8]], { seed: 273 });
    const room = synth.addPink(new Float32Array(x.length), { level: 0.0032, seed: 274 });
    for (let i = 0; i < x.length; i++) x[i] += room[i] * (i >= 9 * 48000 ? 2.5 : 1);
    return write("stepped-one-pause.wav", x);
  })();
  const o = run([one, "--cues", "0,8,16", "--length", "24", "--script", script, "--out", path.join(dir, "fit-stepped-one-pause")]);
  if (o.status === 0) {
    const made = read(path.join(dir, "fit-stepped-one-pause", "cues.json"));
    assert.ok(!made.notes.some((n) => /changes level/.test(n)), made.notes.join("\n"));
  } else {
    assert.equal(o.status, 1, o.stderr);
    assert.match(o.stderr, /too few to split it\. Give one file per line/);
    assert.doesNotMatch(o.stderr, /changes level/);
  }
  // A take with too few pauses over a room that holds is refused as before.
  const flat = (() => {
    const x = synth.voice(16, [[1.0, 15.0]], { seed: 275 });
    synth.addPink(x, { level: 0.01, seed: 276 });
    return write("flat-one.wav", x);
  })();
  const q = run([flat, "--cues", "0,5,10", "--length", "16", "--script", script, "--out", path.join(dir, "fit-flat-one")]);
  assert.equal(q.status, 1, q.stderr);
  assert.doesNotMatch(q.stderr, /changes level/);
});

test("clean of a take whose room steps up 10 dB in the first pause, near enough the voice once cleaned that its louder part could hold pauses it cannot tell, cuts each pause there to a second and says nothing of pauses kept, and its clean.json says where the room changes level, so that check of what it made gives the drop VOICE.md gives as the learned part's (rule 13, the eleventh and twelfth fix rounds)", () => {
  // Six sentences 2 s apart over pink noise at -42 dBFS that rises 10 dB at
  // 7.6 s, in the first pause: on ffmpeg 8 clean cut every pause to a
  // second, yet a note said the louder part's pauses were kept.
  const six = [[1.6, 6.6], [8.6, 13.0], [15.0, 19.6], [21.6, 26.0], [28.0, 32.6], [34.6, 38.8]];
  const take = (name, db) => {
    const x = synth.voice(40.4, six, { seed: 281 });
    const room = synth.addPink(new Float32Array(x.length), { level: 0.01, seed: 282 });
    for (let i = 0; i < x.length; i++) x[i] += room[i] * (i >= 7.6 * 48000 ? 10 ** (db / 20) : 1);
    return write(`${name}.wav`, x);
  };
  const c = clean(take("kept-up10", 10), "clean-kept-up10");
  for (let k = 1; k < six.length; k++) assert.ok(c.cuts.some((x) => x.kind === "pause" && x.from >= six[k - 1][1] - 0.2 && x.to <= six[k][0] + 0.2 && x.to - x.from >= 0.5), `pause ${k}: ${JSON.stringify(c.cuts)}`);
  // The louder room after the last word stays where a reading with one room
  // takes it for sound, as a0b6d21 kept it (the twelfth fix round): 34.10 s
  // on ffmpeg 8, 35.52 on 4.4.
  assert.ok(c.length.after < 36, JSON.stringify(c.length));
  assert.ok(!c.notes.some((n) => /so the pauses there were kept/.test(n)), c.notes.join("\n"));
  // Its clean.json says when the room changes level, and check of what it
  // made, which reads the louder part that holds most of it, says the drop
  // VOICE.md gives was the learned part's, where it said the room came down
  // by it all through (the twelfth fix round).
  assert.ok(Math.abs(c.room.changesAt - 7.6) < 0.3, JSON.stringify(c.room));
  const k = check(c.voice, "check-kept-up10-clean");
  assert.match(k.md, /^- The room tone is loud under the voice after `voiceoverfit clean` took it down where it learned it, in one part of a room that changes level part way, and the other part by another amount: /m);
  // Read over the louder part, more than 3 dB over the room clean read
  // after its cleaning, in the take it cleaned (`cleanedTake`), the row
  // says the clean read the room changing level, and never that it gives
  // the quieter part's (the fifteenth fix round).
  const rk = k.row("room");
  if (k.audio.room > c.room.cleanedTake + 3) assert.ok(rk.found.includes(`; the clean read the take's room changing level: it gets louder at ${c.room.changesAt.toFixed(2)} s of the take, its louder part coming down less`) && !rk.found.includes("quieter part:") && rk.louderUnread === undefined, rk.found);
  else assert.ok(rk.found.includes("; that is the take's quieter part:") && rk.louderUnread === true, rk.found);
  // VOICE.md's Room tone row and the summary give the part the noise was
  // learned in, when the room changes level and that its louder part came
  // down less, where they gave the quieter part's figures alone; and so do
  // a fit's VOICE.md and cues.json, and check of the fit's voice.wav (the
  // fourteenth fix round).
  assert.equal(c.room.learnedIn, "quieter");
  const at = c.room.changesAt.toFixed(2);
  assert.deepEqual(c.room.changes, [{ up: true, at: c.room.changesAt }]);
  // What stays of the louder part, which the cuts cut into and moved, is
  // given where it is in voice.wav, there earlier than in the take (the
  // eighteenth fix round).
  const left = c.room.louderLeft;
  assert.ok(left && left.seconds > 20 && left.at.length === 1 && left.at[0] < c.room.changesAt - 0.5, JSON.stringify(c.room));
  const said = `, where it is quieter; it gets louder at ${at} s of the take, and its louder part came down less; ${left.seconds.toFixed(2)} s of it stays, at ${left.at[0].toFixed(2)} s of voice.wav`;
  // After is what check of voice.wav reads, one reading of one file, and
  // what the row says of the part the noise was learned in goes beside the
  // figure of that part, After where check reads within 3 dB of it, else
  // Before (D23 of the v10 decisions: it gave -56 dBFS after "where it is
  // quieter" beside check failing -31 dBFS in the louder part).
  assert.equal(c.room.after, k.audio.room, JSON.stringify(c.room));
  const before = Math.round(c.room.before);
  // After as check's row shows it, its reading rounded once, which the
  // tenth clean.json keeps rounded again can miss by a dB (v12 round, item 6
  // of the v11 second rechecks).
  const after = Number(/^(-\d+) dBFS/.exec(k.row("room").found)[1]);
  const same = Math.abs(c.room.after - c.room.cleanedTake) <= 3;
  const vmd = fs.readFileSync(path.join(dir, "clean-kept-up10", "VOICE.md"), "utf8");
  assert.ok(vmd.includes(same ? `| Room tone at the new loudness | ${before} dBFS | ${after} dBFS${said} |` : `| Room tone at the new loudness | ${before} dBFS${said} | ${after} dBFS |`), vmd);
  assert.ok(c.stdout.includes(same ? `Room    ${before} dBFS to ${after} dBFS at the new loudness${said}` : `Room    ${before} dBFS before at the new loudness${said}; ${after} dBFS after`), c.stdout);
  // wave.png dashes the room after at that After, not at the clean's own
  // reading of the cleaned take (v11 round, item 9 of the v10 second
  // rechecks: no test read the line's place). The after strip's dashes, at
  // their 0.9 blend, read where the room line sits for a level from -70 to
  // 0 dBFS, 32 to 332 px in from the left, away from its label.
  const png = pngPixels(path.join(dir, "clean-kept-up10", "wave.png"));
  const rowOf = (db) => 310 + 75 - Math.round(((db + 70) / 70) * 65);
  const dashes = (y) => {
    let n = 0;
    for (let x = 32; x < 332; x++) {
      const [r, g, b] = png.at(x, y);
      if (r < 110 && g > 170 && b > 200) n++;
    }
    return n;
  };
  if (c.room.after >= -70) assert.ok(dashes(rowOf(c.room.after)) >= 20, `${c.room.after}: ${dashes(rowOf(c.room.after))}`);
  if (Math.abs(rowOf(c.room.after) - rowOf(c.room.cleanedTake)) >= 3) assert.equal(dashes(rowOf(c.room.cleanedTake)), 0, JSON.stringify(c.room));
  const script = path.join(dir, "kept-up10.md");
  fs.writeFileSync(script, "The board shows every card.\nEach card moves along.\nThe team sees the work.\nA chart shows the week.\nThe lead plans the next.\nAnd the loop goes on.\n");
  const f = fit([path.join(dir, "kept-up10.wav")], "fit-kept-up10", "--cues", "0,7,14,21,28,35", "--length", "42", "--script", script);
  assert.ok(Math.abs(f.before.changesAt - c.room.changesAt) < 0.05 && f.before.learnedIn === "quieter", JSON.stringify(f.before));
  // The fit names the lines laid from the louder part, by their words in
  // the take, and that part's room as recorded at the new loudness (the
  // fifteenth fix round).
  assert.deepEqual(f.before.louderLines, [2, 3, 4, 5, 6]);
  assert.ok(f.before.louder > f.before.room + 6 && f.before.louder < f.before.room + 14, JSON.stringify(f.before));
  assert.ok(f.md.includes(`| Room tone at the new loudness | ${Math.round(f.before.room)} dBFS | ${Math.round(f.before.roomAfter)} dBFS, where it is quieter; it gets louder at ${f.before.changesAt.toFixed(2)} s of the take, so lines 2 to 6 lie over its louder part, which came down less |`), f.md);
  const kf = check(f.voice, "check-kept-up10-fit");
  const row = kf.row("room");
  if (row.byFit) {
    // The room as the fit read it is the quieter part's, which passed with
    // five of the six lines over the louder part: the row names them, gives
    // that part's room before the cleaning, and warns, so the summary shows
    // it, with a fix that says so (the fifteenth fix round).
    assert.ok(row.found.includes(`; that is the take's quieter part: its room gets louder at ${f.before.changesAt.toFixed(2)} s of the take, and lines 2 to 6, over its louder part, hold a louder room, at about ${Math.round(f.before.louder)} dBFS before the cleaning, at the new loudness, which came down less and is not read here`), row.found);
    assert.notEqual(row.status, "pass");
    assert.match(kf.md, /^- The room changes level part way \(it gets louder at [\d.]+ s of the take\), and the fit learned its noise in the quieter part, so lines 2 to 6, over the louder part, hold a louder room, which came down less and this check does not read it: listen there\./m);
  } else assert.ok(row.found.includes(`; the fit read the take's room changing level: it gets louder at ${f.before.changesAt.toFixed(2)} s of the take, its louder part coming down less`), row.found);
  // A take whose room holds says none of it.
  const flat = clean(take("kept-flat", 0), "clean-kept-flat");
  assert.equal(flat.room.changesAt, undefined, JSON.stringify(flat.room));
  assert.doesNotMatch(fs.readFileSync(path.join(dir, "clean-kept-flat", "VOICE.md"), "utf8"), /changes level at/);
});

test("check of what clean made of a take whose room is 10 dB louder until its first pause, by the clean.json beside it, says the room it reads is the quieter part's, when the room changes level, in seconds of the take, and that the louder part, at its level before the cleaning, came down less and is not read, and warns, where it passed the quieter part's room and named no change, the fix for its own room first where that room warns by its own level; and a room that comes on after the first pause and goes off after the third is said to get louder and quieter again (the fifteenth fix round)", () => {
  const six = [[1.6, 6.6], [8.6, 13.0], [15.0, 19.6], [21.6, 26.0], [28.0, 32.6], [34.6, 38.8]];
  const take = (name, gain, level = 0.0032) => {
    const x = synth.voice(40.4, six, { seed: 281 });
    const room = synth.addPink(new Float32Array(x.length), { level, seed: 282 });
    for (let i = 0; i < x.length; i++) x[i] += room[i] * 10 ** (gain(i / 48000) / 20);
    return write(`${name}.wav`, x);
  };
  const c = clean(take("down10", (t) => (t < 7.6 ? 10 : 0)), "clean-down10");
  assert.equal(c.room.learnedIn, "quieter");
  assert.equal(c.room.changes.length, 1, JSON.stringify(c.room));
  assert.ok(!c.room.changes[0].up && Math.abs(c.room.changes[0].at - 7.6) < 0.3, JSON.stringify(c.room));
  assert.ok(c.room.louder > c.room.before + 6, JSON.stringify(c.room));
  const at = c.room.changes[0].at.toFixed(2);
  assert.ok(c.stdout.includes(`, where it is quieter; it gets quieter at ${at} s of the take, and its louder part came down less`), c.stdout);
  const k = check(c.voice, "check-down10-clean");
  const row = k.row("room");
  assert.ok(row.found.includes(`; that is the take's quieter part: its room gets quieter at ${at} s of the take, and its louder part, at about ${Math.round(c.room.louder)} dBFS before the cleaning, at the new loudness, came down less and is not read here`), row.found);
  assert.equal(row.status, "warn", row.found);
  assert.equal(row.louderUnread, true);
  assert.equal(row.levelPasses, true);
  assert.deepEqual(row.cleanChange.changes, c.room.changes);
  assert.match(k.md, /^- The room changes level part way \(it gets quieter at [\d.]+ s of the take\), and `voiceoverfit clean` learned its noise in the quieter part, so the louder part came down less and this check does not read it: listen at [\d.]+ s of this track, where [\d.]+ s of it stays\. A room that holds one level does more, or a speech model made for it\.$/m);
  // A copy away from that clean.json cannot tell.
  const bare = check(copyOf(c.voice, "copy-down10"), "check-down10-copy");
  assert.doesNotMatch(bare.row("room").found, /quieter part|changing level/);
  // Where the room check reads sits far under the After of a clean that ran
  // ffmpeg 4.4's noise reduction more than once, that After is given, the
  // quieter part's, and the row says so too, after what it read there.
  const runs = path.join(dir, "clean-down10-runs");
  fs.mkdirSync(runs, { recursive: true });
  fs.copyFileSync(c.voice, path.join(runs, "voice.wav"));
  const after = Math.round(k.audio.room) + 9;
  fs.writeFileSync(path.join(runs, "clean.json"), JSON.stringify({ ...c, denoise: { ...c.denoise, passes: 2 }, room: { ...c.room, cleanedTake: after } }));
  const kr = check(path.join(runs, "voice.wav"), "check-down10-runs");
  assert.equal(kr.row("room").byClean, true, kr.row("room").found);
  assert.match(kr.row("room").found, new RegExp(`^${after} dBFS, \\d+ dB under the voice, as the clean that made it read it after its runs of ffmpeg 4\\.4's noise reduction, which leave it uneven: read here it is -\\d+ dBFS; that is the take's quieter part: its room gets quieter at ${at.replace(".", "\\.")} s of the take`));
  // Louder from the first pause to the third: on and off again.
  const on = clean(take("on10", (t) => (t >= 7.6 && t < 20.6 ? 10 : 0)), "clean-on10");
  assert.deepEqual(on.room.changes.map((x) => x.up), [true, false], JSON.stringify(on.room));
  assert.ok(Math.abs(on.room.changes[0].at - 7.6) < 0.3 && Math.abs(on.room.changes[1].at - 20.6) < 0.3, JSON.stringify(on.room));
  assert.ok(on.stdout.includes(`it gets louder at ${on.room.changes[0].at.toFixed(2)} s and quieter at ${on.room.changes[1].at.toFixed(2)} s of the take`), on.stdout);
  // Over a room 10 dB louder, the quieter part's own room is audible once
  // cleaned: the row warns by its level, and the fix for that room comes
  // first, as for any room, the part not read said after it, where that
  // note took the fix's place.
  const loud = clean(take("down10-loud", (t) => (t < 7.6 ? 10 : 0), 0.01), "clean-down10-loud");
  assert.ok(loud.room.learnedIn === "quieter" && loud.room.changes && loud.room.changes.length === 1, JSON.stringify(loud.room));
  const kl = check(loud.voice, "check-down10-loud-clean");
  const rl = kl.row("room");
  assert.ok(rl.found.includes(`; that is the take's quieter part: its room gets quieter at ${loud.room.changes[0].at.toFixed(2)} s of the take`), rl.found);
  assert.ok(Math.floor(kl.audio.voice - kl.audio.room) < 45 && rl.status !== "pass" && rl.louderUnread === true && rl.levelPasses === undefined, rl.found);
  // Where the cuts cut into that part or moved it, the fix gives where it
  // stays in this track; where they left it where it was, as ffmpeg 4.4's
  // clean of this take cuts nothing before its second pause, the take's
  // times are the track's, and it says to listen there.
  const left = loud.room.louderLeft;
  const listen = left ? `listen at ${left.at[0].toFixed(2)} s of this track, where ${left.seconds.toFixed(2)} s of it stays` : "listen there";
  if (!left) assert.ok(!loud.cuts.some((x) => x.from < loud.room.changes[0].at), JSON.stringify(loud.cuts));
  assert.match(kl.md, new RegExp(`^- The room tone is (audible|loud) under the voice after \`voiceoverfit clean\` took it down where it learned it, in one part of a room that changes level part way, and the other part by another amount: [^\\n]+\\n- The room changes level part way \\(it gets quieter at [\\d.]+ s of the take\\), and \`voiceoverfit clean\` learned its noise in the quieter part, so the louder part came down less and this check does not read it: ${listen.replace(/\./g, "\\.")}\\.$`, "m"));
});

test("check of what clean made of a take whose room comes on 16 dB louder 3 s after its last word, within about 10 dB of the voice, warns of the louder part it names there, where a pass on the quieter room kept it out of the summary (the fifteenth fix round)", () => {
  // Four sentences over a pink room, 3 s of it after the last word, then 5 s
  // of it 16 dB louder.
  const spans = [[1, 6], [8, 12.4], [14.4, 19], [21, 25.2]];
  const x = synth.voice(33.2, spans, { seed: 291 });
  const room = synth.addPink(new Float32Array(x.length), { level: 0.004, seed: 77 });
  for (let i = 0; i < x.length; i++) x[i] += room[i] * (i >= 28.2 * 48000 ? 10 ** (16 / 20) : 1);
  const c = clean(write("tail-on16.wav", x), "clean-tail-on16");
  const k = check(c.voice, "check-tail-on16-clean");
  const row = k.row("room");
  if (row.louder !== undefined) {
    assert.match(row.found, /; the room changes level part way, and its louder part sits at about -\d+ dBFS, \d+ dB under the voice/);
    assert.notEqual(row.status, "pass", row.found);
    assert.equal(k.audio.roomChanges.louder, row.louder);
    if (row.louderNamed) assert.match(k.md, /^- The room changes level part way, and its louder part sits at about -\d+ dBFS, \d+ dB under the voice, as `voiceoverfit clean` left it: listen there; a room that holds one level does more, or a speech model made for it\./m);
  } else {
    // Read as speech once compressed, it is named by the clean.json beside
    // the track, as that clean read it.
    assert.match(row.found, /; that is the take's quieter part: its room gets louder at [\d.]+ s of the take, and its louder part, at about -\d+ dBFS before the cleaning, at the new loudness, came down less and is not read here/);
    assert.notEqual(row.status, "pass", row.found);
  }
});

test("check of a take whose room steps up 10 dB, its louder part's pauses under half a second and held syllables 9 dB under the voice in it, gives that part's level as its held quiet reads it and its pauses' level beside it, and says no pause there goes unread, where it gave the syllables' level alone as the room's and said a longer pause there can go unread (the fourteenth fix round)", () => {
  // A first sentence and a 3 s pause over pink noise 29 dB under the voice,
  // the room 10 dB louder from just before the second sentence on, six
  // sentences 0.45 s apart with a 0.6 s tone held 9 dB under the voice in
  // three of them, and 2.5 s of the louder room after the last.
  const words = [[1.6, 7.6]];
  for (let t = 10.6, k = 0; k < 6; k++, t += 3.65) words.push([t, t + 3.2]);
  const x = synth.voice(words[words.length - 1][1] + 2.5, words, { seed: 271 });
  const room = synth.addPink(new Float32Array(x.length), { level: 0.003, seed: 272 });
  for (let i = 0; i < x.length; i++) x[i] += room[i] * (i >= 10.5 * 48000 ? 10 ** 0.5 : 1);
  for (const [a] of words.slice(1, 4)) for (let i = Math.round((a + 1) * 48000); i < Math.round((a + 1.6) * 48000); i++) x[i] = 0.05 * Math.sin((2 * Math.PI * 180 * i) / 48000) + room[i] * 10 ** 0.5;
  const k = check(write("short-pauses-held.wav", x), "check-short-pauses-held");
  assert.match(k.row("room").found, /; the room changes level part way, and its louder part sits at about -\d+ dBFS, \d+ dB under the voice, as its quiet held half a second reads, while its pauses there read at about -\d+ dBFS, \d+ dB under it: held syllables can give the first where those pauses are short$/);
  assert.ok(k.audio.roomChanges.pauses <= k.audio.roomChanges.louder - 6, JSON.stringify(k.audio.roomChanges));
  assert.doesNotMatch(k.row("pause").found, /can go unread/);
  assert.equal(k.row("pause").louderLeftOut, undefined);
});

test("check of what clean made with --max-pause 0.5 of a take whose room is 10 dB louder over its first three sentences, 0.45 s apart with tones held 9 dB under the voice in them, warns of the louder part it names near the voice by that part's pauses' level, which its fix gives, where a pass on the quieter room kept it out of the summary, and passes where those pauses sit 45 dB or more under the voice (the fifteenth fix round)", () => {
  // That louder part first, then six sentences over the quieter room 2 s
  // apart: the quieter room is the one check reads, far under the voice.
  const first = [];
  for (let t = 1.0, n = 0; n < 3; n++, t += 3.65) first.push([t, t + 3.2]);
  const until = first[2][1] + 0.3;
  for (let t = until + 2.0, n = 0; n < 6; n++, t += 6.4) first.push([t, t + 4.4]);
  const take = (name, level) => {
    const y = synth.voice(first[first.length - 1][1] + 1.5, first, { seed: 271 });
    const under = synth.addPink(new Float32Array(y.length), { level, seed: 272 });
    for (let i = 0; i < y.length; i++) y[i] += under[i] * (i < until * 48000 ? 10 ** 0.5 : 1);
    for (const [a] of first.slice(0, 3)) for (let i = Math.round((a + 1) * 48000); i < Math.round((a + 1.6) * 48000); i++) y[i] = 0.05 * Math.sin((2 * Math.PI * 180 * i) / 48000) + under[i] * 10 ** 0.5;
    return write(name, y);
  };
  const c = clean(take("short-pauses-held-first.wav", 0.003), "clean-short-pauses-held-first", "--max-pause", "0.5");
  const kc = check(c.voice, "check-short-pauses-held-first-clean");
  const row = kc.row("room");
  assert.ok(kc.audio.roomChanges && kc.audio.roomChanges.pauses !== undefined, row.found);
  const gap = Math.floor(kc.audio.voice - kc.audio.roomChanges.pauses);
  assert.ok(gap < 45 && row.status === "warn" && row.louderNamed === true, row.found);
  assert.ok(kc.md.includes(`The room changes level part way, and its louder part has its pauses at about ${Math.round(kc.audio.roomChanges.pauses)} dBFS, ${gap} dB under the voice, as \`voiceoverfit clean\` left it: listen there;`), kc.md);
  // Over a room about 30 dB quieter, the louder part's pauses sit 45 dB or
  // more under the voice, where the held syllables do not: check of the
  // take gives both and passes, as those pauses read.
  const kq = check(take("short-pauses-held-first-quiet.wav", 0.0001), "check-short-pauses-held-first-quiet");
  const quiet = kq.row("room");
  assert.ok(kq.audio.roomChanges && kq.audio.roomChanges.pauses !== undefined && Math.floor(kq.audio.voice - kq.audio.roomChanges.pauses) >= 45, quiet.found);
  assert.ok(kq.audio.voice - kq.audio.roomChanges.louder < 45, quiet.found);
  assert.match(quiet.found, /; the room changes level part way, and its louder part sits at about -\d+ dBFS, \d+ dB under the voice, as its quiet held half a second reads, while its pauses there read at about -\d+ dBFS, \d+ dB under it/);
  assert.equal(quiet.status, "pass", quiet.found);
  assert.equal(quiet.louderNamed, undefined);
});

test("over a room that steps up 10 or 4 dB, steps down 8 dB, comes on and goes off again, rises in the last pause or ramps up, part way through a take, each part's pauses are read against the room there, as recorded and once cleaned: check reads the louder part's pauses, clean cuts them, the louder room before the first word and after the last no further than a reading with one room takes for silence, and a fit by the script lays each line from its words with no word to shorten it (rule 15, the eleventh and twelfth fix rounds)", () => {
  // Three sentences 3 s apart over pink noise some 30 dB under the voice,
  // made louder from `from` to `to` seconds by `gain`.
  const sentences = [[1.6, 7.6], [10.6, 15.6], [18.6, 22.8]];
  const changing = (name, gain, from, to = Infinity, ramp = 0) => {
    const x = synth.voice(24.4, sentences, { seed: 281 });
    const room = synth.addPink(new Float32Array(x.length), { level: 0.0032, seed: 282 });
    for (let i = 0; i < x.length; i++) {
      const t = i / 48000;
      x[i] += room[i] * (t >= from && t < to ? (ramp && t < from + ramp ? 1 + ((gain - 1) * (t - from)) / ramp : gain) : 1);
    }
    return write(`${name}.wav`, x);
  };
  const script = path.join(dir, "changing.md");
  fs.writeFileSync(script, "The board shows every card in one place and how the work moves along.\nThis week each team tells how much was done.\nSo the chart can grow again next week.\n");
  const shapes = {
    // 10 dB louder from the first pause on: as recorded the louder part read
    // as speech all through, and a clean cut none of its pauses.
    up10: changing("changing-up10", 10 ** (10 / 20), 9),
    // 8 dB louder until the first pause: the room before the first word and
    // in the first pause read as speech once cleaned, and line 1 was laid
    // from the take's start.
    down8: changing("changing-down8", 10 ** (8 / 20), 0, 9),
    // 8 dB louder from the first pause to the second.
    cycle8: changing("changing-cycle8", 10 ** (8 / 20), 9, 17),
    // 8 dB louder from the middle of the last pause on: line 3 ran from the
    // rise to the end of the take, said to fit.
    last8: changing("changing-last8", 10 ** (8 / 20), 17),
    // Rising 8 dB from 8 to 12 s, over the first pause and the second
    // sentence: on ffmpeg 4.4.2 line 2 was laid as 0.7 s of the room alone.
    ramp8: changing("changing-ramp8", 10 ** (8 / 20), 8, Infinity, 4),
    // 4 dB louder from the first pause on, which the noise reduction left
    // standing 6 dB and more over the rest: clean kept 2.4 s of that pause.
    up4: changing("changing-up4", 10 ** (4 / 20), 9),
  };
  for (const [name, file] of Object.entries(shapes)) {
    const f = fit([file], `fit-changing-${name}`, "--cues", "0,8,16", "--length", "24", "--script", script);
    f.lines.forEach((l, i) => {
      assert.ok(l.source.from >= sentences[i][0] - 0.3 && l.source.from <= sentences[i][0] + 0.05, `${name} line ${l.n}: ${JSON.stringify(l.source)}`);
      assert.ok(l.source.to >= sentences[i][1] - 0.1 && l.source.to <= sentences[i][1] + 0.5, `${name} line ${l.n}: ${JSON.stringify(l.source)}`);
    });
    assert.ok(!f.warnings.some((w) => /Shorten/.test(w)), `${name}: ${f.warnings.join("\n")}`);
    const c = clean(file, `clean-changing-${name}`);
    // The flat twin of this take comes to about 18.1 s; each 3 s pause is
    // cut, and the louder room before the first word or after the last can
    // stay, which a reading with one room takes for sound (the twelfth fix
    // round).
    assert.equal(c.cuts.filter((k) => k.kind === "pause" && k.to - k.from > 1.5).length, 2, `${name}: ${JSON.stringify(c.cuts)}`);
    assert.ok(c.length.after < 20.1, `${name}: ${JSON.stringify(c.length)} ${JSON.stringify(c.cuts)}`);
    assert.ok(c.pauses.longestAfter <= 1.05, `${name}: ${JSON.stringify(c.pauses)}`);
    // Check of what clean made reads the second clean left of each pause at
    // the words clean.json gives, where it read the louder part's pauses as
    // speech, the longest under half a second over a room that cycled.
    const k = check(c.voice, `check-changing-${name}-clean`);
    assert.ok(k.audio.longestPause.seconds >= 0.9 && k.audio.longestPause.seconds <= 1.1, `${name}: ${JSON.stringify(k.row("pause"))}`);
    assert.ok(Array.isArray(c.speech.spans) && (c.speech.roomChanges === true || c.speech.asRecorded === true), `${name}: ${JSON.stringify(c.speech).slice(0, 200)}`);
  }
  // Check of the take as recorded reads the louder part's 3 s pauses, and
  // that part sitting some 20 dB under the voice, says nothing of the room
  // changing level, which it says only where that part sits within about
  // 12 dB of the voice, where a pause there can go unread: said wherever the
  // room read at two levels was louder, it named a hum that comes on part
  // way as a room that changes level (the twelfth fix round).
  const t = check(shapes.up10, "check-changing-up10");
  assert.ok(t.audio.longestPause.seconds >= 2.5, JSON.stringify(t.row("pause")));
  assert.doesNotMatch(t.row("room").found + t.row("pause").found, /changes level|louder part/);
  assert.equal(t.audio.roomChanges, undefined, JSON.stringify(t.audio));
});

test("line files of a sentence over a loud room with a click of 15 ms a second before its first word and after its last, which the file as recorded holds over the room for under 40 ms, are laid from their words with no sound apart from them (rule 15, the tenth and eleventh fix rounds)", () => {
  const out = path.join(dir, "click-lines");
  fs.mkdirSync(out, { recursive: true });
  for (const k of [1, 2]) {
    const x = synth.voice(10, [[1.5, 8]], { seed: 1801 + k });
    synth.addPink(x, { level: 0.006, seed: 1810 + k });
    for (const [at, seed] of [[0.5, 1820 + k], [9, 1830 + k]]) {
      const r = synth.random(seed);
      const n = Math.round(0.015 * 48000);
      for (let i = 0; i < n; i++) x[Math.round(at * 48000) + i] += 0.5 * (2 * r() - 1) * Math.exp((-6 * i) / n);
    }
    synth.wav(path.join(out, `0${k}.wav`), [x]);
  }
  const f = fit([out], "fit-click-lines", "--cues", "0,10", "--length", "20");
  for (const l of f.lines) assert.ok(l.source.from >= 1.2 && l.source.from <= 1.5 && l.source.to <= 8.5 && !l.apart, JSON.stringify(l));
});

test("line files over a loud pink room kept with --skip denoise, a breath 0.55 s before the first word, start at that breath with the note on an early start, and are not said to start with a sound apart from their words as well (rule 15, the tenth fix round)", () => {
  const out = path.join(dir, "breath-early-lines");
  fs.mkdirSync(out, { recursive: true });
  for (const k of [1, 2]) {
    const x = synth.voice(8.5, [[1.5, 3.4], [3.75, 5.3], [5.7, 7.5]], { seed: 1490 + k });
    synth.addPink(x, { level: 0.02, seed: 1495 + k });
    const r = synth.random(1499 + k);
    for (let i = Math.round(0.6 * 48000); i < Math.round(0.95 * 48000); i++) x[i] += 0.06 * Math.sin((Math.PI * (i / 48000 - 0.6)) / 0.35) ** 2 * (r() * 2 - 1);
    synth.wav(path.join(out, `0${k}.wav`), [x]);
  }
  const f = fit([out], "fit-breath-early-lines", "--cues", "0,10", "--length", "20", "--skip", "denoise");
  for (const l of f.lines) {
    assert.ok(l.early >= 0.5, JSON.stringify(l));
    assert.ok(!(l.apart && l.apart.first), JSON.stringify(l));
  }
});

test("a room louder only inside one long pause, which clean cuts to a second and no line of a fit lies over, is said to be all inside that pause or under no line, in clean.json, cues.json, VOICE.md and the summary, and check of what each made says the track holds none of it and does not warn, where they said its louder part came down less and check warned of a part the track does not hold (the sixteenth fix round)", () => {
  // Six sentences over a pink room about 30 dB under the voice, a pause of
  // 6 s between the third and the fourth, the room 12 dB louder from 21.0 to
  // 24.6 s, inside that pause alone, as an air conditioner that ran only
  // while the reader waited.
  const six = [[1.6, 6.6], [8.6, 13.0], [15.0, 19.6], [25.6, 30.0], [32.0, 36.6], [38.6, 42.8]];
  const take = (name, gain) => {
    const x = synth.voice(44.4, six, { seed: 281 });
    const room = synth.addPink(new Float32Array(x.length), { level: 0.0032, seed: 282 });
    for (let i = 0; i < x.length; i++) x[i] += room[i] * 10 ** (gain(i / 48000) / 20);
    return write(`${name}.wav`, x);
  };
  const file = take("gap12", (t) => (t >= 21.0 && t < 24.6 ? 12 : 0));
  const c = clean(file, "clean-gap12");
  assert.equal(c.room.louderCut, true, JSON.stringify(c.room));
  assert.deepEqual(c.room.changes.map((x) => x.up), [true, false], JSON.stringify(c.room));
  assert.ok(c.cuts.some((x) => x.kind === "pause" && x.from < 21.0 && x.to > 24.6), JSON.stringify(c.cuts));
  assert.ok(c.stdout.includes(`, where it is quieter; it gets louder at ${c.room.changes[0].at.toFixed(2)} s and quieter at ${c.room.changes[1].at.toFixed(2)} s of the take, all of its louder part inside a pause that was cut`), c.stdout);
  assert.doesNotMatch(c.stdout, /came down less/);
  const md = fs.readFileSync(path.join(dir, "clean-gap12", "VOICE.md"), "utf8");
  assert.match(md, /\| Room tone at the new loudness \| -\d+ dBFS \| -\d+ dBFS, where it is quieter; it gets louder at [\d.]+ s and quieter at [\d.]+ s of the take, all of its louder part inside a pause that was cut \|/);
  const k = check(c.voice, "check-gap12-clean");
  const row = k.row("room");
  assert.ok(row.found.includes("; that is the take's quieter part: its room gets louder at"), row.found);
  assert.ok(row.found.endsWith("and all of its louder part lay inside a pause the clean cut, so this track holds none of it"), row.found);
  assert.equal(row.louderUnread, undefined);
  assert.equal(row.status, "pass", row.found);
  assert.doesNotMatch(k.md, /listen there/);
  // A fit on six cues lays no line over the louder part.
  const f = fit([file], "fit-gap12", "--cues", "0,8,16,24,32,40", "--length", "48");
  assert.deepEqual(f.before.louderLines, []);
  assert.match(f.md, /, where it is quieter; it gets louder at [\d.]+ s and quieter at [\d.]+ s of the take, and no line lies over its louder part \|/);
  assert.doesNotMatch(f.md, /came down less/);
  const kf = check(f.voice, "check-gap12-fit");
  const rf = kf.row("room");
  assert.ok(rf.found.endsWith("and no line lies over its louder part, so this track holds none of it"), rf.found);
  assert.equal(rf.louderUnread, undefined);
  assert.notEqual(rf.status, "warn", rf.found);
  // The room 12 dB louder from 18.0 s, under the third sentence's end too:
  // that part stays in voice.wav, and the reports say it came down less.
  const kept = clean(take("gap12-kept", (t) => (t >= 18.0 && t < 24.6 ? 12 : 0)), "clean-gap12-kept");
  if (kept.room.changesAt !== undefined) {
    assert.equal(kept.room.louderCut, undefined, JSON.stringify(kept.room));
    assert.match(kept.stdout, /and its louder part came down less/);
  }
});

test("a room louder inside one long pause from a quarter of a second after the sentence before it, inside the half second clean keeps of that pause, is said to leave a moment in voice.wav, how long and where, and check of what clean made warns and points there, where the reports said voice.wav held none of it; and a fit whose tightening of that pause takes all of the louder part out lays no line over it, where it named the line whose pause it was (the seventeenth fix round)", () => {
  // gap12's six sentences, the room 12 dB louder from 19.85 to 24.6 s: clean
  // keeps half a second of the pause after the third sentence, which ends
  // at 19.6 s, so 0.2 to 0.25 s of the louder room stays at its own level.
  const six = [[1.6, 6.6], [8.6, 13.0], [15.0, 19.6], [25.6, 30.0], [32.0, 36.6], [38.6, 42.8]];
  const x = synth.voice(44.4, six, { seed: 281 });
  const room = synth.addPink(new Float32Array(x.length), { level: 0.0032, seed: 282 });
  for (let i = 0; i < x.length; i++) x[i] += room[i] * 10 ** ((i / 48000 >= 19.85 && i / 48000 < 24.6 ? 12 : 0) / 20);
  const file = write("gap12-early.wav", x);
  const c = clean(file, "clean-gap12-early");
  assert.equal(c.room.louderCut, undefined, JSON.stringify(c.room));
  const left = c.room.louderLeft;
  assert.ok(left && left.seconds >= 0.1 && left.seconds < 0.25 && left.at.length === 1, JSON.stringify(c.room));
  // Where that moment is in voice.wav: the louder room starts there.
  assert.ok(left.at[0] > 15 && left.at[0] < 18, JSON.stringify(left));
  const said = `${left.seconds.toFixed(2)} s of it stays, at ${left.at[0].toFixed(2)} s of`;
  assert.ok(c.stdout.includes(`and its louder part came down less; ${said} voice.wav`), c.stdout);
  assert.ok(fs.readFileSync(path.join(dir, "clean-gap12-early", "VOICE.md"), "utf8").includes(`and its louder part came down less; ${said} voice.wav |`));
  const k = check(c.voice, "check-gap12-early-clean");
  const row = k.row("room");
  assert.ok(row.found.endsWith(`came down less and is not read here; ${said} this track`), row.found);
  assert.equal(row.status, "warn", row.found);
  assert.deepEqual(row.cleanChange.left, left);
  assert.ok(k.md.includes(`this check does not read it: listen at ${left.at[0].toFixed(2)} s of this track, where ${left.seconds.toFixed(2)} s of it stays.`), k.md);
  // With that room from 20.0 to 25.2 s, a quarter of a second and more of
  // it stays: where in voice.wav is given all the same, and check points
  // there, where it gave the take's times, which fall on other words in
  // voice.wav (the eighteenth fix round).
  const y = synth.voice(44.4, six, { seed: 281 });
  for (let i = 0; i < y.length; i++) y[i] += room[i] * 10 ** ((i / 48000 >= 20.0 && i / 48000 < 25.2 ? 12 : 0) / 20);
  const more = clean(write("gap12-both.wav", y), "clean-gap12-both");
  const both = more.room.louderLeft;
  assert.ok(both && both.seconds >= 0.25 && both.at.length === 1 && both.at[0] > 15 && both.at[0] < 18, JSON.stringify(more.room));
  const kb = check(more.voice, "check-gap12-both-clean");
  assert.ok(kb.row("room").found.endsWith(`; ${both.seconds.toFixed(2)} s of it stays, at ${both.at[0].toFixed(2)} s of this track`), kb.row("room").found);
  assert.ok(kb.md.includes(`listen at ${both.at[0].toFixed(2)} s of this track, where ${both.seconds.toFixed(2)} s of it stays.`), kb.md);
  // A fit on three cues by a script lays the second line over the second to
  // the fifth sentence and tightens its pauses, that one down to 0.15 s,
  // which leaves none of the louder room: no line lies over it.
  const script = path.join(dir, "gap12-early.md");
  fs.writeFileSync(script, "Open the board.\n\nThen add a card, give it a name and an owner, set a date for it, move it to the column where it belongs, and watch the whole team see the change at once on every screen they have open right now.\n\nThat is all.\n");
  const f = fit([file], "fit-gap12-early", "--cues", "0,7,22", "--script", script, "--length", "46");
  const two = f.lines.find((l) => l.n === 2);
  assert.ok(two.source.from < 19 && two.source.to > 26 && two.tightened > 3, JSON.stringify(two));
  assert.deepEqual(f.before.louderLines, [], JSON.stringify(f.before));
  assert.match(f.md, /, and no line lies over its louder part \|/);
  const kf = check(f.voice, "check-gap12-early-fit");
  assert.ok(kf.row("room").found.endsWith("and no line lies over its louder part, so this track holds none of it"), kf.row("room").found);
});

test("what stays of the louder part of a room that changes level is placed in voice.wav up to where --length cut its end, all of it there or in cut pauses said so with check of what clean made not warning, where the reports gave a place past the end of voice.wav and check said to listen there; and where the room changed in a range the reading gives, under a sentence, what stays is said as at most that much, counted with that range (the nineteenth fix round)", () => {
  // qlate10's shape: six sentences, the room 10 dB louder from 33.6 s,
  // inside the last pause, to the end.
  const six = [[1.6, 6.6], [8.6, 13.0], [15.0, 19.6], [21.6, 26.0], [28.0, 32.6], [34.6, 38.8]];
  const x = synth.voice(40.4, six, { seed: 281 });
  const room = synth.addPink(new Float32Array(x.length), { level: 0.0032, seed: 282 });
  for (let i = 0; i < x.length; i++) x[i] += room[i] * 10 ** ((i / 48000 >= 33.6 ? 10 : 0) / 20);
  const file = write("late-louder.wav", x);
  // Cut to 20 s, its end and all of the louder part with it.
  const short = clean(file, "clean-late-20", "--length", "20");
  assert.ok(short.fit && short.fit.trimmed > 1, JSON.stringify(short.fit));
  assert.equal(short.room.louderCut, true, JSON.stringify(short.room));
  assert.equal(short.room.louderEnd, true, JSON.stringify(short.room));
  assert.equal(short.room.louderLeft, undefined, JSON.stringify(short.room));
  assert.ok(short.stdout.includes(", all of its louder part in what was cut, the end of the take included"), short.stdout);
  // Check of what it made, where it reads the quieter part's room, as on
  // ffmpeg 8, says the track holds none of it; on ffmpeg 4.4, whose runs
  // leave this track's few short pauses over that room, it reads the room
  // there and says the clean read it changing level. Neither warns of a
  // louder part or points to a place in the track.
  const ks = check(short.voice, "check-late-20");
  const row = ks.row("room");
  if (row.found.includes("that is the take's quieter part")) assert.ok(row.found.endsWith("and all of its louder part lay in what the clean cut, the end of the take included, so this track holds none of it"), row.found);
  else assert.match(row.found, /; the clean read the take's room changing level: it gets louder at [\d.]+ s of the take, its louder part coming down less$/, row.found);
  assert.equal(row.louderUnread, undefined, JSON.stringify(row));
  assert.doesNotMatch(ks.md, /listen at|listen there/);
  // Cut to 24 s, part of it stays: placed before the end, and no more of it
  // counted than lies there.
  const mid = clean(file, "clean-late-24", "--length", "24");
  assert.ok(mid.fit.trimmed > 1, JSON.stringify(mid.fit));
  const left = mid.room.louderLeft;
  assert.ok(left && left.at.every((t) => t < 24) && left.at[0] + left.seconds <= 24.01 && left.seconds > 0.5, JSON.stringify(mid.room));
  assert.equal(mid.room.louderEnd, undefined, JSON.stringify(mid.room));
  // Uncut, as before.
  const whole = clean(file, "clean-late");
  assert.ok(whole.room.louderLeft.seconds > left.seconds + 2, JSON.stringify(whole.room));
  // The room 12 dB louder inside a long pause that starts as a sentence
  // ends, which the reading gives as a range over that sentence: what stays
  // is at most that much, counted with the range, and said so.
  const spans = [[1.6, 6.6], [8.6, 13.0], [15.0, 19.6], [21.6, 26.0], [28.0, 32.6], [38.6, 42.8]];
  const y = synth.voice(44.4, spans, { seed: 281 });
  const rm = synth.addPink(new Float32Array(y.length), { level: 0.0032, seed: 282 });
  for (let i = 0; i < y.length; i++) y[i] += rm[i] * 10 ** ((i / 48000 >= 32.62 && i / 48000 < 38.58 ? 12 : 0) / 20);
  const ranged = clean(write("ranged-louder.wav", y), "clean-ranged");
  const change = ranged.room.changes[0];
  assert.ok(change && change.till !== undefined && change.at < 32.6 && change.till > 32 && change.till <= 32.7, JSON.stringify(ranged.room));
  const up = ranged.room.louderLeft;
  assert.equal(up.upTo, true, JSON.stringify(up));
  const said = `up to ${up.seconds.toFixed(2)} s of it stays, at ${up.at[0].toFixed(2)} s of`;
  assert.ok(ranged.stdout.includes(`and its louder part came down less; ${said} voice.wav`), ranged.stdout);
  assert.ok(fs.readFileSync(path.join(dir, "clean-ranged", "VOICE.md"), "utf8").includes(`${said} voice.wav |`));
  const kr = check(ranged.voice, "check-ranged");
  assert.ok(kr.row("room").found.endsWith(`; ${said} this track`), kr.row("room").found);
  assert.ok(kr.md.includes(`listen at ${up.at[0].toFixed(2)} s of this track, where ${said.replace(/, at .*$/, "")}.`), kr.md);
  // Counted from where the range starts: its first place in voice.wav is
  // no later than where that start lands.
  const removed = ranged.cuts.filter((c) => c.to <= change.at).reduce((t, c) => t + c.seconds, 0);
  assert.ok(up.at[0] <= change.at - removed + 0.01, JSON.stringify({ up, change, removed }));
});
