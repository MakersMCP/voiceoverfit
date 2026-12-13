"use strict";

// The room and digital silence in one take: where check reads the room,
// when digital silence takes the room's place, given as no room heard,
// and what clean does and says of it,
// one test for each shape of take, the row of voiceoverfit's case table it
// stands for in brackets.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { dir, run, read, take, ffmpeg, vouched, pngText } = require("./helpers");
// A note as VOICE.md writes it, as text (see report's prose).
const { prose } = require("../skills/voiceoverfit/scripts/lib/report");
const synth = require("./synth");

// check of a file into a folder of its own: check.json, and its rows.
function check(file, name) {
  const r = run(["check", file, "--out", path.join(dir, name)]);
  assert.ok(r.status === 0 || r.status === 1, r.stderr);
  const k = read(path.join(dir, name, "check.json"));
  return { ...k, row: (key) => k.checks.find((c) => c.key === key), md: fs.readFileSync(path.join(dir, name, "CHECK.md"), "utf8") };
}

// clean of a file into a folder of its own: clean.json and the summary.
function clean(file, name, ...flags) {
  const r = run(["clean", file, "--out", path.join(dir, name), ...flags]);
  assert.equal(r.status, 0, r.stderr);
  return { ...read(path.join(dir, name, "clean.json")), stdout: r.stdout, voice: path.join(dir, name, "voice.wav") };
}

const write = (name, x) => {
  const file = path.join(dir, name);
  synth.wav(file, [x]);
  return file;
};

test("a room 53 dB under the voice passes and one 40 dB under warns, read in the pauses between the words, with no hum, and the warning's fix cleans the take (A1, A3)", () => {
  const quiet = check(take("room-53.wav", { noise: 0.00042 }), "check-room-53");
  assert.equal(quiet.row("room").status, "pass", quiet.row("room").found);
  assert.match(quiet.row("room").found, /^-\d+ dBFS, 5[2-4] dB under the voice$/);
  assert.equal(quiet.row("hum").found, "none");
  assert.doesNotMatch(quiet.md, /## What to fix/);
  const audible = check(take("room-40.wav", { noise: 0.002 }), "check-room-40");
  assert.equal(audible.row("room").status, "warn", audible.row("room").found);
  assert.match(audible.row("room").found, /^-\d+ dBFS, (39|40|41) dB under the voice$/);
  assert.equal(audible.row("hum").found, "none");
  assert.match(audible.md, /The room tone is audible under the voice\. The clean `\{"command":"clean","voice":"[^"`]*room-40\.wav"\}` takes steady noise down; a quieter room does more\./);
});

test("a recorded line with its room under the words and no pause, given with digital silence at both ends, has its room not measured, as without it, and clean says why and takes nothing out (A13, A14)", () => {
  // 3.4 s of words over a room 33 dB under them, with no pause of 0.25 s.
  const x = synth.voice(3.4, [[0.05, 3.35]], { seed: 31 });
  synth.addNoise(x, { level: 0.0065, seed: 32 });
  const plain = write("line-plain.wav", x);
  const padded = write("line-padded.wav", synth.pad(x, 0.3, 0.3));
  for (const [name, file] of [["padded", padded], ["plain", plain]]) {
    const k = check(file, `check-line-${name}`);
    assert.equal(k.row("room").found, "not measured: no pause between the words is long enough to hear the room in, and the stretches before the first word and after the last were not read as its room", name);
    assert.equal(k.audio.room, null, name);
    const c = clean(file, `clean-line-${name}`);
    assert.doesNotMatch(c.stdout, /Room|digital silence/, name);
    assert.equal(c.denoise, null, name);
    assert.ok(c.notes.includes("No pause between the words is long enough to hear the room in or learn its sound from, and the stretches before the first word and after the last were not read as its room, so no noise reduction ran. A recording with any near silence trimmed off its start and end, and a second of the room's own sound kept before the first word, can be cleaned of it; silence an editor puts there does not help, and a line of text to speech has no room to take out."), `${name}: ${c.notes.join(" ")}`);
    // What clean made has no pause to hear the room in either.
    const after = check(c.voice, `check-clean-line-${name}`);
    assert.equal(after.row("room").found, "not measured: no pause between the words is long enough to hear the room in, and the stretches before the first word and after the last were not read as its room", name);
  }
});

test("a strong rumble under 50 Hz leaves the pauses as they are without it, and the room is read in them: clean names its cut and gives the room before and after, as check reads what it made (A17)", () => {
  // Pauses of a second, as a reader leaves them.
  const spans = [[0.5, 2.6], [3.6, 6.1], [7.1, 8.7], [9.7, 12.3], [13.3, 15.4], [16.4, 18.9], [19.9, 21.4]];
  const x = synth.voice(22, spans, { seed: 41 });
  synth.addNoise(x, { level: 0.0015, seed: 42 });
  const without = write("rumble-none.wav", Float32Array.from(x));
  const rumble = synth.brown(22, { level: -36, seed: 43 });
  for (let i = 0; i < x.length; i++) x[i] += rumble[i];
  const file = write("rumble.wav", x);
  const a = check(without, "check-rumble-none");
  const b = check(file, "check-rumble");
  const stretches = (k) => Number(/in (\d+) stretch/.exec(k.row("speech").found)[1]);
  assert.equal(stretches(b), stretches(a), `${b.row("speech").found} against ${a.row("speech").found}`);
  assert.ok(Math.abs(b.audio.speechShare - a.audio.speechShare) <= 0.03, `${b.audio.speechShare} against ${a.audio.speechShare}`);
  assert.notEqual(b.audio.room, null, b.row("room").found);
  assert.ok(Math.abs(b.audio.room - a.audio.room) <= 3, `${b.audio.room} against ${a.audio.room}`);
  const c = clean(file, "clean-rumble");
  assert.ok(c.steps.includes("Cut the rumble under 80 Hz."), c.steps.join(" "));
  assert.match(c.stdout, /Room {4}-\d+ dBFS to -\d+ dBFS at the new loudness/);
  const after = check(c.voice, "check-clean-rumble");
  assert.ok(Math.abs(after.audio.room - c.room.after) <= 3, `${after.audio.room} against ${c.room.after}`);
});

test("a video's own sound that starts late, or has a gap, has its room read where the file has sound, as the recording's, never as the silence there (A15)", () => {
  const x = synth.voice(16, [[0.5, 2.6], [3.3, 5.8], [6.6, 8.1], [9.2, 11.4], [12.2, 15.4]], { seed: 51 });
  synth.addNoise(x, { level: 0.0006, seed: 52 });
  const sound = write("video-room.wav", x);
  const late = path.join(dir, "video-late.mp4");
  ffmpeg(["-f", "lavfi", "-i", "color=c=gray:s=160x120:r=25:d=17", "-i", sound, "-filter_complex", "[1:a]adelay=1000:all=1[a]", "-map", "0:v", "-map", "[a]", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", late]);
  const gap = path.join(dir, "video-gap.mkv");
  ffmpeg(["-f", "lavfi", "-i", "color=c=gray:s=160x120:r=25:d=16", "-i", sound, "-filter_complex", "[1:a]atrim=0:6,asetpts=PTS-STARTPTS[a0];[1:a]atrim=8:16,asetpts=PTS-STARTPTS+8/TB[a1];[a0][a1]concat=n=2:v=0:a=1[a]", "-map", "0:v", "-map", "[a]", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", gap]);
  const own = check(sound, "check-video-room");
  for (const [name, file] of [["late", late], ["gap", gap]]) {
    const k = check(file, `check-video-${name}`);
    assert.doesNotMatch(k.row("room").found, /digital silence|not measured/, name);
    assert.ok(Math.abs(k.audio.room - own.audio.room) <= 3, `${name}: ${k.audio.room} against ${own.audio.room}`);
  }
});

test("a take with no pause at all has its room not measured and its hum looked for under its speech: clean takes no noise out and says why, in words for a recording and a line of text to speech alike (A8, E6)", () => {
  const x = synth.voice(8, [[0.05, 7.95]], { seed: 61 });
  synth.addNoise(x, { level: 0.012, seed: 62 });
  const file = write("busy-room.wav", x);
  const k = check(file, "check-busy-room");
  assert.equal(k.row("room").found, "not measured: no pause between the words is long enough to hear the room in, and the stretches before the first word and after the last were not read as its room");
  assert.equal(k.row("hum").found, "none");
  const c = clean(file, "clean-busy-room");
  assert.equal(c.denoise, null);
  assert.equal(c.room.before, null);
  assert.ok(c.notes.some((n) => /^No pause between the words is long enough to hear the room in or learn its sound from, and the stretches before the first word and after the last were not read as its room, so no noise reduction ran\. A recording with any near silence trimmed off its start and end, and a second of the room's own sound kept before the first word, can be cleaned of it; silence an editor puts there does not help, and a line of text to speech has no room to take out\.$/.test(n)), c.notes.join(" "));
});

test("10 s of speech over music with no pause has its room not measured and clean says why, in the same words (E6)", () => {
  const x = synth.voice(10, [[0.05, 9.95]], { seed: 65 });
  const notes = [523, 587, 659, 784, 659, 587, 523, 440];
  for (let i = 0; i < x.length; i++) {
    const t = i / 48000;
    const u = (t % 0.25) / 0.25;
    x[i] += 0.025 * Math.min(1, u * 20) * (1 - 0.6 * u) * Math.sin(2 * Math.PI * notes[Math.floor(t / 0.25) % notes.length] * t);
  }
  const file = write("music-no-pause.wav", x);
  const k = check(file, "check-music-no-pause");
  assert.equal(k.row("room").found, "not measured: no pause between the words is long enough to hear the room in, and the stretches before the first word and after the last were not read as its room");
  const c = clean(file, "clean-music-no-pause");
  assert.equal(c.denoise, null);
  assert.ok(c.notes.includes("No pause between the words is long enough to hear the room in or learn its sound from, and the stretches before the first word and after the last were not read as its room, so no noise reduction ran. A recording with any near silence trimmed off its start and end, and a second of the room's own sound kept before the first word, can be cleaned of it; silence an editor puts there does not help, and a line of text to speech has no room to take out."), c.notes.join(" "));
});

test("a loud room 21 dB under the voice fails, its fix says it may be music, clean takes it down with that note, and it holds no hum (A6)", async () => {
  // On an ffmpeg whose noise reduction takes out less in one run, as 4.4's
  // and 5's, the fix says so before the music's caveat (A37).
  const { floorOffset } = require("../skills/voiceoverfit/scripts/lib/clean");
  const older = (await floorOffset()) !== 0;
  const spans = [[0.5, 2.6], [3.3, 5.8], [6.5, 8.1], [8.8, 11.4]];
  const x = synth.voice(12, spans, { seed: 66 });
  synth.addNoise(x, { level: 0.02, seed: 67 });
  const file = write("loud-room.wav", x);
  const k = check(file, "check-loud-room");
  assert.equal(k.row("room").status, "fail", k.row("room").found);
  assert.equal(k.row("hum").found, "none");
  // A newer ffmpeg is named where this one's runs, tried where clean
  // learns the room, take it down by under what it asks less 6 dB.
  const trial = k.row("room").trial;
  assert.equal(Boolean(trial), older, JSON.stringify(k.row("room")));
  const newer = trial && trial.drop < trial.nr - 6 ? ` Tried where that clean learns the room, this ffmpeg's noise reduction takes it down by ${Math.max(0, Math.round(trial.drop))} dB of the ${trial.nr} it asks for, as 4\\.4's and 5's take out less than that of ffmpeg 6 or newer: with a newer ffmpeg \\(\`FFMPEG_PATH\`\\) the clean takes more of it out\\.` : "";
  // That clean with its noise reduction left out, as a run of its own (D4
  // of the round 1 review).
  assert.match(k.md, new RegExp(`takes steady noise down; a quieter room does more\\.${newer} If it is music or another sound under the voice rather than a room, the clean \`\\{"command":"clean","voice":"[^\`]+","skip":"denoise"[^\`]*\\}\` leaves the noise reduction out and keeps it: the noise reduction takes such a sound down where it is soft\\.`));
  const c = clean(file, "clean-loud-room");
  assert.ok(c.denoise && c.denoise.roomDown >= 2, JSON.stringify(c.denoise));
  assert.ok(c.notes.some((n) => /^The room is loud, \d+ dB under the voice\. If that is music or another sound under the voice and not a room/.test(n)), c.notes.join(" "));
});

test("a take with no pause, given with a second of the room's own sound before it, has its room read there: clean learns the noise there and takes it down, and check of what it made reads the room clean gives after (A10)", () => {
  const x = synth.voice(9, [[1.0, 8.95]], { seed: 63 });
  synth.addNoise(x, { level: 0.004, seed: 64 });
  const file = write("room-first.wav", x);
  const k = check(file, "check-room-first");
  assert.ok(["warn", "fail"].includes(k.row("room").status), k.row("room").found);
  const c = clean(file, "clean-room-first");
  assert.ok(c.denoise && c.denoise.learnedFrom[0] < 0.2, JSON.stringify(c.denoise));
  assert.ok(c.denoise.roomDown >= 3, JSON.stringify(c.denoise));
  const after = check(c.voice, "check-clean-room-first");
  assert.notEqual(after.audio.room, null, after.row("room").found);
  assert.ok(Math.abs(after.audio.room - c.room.after) <= 3, `${after.audio.room} against ${c.room.after}`);
});

test("digital silence at both ends of a noisy take, or left by edits in a take whose other pauses hold its room, is no room: the take reads as without it, and check of what clean made reads the room clean gives after, never digital silence (A11, A12)", () => {
  const spans = [[0.5, 3.0], [3.8, 6.1], [6.9, 9.4], [10.2, 12.5], [13.3, 15.6], [16.4, 18.6]];
  const x = synth.voice(19, spans, { seed: 71 });
  synth.addNoise(x, { level: 0.003, seed: 72 });
  const plain = write("edges-plain.wav", x);
  const padded = write("edges-padded.wav", synth.pad(x, 1, 1));
  const a = check(plain, "check-edges-plain");
  const b = check(padded, "check-edges-padded");
  assert.equal(b.row("room").status, a.row("room").status, b.row("room").found);
  assert.ok(Math.abs(b.audio.room - a.audio.room) <= 1, `${b.audio.room} against ${a.audio.room}`);
  // Brief pauses of 0.32 s, and one of 8 s an edit left silent.
  const brief = [[0.3, 3.0], [3.32, 6.0], [14.0, 17.0], [17.32, 20.0]];
  const y = synth.voice(20.3, brief, { seed: 73 });
  synth.addNoise(y, { level: 0.003, seed: 74 });
  y.fill(0, Math.round(6.03 * 48000), Math.round(13.97 * 48000));
  const edited = write("edited-gap.wav", y);
  const e = check(edited, "check-edited-gap");
  assert.ok(["warn", "fail"].includes(e.row("room").status), e.row("room").found);
  const c = clean(edited, "clean-edited-gap", "--max-pause", "0");
  assert.notEqual(c.room.after, null, JSON.stringify(c.room));
  const after = check(c.voice, "check-clean-edited-gap");
  assert.doesNotMatch(after.row("room").found, /digital silence/);
  assert.ok(Math.abs(after.audio.room - c.room.after) <= 3, `${after.audio.room} against ${c.room.after}`);
});

test("a take whose pauses are a small part of it, over a drone that stops before its end and fades, has its noise learned between the words, never in the fade, and check of what clean made reads the room clean gives after (A16)", () => {
  // Gaps of 0.2 to 0.4 s between stretches of speech, a drone 14 dB under
  // the voice that stops 1.5 s before the end and fades out: the quiet after
  // it is under 5 % of the take, as a long take's last seconds are.
  const spans = [];
  for (let t = 0.3, k = 0; t < 35; k++) {
    spans.push([t, t + 2.2]);
    t += 2.2 + [0.42, 0.25, 0.33, 0.22, 0.38, 0.3][k % 6];
  }
  const last = spans[spans.length - 1][1];
  const x = synth.voice(last + 1.6, spans, { seed: 81 });
  const bed = synth.drone(last + 1.6, { level: -34, until: last + 0.1 });
  for (let i = 0; i < x.length; i++) x[i] += bed[i];
  synth.addNoise(x, { level: 0.0003, seed: 82 });
  const file = write("drone-dense.wav", x);
  const c = clean(file, "clean-drone-dense");
  assert.ok(c.denoise, c.steps.join(" "));
  assert.ok(c.denoise.learnedFrom[0] < last, `${JSON.stringify(c.denoise)}, the last word ending at ${last} s`);
  const after = check(c.voice, "check-clean-drone-dense");
  assert.notEqual(after.audio.room, null, after.row("room").found);
  assert.ok(Math.abs(after.audio.room - c.room.after) <= 3, `${after.audio.room} against ${c.room.after}`);
});

test("a room check passes is not called not quiet by clean: a room 47 dB under the voice whose only pause is too short to learn from gets no note, and one 40 dB under does (A7)", () => {
  // One pause of some 0.27 s, and edges too short to learn from.
  const spans = [[0.1, 4.6], [4.77, 9.9]];
  const notes = {};
  for (const [name, level] of [["47", 0.0008], ["40", 0.002]]) {
    const x = synth.voice(10, spans, { seed: 91 });
    synth.addNoise(x, { level, seed: 92 });
    const file = write(`short-pause-${name}.wav`, x);
    const k = check(file, `check-short-pause-${name}`);
    assert.ok(k.audio.room !== null, k.row("room").found);
    notes[name] = { gap: k.audio.voice - k.audio.room, notes: clean(file, `clean-short-pause-${name}`).notes };
  }
  assert.ok(notes["47"].gap >= 45, JSON.stringify(notes["47"]));
  assert.ok(!notes["47"].notes.some((n) => /not quiet/.test(n)), notes["47"].notes.join(" "));
  assert.ok(notes["40"].gap < 45, JSON.stringify(notes["40"]));
  assert.ok(notes["40"].notes.some((n) => /^The room is not quiet, but no pause in the take is long enough to learn its sound from/.test(n)), notes["40"].notes.join(" "));
});

test("a take that text to speech or a noise gate left silent between its words reads as digital silence there, checked, cleaned and fitted, given as info and never passed as a room, and the fit's voice.wav checks as digital silence too, as info (B1, C1; D17 of the v9 decisions)", () => {
  const spans = [[0.4, 3.0], [3.8, 6.4], [7.2, 9.6], [10.4, 13.0], [13.8, 16.4], [17.2, 19.6], [20.4, 23.0], [23.8, 26.4]];
  // Text to speech: nothing between the words.
  const tts = write("tts-take.wav", synth.voice(27, spans, { seed: 101 }));
  // A gate: the room under the words, digital silence in every pause.
  const g = synth.voice(27, spans, { seed: 102 });
  const room = new Float32Array(g.length);
  synth.addNoise(room, { level: 0.002, seed: 103 });
  for (const [a, b] of spans) for (let i = Math.round((a - 0.03) * 48000); i < Math.round((b + 0.03) * 48000); i++) g[i] += room[i];
  const gated = write("gated-take.wav", g);
  for (const [name, file] of [["tts", tts], ["gated", gated]]) {
    const k = check(file, `check-${name}-take`);
    assert.equal(k.row("room").found, "digital silence between the words, so no room can be heard in it", name);
    assert.equal(k.row("room").status, "info", name);
    assert.equal(k.row("hum").found, "none", name);
    assert.equal(k.pass, true, name);
    const c = clean(file, `clean-${name}-take`);
    assert.match(c.stdout, /Room {4}not heard: digital silence, before and after/, name);
    assert.equal(c.denoise, null, name);
    assert.ok(!c.notes.some((n) => /pause/.test(n)), `${name}: ${c.notes.join(" ")}`);
    const fit = path.join(dir, `fit-${name}-take`);
    const f = run([file, "--cues", "0,7,14,21", "--length", "30", "--out", fit]);
    assert.equal(f.status, 0, f.stderr);
    const fmd = fs.readFileSync(path.join(fit, "VOICE.md"), "utf8");
    assert.match(fmd, /\| Quiet stretches \| digital silence \| digital silence \|/, name);
    assert.ok(fmd.includes("The pauses between the words are digital silence, so no room can be heard in them."), fmd);
    assert.doesNotMatch(fmd, /Room tone at the new loudness|The room tone is/, name);
    const v = check(path.join(fit, "voice.wav"), `check-fit-${name}-take`);
    assert.equal(v.row("room").status, "info", `${name}: ${v.row("room").found}`);
    assert.match(v.row("room").found, /^digital silence[^:]*, so no room can be heard in it/, name);
  }
});

test("a track with no voice, silent or a room alone, fails for its voice with no room or hum row, and clean refuses it (F1)", () => {
  const silent = write("no-voice-silent.wav", new Float32Array(48000 * 4));
  const roomOnly = new Float32Array(48000 * 4);
  synth.addNoise(roomOnly, { level: 0.003, seed: 111 });
  const roomy = write("no-voice-room.wav", roomOnly);
  for (const [name, file] of [["silent", silent], ["room", roomy]]) {
    const k = check(file, `check-no-voice-${name}`);
    assert.equal(k.row("speech").status, "fail", name);
    assert.equal(k.row("room"), undefined, name);
    assert.equal(k.row("hum"), undefined, name);
    assert.match(k.md, /No voice was found/, name);
    const r = run(["clean", file, "--out", path.join(dir, `clean-no-voice-${name}`)]);
    assert.equal(r.status, 1, `${name}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /holds no voice/, name);
  }
});

test("a mute left in a recording that starts with its room is an edit, not the room: read and cleaned as without it (A12, A19)", () => {
  const x = synth.voice(9, [[1.0, 8.95]], { seed: 121 });
  synth.addNoise(x, { level: 0.004, seed: 122 });
  x.fill(0, Math.round(5.0 * 48000), Math.round(5.4 * 48000));
  const file = write("lead-mute.wav", x);
  const k = check(file, "check-lead-mute");
  assert.notEqual(k.audio.room, -120, k.row("room").found);
  assert.ok(["warn", "fail"].includes(k.row("room").status), k.row("room").found);
  const c = clean(file, "clean-lead-mute");
  assert.ok(c.denoise && c.denoise.learnedFrom[0] < 0.2, JSON.stringify(c.denoise));
  // A dense take with no room of its own and one mute: not measured, not silence.
  const y = synth.voice(9, [[0.05, 8.95]], { seed: 123 });
  synth.addNoise(y, { level: 0.004, seed: 124 });
  y.fill(0, Math.round(5.0 * 48000), Math.round(5.4 * 48000));
  const dense = check(write("dense-mute.wav", y), "check-dense-mute");
  // Digital silence said as that alone, with no word of what made it, an
  // edit or text to speech, which the take does not show: a noise gate made
  // it in G12's take, and a fit in a trimmed fit's track (D22 of the v10
  // decisions).
  assert.equal(dense.row("room").found, "not measured: the track's only pauses are digital silence");
  const cd = clean(path.join(dir, "dense-mute.wav"), "clean-dense-mute");
  assert.equal(cd.denoise, null);
  assert.ok(cd.notes.some((n) => /^The take's only pauses are digital silence, so the room is not known and no noise reduction ran\. A recording with any near silence trimmed off its start and end, and a second of the room's own sound kept before the first word, can be cleaned of it, and a line of text to speech has no room to take out\.$/.test(n)), cd.notes.join(" "));
  assert.ok(fs.readFileSync(path.join(dir, "clean-dense-mute", "VOICE.md"), "utf8").includes("\nThe take's only pauses are digital silence, so its room tone is not measured. Loudness"));
  for (const said of [dense.md, cd.stdout, fs.readFileSync(path.join(dir, "clean-dense-mute", "VOICE.md"), "utf8")]) assert.doesNotMatch(said, /as an edit leaves|text to speech does|a noise gate leaves/);
});

test("a fit of a recording with one mute reads the room the fit read, never digital silence, as VOICE.md gives it; a copy does not call it silence either (B4, H9)", () => {
  // Two lines, 3 s of words over a room 34 dB under them, and a mute in the second.
  const spans = [[0.3, 3.3], [4.3, 8.3]];
  const x = synth.voice(9, spans, { seed: 125 });
  synth.addNoise(x, { level: 0.006, seed: 126 });
  x.fill(0, Math.round(6.0 * 48000), Math.round(6.4 * 48000));
  const file = write("fit-mute.wav", x);
  const out = path.join(dir, "fit-mute");
  const r = run([file, "--cues", "0,5", "--length", "12", "--skip", "denoise", "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  const cues = read(path.join(out, "cues.json"));
  assert.ok(cues.before.room > -100, JSON.stringify(cues.before));
  const v = check(path.join(out, "voice.wav"), "check-fit-mute");
  assert.doesNotMatch(v.row("room").found, /digital silence/, v.row("room").found);
  const to = path.join(dir, "fit-mute-copy");
  fs.mkdirSync(to, { recursive: true });
  fs.copyFileSync(path.join(out, "voice.wav"), path.join(to, "voice.wav"));
  assert.doesNotMatch(check(path.join(to, "voice.wav"), "check-fit-mute-copy").row("room").found, /digital silence/);
});

test("a quiet text-to-speech take keeps digital silence at any loudness, in clean's numbers and in its report, which give it as no room heard (B1, the words of digital silence; D17)", () => {
  const spans = [[0.4, 3.0], [3.8, 6.4], [7.2, 9.6], [10.4, 13.0], [13.8, 16.4]];
  const file = write("tts-quiet.wav", synth.voice(17, spans, { seed: 131, peak: 0.003 }));
  const k = check(file, "check-tts-quiet");
  assert.match(k.row("room").found, /^digital silence/);
  const c = clean(file, "clean-tts-quiet");
  assert.match(c.stdout, /Room {4}not heard: digital silence, before and after/);
  assert.ok(c.room.before <= -100, JSON.stringify(c.room));
});

test("a take's VOICE.md says where the room was read: between the words, or in the stretch before the first word when there is none between, with no reason why (A10, A5; the nineteenth fix round)", () => {
  const x = synth.voice(9, [[1.0, 8.95]], { seed: 133 });
  synth.addNoise(x, { level: 0.004, seed: 134 });
  const c = clean(write("where-lead.wav", x), "clean-where-lead");
  const lead = fs.readFileSync(path.join(dir, "clean-where-lead", "VOICE.md"), "utf8");
  assert.match(lead, /The room tone is the level of the quiet stretch before the first word or after the last\. Where that stretch is a recorder's near silence and not the room, trim it off and clean again\./);
  assert.doesNotMatch(lead, /none between its words/);
  assert.equal(c.room.where, "edges");
  const spans = [[0.5, 3.0], [3.8, 6.1], [6.9, 9.4]];
  const y = synth.voice(10, spans, { seed: 135 });
  synth.addNoise(y, { level: 0.003, seed: 136 });
  clean(write("where-between.wav", y), "clean-where-between");
  assert.match(fs.readFileSync(path.join(dir, "clean-where-between", "VOICE.md"), "utf8"), /The room tone is the level of the quiet stretches between the words\./);
});

test("music with one rest in it, the rest quiet: the rest is read, and a sound sits under the words at the take's quietest 5 %, said in the room row, in check's fix and in clean's note, as the take with no rest has it said for a loud room (E11)", () => {
  const spans = [[0.5, 3.4], [4.3, 7.6], [8.5, 11.0], [12.1, 14.6]];
  const x = synth.voice(15, spans, { seed: 71 });
  const notes = [523, 587, 659, 784, 659, 587, 523, 440];
  for (let i = 0; i < x.length; i++) {
    const t = i / 48000;
    if (t >= 11.3 && t < 11.7) continue;
    const u = (t % 0.25) / 0.25;
    x[i] += 0.025 * (Math.floor(t / 2) % 2 ? 2 : 1) * Math.min(1, u * 20) * (1 - 0.6 * u) * Math.sin(2 * Math.PI * notes[Math.floor(t / 0.25) % notes.length] * t);
  }
  synth.addNoise(x, { level: 0.0002, seed: 72 });
  const file = write("music-one-rest.wav", x);
  const k = check(file, "check-music-one-rest");
  assert.match(k.row("room").found, /; a sound sits under the words at about -\d+ dBFS$/);
  // A room this quiet gets no noise reduction, so the sound stays.
  assert.match(k.md, /A sound sits under the words at about -\d+ dBFS, over the quiet between them\. If it is music or another sound under the voice rather than a room, no noise reduction runs on a room that quiet, so that sound stays\./);
  assert.doesNotMatch(k.md, /`--skip denoise`/);
  const c = clean(file, "clean-music-one-rest");
  assert.ok(c.notes.some((n) => /^A sound sits under the words at about -\d+ dBFS, \d+ dB under the voice, while the quiet between them reads -\d+ dBFS\./.test(n)), c.notes.join(" "));
  assert.equal(c.room.underWords !== undefined, true, JSON.stringify(c.room));
  assert.ok(!c.notes.some((n) => /the fit cuts it/.test(n)), c.notes.join(" "));
  // A fit cuts each line out of the take, and that sound with it: said.
  const out = path.join(dir, "fit-music-one-rest");
  const r = run([file, "--cues", "0,4,8,12", "--length", "16", "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  const fit = read(path.join(out, "cues.json"));
  // Music under the words is no steady sound: each line is read as it comes,
  // not to the split's parts nor where that sound holds, so the music
  // between the lines stays out of them (rule 15).
  assert.ok(fit.lines[1].source.to < 7.9 && fit.lines[2].source.from > 8.3, JSON.stringify(fit.lines.map((l) => l.source)));
  assert.ok(fit.notes.some((n) => /^A sound sits under the words .*, under the words alone: the fit cuts it at the edges of each line and leaves silence between the lines, so fit the voice alone where you have it, and give the music with --music\.$/.test(n)), fit.notes.join(" "));
  // Its cues.json keeps that sound, at voice.wav's loudness, and check of
  // voice.wav, whose lines leave no rest to hear it in, says it as the fit
  // read it, with the fit's own way out (D6).
  assert.ok(Number.isFinite(fit.before.underWords), JSON.stringify(fit.before));
  const fk = check(path.join(out, "voice.wav"), "check-fit-music-one-rest");
  assert.match(fk.row("room").found, /; a sound sits under the words at about -\d+ dBFS, as the fit read it in the take$/);
  assert.match(fk.md, /A sound sits under the words at about -\d+ dBFS, as the fit read it in the take\. If it is music or another sound under the voice rather than a room, the fit cut it at the edges of each line and left the voice silent between the lines/);
});

test("music with one rest under all of the words, its soft passages coming and going as a real track's do, is said to sit under the words, two stretches near the quietest 5 % being enough (E11, rule 5)", () => {
  const spans = [[0.5, 3.4], [4.3, 7.6], [8.5, 11.0], [12.1, 14.6]];
  const x = synth.voice(15, spans, { seed: 71 });
  const notes = [523, 587, 659, 784, 659, 587, 523, 440];
  const soft = [[1, 2], [6, 7], [13, 14]];
  for (let i = 0; i < x.length; i++) {
    const t = i / 48000;
    if (t >= 11.3 && t < 11.7) continue;
    const u = (t % 0.25) / 0.25;
    const level = soft.some(([a, b]) => t >= a && t < b) ? 0.012 : 0.05;
    x[i] += level * Math.min(1, u * 20) * (1 - 0.6 * u) * Math.sin(2 * Math.PI * notes[Math.floor(t / 0.25) % notes.length] * t);
  }
  synth.addNoise(x, { level: 0.0002, seed: 72 });
  const k = check(write("music-soft-passages.wav", x), "check-music-soft-passages");
  assert.match(k.row("room").found, /; a sound sits under the words at about -\d+ dBFS$/);
});

test("a mute of 0.2 s in a dense take is seen on the samples as decoded, where the 80 Hz filter rings on into it and leaves it too short (A19, rule 2)", () => {
  const x = synth.voice(6, [[0.05, 5.95]], { seed: 141 });
  synth.addNoise(x, { level: 0.0065, seed: 142 });
  x.fill(0, Math.round(3 * 48000), Math.round(3.2 * 48000));
  const k = check(write("dense-short-mute.wav", x), "check-dense-short-mute");
  assert.match(k.row("room").found, /^not measured: the track's only pauses are digital silence/);
});

test("clean's After is read above 80 Hz as its Before is, so a rumble left in with --skip highpass does not count as the room (rule 1)", () => {
  // Pauses too short together for the spectrum's floor to speak for them.
  const spans = [[0.02, 5.5], [5.77, 10.5], [10.77, 15.48]];
  const x = synth.voice(15.5, spans, { seed: 143 });
  synth.addNoise(x, { level: 0.002, seed: 144 });
  for (let i = 0; i < x.length; i++) x[i] += 0.05 * Math.sin((2 * Math.PI * 40 * i) / 48000);
  const c = clean(write("rumble-kept.wav", x), "clean-rumble-kept", "--skip", "highpass");
  assert.ok(c.room.after <= c.room.before + 1, JSON.stringify(c.room));
});

test("clean learns the noise from a pause between the words, not from a longer stretch of the room before the first word (rule 6)", () => {
  const spans = [[1.5, 4.5], [5.3, 8.5], [9.3, 12.5]];
  const x = synth.voice(13, spans, { seed: 145 });
  synth.addNoise(x, { level: 0.003, seed: 146 });
  const c = clean(write("noise-learned-between.wav", x), "clean-noise-learned-between");
  const at = c.stdout.match(/learned from the quiet stretch at ([\d.]+) s/);
  assert.ok(at, c.stdout);
  assert.ok(Number(at[1]) >= 4.5 && Number(at[1]) < 9.3, c.stdout);
});

test("what clean made of a take whose room it read in the second before the first word keeps being read there, as clean's After is, a pause between the words holding a soft sound or not (A10, A21)", () => {
  // A second of the room before the first word and none after the last, a
  // sound under the words so the gaps between them are no quieter, and one
  // pause that holds a steady soft sound some 13 dB over the room. Cut to
  // 0.3 s the lead is less of the take than that pause, among the quietest.
  const spans = [[1.0, 5.0], [5.4, 10.78]];
  const x = synth.voice(10.8, spans, { seed: 151 });
  synth.addNoise(x, { level: 0.004, seed: 152 });
  const rnd = synth.random(153);
  for (const [a, b] of spans) for (let i = Math.round(a * 48000); i < Math.round(b * 48000); i++) x[i] += 0.05 * (rnd() * 2 - 1);
  for (let i = Math.round(5.03 * 48000); i < Math.round(5.37 * 48000); i++) x[i] += 0.012 * (rnd() * 2 - 1);
  const c = clean(write("room-lead-breath.wav", x), "clean-room-lead-breath");
  assert.equal(c.room.where, "edges", JSON.stringify(c.room));
  const after = check(c.voice, "check-room-lead-breath");
  assert.ok(Math.abs(after.audio.room - c.room.after) <= 4, `${after.audio.room} against ${c.room.after}: ${after.row("room").found}`);
});

test("a fade at the end of a take with no pause between its words is no room, so the room is not measured and no noise is learned in it (E12)", () => {
  const x = synth.voice(20, [[0.1, 19.4]], { seed: 141 });
  // A bed under the words that fades out over the file's last half second.
  const bed = synth.drone(20, { level: -30, until: 19.45 });
  for (let i = 0; i < x.length; i++) x[i] += bed[i];
  synth.addNoise(x, { level: 0.0001, seed: 142 });
  const file = write("bed-fades.wav", x);
  const k = check(file, "check-bed-fades");
  assert.equal(k.audio.room, null, k.row("room").found);
  const c = clean(file, "clean-bed-fades");
  assert.equal(c.denoise, null, JSON.stringify(c.denoise));
});

test("two or three mutes in a recording that starts with its room are edits: the room is read in the lead and clean takes it down as without them, and four through a dense take are no gate (rule 3, A19)", () => {
  const body = () => {
    const x = synth.voice(9, [[1.0, 8.9]], { seed: 131 });
    synth.addNoise(x, { level: 0.0025, seed: 132 });
    return x;
  };
  const plain = clean(write("lead-none.wav", body()), "clean-lead-none");
  for (const [name, mutes] of [["two", [[2.2, 2.5], [5.0, 5.3]]], ["three", [[2.2, 2.5], [5.0, 5.3], [7.0, 7.3]]]]) {
    const x = body();
    for (const [a, b] of mutes) x.fill(0, Math.round(a * 48000), Math.round(b * 48000));
    const k = check(write(`lead-${name}.wav`, x), `check-lead-${name}`);
    assert.doesNotMatch(k.row("room").found, /^digital silence/, name);
    assert.equal(k.row("room").status, "warn", k.row("room").found);
    const c = clean(write(`lead-${name}2.wav`, x), `clean-lead-${name}`);
    assert.ok(c.denoise, name);
    assert.ok(Math.abs(c.room.recorded - plain.room.recorded) <= 2, `${c.room.recorded} against ${plain.room.recorded}`);
  }
});

test("a room heavy in low sound, its 10 ms levels swinging over pauses long enough, is learned from those pauses on their 50 ms levels and taken down (rule 6, R8, A22)", () => {
  const spans = [[0.5, 3.0], [3.6, 6.2], [6.8, 9.4], [10.0, 12.5], [13.1, 15.4]];
  const x = synth.voice(16, spans, { seed: 133 });
  // Brown noise, a rumble at -48 dBFS above 80 Hz whose level flutters by
  // half twelve times a second, as an engine's does: its 10 ms levels there
  // swing too much to hold near one level for 0.3 s, its 50 ms ones hold.
  const room = new Float64Array(x.length);
  let b = 0;
  const rnd = synth.random(134);
  for (let i = 0; i < x.length; i++) {
    b = 0.998 * b + (rnd() * 2 - 1) * 0.02;
    room[i] = b * (1 + 0.5 * Math.sin((2 * Math.PI * 12 * i) / 48000));
  }
  const { highpass80 } = require("../skills/voiceoverfit/scripts/lib/scan");
  const above = Float64Array.from(room);
  highpass80()(above);
  let e = 0;
  for (const v of above) e += v * v;
  const gain = 10 ** (-48 / 20) / Math.sqrt(e / above.length);
  for (let i = 0; i < x.length; i++) x[i] += room[i] * gain;
  const c = clean(write("brown-room.wav", x), "clean-brown-room");
  assert.ok(c.denoise, c.notes.join(" "));
  // Learned in a pause between the words, whose last syllable ends a little
  // before its stretch does.
  assert.ok(spans.some(([, end], k) => k + 1 < spans.length && c.denoise.learnedFrom[0] >= end - 0.1 && c.denoise.learnedFrom[1] <= spans[k + 1][0]), JSON.stringify(c.denoise));
  assert.ok(c.denoise.roomDown >= 3, JSON.stringify(c.denoise));
});

test("what clean made of a dense take is read at the lead it kept, the room heard before the first word, not in the first word's onset or a sound held after the last (A10, A21, A23)", () => {
  const x = synth.voice(14, [[1.0, 13.3]], { seed: 135 });
  synth.addNoise(x, { level: 0.0002, seed: 136 });
  // A soft sound holds after the last word, 10 dB over the room, through
  // the half second clean keeps there: read with the lead it kept, it would
  // lift the room 10 dB.
  const decay = synth.addNoise(new Float32Array(x.length), { level: 0.0006, seed: 137 });
  for (let i = Math.round(13.3 * 48000); i < Math.round(13.9 * 48000); i++) x[i] += decay[i];
  const c = clean(write("dense-lead.wav", x), "clean-dense-lead");
  assert.equal(c.room.where, "edges", JSON.stringify(c.room));
  const k = check(c.voice, "check-dense-lead");
  assert.ok(Number.isFinite(k.audio.room), k.row("room").found);
  assert.ok(Math.abs(k.audio.room - c.room.after) <= 3, `${k.audio.room} against ${c.room.after}`);
});

// A take with one steady pause of 0.27 s, long enough to read the room in and
// too short to learn it from, and pauses of 0.6 s whose sound swings too much
// to hold near one level even on 50 ms levels.
function unevenTake() {
  const spans = [[0.4, 2.6], [3.2, 5.4], [5.67, 7.8], [8.4, 10.6]];
  const x = synth.voice(11, spans, { seed: 141 });
  const noise = synth.addNoise(new Float32Array(x.length), { level: 0.006, seed: 142 });
  for (let i = 0; i < x.length; i++) {
    const t = i / 48000;
    const swing = t > 5.4 && t < 5.67 ? 0.25 : Math.floor(t / 0.06) % 2 ? 1 : 0.25;
    x[i] += noise[i] * swing;
  }
  return x;
}

test("what clean's own run says of pauses too uneven to learn from reaches clean.json, its note and check's fix, and a fit's the same through cues.json (rule 13, A17)", () => {
  const file = write("uneven-pauses.wav", unevenTake());
  const c = clean(file, "clean-uneven", "--max-pause", "0");
  assert.equal(c.denoise, null, JSON.stringify(c.denoise));
  assert.equal(c.uneven, true, c.notes.join(" "));
  assert.match(c.notes.join(" "), /too uneven to learn its sound from/);
  const k = check(c.voice, "check-uneven");
  assert.match(k.md, /took none of it out, since the take's pauses are too uneven to learn its sound from/);
  const out = path.join(dir, "fit-uneven");
  const f = run([file, "--cues", "0,3,6,9", "--length", "12", "--out", out]);
  assert.equal(f.status, 0, f.stderr);
  const cues = read(path.join(out, "cues.json"));
  assert.equal(cues.clean.uneven, true, JSON.stringify(cues.clean));
  const fk = check(path.join(out, "voice.wav"), "check-fit-uneven");
  assert.match(fk.md, /the fit took none of it out, since the take's pauses are too uneven to learn its sound from/);
});

test("a take whose only pauses are digital silence says so in clean.json, in VOICE.md and in a fit's report, and where a fit read the room it says where (A19, rule 18)", () => {
  const dense = synth.voice(12, [[0.05, 11.9]], { seed: 143 });
  synth.addNoise(dense, { level: 0.003, seed: 144 });
  dense.fill(0, 6 * 48000, Math.round(6.3 * 48000));
  const file = write("only-silence.wav", dense);
  const c = clean(file, "clean-only-silence");
  assert.equal(c.room.onlySilence, true, JSON.stringify(c.room));
  assert.match(fs.readFileSync(path.join(dir, "clean-only-silence", "VOICE.md"), "utf8"), /only pauses are digital silence/);
  const out = path.join(dir, "fit-only-silence");
  const f = run([file, "--cues", "0,6", "--length", "13", "--out", out]);
  assert.equal(f.status, 0, f.stderr);
  const cues = read(path.join(out, "cues.json"));
  assert.equal(cues.before.onlySilence, true, JSON.stringify(cues.before));
  assert.match(fs.readFileSync(path.join(out, "VOICE.md"), "utf8"), /only pauses are digital silence/);
  // A take with pauses: its fit says where the room was read.
  const plain = run([take("fit-where.wav", { noise: 0.002 }), "--cues", "0,6", "--length", "13", "--out", path.join(dir, "fit-where")]);
  assert.equal(plain.status, 0, plain.stderr);
  assert.equal(read(path.join(dir, "fit-where", "cues.json")).before.where, "between");
  assert.match(fs.readFileSync(path.join(dir, "fit-where", "VOICE.md"), "utf8"), /level of the quiet stretches between the words/);
});

test("digital silence is no level at any gain: a quiet take's fit keeps it, and a copy of a gated fit's voice.wav reads as digital silence between the words (rule 18, B6, C1)", () => {
  const spans = [[0.4, 3.0], [3.8, 6.4], [7.2, 9.6], [10.4, 13.0], [13.8, 16.4], [17.2, 19.6], [20.4, 23.0]];
  const x = synth.voice(24, spans, { seed: 145, peak: 0.02 });
  const out = path.join(dir, "fit-quiet-silence");
  const r = run([write("quiet-silence.wav", x), "--cues", "0,12", "--length", "24", "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  const cues = read(path.join(out, "cues.json"));
  assert.equal(cues.before.room, -120, JSON.stringify(cues.before));
  const copy = path.join(dir, "copy-quiet-silence");
  fs.mkdirSync(copy, { recursive: true });
  fs.copyFileSync(path.join(out, "voice.wav"), path.join(copy, "voice.wav"));
  const k = check(path.join(copy, "voice.wav"), "check-copy-quiet-silence");
  assert.equal(k.row("room").found, "digital silence between the words, so no room can be heard in it");
  assert.equal(k.row("room").status, "info");
});

test("a sound under the words is said from 20 dB over the room read, and not under it (rule 5, E11)", () => {
  const spans = [[0.5, 3.4], [4.3, 7.6], [8.5, 11.0], [12.1, 14.6]];
  const make = (name, room) => {
    const x = synth.voice(15, spans, { seed: 151 });
    const notes = [523, 587, 659, 784, 659, 587, 523, 440];
    for (let i = 0; i < x.length; i++) {
      const t = i / 48000;
      if (t >= 11.3 && t < 11.7) continue;
      const u = (t % 0.25) / 0.25;
      x[i] += 0.025 * (Math.floor(t / 2) % 2 ? 2 : 1) * Math.min(1, u * 20) * (1 - 0.6 * u) * Math.sin(2 * Math.PI * notes[Math.floor(t / 0.25) % notes.length] * t);
    }
    synth.addNoise(x, { level: room, seed: 152 });
    return check(write(name, x), `check-${name}`);
  };
  const far = make("under-far.wav", 0.0002);
  assert.match(far.row("room").found, /a sound sits under the words/, far.row("room").found);
  // The rest read about 12 dB under the sound: no such word.
  const near = make("under-near.wav", 0.003);
  assert.doesNotMatch(near.row("room").found, /a sound sits under the words/, near.row("room").found);
  assert.ok(near.row("room").found.includes("dBFS"), near.row("room").found);
});

test("check of what clean made of a take it found music under says the room and the hum are not measured, as that clean found, though its compression brings the music's quiet moments nearer one level (rule 5, E1)", () => {
  // A track that reads as a room on its own, next to a clean.json that says
  // the clean found music under the voice in the take, 11 dB apart.
  const at = path.join(dir, "made-music");
  fs.mkdirSync(at, { recursive: true });
  const x = synth.voice(14, [[0.5, 2.6], [3.3, 5.8], [6.6, 8.1], [8.8, 11.4], [12.1, 13.6]], { seed: 155 });
  synth.addNoise(x, { level: 0.001, seed: 156 });
  synth.wav(path.join(at, "voice.wav"), [x, x]);
  const k0 = check(path.join(at, "voice.wav"), "check-made-music-alone");
  assert.match(k0.row("room").found, /^-\d+ dBFS, \d+ dB under the voice$/);
  fs.writeFileSync(path.join(at, "clean.json"), vouched(at, "clean.json", { voiceoverfit: "0", kind: "clean", input: "take.wav", file: "voice.wav", skipped: [], denoise: null, hum: null, room: { recorded: null, before: null, after: null, bed: 11.1 }, settings: { lufs: -16, maxPause: 1, length: null, maxSpeed: 1.1, words: null, out: null, skip: [] } }));
  const k = check(path.join(at, "voice.wav"), "check-made-music");
  assert.equal(k.row("room").found, "not measured: the clean that made it found music or another sound under the voice in the take, its quiet moments between the words 11 dB apart");
  assert.equal(k.row("hum").found, "not measured: none was found, but the clean that made it found music or another sound under the voice in the take, which can hide one");
  // No fix for a room it does not measure.
  assert.doesNotMatch(k.md.split("## How")[0], /The room tone is/);
});

test("a dense loud narration in a live room, its echoes filling the gaps between its words, has no sound under the words: its quietest 5 % is soft syllables that hold nowhere (rule 5, E13)", () => {
  // Half a second of the room, then words with no pause, each followed by
  // its echoes off the walls 50, 110 and 190 ms later.
  const v = synth.voice(14, [[0.5, 13.7]], { seed: 135 });
  const x = Float32Array.from(v);
  const echo = 0.15;
  for (const [delay, g] of [[0.05, echo], [0.11, echo * 0.6], [0.19, echo * 0.35]]) {
    const d = Math.round(delay * 48000);
    for (let i = d; i < x.length; i++) x[i] += g * v[i - d];
  }
  synth.addNoise(x, { level: 0.0002, seed: 136 });
  const file = write("live-dense.wav", x);
  const k = check(file, "check-live-dense");
  // Its room read in the half second before its first word, as the row
  // says, with no reason why (the eighteenth and nineteenth fix rounds).
  assert.match(k.row("room").found, /^-\d+ dBFS, \d+ dB under the voice; read in the quiet stretch before the first word or after the last$/, k.row("room").found);
  const c = clean(file, "clean-live-dense");
  assert.equal(c.room.underWords, undefined, JSON.stringify(c.room));
  assert.ok(!c.notes.some((n) => /sits under the words/.test(n)), c.notes.join(" "));
});

test("a take of text to speech whose room is digital silence, a model's floor at -105 dBFS in it, has after the clean, and in the fit's voice.wav, what check of the voice.wav that run wrote reads there, never a label check contradicts, where a bound of the run's own, -85 dBFS, gave digital silence after beside check of that voice.wav passing a room at -88 dBFS; and VOICE.md and CHECK.md say their pictures dash the room tone only at -70 dBFS or louder (rule 18, B7, v9 round, D23 of the v10 decisions)", () => {
  // Three model lines, quiet, a model's floor at -105 dBFS where they are silent.
  const parts = [synth.ttsLine(2.6, 0.25, 2.35, { seed: 21 }), synth.ttsLine(2.4, 0.25, 2.15, { seed: 22 }), synth.ttsLine(2.8, 0.25, 2.55, { seed: 23 })];
  const x = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    x.set(p, at);
    at += p.length;
  }
  const rnd = synth.random(5);
  const floor = 10 ** (-105 / 20) * Math.sqrt(3);
  for (let i = 0; i < x.length; i++) x[i] = x[i] === 0 ? floor * (rnd() * 2 - 1) : x[i] * 0.25;
  const file = path.join(dir, "tts-floor-105.wav");
  synth.wav(file, [x], { float: true });
  const c = clean(file, "clean-tts-floor-105");
  assert.ok(c.room.before <= -100, JSON.stringify(c.room));
  const vmd = fs.readFileSync(path.join(dir, "clean-tts-floor-105", "VOICE.md"), "utf8");
  const k = check(c.voice, "check-clean-tts-floor-105");
  const room = k.row("room");
  // One reading of one file: digital silence after where check of
  // voice.wav reads it, else check's level, said with what each was read
  // in, or none measured where check measures none.
  if (c.room.after !== null && c.room.after <= -100) {
    assert.match(room.found, /^digital silence/, room.found);
    assert.match(c.stdout, /Room {4}not heard: digital silence, before and after/);
    assert.ok(vmd.includes("| Quiet stretches | digital silence | digital silence |"), vmd);
  } else if (c.room.after === null) {
    assert.match(room.found, /^not measured/, room.found);
    assert.ok(vmd.includes("| Quiet stretches | digital silence | not measured |"), vmd);
    assert.ok(vmd.includes("In voice.wav its room tone is not measured."), vmd);
  } else {
    // The figure check's row shows, its reading rounded once, which the
    // tenth clean.json keeps rounded again can miss by a dB (v12 round,
    // item 6 of the v11 second rechecks).
    const shown = Number(room.found.replace(/ dBFS,.*/, ""));
    assert.ok(Math.abs(shown - c.room.after) <= 0.55, `${room.found} against ${c.room.after}`);
    // "Not heard" only where no room is heard after either, where the line
    // and the picture's header opened with it beside a level check passed
    // (D23 of the v10 decisions).
    assert.match(c.stdout, new RegExp(`\n  Room {4}digital silence before, ${shown} dBFS after at the new loudness\n`));
    assert.match(pngText(path.join(dir, "clean-tts-floor-105", "wave.png")).Description, new RegExp(`   ROOM DIGITAL SILENCE BEFORE, ${shown} DBFS AFTER`));
    assert.ok(vmd.includes(`| Quiet stretches | digital silence | ${shown} dBFS |`), vmd);
    assert.ok(vmd.includes(`As recorded, the pauses between the words are digital silence, so no room can be heard in them. Check of voice.wav reads its room tone at ${shown} dBFS.`), vmd);
  }
  // The pictures dash no room tone under -70 dBFS, their floor, and VOICE.md
  // and CHECK.md say so, where they said the picture shows the room tone
  // beside a header that calls the room not heard (v9 round).
  assert.ok(vmd.includes("`wave.png` shows the take before and after, in decibels, with what was cut out in red and the room tone dashed where it is -70 dBFS or louder."), vmd);
  assert.ok(k.md.includes("`wave.png` shows the track in decibels with where it speaks, its longest pause, any clipped places and the room tone where it is -70 dBFS or louder."), k.md);
  // A fit of it gives as voice.wav's what check of its voice.wav reads,
  // which, whose lines hold no pause of their own here, is the fit's
  // reading from its cues.json, the model's floor its gain lifted, with no
  // bound of its own, which gave digital silence after where it read up to
  // -85 dBFS, so the two say the same (D23 of the v10 decisions).
  const out = path.join(dir, "fit-tts-floor-105");
  const r = run([file, "--cues", "0,3,6", "--length", "9", "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  const cues = read(path.join(out, "cues.json"));
  const after = cues.before.roomAfter;
  assert.ok(after > -100, String(after));
  const kf = check(path.join(out, "voice.wav"), "check-fit-tts-floor-105");
  const f = kf.row("room");
  assert.match(f.found, /^-\d+ dBFS, \d+ dB under the voice, as the fit read it in the take/, f.found);
  const fshown = Number(f.found.replace(/ dBFS,.*/, ""));
  assert.ok(Math.abs(fshown - after) <= 0.55, `${f.found} against ${after}`);
  assert.equal(cues.room, kf.audio.room);
  const fmd = fs.readFileSync(path.join(out, "VOICE.md"), "utf8");
  assert.ok(fmd.includes(`| Quiet stretches | digital silence | ${fshown} dBFS |`), fmd);
  assert.ok(fmd.includes(`As recorded, the pauses between the words are digital silence, so no room can be heard in them. Check of voice.wav reads its room tone at ${fshown} dBFS.`), fmd);
  // With --no-clean too, where its own reading of the take differs from
  // what check of its voice.wav gives, which VOICE.md said was not
  // measured: what check reads, as the fit read it (D23).
  const asIs = path.join(dir, "fit-tts-floor-105-asis");
  assert.equal(run([file, "--cues", "0,3,6", "--length", "9", "--no-clean", "--out", asIs]).status, 0);
  const ka = check(path.join(asIs, "voice.wav"), "check-fit-tts-floor-105-asis");
  const asIsCues = read(path.join(asIs, "cues.json"));
  // Digital silence is kept as -120, as a clean keeps it.
  assert.equal(asIsCues.room, ka.audio.room === null ? null : ka.audio.room <= -100 ? -120 : ka.audio.room);
  const amd = fs.readFileSync(path.join(asIs, "VOICE.md"), "utf8");
  assert.ok(amd.includes(`| Quiet stretches | digital silence | ${ka.audio.room === null ? "not measured" : ka.audio.room <= -100 ? "digital silence" : `${ka.row("room").found.replace(/ dBFS,.*/, "")} dBFS`} |`), amd);
});

test("a clean of a take silent between its words but for a faint floor that comes and goes about -100 dBFS gives after what check of the voice.wav it wrote reads, none measured, where its own reading of the same stretches gave digital silence (D23 of the v10 decisions, items 2, 11 and 12 of the v9 rechecks)", () => {
  // Words with nothing between them but a floor around -100 dBFS that
  // swings 8 dB either way in blocks of 50 ms.
  const spans = [[0.4, 3.0], [3.8, 6.4], [7.2, 9.6], [10.4, 13.0], [13.8, 16.4], [17.2, 19.6]];
  const x = synth.voice(20, spans, { seed: 101 });
  const rnd = synth.random(7);
  let g = 0;
  for (let i = 0; i < x.length; i++) {
    if (i % 2400 === 0) g = 10 ** ((-100 + (rnd() * 2 - 1) * 8) / 20) * Math.sqrt(3);
    const s = i / 48000;
    if (!spans.some(([a, b]) => s >= a && s < b)) x[i] = g * (rnd() * 2 - 1);
  }
  const file = path.join(dir, "floor-100.wav");
  synth.wav(file, [x], { float: true });
  const c = clean(file, "clean-floor-100");
  const k = check(c.voice, "check-clean-floor-100");
  const room = k.row("room");
  const vmd = fs.readFileSync(path.join(dir, "clean-floor-100", "VOICE.md"), "utf8");
  // One reading of one file, whatever it gives (D23).
  if (c.room.before !== null && c.room.before <= -100) {
    if (c.room.after === null) {
      assert.match(room.found, /^not measured/, room.found);
      assert.ok(vmd.includes("| Quiet stretches | digital silence | not measured |"), vmd);
      assert.ok(vmd.includes("In voice.wav its room tone is not measured."), vmd);
    } else if (c.room.after <= -100) assert.match(room.found, /^digital silence/, room.found);
    else assert.ok(Math.abs(Number(room.found.replace(/ dBFS,.*/, "")) - c.room.after) <= 0.55, `${room.found} against ${c.room.after}`);
  }
  assert.ok(c.room.before !== null && c.room.before <= -100, JSON.stringify(c.room));
});

// A take of four sentences over a drone, each sentence's last 40 % (or with
// `head`, its first) said `soft` dB softer, with `gap` seconds between them:
// where its words are.
function fallingOverDrone(name, { drone = -32, soft = 8, gap = 1.6, head = false, lead = 0.5, extra = null } = {}) {
  const spans = [];
  let t = lead;
  for (const len of [4.2, 3.6, 4.8, 3.9]) {
    spans.push([t, t + len]);
    t += len + gap;
  }
  const x = synth.voice(t, spans, { seed: 331 });
  for (const [a, b] of spans) for (let i = Math.round((head ? a : a + 0.6 * (b - a)) * 48000); i < Math.round((head ? a + 0.4 * (b - a) : b) * 48000); i++) x[i] *= 10 ** (-soft / 20);
  const d = synth.drone(t, { level: drone });
  for (let i = 0; i < x.length; i++) x[i] += d[i];
  if (extra) extra(x, spans);
  return { file: write(`${name}.wav`, x), spans };
}

test("clean over a steady sound it leaves cuts no word that falls a few dB over it as a pause, and check's pauses are the ones it would cut; where the voice rises under 12 dB over that sound, nothing is cut and a note says why (rule 15 for a take, D1)", () => {
  const t = fallingOverDrone("drone-falling");
  const c = clean(t.file, "clean-drone-falling", "--skip", "denoise");
  // Each cut lies between the words, in a pause, never over a sentence.
  for (const cut of c.cuts) for (const [a, b] of t.spans) assert.ok(cut.to <= a + 0.02 || cut.from >= b - 0.02, `${JSON.stringify(cut)} over ${a} to ${b}`);
  // The three pauses of 1.6 s come down to a second, the half second before
  // the first word to 0.3 s and the 1.6 s after the last to half a second,
  // and that is all.
  assert.ok(Math.abs(c.length.before - c.length.after - (3 * 0.6 + 0.2 + 1.1)) < 0.4, `${c.length.before} to ${c.length.after}`);
  // The longest pause after is read as the pauses it cut were: a second.
  assert.ok(c.pauses.longestAfter <= 1.05, JSON.stringify(c.pauses));
  const k = check(t.file, "check-drone-falling");
  assert.ok(k.audio.longestPause && k.audio.longestPause.seconds < 1.8, JSON.stringify(k.audio.longestPause));
  // A drone near the voice: no pause is cut, and the note says why.
  const near = fallingOverDrone("drone-near", { drone: -24, soft: 0, gap: 1.2 });
  const n = clean(near.file, "clean-drone-near", "--skip", "denoise");
  assert.equal(n.cuts.length, 0, JSON.stringify(n.cuts));
  assert.ok(n.notes.some((x) => /^The voice rises (only \d+ dB|less than 10 dB) over the steady sound under it once cleaned, too little to tell its soft words from that sound, so no pause was cut/.test(x)), n.notes.join("\n"));
});

test("clean over a steady sound within 30 dB of the voice that its noise reduction takes down cuts no word as a pause where the reader's soft words went down with it, at a sentence's start or its end (rule 15, A29)", async () => {
  // ffmpeg 8's noise reduction takes this drone down; 4.4's leaves it as it
  // was and is left out for it (rule 6).
  const older = (await require("../skills/voiceoverfit/scripts/lib/clean").floorOffset()) !== 0;
  for (const head of [false, true]) {
    // The first or last 40 % of each sentence said 12 dB softer, 6 dB over a
    // drone 18 dB under the voice.
    const t = fallingOverDrone(`drone-taken-${head ? "head" : "tail"}`, { drone: -36, soft: 12, head });
    const c = clean(t.file, `clean-drone-taken-${head}`);
    assert.ok(c.denoise, "the noise reduction ran");
    if (older) assert.equal(c.denoise.left, true, JSON.stringify(c.denoise));
    else {
      assert.ok(!c.denoise.left && c.denoise.roomDown >= 10, JSON.stringify(c.denoise));
      assert.ok(c.steps.some((x) => /^Took the room noise down, learned from/.test(x)), c.steps.join("\n"));
      // Taken down past 30 dB under the voice, the drone stays no more, and
      // nothing is said of words near it (the sixth fix round).
      assert.ok(!c.notes.some((n) => /^Words within about 4 dB/.test(n)), c.notes.join("\n"));
    }
    for (const cut of c.cuts) for (const [a, b] of t.spans) assert.ok(cut.to <= a + 0.02 || cut.from >= b - 0.02, `${head ? "head" : "tail"}: ${JSON.stringify(cut)} over ${a} to ${b}`);
    // The pauses are cut all the same, and none longer than a second is left,
    // as check of what clean made reads them too, by its clean.json.
    assert.ok(c.cuts.filter((cut) => cut.kind === "pause").length >= 3, JSON.stringify(c.cuts));
    assert.ok(c.pauses.longestAfter <= 1.05, JSON.stringify(c.pauses));
    const k = check(c.voice, `check-drone-taken-${head}`);
    assert.ok(k.audio.longestPause && k.audio.longestPause.seconds <= 1.1, JSON.stringify(k.audio.longestPause));
  }
});

test("on a quiet room a faint sound in a pause, 6 dB over the room and far under the voice, is no word: clean cuts that pause to a second, the pauses held to the room only where it sits within 30 dB of the voice (rule 15)", () => {
  const spans = [[0.5, 3.0], [5.4, 8.0], [9.0, 11.5]];
  const x = synth.voice(12.1, spans, { seed: 481 });
  synth.addNoise(x, { level: 0.0004, seed: 482 });
  // 0.3 s in the middle of the 2.4 s pause, the room 6 dB louder.
  synth.addNoise(x.subarray(Math.round(4.05 * 48000), Math.round(4.35 * 48000)), { level: 0.0007, seed: 483 });
  const c = clean(write("quiet-faint.wav", x), "clean-quiet-faint", "--skip", "denoise");
  assert.ok(c.cuts.some((cut) => cut.kind === "pause" && cut.from < 4.05 && cut.to > 4.35 && cut.seconds >= 1.2), JSON.stringify(c.cuts));
});

test("over a steady sound that rises part way through a take, a pause is where the sound holds around it: clean cuts the long pauses of the louder part too, and check counts them, where the room of all of the take would take that part's pauses for words (rule 15, A31)", () => {
  // Eight sentences with 1.8 s between them, over a drone that rises 5.5 dB
  // in the pause after the fourth, with --skip denoise as ffmpeg 4.4's noise
  // reduction would leave it.
  const spans = [];
  let t = 0.5;
  for (let k = 0; k < 8; k++) {
    spans.push([t, t + 3.4]);
    t += 3.4 + 1.8;
  }
  const x = synth.voice(t, spans, { seed: 421 });
  const quiet = synth.drone(t, { level: -40 });
  const loud = synth.drone(t, { level: -34.5 });
  const step = Math.round((spans[3][1] + 0.9) * 48000);
  for (let i = 0; i < x.length; i++) x[i] += i < step ? quiet[i] : loud[i];
  const file = write("rising-drone.wav", x);
  const c = clean(file, "clean-rising-drone", "--skip", "denoise");
  // Each of the seven pauses comes down from 1.8 s to a second, those of the
  // louder part as well.
  for (let k = 4; k < 7; k++) assert.ok(c.cuts.some((cut) => cut.from > spans[k][1] - 0.1 && cut.to < spans[k + 1][0] + 0.1 && cut.to - cut.from > 0.6), `pause ${k + 1}: ${JSON.stringify(c.cuts)}`);
  const k = check(file, "check-rising-drone");
  assert.ok(k.audio.longestPause && k.audio.longestPause.seconds > 1.6, JSON.stringify(k.audio.longestPause));
});

test("a take over music with two rests and a hum left in, its notes plucked and twice as loud every other two seconds, is split at the pauses between its lines, with no script by their plain lengths (rule 15, E14)", () => {
  // The narration over music of the fit's music test, a 50 Hz hum under it.
  const spans = [[0.5, 3.4], [4.3, 7.6], [8.5, 11.0], [12.1, 15.3], [16.2, 18.9], [19.9, 23.2], [24.1, 27.0], [28.0, 29.4]];
  const x = synth.voice(30, spans, { seed: 71 });
  const notes = [523, 587, 659, 784, 659, 587, 523, 440];
  const rests = [[11.3, 11.7], [23.4, 23.8]];
  for (let i = 0; i < x.length; i++) {
    const t = i / 48000;
    if (rests.some(([a, b]) => t >= a && t < b)) continue;
    const u = (t % 0.25) / 0.25;
    x[i] += 0.009 * (Math.floor(t / 2) % 2 ? 2 : 1) * Math.min(1, u * 20) * (1 - 0.6 * u) * Math.sin(2 * Math.PI * notes[Math.floor(t / 0.25) % notes.length] * t);
  }
  synth.addNoise(x, { level: 0.0002, seed: 72 });
  synth.addHum(x, { base: 50, level: 0.0025, lines: [1, 2, 3, 5] });
  const out = path.join(dir, "fit-plucked-music");
  const r = run([write("plucked-music.wav", x), "--cues", "0,4,8,12,16,20,24,28", "--length", "31", "--skip", "hum", "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  const fit = read(path.join(out, "cues.json"));
  assert.ok(Number.isFinite(fit.before.bed), JSON.stringify(fit.before));
  // Each line from its own stretch of the take, the music next to it read
  // as part of it at most.
  fit.lines.forEach((l, i) => assert.ok(l.source.from > spans[i][0] - 1 && l.source.to < spans[i][1] + 1, `line ${i + 1}: ${JSON.stringify(l.source)} for ${spans[i]}`));
});

test("clean over a steady sound within 30 dB of the voice that stays under the words says so: the room is loud and stays, with --skip denoise as with the noise reduction left out for leaving it as it was, and its cuts can take a word within about 4 dB of it, which --max-pause 0 keeps (rule 13, the fifth fix round)", async () => {
  const t = fallingOverDrone("drone-stays");
  const c = clean(t.file, "clean-drone-stays", "--skip", "denoise");
  assert.ok(c.cuts.some((cut) => cut.kind === "pause"), JSON.stringify(c.cuts));
  assert.ok(c.notes.some((n) => /^The room is loud, \d+ dB under the voice, and stays under the words: --skip denoise left the noise reduction out\.$/.test(n)), c.notes.join("\n"));
  assert.ok(c.notes.includes("Words within about 4 dB of the steady sound under this take cannot be told from it, and a cut can take them with a pause: listen at the cuts in wave.png, or clean again with --max-pause 0, which keeps every pause."), c.notes.join("\n"));
  // With every pause kept, no cut takes one.
  const kept = clean(t.file, "clean-drone-stays-kept", "--skip", "denoise", "--max-pause", "0");
  assert.ok(!kept.notes.some((n) => /^Words within about 4 dB/.test(n)), kept.notes.join("\n"));
  // With the noise reduction: on ffmpeg 8 it takes the drone down and the
  // room is loud no more once cleaned; on 4.4 it leaves it as it was and is
  // left out, the step and clean.json saying so.
  const d = clean(t.file, "clean-drone-stays-denoise");
  const older = (await require("../skills/voiceoverfit/scripts/lib/clean").floorOffset()) !== 0;
  assert.equal(Boolean(d.denoise.left), older, JSON.stringify(d.denoise));
  if (d.denoise.left) {
    assert.ok(d.steps.some((s) => /^Left out the noise reduction learned from the quiet stretch at \d+\.\d\d s, which left the room tone no quieter\.$/.test(s)), d.steps.join("\n"));
    assert.ok(d.notes.some((n) => /, and the noise reduction left it as it was, so it was left out\.$/.test(n)), d.notes.join("\n"));
    assert.ok(d.notes.some((n) => /^Words within about 4 dB/.test(n)), d.notes.join("\n"));
    assert.doesNotMatch(fs.readFileSync(path.join(dir, "clean-drone-stays-denoise", "VOICE.md"), "utf8"), /noise is learned in one stretch/);
  } else {
    assert.ok(d.denoise.roomDown >= 10, JSON.stringify(d.denoise));
    assert.ok(d.steps.some((s) => /^Took the room noise down, learned from/.test(s)), d.steps.join("\n"));
    assert.ok(!d.steps.some((s) => /^Left out/.test(s)), d.steps.join("\n"));
  }
});

test("where the voice rises under 12 dB over the steady sound under it once cleaned, clean cuts no pause and gives the longest pause as check reads the take, and with --length says what the length did: the tempo, the silence added and the end cut, its warning keeping the pauses (A29, the fifth fix round)", () => {
  const near = fallingOverDrone("drone-near-length", { drone: -24, soft: 0, gap: 1.2 });
  const k = check(near.file, "check-drone-near-length");
  const n = clean(near.file, "clean-drone-near-length", "--skip", "denoise");
  assert.equal(n.cuts.length, 0, JSON.stringify(n.cuts));
  assert.equal(n.pauses.longestBefore, k.audio.longestPause ? k.audio.longestPause.seconds : 0, JSON.stringify({ clean: n.pauses, check: k.audio.longestPause }));
  assert.equal(n.pauses.longestAfter, n.pauses.longestBefore);
  // Longer than the take: silence added, the tempo as it was.
  const longer = clean(near.file, "clean-drone-near-60", "--skip", "denoise", "--length", "60");
  assert.equal(longer.cuts.length, 0);
  assert.ok(longer.notes.some((x) => /so no pause was cut, nor what comes before the first word or after the last; to fit the length, [\d.]+ s of silence was added at its end\.$/.test(x)), longer.notes.join("\n"));
  // Shorter: no pause tightened, the tempo up to --max-speed and the end cut.
  const shorter = clean(near.file, "clean-drone-near-15", "--skip", "denoise", "--length", "15");
  assert.equal(shorter.cuts.length, 0, JSON.stringify(shorter.cuts));
  assert.equal(shorter.fit.pauses, null);
  assert.equal(shorter.fit.tempo, 1.1);
  assert.ok(shorter.notes.some((x) => /; to fit the length, the tempo went up by 10 % and [\d.]+ s was cut from its end\.$/.test(x)), shorter.notes.join("\n"));
  assert.ok(shorter.warnings.some((w) => /^It does not fit in 15 s: with its pauses kept, since none can be told from the sound under the words, and the tempo up by 10 %, it is [\d.]+ s\. Make the take shorter, or allow more with --max-speed \(up to 1\.25\)\.$/.test(w)), shorter.warnings.join("\n"));
  // The longest pause after is the pauses kept at that tempo.
  assert.ok(Math.abs(shorter.pauses.longestAfter - n.pauses.longestBefore / 1.1) < 0.02, JSON.stringify(shorter.pauses));
});

test("clean's longest pause after is each pause as the cuts left it at the tempo the take was brought to, with the fillers cut out of it, as check of what it made reads it (A29, the fifth fix round)", () => {
  const spans = [[0.5, 3.0], [4.4, 7.0], [8.0, 11.0]];
  const x = synth.voice(11.6, spans, { seed: 651 });
  synth.addNoise(x, { level: 0.0004, seed: 652 });
  // An um in the middle of the second pause.
  const um = synth.voice(11.6, [[3.6, 3.85]], { seed: 653, peak: 0.3 });
  for (let i = 0; i < x.length; i++) x[i] += um[i];
  const file = write("um-pause.wav", x);
  const words = path.join(dir, "um-pause.json");
  fs.writeFileSync(words, JSON.stringify({ language: "en", words: [{ word: "one", start: 0.5, end: 3.0 }, { word: "um", start: 3.6, end: 3.85 }, { word: "two", start: 4.4, end: 7.0 }, { word: "three", start: 8.0, end: 11.0 }] }));
  const c = clean(file, "clean-um-pause", "--max-pause", "0", "--words", words);
  assert.ok(c.fillers.cut.length === 1, JSON.stringify(c.fillers));
  // The pause of 1.4 s round the um, the um cut out: over the second the
  // longest pause before is, never the 0.6 s on either side of the um alone.
  assert.ok(c.pauses.longestBefore < 1.05 && c.pauses.longestAfter > c.pauses.longestBefore + 0.03 && c.pauses.longestAfter < 1.3, JSON.stringify(c.pauses));
  // Fitted to 8 s, every pause down to a quarter of a second and the tempo
  // 10 % up: the longest pause after is that quarter at that tempo.
  const t = clean(file, "clean-um-tempo", "--length", "8");
  assert.equal(t.fit.tempo, 1.1);
  assert.ok(Math.abs(t.pauses.longestAfter - t.fit.pauses / 1.1) < 0.02, JSON.stringify({ pauses: t.pauses, fit: t.fit }));
});

test("over white noise, on ffmpeg 4.4 the runs of the noise reduction over its own output take the whole take's room down about as far as was asked, never more than 6 dB past it, and a reader's soft words keep their level (rule 6, the white noise of the fifth fix round)", () => {
  // Three sentences, the last 40 % of each said 12 dB softer, over white
  // noise 20 dB under the voice.
  const spans = [[0.5, 5.3], [6.3, 11.1], [12.1, 16.9]];
  const x = synth.voice(17.5, spans, { seed: 661 });
  const soft = spans.map(([a, b]) => [a + 0.6 * (b - a), b]);
  for (const [a, b] of soft) for (let i = Math.round(a * 48000); i < Math.round(b * 48000); i++) x[i] *= 10 ** (-12 / 20);
  const voiceOnly = Float32Array.from(x);
  synth.addNoise(x, { level: 0.012, seed: 662 });
  const file = write("white-soft-ends.wav", x);
  const c = clean(file, "clean-white-soft-ends", "--max-pause", "0");
  assert.ok(c.denoise, JSON.stringify(c.steps));
  assert.ok(c.denoise.roomDown <= c.denoise.nr + 6, JSON.stringify(c.denoise));
  // Each soft part against the loud part before it, before and after: within
  // 6 dB of where it stood, never taken down with the noise.
  const { decode, rms } = require("./helpers");
  const y = decode(c.voice);
  const level = (z, a, b) => rms(z, a, b);
  spans.forEach(([a], i) => {
    const [s, e] = soft[i];
    const before = level(voiceOnly, s + 0.1, e - 0.1) - level(voiceOnly, a + 0.1, s - 0.1);
    const after = level(y, s + 0.1, e - 0.1) - level(y, a + 0.1, s - 0.1);
    assert.ok(after > before - 6, `sentence ${i + 1}: soft part ${before.toFixed(1)} dB under the loud before, ${after.toFixed(1)} after, in ${c.denoise.passes} runs`);
  });
});

test("over music with two rests, check's and clean's pauses are read as they come, never held to the music's quiet moments as to a steady sound, whose notes would read as words (rule 15, E1, the fifth fix round)", () => {
  // room.test.js's plucked music under the narration, with its rests.
  const spans = [[0.5, 3.4], [4.3, 7.6], [8.5, 11.0], [12.1, 15.3], [16.2, 18.9], [19.9, 23.2], [24.1, 27.0], [28.0, 29.4]];
  const x = synth.voice(30, spans, { seed: 71 });
  const notes = [523, 587, 659, 784, 659, 587, 523, 440];
  const rests = [[11.3, 11.7], [23.4, 23.8]];
  for (let i = 0; i < x.length; i++) {
    const t = i / 48000;
    if (rests.some(([a, b]) => t >= a && t < b)) continue;
    const u = (t % 0.25) / 0.25;
    x[i] += 0.009 * (Math.floor(t / 2) % 2 ? 2 : 1) * Math.min(1, u * 20) * (1 - 0.6 * u) * Math.sin(2 * Math.PI * notes[Math.floor(t / 0.25) % notes.length] * t);
  }
  synth.addNoise(x, { level: 0.0002, seed: 72 });
  const file = write("music-pauses-plain.wav", x);
  const k = check(file, "check-music-pauses-plain");
  assert.match(k.row("room").found, /^not measured: the quiet moments between the words are not at one level/);
  assert.ok(k.audio.longestPause.seconds >= 0.6, JSON.stringify(k.audio.longestPause));
  const c = clean(file, "clean-music-pauses-plain");
  assert.ok(c.room.bed !== undefined, JSON.stringify(c.room));
  assert.ok(c.pauses.longestBefore >= 0.6, JSON.stringify(c.pauses));
});

test("over a steady sound that stays, a clean that cuts only the silence before the first word and after the last says a soft word can go with it, and --max-pause 0 keeps that silence; with --length the way out leaves --length off, as it tightens the pauses itself (rule 13, the fifth fix round)", () => {
  const t = fallingOverDrone("drone-stays-ends", { gap: 0.9 });
  const c = clean(t.file, "clean-drone-stays-ends", "--skip", "denoise");
  assert.ok(c.cuts.length && c.cuts.every((cut) => cut.kind === "head" || cut.kind === "tail"), JSON.stringify(c.cuts));
  assert.ok(c.notes.includes("Words within about 4 dB of the steady sound under this take cannot be told from it, and the cut of the silence at its start or end can take them with it: listen at the cuts in wave.png, or clean again with --max-pause 0, which keeps that silence."), c.notes.join("\n"));
  const l = clean(t.file, "clean-drone-stays-length", "--skip", "denoise", "--length", "19");
  assert.ok(l.cuts.some((cut) => cut.kind === "pause"), JSON.stringify(l.cuts));
  assert.ok(l.notes.includes("Words within about 4 dB of the steady sound under this take cannot be told from it, and a cut can take them with a pause: listen at the cuts in wave.png, or clean again with --max-pause 0 and no --length, which keeps every pause."), l.notes.join("\n"));
  // A --length longer than the take shortens no pause, and --max-pause 0 with
  // it keeps every one: the way out keeps --length (the sixth fix round).
  const longer = clean(t.file, "clean-drone-stays-longer", "--skip", "denoise", "--length", "30");
  assert.equal(longer.fit.pauses, null, JSON.stringify(longer.fit));
  assert.ok(longer.notes.some((n) => /^Words within about 4 dB of the steady sound under this take cannot be told from it, and the cut of the silence at its start or end can take them with it: listen at the cuts in wave\.png, or clean again with --max-pause 0, which keeps that silence\.$/.test(n)), longer.notes.join("\n"));
  // One shorter than the take that its cuts alone bring it under shortens
  // no pause, but --max-pause 0 with it would: the way out leaves it off.
  const between = ((c.length.before + c.length.after) / 2).toFixed(2);
  const mid = clean(t.file, "clean-drone-stays-between", "--skip", "denoise", "--length", between);
  assert.equal(mid.fit.pauses, null, JSON.stringify(mid.fit));
  assert.ok(mid.notes.some((n) => /, or clean again with --max-pause 0 and no --length, which keeps that silence\.$/.test(n)), mid.notes.join("\n"));
});

test("check of what clean made, whose clean.json says it read the room between the words, found no music there and ran ffmpeg 4.4's noise reduction more than once, reads its uneven pauses as the room, not as music; without that clean.json they read as music (rule 5, the sixth fix round)", () => {
  // Pauses at the room tone, two of them, short, 9 dB under it among them,
  // as several runs of ffmpeg 4.4's noise reduction can leave a live room's,
  // where the music test asks for two more than 6 dB under the room tone.
  const gaps = [0.8, 0.3, 0.8, 0.8, 0.3, 0.8, 0.8];
  const spans = [];
  let t = 0.5;
  for (let k = 0; k < 8; k++) {
    spans.push([t, t + 1.8]);
    t += 1.8 + (gaps[k] || 0);
  }
  const seconds = t + 0.5;
  const x = synth.voice(seconds, spans, { seed: 721 });
  const loud = synth.addNoise(new Float32Array(x.length), { level: 0.0009, seed: 722 });
  const soft = synth.addNoise(new Float32Array(x.length), { level: 0.00018, seed: 723 });
  for (let i = 0; i < x.length; i++) {
    const at = i / 48000;
    const k = spans.findIndex(([, b], j) => at >= b && j + 1 < spans.length && at < spans[j + 1][0]);
    x[i] += (k >= 0 && gaps[k] < 0.5 ? soft : loud)[i];
  }
  const at = path.join(dir, "made-by-runs");
  fs.mkdirSync(at, { recursive: true });
  const voice = path.join(at, "voice.wav");
  synth.wav(voice, [x]);
  const bare = path.join(dir, "made-by-runs-bare");
  fs.mkdirSync(bare, { recursive: true });
  fs.copyFileSync(voice, path.join(bare, "voice.wav"));
  const plain = run(["check", path.join(bare, "voice.wav"), "--out", path.join(dir, "check-made-by-runs-bare")]);
  assert.ok(plain.status === 0 || plain.status === 1, plain.stderr);
  const k0 = read(path.join(dir, "check-made-by-runs-bare", "check.json"));
  assert.match(k0.checks.find((c) => c.key === "room").found, /^not measured: the quiet moments between the words are not at one level/);
  const json = (passes) => ({ voiceoverfit: "0", kind: "clean", file: "voice.wav", input: "take.wav", skipped: [], denoise: { nr: 20, learnedFrom: [2.1, 2.7], bands: null, passes, roomDown: 15 }, room: { recorded: -50, before: -55, after: -66, where: "between" } });
  fs.writeFileSync(path.join(at, "clean.json"), vouched(at, "clean.json", json(2)));
  run(["check", voice, "--out", path.join(dir, "check-made-by-runs")]);
  const k = read(path.join(dir, "check-made-by-runs", "check.json"));
  const room = k.checks.find((c) => c.key === "room");
  assert.match(room.found, /^-\d+ dBFS, \d+ dB under the voice/, room.found);
  assert.doesNotMatch(k.checks.find((c) => c.key === "hum").found, /music/);
  // A clean that read the room at the edges says nothing of the pauses
  // between the words: they are read as they are.
  fs.writeFileSync(path.join(at, "clean.json"), vouched(at, "clean.json", { ...json(2), room: { ...json(2).room, where: "edges" } }));
  run(["check", voice, "--out", path.join(dir, "check-made-by-runs-edges")]);
  assert.doesNotMatch(read(path.join(dir, "check-made-by-runs-edges", "check.json")).checks.find((c) => c.key === "room").found, /^-\d+ dBFS, \d+ dB under the voice$/);
  // One run, as ffmpeg 8 makes: the pauses are read as they are.
  fs.writeFileSync(path.join(at, "clean.json"), vouched(at, "clean.json", json(1)));
  run(["check", voice, "--out", path.join(dir, "check-made-by-one-run")]);
  assert.match(read(path.join(dir, "check-made-by-one-run", "check.json")).checks.find((c) => c.key === "room").found, /^not measured: the quiet moments between the words are not at one level/);
});

test("over a pink room 23 dB under the voice, two sentences 2.5 s apart with 1.5 s of that room before and after them, clean cuts the pause to a second and the room at either end on any ffmpeg, also where ffmpeg 4.4's runs of its noise reduction leave that room swinging, and writes how far it swung, so that check of what it made reads its pauses as clean cut them, a pause of 2.2 s and more kept with --max-pause 3 too (rule 15, the eighth fix round)", () => {
  const x = synth.voice(13.5, [[1.5, 3.3], [3.65, 5.5], [8.0, 9.8], [10.15, 12.0]], { seed: 1301 });
  synth.addPink(x, { level: 0.006, seed: 1302 });
  const file = write("gap25.wav", x);
  const c = clean(file, "clean-gap25");
  // 9.95 s on ffmpeg 8, 10.31 on 4.4.2, where each sentence's last 0.2 s,
  // fading, stands over what the runs left of the room.
  assert.ok(c.length.after <= 10.4, JSON.stringify(c.length));
  assert.deepEqual(c.cuts.map((k) => k.kind), ["head", "pause", "tail"], JSON.stringify(c.cuts));
  assert.ok(c.pauses.longestBefore >= 2.2 && c.pauses.longestAfter <= 1.02, JSON.stringify(c.pauses));
  const k = check(c.voice, "check-clean-gap25");
  assert.ok(k.audio.longestPause.seconds <= 1.05, JSON.stringify(k.row("pause")));
  const m = clean(file, "clean-gap25-m3", "--max-pause", "3");
  assert.ok(m.pauses.longestAfter >= 2.2, JSON.stringify(m.pauses));
  const km = check(m.voice, "check-clean-gap25-m3");
  assert.ok(Math.abs(km.audio.longestPause.seconds - m.pauses.longestAfter) <= 0.15, `${JSON.stringify(km.row("pause"))} ${JSON.stringify(m.pauses)}`);
});

test("a take of three phrases from 1.5 to 8.0 s of 9.5 s over a pink room 23 dB under the voice has the room before its first word and after its last cut by clean on any ffmpeg, also where ffmpeg 4.4's runs of its noise reduction leave that room in bursts a third of a second apart, which read as words chained one to the next (rule 15, the eighth fix round)", () => {
  const x = synth.voice(9.5, [[1.5, 3.4], [3.75, 5.3], [5.7, 8.0]], { seed: 801 });
  synth.addPink(x, { level: 0.006, seed: 811 });
  const file = write("room-ends.wav", x);
  const c = clean(file, "clean-room-ends");
  const head = c.cuts.find((k) => k.kind === "head");
  const tail = c.cuts.find((k) => k.kind === "tail");
  assert.ok(head && head.to >= 1.0 && tail && tail.from <= 8.7, JSON.stringify(c.cuts));
  assert.ok(c.length.after <= 7.6, JSON.stringify(c.length));
  // Its longest pause before is the one check reads in the take, and check
  // of what it made reads the room within a few dB of its After: on 4.4.2
  // the runs' bursts read as words had clean give no pause before, and
  // check of what it made read the 0.3 s kept before the first word, where
  // the denoiser starts quieter, 25 dB under that After (the ninth fix
  // round).
  const before = check(file, "check-room-ends-take");
  assert.ok(Math.abs(c.pauses.longestBefore - before.audio.longestPause.seconds) <= 0.1, `${JSON.stringify(c.pauses)} against ${JSON.stringify(before.row("pause"))}`);
  const k = check(c.voice, "check-clean-room-ends");
  assert.ok(Math.abs(k.audio.room - c.room.after) <= 6, `${k.row("room").found} against ${c.room.after}`);
});

test("clean with --max-pause 0 and a --length the pauses alone bring the take to keeps the silence before the first word and after the last, and adds none back at the end; a --length they cannot reach cuts that silence too (rule 13, the eighth fix round)", () => {
  // Four phrases with pauses of 0.8 to 1.2 s and 0.6 s of quiet room at
  // each end, 15 s in all.
  const x = synth.voice(15, [[0.6, 2.5], [3.3, 6.7], [7.6, 10.0], [11.2, 14.4]], { seed: 1311 });
  synth.addNoise(x, { level: 0.0004, seed: 1312 });
  const file = write("len-mp0.wav", x);
  const a = clean(file, "clean-len-mp0", "--max-pause", "0", "--length", "13");
  assert.ok(!a.cuts.some((k) => k.kind === "head" || k.kind === "tail"), JSON.stringify(a.cuts));
  assert.ok(!(a.fit.padded > 0.05), JSON.stringify(a.fit));
  const b = clean(file, "clean-len-mp0-short", "--max-pause", "0", "--length", "11.5");
  assert.ok(b.cuts.some((k) => k.kind === "head") && b.cuts.some((k) => k.kind === "tail"), JSON.stringify(b.cuts));
  // A --length the pauses at a quarter of a second each fall just short of:
  // only what they leave is cut from the silence before the first word, and
  // nothing is added back (the ninth fix round: 2.6 s of that silence went,
  // and 0.57 s of silence was added back at the end).
  const c = clean(file, "clean-len-mp0-near", "--max-pause", "0", "--length", "12.5");
  assert.ok(!(c.fit.padded > 0.05), JSON.stringify(c.fit));
  assert.ok(!c.cuts.some((k) => k.kind === "tail"), JSON.stringify(c.cuts));
  const head = c.cuts.find((k) => k.kind === "head");
  assert.ok(head && head.to <= 0.5, JSON.stringify(c.cuts));
  // VOICE.md says how much of that silence went and how much it left, not
  // that it was cut down to a moment (the tenth fix round).
  const said = fs.readFileSync(path.join(dir, "clean-len-mp0-near", "VOICE.md"), "utf8");
  assert.match(said, new RegExp(`Cut ${head.seconds.toFixed(2)} s of the stretch before the first word, leaving ${head.left.toFixed(2)} s, to fit 12\\.50 s\\.`), said);
  assert.ok(head.left > 0.3, JSON.stringify(head));
  assert.doesNotMatch(said, /down to a moment/);
  // So with the pauses at a second, as clean cuts them by default.
  const d = clean(file, "clean-len-near", "--length", "12.5");
  assert.ok(!(d.fit.padded > 0.05), JSON.stringify(d.fit));
  // A --length that needs a little of the silence after the last word as
  // well: the head goes down to 0.15 s first, then the tail gives up only
  // what is left over, and nothing is added back (the tenth fix round:
  // with the tail cut whole to 0.25 s, 0.12 and 0.07 s of silence were
  // added back at the end).
  for (const [name, flags] of [["clean-len-tail-mp0", ["--max-pause", "0", "--length", "12.05"]], ["clean-len-tail", ["--length", "12"]]]) {
    const e = clean(file, name, ...flags);
    const h = e.cuts.find((k) => k.kind === "head");
    const t = e.cuts.find((k) => k.kind === "tail");
    assert.ok(h && Math.abs(h.left - 0.15) < 0.005, `${name}: ${JSON.stringify(e.cuts)}`);
    assert.ok(t && t.left > 0.28, `${name}: ${JSON.stringify(e.cuts)}`);
    assert.ok(!(e.fit.padded > 0.05), `${name}: ${JSON.stringify(e.fit)}`);
  }
});

test("a double click of a mouse before the first word of a take over a drone, which holds over the room for under 40 ms, and a breath of noise in a pause that the noise reduction leaves standing over the drone it takes down, set no swing of the room: clean cuts no soft word with a pause, and check of the clicked take reads its pauses as without the click (rule 15, the ninth fix round)", () => {
  // A29's take, the first 40 % of each sentence said 12 dB softer, 6 dB
  // over a drone 18 dB under the voice, a second of the drone before the
  // first word; the click 0.9 s before it.
  const plain = fallingOverDrone("drone-unclicked", { drone: -36, soft: 12, head: true, lead: 1 });
  const clicked = fallingOverDrone("drone-clicked", { drone: -36, soft: 12, head: true, lead: 1, extra: (x) => synth.clicks(x, [0.1, 0.19]) });
  const breath = fallingOverDrone("drone-breath", {
    drone: -36,
    soft: 12,
    head: true,
    lead: 1,
    extra: (x, spans) => {
      // 0.3 s of noise in the middle of the pause after the second sentence.
      const mid = (spans[1][1] + spans[2][0]) / 2;
      const n = synth.addNoise(new Float32Array(Math.round(0.3 * 48000)), { level: 0.0105, seed: 77 });
      const a = Math.round((mid - 0.15) * 48000);
      for (let i = 0; i < n.length; i++) x[a + i] += n[i] * Math.sin((Math.PI * i) / n.length);
    },
  });
  const words = (c, t, what) => {
    for (const cut of c.cuts) for (const [a, b] of t.spans) assert.ok(cut.to <= a + 0.02 || cut.from >= b - 0.02, `${what}: ${JSON.stringify(cut)} over ${a} to ${b}`);
  };
  words(clean(clicked.file, "clean-drone-clicked-sd", "--skip", "denoise"), clicked, "clicked, --skip denoise");
  words(clean(clicked.file, "clean-drone-clicked"), clicked, "clicked");
  words(clean(breath.file, "clean-drone-breath"), breath, "breath");
  const a = check(plain.file, "check-drone-unclicked");
  const k = check(clicked.file, "check-drone-clicked");
  assert.ok(Math.abs(k.audio.longestPause.seconds - a.audio.longestPause.seconds) <= 0.15, `${JSON.stringify(k.row("pause"))} against ${JSON.stringify(a.row("pause"))}`);
  // A double click in the middle of each pause is no soft word between two
  // others either: the pauses are read and cut whole, as without it.
  const inPauses = fallingOverDrone("drone-clicked-pauses", {
    drone: -36,
    soft: 12,
    head: true,
    lead: 1,
    extra: (x, spans) => synth.clicks(x, spans.slice(1).flatMap(([from], j) => [(spans[j][1] + from) / 2 - 0.045, (spans[j][1] + from) / 2 + 0.045])),
  });
  const p = check(inPauses.file, "check-drone-clicked-pauses");
  assert.ok(Math.abs(p.audio.longestPause.seconds - a.audio.longestPause.seconds) <= 0.15, `${JSON.stringify(p.row("pause"))} against ${JSON.stringify(a.row("pause"))}`);
  const unclicked = clean(plain.file, "clean-drone-unclicked-sd", "--skip", "denoise");
  const cut = clean(inPauses.file, "clean-drone-clicked-pauses-sd", "--skip", "denoise");
  words(cut, inPauses, "clicked in the pauses, --skip denoise");
  assert.equal(cut.cuts.filter((x) => x.kind === "pause").length, unclicked.cuts.filter((x) => x.kind === "pause").length, `${JSON.stringify(cut.cuts)} against ${JSON.stringify(unclicked.cuts)}`);
});

test("over a pink room 23 dB under the voice, three sentences with a second and a half of it before and after each, as one take, have both pauses cut to a second and the room at either end by clean on any ffmpeg, whatever the noise's seed, and check of what clean made reads its longest pause where clean left it, at a second: where ffmpeg 4.4's runs leave that room in bursts, the take's pauses are read where it pauses as recorded, and clean.json says where it kept the words (rule 15, A44, A48, the ninth fix round)", () => {
  for (const seed of [91, 561, 551]) {
    const x = synth.voice(26.95, [[1.5, 8.22], [11.22, 18.52], [21.52, 25.45]], { seed: 1440 });
    synth.addPink(x, { level: 0.006, seed });
    const c = clean(write(`take3-p20-${seed}.wav`, x), `clean-take3-p20-${seed}`);
    assert.equal(c.cuts.filter((k) => k.kind === "pause").length, 2, `${seed}: ${JSON.stringify(c.cuts)}`);
    assert.ok(c.pauses.longestBefore >= 2.5 && c.pauses.longestAfter <= 1.02, `${seed}: ${JSON.stringify(c.pauses)}`);
    assert.ok(c.length.after <= 21.6, `${seed}: ${JSON.stringify(c.length)}`);
    // Check of what clean made reads its pauses where clean left them: on
    // 4.4.2 where clean.json says it kept the words, as the bursts the runs
    // left read as words chained into the pauses (0.79 to 0.88 s for a
    // pause clean left at a second).
    const k = check(c.voice, `check-clean-take3-p20-${seed}`);
    assert.ok(Math.abs(k.audio.longestPause.seconds - c.pauses.longestAfter) <= 0.1, `${seed}: ${JSON.stringify(k.row("pause"))} against ${JSON.stringify(c.pauses)}`);
  }
});

test("a click of 15 ms or keystrokes in each pause of a take over a loud room, which the take as recorded holds over the room for under 40 ms, are no word in clean once the noise reduction has spread them, and raise no swing of the room: clean cuts the pauses as without them, a fit by the script lays the same lines (rule 15, the tenth fix round)", () => {
  // Three sentences with 1.5 s of a pink room 23 dB under the voice before
  // and after them and 3 s pauses, as take-p20 has them.
  const spans = [[1.5, 8.2], [11.2, 18.4], [21.4, 25.4]];
  const base = () => {
    const x = synth.voice(26.9, spans, { seed: 1601 });
    synth.addPink(x, { level: 0.006, seed: 1602 });
    return x;
  };
  // Decaying white noise, as a mouse's click or a key's has it.
  const burst = (x, at, { peak, ms, seed }) => {
    const r = synth.random(seed);
    const n = Math.round((ms / 1000) * 48000);
    const a = Math.round(at * 48000);
    for (let i = 0; i < n && a + i < x.length; i++) x[a + i] += peak * (2 * r() - 1) * Math.exp((-6 * i) / n);
    return x;
  };
  const pauses = [9.7, 19.9];
  const plain = write("pause-plain.wav", base());
  const clicked = write("pause-clicked.wav", pauses.reduce((x, t, k) => burst(x, t, { peak: 0.5, ms: 15, seed: 1610 + k }), base()));
  const keyed = write("pause-keyed.wav", pauses.reduce((x, t, k) => [0, 0.13, 0.26, 0.39].reduce((y, d, j) => burst(y, t - 0.2 + d, { peak: 0.3, ms: 25, seed: 1620 + 4 * k + j }), x), base()));
  const p = clean(plain, "clean-pause-plain");
  for (const [file, name] of [[clicked, "clicked"], [keyed, "keyed"]]) {
    const c = clean(file, `clean-pause-${name}`);
    // On ffmpeg 8 the click read as a word kept each pause as two of a
    // second around it, 23.17 s where the take without it comes to 20.72.
    // On ffmpeg 4.4 the bursts its runs leave of the room move a word's
    // edge by a few hundredths of a second from one take to the next.
    assert.ok(Math.abs(c.length.after - p.length.after) <= 0.3, `${name}: ${c.length.after} against ${p.length.after}, ${JSON.stringify(c.cuts)}`);
    assert.ok(Math.abs(c.pauses.longestBefore - p.pauses.longestBefore) <= 0.3, `${name}: ${JSON.stringify(c.pauses)} against ${JSON.stringify(p.pauses)}`);
    // On ffmpeg 4.4 the runs over their own output read the spread click
    // as the room's swing, up to 18 dB, and said the room swings so.
    assert.ok(!(c.room.rise > (p.room.rise || 4) + 1), `${name}: ${JSON.stringify(c.room)} against ${JSON.stringify(p.room)}`);
    assert.ok(!c.notes.some((n) => /^The room left under the words swings/.test(n)) || p.notes.some((n) => /^The room left under the words swings/.test(n)), `${name}: ${c.notes.join("\n")}`);
  }
  // Split by the script, each line holds its sentence and no click.
  const script = path.join(dir, "pause-clicked.md");
  fs.writeFileSync(script, "The board shows every card in one place and how the work moves along.\nThis week each team tells how much was done and what is next.\nSo the chart can grow again.\n");
  const f = run([clicked, "--cues", "0,9,18", "--length", "27", "--script", script, "--out", path.join(dir, "fit-pause-clicked")]);
  assert.equal(f.status, 0, f.stderr);
  const lines = read(path.join(dir, "fit-pause-clicked", "cues.json")).lines;
  lines.forEach((l, i) => assert.ok(l.source.from >= spans[i][0] - 0.3 && l.source.from <= spans[i][0] && l.source.to <= spans[i][1] + 0.5 && !l.apart, `line ${l.n}: ${JSON.stringify(l)}`));
});

test("keystrokes that end 0.6 s before a sentence, or typing in a pause, over a loud room, which the take as recorded holds over the room for under 40 ms, are no word in clean once the noise reduction has spread them toward the words, each keystroke judged on its own: clean cuts the pauses as without them, and a fit by the script lays each line from its words (rule 15, the eleventh fix round)", () => {
  // Three sentences with 1.5 s of a pink room 23 dB under the voice before
  // and after them and 3 s pauses, as take-p20 has them.
  const spans = [[1.5, 8.2], [11.2, 18.4], [21.4, 25.4]];
  const base = () => {
    const x = synth.voice(26.9, spans, { seed: 1701 });
    synth.addPink(x, { level: 0.006, seed: 1702 });
    return x;
  };
  const burst = (x, at, { peak, ms, seed }) => {
    const r = synth.random(seed);
    const n = Math.round((ms / 1000) * 48000);
    const a = Math.round(at * 48000);
    for (let i = 0; i < n && a + i < x.length; i++) x[a + i] += peak * (2 * r() - 1) * Math.exp((-6 * i) / n);
    return x;
  };
  const plain = clean(write("near-plain.wav", base()), "clean-near-plain");
  // Four keystrokes, 0.13 s apart, ending 0.6 s before the second and third
  // sentences: spread by the noise reduction up to 0.4 s on after them, they
  // were read as a word within half a second of that sentence, which kept
  // them, and a line started with them, 1.2 s before its words.
  const before = write("near-keys-before.wav", [spans[1][0], spans[2][0]].reduce((x, t, k) => [0, 0.13, 0.26, 0.39].reduce((y, d, j) => burst(y, t - 0.6 - 0.425 + d, { peak: 0.3, ms: 25, seed: 1710 + 4 * k + j }), x), base()));
  // Ten keystrokes 0.15 s apart in each pause, from 0.4 s after a sentence:
  // the first is within half a second of it, and read so as a burst of
  // typing, the whole burst was kept as words.
  const typing = write("near-typing.wav", [spans[0][1], spans[1][1]].reduce((x, t, k) => Array.from({ length: 10 }, (_, j) => j).reduce((y, j) => burst(y, t + 0.4 + 0.15 * j, { peak: 0.3, ms: 25, seed: 1730 + 10 * k + j }), x), base()));
  for (const [file, name] of [[before, "before"], [typing, "typing"]]) {
    const c = clean(file, `clean-near-${name}`);
    assert.ok(Math.abs(c.length.after - plain.length.after) <= 0.3, `${name}: ${c.length.after} against ${plain.length.after}, ${JSON.stringify(c.cuts)}`);
    assert.ok(Math.abs(c.pauses.longestBefore - plain.pauses.longestBefore) <= 0.3, `${name}: ${JSON.stringify(c.pauses)} against ${JSON.stringify(plain.pauses)}`);
  }
  const script = path.join(dir, "near-keys.md");
  fs.writeFileSync(script, "The board shows every card in one place and how the work moves along.\nThis week each team tells how much was done and what is next.\nSo the chart can grow again.\n");
  const f = run([before, "--cues", "0,9,18", "--length", "27", "--script", script, "--out", path.join(dir, "fit-near-keys-before")]);
  assert.equal(f.status, 0, f.stderr);
  const lines = read(path.join(dir, "fit-near-keys-before", "cues.json")).lines;
  lines.forEach((l, i) => assert.ok(l.source.from >= spans[i][0] - 0.3 && l.source.from <= spans[i][0] && l.source.to <= spans[i][1] + 0.5, `line ${l.n}: ${JSON.stringify(l)}`));
});

test("a steady pad of music 20 dB under the voice's peak before the first word of a take over a quiet room, or after its last, stays in what clean made: a room read at two levels is read so between the first word and the last alone, never for the cut of the silence before the first word and after the last, where the pad was taken for the louder part of a room and cut as silence (rule 15, the twelfth fix round)", () => {
  // Four sentences over pink noise about 50 dB under the voice, with 6 s of
  // held chords before the first word, or 5 s after the last.
  const chords = [[523, 659, 784], [440, 523, 659], [349, 440, 523], [392, 494, 587]];
  const pad = (x, from, to) => {
    for (let i = Math.round(from * 48000); i < Math.min(x.length, Math.round(to * 48000)); i++) {
      const t = i / 48000 - from;
      const fade = Math.min(1, t / 0.05, (to - from - t) / 0.6);
      x[i] += (0.05 * fade * chords[Math.floor(t * 2) % 4].reduce((s, f, k) => s + Math.sin(2 * Math.PI * f * (i / 48000) + k), 0)) / 3;
    }
  };
  const intro = synth.voice(33, [[7, 12], [14, 18.4], [20.4, 25], [27, 31.2]], { seed: 291 });
  synth.addPink(intro, { level: 0.001, seed: 292 });
  pad(intro, 0, 6);
  const introFile = path.join(dir, "pad-intro.wav");
  synth.wav(introFile, [intro]);
  const outro = synth.voice(32, [[1, 6], [8, 12.4], [14.4, 19], [21, 25.2]], { seed: 291 });
  synth.addPink(outro, { level: 0.001, seed: 292 });
  pad(outro, 26, 31);
  const outroFile = path.join(dir, "pad-outro.wav");
  synth.wav(outroFile, [outro]);
  // Both: before the first word and after the last, which a reading of the
  // take's quiet at two levels took for a room that changes level, the
  // louder stretches lying between the first word and the last of all its
  // sound, so check said the room changes level and its pauses go unread.
  const both = synth.voice(38, [[7, 12], [14, 18.4], [20.4, 25], [27, 31.2]], { seed: 291 });
  synth.addPink(both, { level: 0.001, seed: 292 });
  pad(both, 0, 6);
  pad(both, 32, 37);
  const bothFile = path.join(dir, "pad-both.wav");
  synth.wav(bothFile, [both]);
  for (const [file, name] of [[introFile, "intro"], [outroFile, "outro"], [bothFile, "both"]]) {
    const out = path.join(dir, `clean-pad-${name}`);
    const r = run(["clean", file, "--out", out]);
    assert.equal(r.status, 0, r.stderr);
    const c = read(path.join(out, "clean.json"));
    if (name !== "outro") assert.ok(!c.cuts.some((k) => k.kind === "head" && k.to > 0.2), JSON.stringify(c.cuts));
    if (name === "outro") assert.ok(!c.cuts.some((k) => k.kind === "tail" && k.from < 30.5), JSON.stringify(c.cuts));
    if (name === "both") assert.ok(!c.cuts.some((k) => k.kind === "tail" && k.from < 36.5), JSON.stringify(c.cuts));
    // The pauses between the sentences are cut to a second as before (with
    // the pads at both ends read as sound, a few hundredths of a second of
    // the gap after the first is cut too).
    assert.equal(c.cuts.filter((k) => k.kind === "pause" && k.seconds > 0.5).length, 3, JSON.stringify(c.cuts));
    assert.ok(c.length.after > 27, JSON.stringify(c.length));
    // The pad is no room that changes level: no note says so, nor check of
    // the take, whose room is louder before the first word or after the last
    // alone.
    assert.ok(!c.notes.some((n) => /changes level|two levels/.test(n)), c.notes.join("\n"));
    const k = run(["check", file, "--out", path.join(dir, `check-pad-${name}`)]);
    assert.ok(k.status === 0 || k.status === 1, k.stderr);
    assert.doesNotMatch(fs.readFileSync(path.join(dir, `check-pad-${name}`, "CHECK.md"), "utf8").split("## How it was measured")[0], /changes level|two levels/);
    assert.equal(read(path.join(dir, `check-pad-${name}`, "check.json")).audio.roomChanges, undefined);
  }
});

test("VOICE.md names a cut of the stretch before the first word or after the last by where it is, with how far under the voice and over the room tone its loudest moment sat as recorded, or as digital silence, where it called a soft pad of music cut with the room there silence (the fourteenth fix round)", () => {
  // A pad of held chords about 5 dB over a quiet pink room for 6 s before
  // the first word, which reads as the room and is cut with it.
  const chords = [[523, 659, 784], [440, 523, 659], [349, 440, 523], [392, 494, 587]];
  const x = synth.voice(33, [[7, 12], [14, 18.4], [20.4, 25], [27, 31.2]], { seed: 291 });
  synth.addPink(x, { level: 0.001, seed: 292 });
  for (let i = 0; i < 6 * 48000; i++) {
    const t = i / 48000;
    const fade = Math.min(1, t / 0.05, (6 - t) / 0.6);
    x[i] += (0.004 * fade * chords[Math.floor(t * 2) % 4].reduce((s, f, k) => s + Math.sin(2 * Math.PI * f * t + k), 0)) / 3;
  }
  const file = path.join(dir, "end-soft-pad.wav");
  synth.wav(file, [x]);
  const out = path.join(dir, "clean-end-soft-pad");
  const r = run(["clean", file, "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  const c = read(path.join(out, "clean.json"));
  const head = c.cuts.find((k) => k.kind === "head");
  const tail = c.cuts.find((k) => k.kind === "tail");
  assert.ok(head && head.from === 0 && head.to > 6.2, JSON.stringify(c.cuts));
  assert.ok(tail, JSON.stringify(c.cuts));
  // The pad stands a few dB over the room tone, the room alone after the
  // last word about a dB.
  assert.ok(head.overRoom >= 3 && head.overRoom < 8, JSON.stringify(head));
  assert.ok(tail.overRoom < 2, JSON.stringify(tail));
  assert.ok(head.under > 25 && tail.under > head.under, JSON.stringify(c.cuts));
  const said = fs.readFileSync(path.join(out, "VOICE.md"), "utf8");
  assert.ok(said.includes(`| before the first word, its loudest moment ${Math.floor(head.under)} dB under the voice and ${Math.floor(head.overRoom)} dB over the room tone |`), said);
  assert.ok(said.includes(`| after the last word, its loudest moment ${Math.floor(tail.under)} dB under the voice${tail.overRoom >= 1 ? ` and ${Math.floor(tail.overRoom)} dB over the room tone` : tail.overRoom > -1 ? ", within a dB of the room tone" : `, ${Math.floor(-tail.overRoom)} dB under the room tone`} |`), said);
  assert.match(said, /Cut the stretch before the first word and the one after the last down to a moment\./);
  assert.doesNotMatch(said, /silence before the first word|silence after the last word/);
  // A take silent at its ends, as text to speech leaves it.
  const tts = synth.voice(12, [[2, 5], [6, 9.5]], { seed: 293 });
  const silentFile = path.join(dir, "end-silent.wav");
  synth.wav(silentFile, [tts]);
  const outSilent = path.join(dir, "clean-end-silent");
  const s = run(["clean", silentFile, "--out", outSilent]);
  assert.equal(s.status, 0, s.stderr);
  const cs = read(path.join(outSilent, "clean.json"));
  assert.ok(cs.cuts.filter((k) => k.kind === "head" || k.kind === "tail").every((k) => k.silent === true && k.under === undefined), JSON.stringify(cs.cuts));
  assert.match(fs.readFileSync(path.join(outSilent, "VOICE.md"), "utf8"), /\| before the first word, digital silence \|/);
});

test("VOICE.md gives a cut of the stretch before the first word that sits under the room tone, as a quieter room there does, as that many dB under it, where it said within a dB of it at any distance, and holds the ends of a take over a hum to the room as read with the hum's lines, as their loudest moment is read, where it gave them 10 dB over the room tone read through the notches (the fifteenth fix round)", () => {
  // A 60 s take over a pink room 12 dB quieter before 4.5 s, the first word
  // at 2 s: the room tone is read between the words, at the louder level.
  const words = [];
  for (let t = 2; t < 57; t += 4.4) words.push([t, t + 3.2]);
  const x = synth.voice(60, words, { seed: 471 });
  const room = synth.addPink(new Float32Array(x.length), { level: 0.0008, seed: 472 });
  for (let i = 0; i < x.length; i++) x[i] += room[i] * (i < 4.5 * 48000 ? 1 : 4);
  const file = path.join(dir, "end-quiet-head.wav");
  synth.wav(file, [x]);
  const out = path.join(dir, "clean-end-quiet-head");
  const r = run(["clean", file, "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  const c = read(path.join(out, "clean.json"));
  const head = c.cuts.find((k) => k.kind === "head");
  assert.ok(head && head.overRoom <= -6, JSON.stringify(c.cuts));
  assert.equal(head.withHum, undefined);
  const said = fs.readFileSync(path.join(out, "VOICE.md"), "utf8");
  assert.ok(said.includes(`| before the first word, its loudest moment ${Math.floor(head.under)} dB under the voice, ${Math.floor(-head.overRoom)} dB under the room tone |`), said);
  assert.doesNotMatch(said, /within a dB of the room tone/);
  // A second and a half of a pink room and a 50 Hz hum 15 dB over it at
  // each end: the room and its hum alone.
  const h = synth.voice(15.5, [[1.5, 5.0], [6.0, 9.5], [10.5, 14.0]], { seed: 411 });
  synth.addPink(h, { level: 0.0007, seed: 412 });
  synth.addHum(h, { base: 50, level: 0.006, lines: [1, 2, 3, 5] });
  const humFile = path.join(dir, "end-hum.wav");
  synth.wav(humFile, [h]);
  const outHum = path.join(dir, "clean-end-hum");
  const k = run(["clean", humFile, "--out", outHum]);
  assert.equal(k.status, 0, k.stderr);
  const ch = read(path.join(outHum, "clean.json"));
  assert.ok(ch.hum && ch.hum.notched.length, JSON.stringify(ch.hum));
  const ends = ch.cuts.filter((x) => x.kind === "head" || x.kind === "tail");
  assert.equal(ends.length, 2, JSON.stringify(ch.cuts));
  for (const e of ends) {
    assert.equal(e.withHum, true, JSON.stringify(e));
    assert.ok(e.overRoom < 3, JSON.stringify(e));
  }
  const hs = fs.readFileSync(path.join(outHum, "VOICE.md"), "utf8");
  for (const e of ends) assert.ok(hs.includes(`its loudest moment ${Math.floor(e.under)} dB under the voice${e.overRoom >= 1 ? ` and ${Math.floor(e.overRoom)} dB over the room tone with its hum` : e.overRoom > -1 ? ", within a dB of the room tone with its hum" : `, ${Math.floor(-e.overRoom)} dB under the room tone with its hum`} |`), hs);
  // A hum that comes on part way, from the first pause: the cut after the
  // last word, inside its part, is held to the room with that hum, as the
  // take's own quiet there reads it, and the one before the first word, where
  // there is no hum, to the room tone.
  const p = synth.voice(15.5, [[1.5, 5.0], [6.0, 9.5], [10.5, 14.0]], { seed: 411 });
  synth.addPink(p, { level: 0.0007, seed: 412 });
  synth.humPart(p, { base: 50, level: 0.006, lines: [1, 2, 3, 5], from: 5.4 });
  const partFile = path.join(dir, "end-hum-part.wav");
  synth.wav(partFile, [p]);
  const outPart = path.join(dir, "clean-end-hum-part");
  assert.equal(run(["clean", partFile, "--out", outPart]).status, 0);
  const cp = read(path.join(outPart, "clean.json"));
  assert.ok(cp.hum && cp.hum.part && cp.hum.part.from > 4, JSON.stringify(cp.hum));
  const before = cp.cuts.find((x) => x.kind === "head");
  const after = cp.cuts.find((x) => x.kind === "tail");
  assert.ok(before && before.withHum === undefined && Math.abs(before.overRoom) < 3, JSON.stringify(cp.cuts));
  assert.ok(after && after.withHum === true && after.overRoom < 3, JSON.stringify(cp.cuts));
});

test("a fit by the script of a take with a pad of music about 18 dB under the voice's peak before its first word lays each line from its words, and no note says the room changes level, where the pad, read as the louder part of a room near the voice, had one say the split and a line's ends could go by the wrong pauses (rule 15, the twelfth fix round)", () => {
  const chords = [[523, 659, 784], [440, 523, 659], [349, 440, 523], [392, 494, 587]];
  const pad = (x, from, to, g) => {
    for (let i = Math.round(from * 48000); i < Math.min(x.length, Math.round(to * 48000)); i++) {
      const t = i / 48000 - from;
      const fade = Math.min(1, t / 0.05, (to - from - t) / 0.6);
      x[i] += (g * fade * chords[Math.floor(t * 2) % 4].reduce((s, f, k) => s + Math.sin(2 * Math.PI * f * (i / 48000) + k), 0)) / 3;
    }
  };
  const script = path.join(dir, "pad-four.md");
  fs.writeFileSync(script, "The board shows every card in one place.\nThis week each team tells how much was done.\nThe chart grows with every card that moves along.\nSo the team can plan the next week.\n");
  for (const g of [0.06, 0.065]) {
    const x = synth.voice(33, [[7, 12], [14, 18.4], [20.4, 25], [27, 31.2]], { seed: 291 });
    synth.addPink(x, { level: 0.001, seed: 292 });
    pad(x, 0, 6, g);
    const file = path.join(dir, `pad-intro-${g}.wav`);
    synth.wav(file, [x]);
    const out = path.join(dir, `fit-pad-intro-${g}`);
    const r = run([file, "--cues", "0,8,16,24", "--length", "32", "--script", script, "--out", out]);
    assert.equal(r.status, 0, r.stderr);
    const f = read(path.join(out, "cues.json"));
    assert.ok(!f.notes.some((n) => /changes level|two levels/.test(n)), `${g}: ${f.notes.join("\n")}`);
  }
});

test("check of what clean made reads its speech and pauses where clean kept the words, where clean took a click the take as recorded holds for under 40 ms for no word, so a click 0.6 s before a sentence, which the noise reduction spread into the half second clean kept of the pause, is no word there either and the longest pause is VOICE.md's (rule 15, the twelfth fix round)", () => {
  // Three sentences with 1.5 s of a pink room 23 dB under the voice before
  // and after them and 3 s pauses, a click of 15 ms 0.6 s before the second
  // and the third.
  const spans = [[1.5, 8.2], [11.2, 18.4], [21.4, 25.4]];
  const x = synth.voice(26.9, spans, { seed: 1801 });
  synth.addPink(x, { level: 0.006, seed: 1802 });
  for (const [k, t] of [spans[1][0], spans[2][0]].entries()) {
    const r = synth.random(1810 + k);
    const n = Math.round(0.015 * 48000);
    const a = Math.round((t - 0.6) * 48000);
    for (let i = 0; i < n; i++) x[a + i] += 0.5 * (2 * r() - 1) * Math.exp((-6 * i) / n);
  }
  const file = path.join(dir, "click-kept.wav");
  synth.wav(file, [x]);
  const out = path.join(dir, "clean-click-kept");
  assert.equal(run(["clean", file, "--out", out]).status, 0);
  const c = read(path.join(out, "clean.json"));
  // On ffmpeg 4.4, whose runs leave the room in bursts, clean reads the
  // take's words as recorded and gives those (`asRecorded`).
  assert.ok(Array.isArray(c.speech.spans) && (c.speech.clicks === true || c.speech.asRecorded === true), JSON.stringify(c.speech).slice(0, 200));
  assert.ok(Math.abs(c.pauses.longestAfter - 1) <= 0.05, JSON.stringify(c.pauses));
  const k = run(["check", path.join(out, "voice.wav"), "--out", path.join(dir, "check-click-kept")]);
  assert.ok(k.status === 0 || k.status === 1, k.stderr);
  const lp = read(path.join(dir, "check-click-kept", "check.json")).audio.longestPause;
  assert.ok(lp && Math.abs(lp.seconds - c.pauses.longestAfter) <= 0.05, `${JSON.stringify(lp)} against ${JSON.stringify(c.pauses)}`);
  // The same take as a video's sound, which clean cuts nowhere: its
  // clean.json says where the words are too, so check of its voice.wav and
  // of its clean.mp4 gives VOICE.md's longest pause, where the click read
  // as a word split that pause (the thirteenth fix round).
  const video = path.join(dir, "click-kept.mkv");
  ffmpeg(["-f", "lavfi", "-i", "testsrc=size=160x90:rate=25:duration=26.9", "-i", file, "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", "-shortest", video]);
  const vout = path.join(dir, "clean-click-kept-video");
  assert.equal(run(["clean", video, "--out", vout]).status, 0);
  const v = read(path.join(vout, "clean.json"));
  assert.ok(Array.isArray(v.speech.spans) && (v.speech.clicks === true || v.speech.asRecorded === true), JSON.stringify(v.speech).slice(0, 200));
  for (const name of ["voice.wav", "clean.mp4"]) {
    const at = path.join(dir, `check-click-kept-video-${name.replace(".", "-")}`);
    const kv = run(["check", path.join(vout, name), "--out", at]);
    assert.ok(kv.status === 0 || kv.status === 1, kv.stderr);
    const got = read(path.join(at, "check.json")).audio.longestPause;
    assert.ok(got && Math.abs(got.seconds - v.pauses.longestAfter) <= 0.05, `${name}: ${JSON.stringify(got)} against ${JSON.stringify(v.pauses)}`);
  }
  // A picture that ends before the sound's last word: clean.mp4 ends with
  // it, and check of it reads the words clean kept up to its end, where it
  // left all of them out and read both clicks as words (the fourteenth fix
  // round).
  const shortVideo = path.join(dir, "click-kept-short.mkv");
  ffmpeg(["-f", "lavfi", "-i", "testsrc=size=160x90:rate=25:duration=23", "-i", file, "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", shortVideo]);
  const sout = path.join(dir, "clean-click-kept-short");
  assert.equal(run(["clean", shortVideo, "--out", sout]).status, 0);
  const sv = read(path.join(sout, "clean.json"));
  assert.ok(sv.video.ends < 23.1 && sv.speech.spans[sv.speech.spans.length - 1][1] > 24, JSON.stringify({ video: sv.video, spans: sv.speech.spans }));
  const at = path.join(dir, "check-click-kept-short-mp4");
  const ks = run(["check", path.join(sout, "clean.mp4"), "--out", at]);
  assert.ok(ks.status === 0 || ks.status === 1, ks.stderr);
  const got = read(path.join(at, "check.json")).audio;
  assert.ok(got.longestPause && Math.abs(got.longestPause.seconds - sv.pauses.longestAfter) <= 0.05, `${JSON.stringify(got.longestPause)} against ${JSON.stringify(sv.pauses)}`);
  assert.ok(Math.abs(got.speechShare - sv.speech.spans.reduce((t, [a, b]) => t + Math.max(0, Math.min(b, got.seconds) - a), 0) / got.seconds) < 0.02, JSON.stringify(got));
  // A picture that ends in a pause, before a word that starts after it:
  // that word is no word of clean.mp4, where a stretch from its start back
  // to the picture's end took the speech and the pause rows with it (the
  // fifteenth fix round).
  const pauseVideo = path.join(dir, "click-kept-pause.mkv");
  ffmpeg(["-f", "lavfi", "-i", "testsrc=size=160x90:rate=25:duration=20", "-i", file, "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", pauseVideo]);
  const pout = path.join(dir, "clean-click-kept-pause");
  assert.equal(run(["clean", pauseVideo, "--out", pout]).status, 0);
  const pv = read(path.join(pout, "clean.json"));
  assert.ok(pv.video.ends < 20.1 && pv.speech.spans.some(([a]) => a > 20.5), JSON.stringify({ video: pv.video, spans: pv.speech.spans }));
  const pat = path.join(dir, "check-click-kept-pause-mp4");
  const kp = run(["check", path.join(pout, "clean.mp4"), "--out", pat]);
  assert.ok(kp.status === 0 || kp.status === 1, kp.stderr);
  const pg = read(path.join(pat, "check.json"));
  const before = pv.speech.spans.filter(([a]) => a < pg.audio.seconds);
  // Read in clean.mp4's AAC, that pause can come out a frame of the
  // reading shorter than clean's own count, 3.00 s against 3.06 on ffmpeg
  // 4.4: it is the pause before the picture's end all the same.
  assert.ok(pg.audio.longestPause && Math.abs(pg.audio.longestPause.seconds - pv.pauses.longestAfter) <= 0.1 && pg.audio.longestPause.at < 12, `${JSON.stringify(pg.audio.longestPause)} against ${JSON.stringify(pv.pauses)}`);
  assert.ok(Math.abs(pg.audio.speechShare - before.reduce((t, [a, b]) => t + Math.min(b, pg.audio.seconds) - a, 0) / pg.audio.seconds) < 0.02, JSON.stringify(pg.audio));
  assert.match(pg.checks.find((c) => c.key === "speech").found, new RegExp(`in ${before.length} stretch(es)?$`));
});

test("the room between an intro pad and the first word, 3 s of it, and between the last word and an air conditioner that comes on 3 s after it, is a pause: clean cuts it to a second, VOICE.md's longest pause before and check of the take give it, and check of what clean made reads the second clean kept, as the kit read them before the room was read at two levels, where only the silence clean cut there was read with one room and that room stayed whole (rule 15, the thirteenth fix round)", () => {
  // Four sentences over a quiet room, with 6 s of held chords 20 dB under
  // the voice's peak before the first word and 3 s of the room after them.
  const chords = [[523, 659, 784], [440, 523, 659], [349, 440, 523], [392, 494, 587]];
  const pad = synth.voice(36, [[9, 14], [16, 20.4], [22.4, 27], [29, 33.2]], { seed: 291 });
  synth.addPink(pad, { level: 0.001, seed: 292 });
  for (let i = 0; i < 6 * 48000; i++) {
    const t = i / 48000;
    const fade = Math.min(1, t / 0.05, (6 - t) / 0.6);
    pad[i] += (0.05 * fade * chords[Math.floor(t * 2) % 4].reduce((s, f, k) => s + Math.sin(2 * Math.PI * f * t + k), 0)) / 3;
  }
  // Four sentences over a pink room, 10 dB louder from 3 s after the last
  // word to the end.
  const ac = synth.voice(33.2, [[1, 6], [8, 12.4], [14.4, 19], [21, 25.2]], { seed: 291 });
  const room = new Float32Array(ac.length);
  synth.addPink(room, { level: 0.004, seed: 77 });
  for (let i = 0; i < ac.length; i++) ac[i] += room[i] * (i >= 28.2 * 48000 ? 10 ** (10 / 20) : 1);
  for (const [x, name, from, to] of [[pad, "gap-pad", 5.5, 9.2], [ac, "gap-ac", 25, 28.4]]) {
    const file = write(`${name}.wav`, x);
    const c = clean(file, `clean-${name}`);
    // The pad stays, and the room after it is cut as a pause; the room
    // before the first word of the other, as any take's.
    if (name === "gap-pad") assert.ok(!c.cuts.some((k) => k.kind === "head" && k.to > 0.2), JSON.stringify(c.cuts));
    assert.ok(c.cuts.some((k) => k.kind === "pause" && k.from > from && k.to < to && k.to - k.from > 1.5), `${name}: ${JSON.stringify(c.cuts)}`);
    assert.ok(c.pauses.longestBefore > 2.8, `${name}: ${JSON.stringify(c.pauses)}`);
    assert.ok(Math.abs(c.pauses.longestAfter - 1) <= 0.05, `${name}: ${JSON.stringify(c.pauses)}`);
    const k = check(file, `check-${name}`);
    assert.ok(k.audio.longestPause.seconds > 2.8 && k.audio.longestPause.at > from && k.audio.longestPause.at < to, `${name}: ${JSON.stringify(k.audio.longestPause)}`);
    const after = check(c.voice, `check-clean-${name}`);
    assert.ok(after.audio.longestPause.seconds <= 1.05, `${name}: ${JSON.stringify(after.audio.longestPause)}`);
  }
});

// nearsil-head's four sentences over a pink room at -62 dBFS, with the 2.6 s
// before the first word given by `head` (t in seconds, dB, or null for white
// noise at `near` dBFS), with `tail`, 2.6 s of white noise at that level
// after the last word in place of the room there, and with `hum`, a 50 Hz
// hum at `hum.level` dBFS from `hum.from` to `hum.to` s (the seventeenth fix
// round).
function edgeTake(name, { head = null, near = -84, tail = false, room = -62, hum = null } = {}) {
  const db = (d) => 10 ** (d / 20);
  const spans = [[2.8, 6.0], [7.0, 10.5], [11.6, 14.8], [15.8, 19.0]];
  const x = synth.voice(tail ? 21.8 : 20.5, spans, { seed: 13, peak: 0.5 });
  const p = synth.addPink(new Float32Array(x.length), { level: 1, seed: 21 });
  let s = 0;
  for (let i = 0; i < p.length; i++) s += p[i] * p[i];
  const rmsOf = Math.sqrt(s / p.length);
  const rnd = synth.random(5);
  for (let i = 0; i < x.length; i++) {
    const t = i / 48000;
    const edge = (!tail && t < 2.6) || (tail && t >= 19.2);
    if (!edge) x[i] += (p[i] / rmsOf) * db(room);
    else if (head !== null) x[i] += (p[i] / rmsOf) * db(head);
    else x[i] += (rnd() * 2 - 1) * db(near) * 1.7;
  }
  if (hum) synth.addHum(x, { base: 50, level: db(hum.level), from: hum.from, to: hum.to });
  return write(`${name}.wav`, x);
}

test("a room read at a take's edges in a recorder's near silence before the first word, while the take pauses between its words over a room 20 dB louder, is said to be read there by VOICE.md, a note and check's room row, each with one way out, a condition the run does not claim, and nothing of how far over that stretch the pauses sit; a fit says the same, its way out a fit again, and check of its voice.wav gives it as its fix; a take with no pause between its words keeps the reason that it has none (A67, the eighteenth fix round)", () => {
  // 2.6 s of near silence at -84 dBFS, the room at -62 dBFS coming in 0.2 s
  // before the first word, as nearsil-head has it (mkcuts.js's F1).
  const file = edgeTake("nearsil-head");
  const cond = "Where that stretch is a recorder's near silence and not the room";
  const c = clean(file, "clean-nearsil-head");
  assert.equal(c.room.where, "edges");
  assert.equal(c.room.pauses, undefined, JSON.stringify(c.room));
  assert.equal(c.denoise, null);
  const note = `The room tone was read in the quiet stretch before the first word or after the last. ${cond}, trim it off and clean again.`;
  assert.ok(c.notes.includes(note), JSON.stringify(c.notes));
  assert.ok(c.stdout.includes(`Note    ${note}`), c.stdout);
  const md = fs.readFileSync(path.join(dir, "clean-nearsil-head", "VOICE.md"), "utf8");
  assert.ok(md.includes(`The room tone is the level of the quiet stretch before the first word or after the last. ${cond}, trim it off and clean again. As recorded it was`), md);
  // Said once in VOICE.md, in its room sentence, not again as a note.
  assert.equal(md.split(cond).length, 2, md);
  for (const said of [md, c.stdout]) assert.doesNotMatch(said, /as the take has none between its words|dB over it|quietest moments|No noise reduction ran, as that stretch/);
  // check of the take, and of what clean made, say where they read it, and
  // give the way out as their fix, though the room passes.
  const k = check(file, "check-nearsil-head");
  assert.equal(k.row("room").status, "pass", k.row("room").found);
  assert.match(k.row("room").found, /^-\d+ dBFS, \d+ dB under the voice; read in the quiet stretch before the first word or after the last$/);
  assert.equal(k.row("room").edges, true);
  assert.equal(k.row("room").edgePauses, undefined);
  assert.ok(k.md.includes(`- The room tone was read in the quiet stretch before the first word or after the last. ${cond}, trim it off and check again.`), k.md);
  const kc = check(c.voice, "check-nearsil-head-clean");
  assert.match(kc.row("room").found, /; read in the quiet stretch before the first word or after the last, where the clean that made it read the take's room$/);
  assert.ok(kc.md.includes(`- The clean that made it read the take's room in the quiet stretch before the first word or after the last. ${cond}, trim it off the take and clean again.`), kc.md);
  const fixes = (m) => m.slice(m.indexOf("## What to fix"), m.indexOf("## How it was measured"));
  for (const said of [k.row("room").found, kc.row("room").found, fixes(k.md), fixes(kc.md)]) assert.doesNotMatch(said, /dB over it|pauses between the words sit/);
  // A fit says so too, and check of its voice.wav, which reads the room in
  // the lines, gives the way out as its fix, not a second of the room.
  const f = path.join(dir, "fit-nearsil-head");
  const r = run([file, "--cues", "0,8,16", "--length", "26", "--out", f]);
  assert.equal(r.status, 0, r.stderr);
  const cues = read(path.join(f, "cues.json"));
  assert.equal(cues.before.where, "edges");
  assert.equal(cues.before.pauses, undefined, JSON.stringify(cues.before));
  assert.ok(cues.notes.includes(`The room tone was read in the quiet stretch before the first word or after the last. ${cond}, trim it off and fit again.`), JSON.stringify(cues.notes));
  const fmd = fs.readFileSync(path.join(f, "VOICE.md"), "utf8");
  assert.ok(fmd.includes(`The room tone is the level of the quiet stretch before the first word or after the last. ${cond}, trim it off and fit again. It is shown`), fmd);
  assert.equal(fmd.split(cond).length, 2, fmd);
  const kf = check(path.join(f, "voice.wav"), "check-nearsil-head-fit");
  assert.notEqual(kf.row("room").status, "pass", kf.row("room").found);
  assert.ok(kf.md.includes(`the fit took none of it out: it read the take's room in the quiet stretch before the first word or after the last. ${cond}, trim it off the take and fit again; a quieter room does more.`), kf.md);
  assert.doesNotMatch(kf.md, /a second of the room's own sound|dB under the take's pauses/);
  // Trimmed of its near silence, the take has its room read between the
  // words and taken down, and none of this is said.
  const raw = require("./helpers").decode(file);
  const trimmed = write("nearsil-trimmed.wav", raw.subarray(Math.round(2.6 * 48000)));
  const t = clean(trimmed, "clean-nearsil-trimmed");
  assert.equal(t.room.where, "between");
  assert.ok(t.denoise, JSON.stringify(t.steps));
  assert.ok(!t.notes.some((n) => n.includes("quiet stretch before the first word or after the last")), JSON.stringify(t.notes));
  // No pause between the words, a second of the room before them: the room
  // read there, the note and VOICE.md saying so beside the way out, with no
  // reason why, which was false where the room reading's words end before
  // those check counts (the nineteenth fix round).
  const y = synth.voice(8, [[1.05, 7.95]], { seed: 31 });
  synth.addNoise(y, { level: 0.002, seed: 32 });
  const leadFile = write("lead-nopause.wav", y);
  const lead = clean(leadFile, "clean-lead-nopause");
  assert.equal(lead.room.where, "edges");
  assert.ok(lead.notes.includes(`The room tone was read in the quiet stretch before the first word or after the last. ${cond}, trim it off and clean again.`), JSON.stringify(lead.notes));
  assert.ok(lead.steps.some((x) => /^Took the room noise down where the room tone was read, in the quiet stretch before the first word or after the last, learned from the quiet stretch at 0\.\d\d s\.$/.test(x)), JSON.stringify(lead.steps));
  const leadMd = fs.readFileSync(path.join(dir, "clean-lead-nopause", "VOICE.md"), "utf8");
  assert.match(leadMd, /The room tone is the level of the quiet stretch before the first word or after the last\. Where that stretch is a recorder's near silence and not the room, trim it off and clean again\./);
  assert.doesNotMatch(leadMd, /none between its words/);
  const leadRow = check(leadFile, "check-lead-nopause").row("room").found;
  assert.match(leadRow, /; read in the quiet stretch before the first word or after the last$/, leadRow);
});

test("a room read at a take's edges in a quieter room 4 dB under the room between its words is said to be read there by VOICE.md, the note and check, with the way out and nothing of how far over it those pauses sit, where VOICE.md said the take had none between its words; over a room loud enough for the noise reduction, the step gives its drop as made there; and a fit with --no-clean says so too (A67, the eighteenth fix round)", () => {
  const cond = "Where that stretch is a recorder's near silence and not the room";
  const file = edgeTake("band4", { head: -66 });
  const c = clean(file, "clean-band4");
  assert.equal(c.room.where, "edges");
  assert.equal(c.room.pauses, undefined, JSON.stringify(c.room));
  assert.equal(c.denoise, null);
  assert.ok(c.notes.includes(`The room tone was read in the quiet stretch before the first word or after the last. ${cond}, trim it off and clean again.`), JSON.stringify(c.notes));
  const md = fs.readFileSync(path.join(dir, "clean-band4", "VOICE.md"), "utf8");
  assert.ok(md.includes(`The room tone is the level of the quiet stretch before the first word or after the last. ${cond}, trim it off and clean again.`), md);
  assert.doesNotMatch(md, /as the take has none between its words|dB over it/);
  assert.match(check(file, "check-band4").row("room").found, /; read in the quiet stretch before the first word or after the last$/);
  // Check of what clean made reads the room in what that clean kept of
  // that stretch, as its clean.json asks, and says so.
  const kc = check(c.voice, "check-band4-clean");
  assert.equal(kc.row("room").status, "pass", kc.row("room").found);
  assert.match(kc.row("room").found, /; read in the quiet stretch before the first word or after the last, where the clean that made it read the take's room$/);
  const f = path.join(dir, "fit-band4");
  assert.equal(run([file, "--cues", "0,8,16", "--length", "26", "--out", f]).status, 0);
  const cues = read(path.join(f, "cues.json"));
  assert.equal(cues.before.pauses, undefined, JSON.stringify(cues.before));
  assert.ok(fs.readFileSync(path.join(f, "VOICE.md"), "utf8").includes(`The room tone is the level of the quiet stretch before the first word or after the last. ${cond}, trim it off and fit again.`));
  const kf = check(path.join(f, "voice.wav"), "check-band4-fit");
  assert.ok(kf.md.includes(`${cond}, trim it off the take and fit again`), kf.md);
  // Over a room loud enough for the noise reduction, which runs and learns
  // its noise in that stretch: the note comes all the same, and the step
  // gives its drop as made where the room tone was read.
  const loud = clean(edgeTake("band4-loud", { head: -49, room: -45 }), "clean-band4-loud");
  assert.equal(loud.room.where, "edges");
  assert.ok(loud.denoise && loud.denoise.atEdge === true, JSON.stringify(loud.denoise));
  assert.ok(loud.notes.includes(`The room tone was read in the quiet stretch before the first word or after the last. ${cond}, trim it off and clean again.`), JSON.stringify(loud.notes));
  // ffmpeg 4.4's noise reduction can run more than once, which the step
  // says after where it was learned.
  const runs = loud.denoise.passes > 1 ? ", running (twice|\\d+ times) over its own output \\(ffmpeg 4\\.4's denoiser takes out less in one run, and each run takes words said a few dB over the room further down\\)" : "";
  assert.ok(loud.steps.some((x) => new RegExp(`^Took the room noise down where the room tone was read, in the quiet stretch before the first word or after the last, learned from the quiet stretch at 0\\.\\d\\d s${runs}\\.$`).test(x)), JSON.stringify(loud.steps));
  // With --no-clean, nearsil-head's fit says where it read the room, with
  // the way out, and nothing of a noise reduction.
  const nc = path.join(dir, "fit-nearsil-noclean");
  assert.equal(run([edgeTake("nearsil-noclean"), "--cues", "0,8,16", "--length", "26", "--no-clean", "--out", nc]).status, 0);
  const n = read(path.join(nc, "cues.json"));
  assert.equal(n.before.where, "edges");
  assert.equal(n.before.pauses, undefined, JSON.stringify(n.before));
  assert.ok(n.notes.includes(`The room tone was read in the quiet stretch before the first word or after the last. ${cond}, trim it off and fit again.`), JSON.stringify(n.notes));
  assert.ok(fs.readFileSync(path.join(nc, "VOICE.md"), "utf8").includes(`The room tone is the level of the quiet stretch before the first word or after the last. ${cond}, trim it off and fit again.`));
});

test("a room whose level the hum search's floor took from a recorder's near silence before the first word, read in short stretches between the words, is said to be read there, by VOICE.md, a note, check of the take, a fit's VOICE.md and check of what clean made, which reads its pauses and says where the clean read its After; and one after the last word is read there again by check of what clean made, where it said no pause was long enough to hear the room in (A67, the eighteenth fix round)", () => {
  // A dense take over a pink room at -62 dBFS, a breath in every pause, so
  // the stretches near its quietest moments between the words are each
  // under 0.3 s, with 2.6 s of near silence 12 dB under the room before it.
  const cond = "Where that stretch is a recorder's near silence and not the room";
  const db = (d) => 10 ** (d / 20);
  const spans = [];
  let t = 2.8;
  for (let k = 0; t < 60; k++) {
    const len = 2.2 + (k % 3) * 0.4;
    spans.push([t, t + len]);
    t += len + 0.55;
  }
  const x = synth.voice(t - 0.4, spans, { seed: 41, peak: 0.5 });
  const p = synth.addPink(new Float32Array(x.length), { level: 1, seed: 42 });
  let s = 0;
  for (let i = 0; i < p.length; i++) s += p[i] * p[i];
  const rmsOf = Math.sqrt(s / p.length);
  const rnd = synth.random(43);
  for (let i = 0; i < x.length; i++) x[i] += i / 48000 >= 2.6 ? (p[i] / rmsOf) * db(-62) : (rnd() * 2 - 1) * db(-74) * 1.7;
  const breath = synth.random(44);
  for (let j = 0; j + 1 < spans.length; j++) {
    const a = spans[j][1] + 0.12;
    for (let i = Math.round(a * 48000); i < Math.round((a + 0.3) * 48000); i++) x[i] += (breath() * 2 - 1) * db(-50) * 1.7 * Math.sin((Math.PI * (i / 48000 - a)) / 0.3);
  }
  const file = write("floor-head.wav", x);
  const c = clean(file, "clean-floor-head");
  assert.equal(c.room.where, "between");
  assert.equal(c.room.levelFrom, "edges", JSON.stringify(c.room));
  assert.equal(c.room.pauses, undefined, JSON.stringify(c.room));
  assert.ok(c.notes.includes(`The room tone was read in the quiet stretch before the first word or after the last. ${cond}, trim it off and clean again.`), JSON.stringify(c.notes));
  const md = fs.readFileSync(path.join(dir, "clean-floor-head", "VOICE.md"), "utf8");
  assert.ok(md.includes(`The room tone is the level of the quiet stretch before the first word or after the last. ${cond}, trim it off and clean again.`), md);
  // Read between the words in a pause's stretches: never that it has none.
  assert.doesNotMatch(md, /as the take has none between its words/);
  assert.match(check(file, "check-floor-head").row("room").found, /; read in the quiet stretch before the first word or after the last$/);
  const kc = check(c.voice, "check-floor-head-clean");
  assert.ok(kc.row("room").found.endsWith(`; the clean that made it read the take's room at ${Math.round(c.room.cleanedTake)} dBFS in the quiet stretch before the first word or after the last`), kc.row("room").found);
  // Its VOICE.md's After is what that check reads (D23 of the v10
  // decisions).
  assert.equal(c.room.after, kc.audio.room);
  assert.ok(kc.md.includes(`read the take's room in the quiet stretch before the first word or after the last. ${cond}, trim it off the take and clean again`), kc.md);
  // A fit of it says so in its VOICE.md, as its level was taken there, and
  // check of its voice.wav, which gives the fit's reading, says where it
  // was read.
  const f = path.join(dir, "fit-floor-head");
  assert.equal(run([file, "--cues", "0,20,40", "--length", "66", "--out", f]).status, 0);
  const cues = read(path.join(f, "cues.json"));
  assert.equal(cues.before.levelFrom, "edges", JSON.stringify(cues.before));
  assert.ok(fs.readFileSync(path.join(f, "VOICE.md"), "utf8").includes(`The room tone is the level of the quiet stretch before the first word or after the last. ${cond}, trim it off and fit again. It is shown`));
  const kf = check(path.join(f, "voice.wav"), "check-floor-head-fit");
  assert.equal(kf.row("room").byFit, true, kf.row("room").found);
  // Its lines hold the take's pauses of 0.55 s, so no reason that no pause
  // inside a line is long enough (v9 round).
  assert.match(kf.row("room").found, /, as the fit read it in the take; it read it in the quiet stretch before the first word or after the last$/);
  assert.ok(kf.md.includes(`${cond}, trim it off the take and fit again`), kf.md);
  // So does check of the voice.wav of a fit given --no-clean, which made
  // nothing that cleaned, by its cues.json.
  const nc = path.join(dir, "fit-floor-head-noclean");
  assert.equal(run([file, "--cues", "0,20,40", "--length", "66", "--no-clean", "--out", nc]).status, 0);
  const kn = check(path.join(nc, "voice.wav"), "check-floor-head-noclean");
  assert.match(kn.row("room").found, /, as the fit read it in the take; it read it in the quiet stretch before the first word or after the last$/);
  assert.ok(kn.md.includes(`- The fit read the take's room in the quiet stretch before the first word or after the last. ${cond}, trim it off the take and fit again.`), kn.md);
  // 2.6 s of near silence at -78 dBFS after the last word: check of what
  // clean made reads the room in what it kept of that stretch.
  const tail = edgeTake("nearsil-tail", { tail: true, near: -78 });
  const ct = clean(tail, "clean-nearsil-tail");
  assert.equal(ct.room.where, "edges");
  const kt = check(ct.voice, "check-nearsil-tail-clean");
  assert.match(kt.row("room").found, /^-\d+ dBFS, \d+ dB under the voice; read in the quiet stretch before the first word or after the last, where the clean that made it read the take's room$/);
  assert.ok(Math.abs(kt.audio.room - ct.room.after) <= 3, `${kt.audio.room} against ${ct.room.after}`);
});

test("line files whose room was read at their edges are all named in cues.json, a note and VOICE.md, with the way out off those files, and check of the fit's voice.wav gives it as its fix; a noise reduction learned in the quiet stretch before the first word gives its drop as made there, in a clean, a fit of one take and a fit of line files, which names them, and check of what each made says so (A67, the eighteenth fix round)", () => {
  const cond = "Where that stretch is a recorder's near silence and not the room";
  const files = path.join(dir, "nearsil-lines");
  fs.mkdirSync(files, { recursive: true });
  fs.copyFileSync(edgeTake("nearsil-line"), path.join(files, "01.wav"));
  // A quieter room 4 dB under the room between its words, where its pauses
  // sat too near that stretch for the note an earlier build gave.
  fs.copyFileSync(edgeTake("band4-line", { head: -66 }), path.join(files, "02.wav"));
  const f = path.join(dir, "fit-nearsil-lines");
  assert.equal(run([files, "--cues", "0,22", "--length", "44", "--out", f]).status, 0);
  const cues = read(path.join(f, "cues.json"));
  assert.deepEqual(cues.before.edgeFiles, [{ file: "01.wav" }, { file: "02.wav" }], JSON.stringify(cues.before));
  const note = `Line files 01.wav and 02.wav: the room tone was read in the quiet stretch before the first word or after the last. ${cond}, trim it off those files and fit again.`;
  assert.ok(cues.notes.includes(note), JSON.stringify(cues.notes));
  const md = fs.readFileSync(path.join(f, "VOICE.md"), "utf8");
  assert.ok(md.includes(`Line files \`01.wav\` and \`02.wav\` have their room tone read in the quiet stretch before the first word or after the last. ${cond}, trim it off those files and fit again.`), md);
  assert.equal(md.split(cond).length, 2, md);
  assert.doesNotMatch(md, /the take's quietest moments|Where the take starts or ends/);
  const kf = check(path.join(f, "voice.wav"), "check-nearsil-lines-fit");
  assert.notEqual(kf.row("room").status, "pass", kf.row("room").found);
  assert.ok(kf.md.includes(`the fit took none of it out: it read the room of line files \`01.wav\` and \`02.wav\` in the quiet stretch before the first word or after the last. ${cond}, trim it off those files and fit again; a quieter room does more.`), kf.md);
  assert.doesNotMatch(kf.md, /a second of the room's own sound/);
  // 2.6 s at -60 dBFS before a room at -45: the noise reduction learned in
  // that stretch, and the steps and checks say where.
  const loud = edgeTake("nearsil-loud", { near: -60, room: -45 });
  const c = clean(loud, "clean-nearsil-loud");
  assert.equal(c.room.where, "edges");
  assert.equal(c.denoise.atEdge, true, JSON.stringify(c.denoise));
  assert.ok(c.steps.some((x) => /^Took the room noise down where the room tone was read, in the quiet stretch before the first word or after the last, learned from the quiet stretch at 0\.\d\d s\.$/.test(x)), JSON.stringify(c.steps));
  const fl = path.join(dir, "fit-nearsil-loud");
  assert.equal(run([loud, "--cues", "0,8,16", "--length", "26", "--out", fl]).status, 0);
  const lc = read(path.join(fl, "cues.json"));
  assert.equal(lc.clean.atEdge, true);
  assert.ok(lc.clean.steps.some((x) => /^Took the room noise down where the room tone was read, in the quiet stretch before the first word or after the last\.$/.test(x)), JSON.stringify(lc.clean.steps));
  const kl = check(path.join(fl, "voice.wav"), "check-nearsil-loud-fit");
  assert.notEqual(kl.row("room").status, "pass", kl.row("room").found);
  assert.match(kl.md, new RegExp(`after the fit took the room noise down where it read the room tone and learned its noise, in the quiet stretch before the first word or after the last\\. ${cond}, trim it off the take and fit again; a quieter room does more\\.`));
  assert.doesNotMatch(kl.md, /the take's pauses, where it learned the room|came down by another amount/);
  // Two such files as line files: the step names them, and check of the
  // fit's voice.wav gives the drop as measured where each file's room tone
  // was read, where it gave a recorder's near silence's drop as the room's.
  const both = path.join(dir, "nearsil-loud-lines");
  fs.mkdirSync(both, { recursive: true });
  fs.copyFileSync(loud, path.join(both, "01.wav"));
  fs.copyFileSync(loud, path.join(both, "02.wav"));
  const fb = path.join(dir, "fit-nearsil-loud-lines");
  assert.equal(run([both, "--cues", "0,22", "--length", "44", "--out", fb]).status, 0);
  const bc = read(path.join(fb, "cues.json"));
  assert.ok(bc.clean.steps.some((x) => /^Took the room noise down by \d+ dB where the room tone was read, in the quiet stretch before the first word or after the last, in line files 01\.wav and 02\.wav\.$/.test(x)), JSON.stringify(bc.clean.steps));
  const kb = check(path.join(fb, "voice.wav"), "check-nearsil-loud-lines-fit");
  if (kb.row("room").status !== "pass") assert.match(kb.md, new RegExp(`after the fit took the room noise down by up to \\d+ dB, as measured where each file's room tone was read, for line files \`01\\.wav\` and \`02\\.wav\` in the quiet stretch before the first word or after the last\\. ${cond}, trim it off those files and fit again; a quieter room does more\\.`));
  else assert.ok(kb.md.includes(`- The fit read the room of line files \`01.wav\` and \`02.wav\` in the quiet stretch before the first word or after the last. ${cond}, trim it off those files and fit again.`), kb.md);
});

test("check of what clean made of a take whose room that clean read in the quiet stretch after its last word, where it reads no room in what the track keeps there, says why by what it read, too far over that room or too little of it kept, never a guess at what it holds, with the way out as its fix; and where that clean read the room between the words, it gives the reason any track with no stretch to read gets (A67, the eighteenth fix round)", () => {
  const { spawnSync } = require("node:child_process");
  const cond = "Where that stretch is a recorder's near silence and not the room";
  const c = clean(edgeTake("nearsil-tail-kept", { tail: true, near: -84 }), "clean-nearsil-tail-kept");
  assert.equal(c.room.where, "edges");
  const samples = () => {
    const r = spawnSync("ffmpeg", ["-v", "error", "-i", c.voice, "-ac", "1", "-ar", "48000", "-f", "f32le", "pipe:1"], { maxBuffer: 1 << 28 });
    const b = r.stdout;
    return new Float32Array(b.buffer, b.byteOffset, b.length / 4).slice();
  };
  // What that clean made with its ends changed, its clean.json given the
  // size and hash of the file as it is then (`job.outputSum`), as if that
  // clean had written it so: a voice.wav changed after its clean is read
  // as a take (the twentieth fix round).
  const { wholeSumOf } = require(path.resolve(__dirname, "../skills/voiceoverfit/scripts/lib/cues"));
  const asWritten = (voice) => {
    const at = path.join(path.dirname(voice), "clean.json");
    const c = JSON.parse(fs.readFileSync(at, "utf8"));
    fs.writeFileSync(at, JSON.stringify({ ...c, job: { ...c.job, outputSum: wholeSumOf(voice) }, sums: { ...c.sums, "voice.wav": wholeSumOf(voice) } }));
  };
  const made = (name, x, json = null) => {
    const k = path.join(dir, name);
    fs.mkdirSync(k, { recursive: true });
    if (json) fs.writeFileSync(path.join(k, "clean.json"), JSON.stringify(json));
    else fs.copyFileSync(path.join(dir, "clean-nearsil-tail-kept", "clean.json"), path.join(k, "clean.json"));
    synth.wav(path.join(k, "voice.wav"), [x], { float: true });
    asWritten(path.join(k, "voice.wav"));
    return path.join(k, "voice.wav");
  };
  const said = (why) => new RegExp(`^not measured here: the clean that made it read the take's room at -\\d+ dBFS in the quiet stretch before the first word or after the last, and ${why}$`);
  // The half second clean kept after the last word, and the 0.3 s before the
  // first, filled with noise at -55 dBFS, some 24 dB over that room.
  const x = samples();
  const rnd = synth.random(9);
  for (let i = 0; i < x.length; i++) if (i < 0.25 * 48000 || i >= x.length - 0.4 * 48000) x[i] = (rnd() * 2 - 1) * 10 ** (-55 / 20) * 1.7;
  const loud = check(made("made-loud-ends", x), "check-made-loud-ends");
  assert.match(loud.row("room").found, said("what this track keeps of that stretch reads \\d+ dB over that, too far over it to be read as that room"));
  assert.doesNotMatch(loud.row("room").found, /soft words or a breath|quietest moments|pauses between the words/);
  assert.ok(loud.md.includes(`- The clean that made it read the take's room in the quiet stretch before the first word or after the last. ${cond}, trim it off the take and clean again.`), loud.md);
  // That clean having said no place, as no stretch it read the room in lay
  // before the first word or after the last of the speech it counts: the
  // level that clean read, with no place and no way out (the twentieth fix
  // round).
  const kept = read(path.join(dir, "clean-nearsil-tail-kept", "clean.json"));
  const stripped = kept.notes.filter((n) => !n.startsWith("The room tone was read in the quiet stretch"));
  const above = (k) => k.md.slice(0, k.md.indexOf("## How it was measured"));
  const unsaid = check(made("made-loud-ends-unsaid", x, { ...kept, notes: stripped }), "check-made-loud-ends-unsaid");
  assert.match(unsaid.row("room").found, /^not measured here: the clean that made it read the take's room at -\d+ dBFS$/);
  assert.doesNotMatch(above(unsaid), /quiet stretch before the first word|trim it off/);
  // What it made as it made it: the row says where this check read the
  // room, by the speech it counts, and not that the clean read it there.
  const asMade = check(made("made-as-made-unsaid", samples(), { ...kept, notes: stripped }), "check-made-as-made-unsaid");
  assert.match(asMade.row("room").found, /; read in the quiet stretch before the first word or after the last$/);
  // Where that clean kept its words, as its clean.json says, reaching over
  // the stretch this check reads the room in, this check counts that
  // stretch as speech, as its voice row does, and says only that the clean
  // read the room there, by that clean's note.
  const z = samples();
  const words = { ...kept, speech: { ...(kept.speech || {}), asRecorded: true, spans: [[0.3, Math.floor((z.length / 48000) * 100) / 100]] } };
  const over = check(made("made-words-over-tail", z, words), "check-made-words-over-tail");
  assert.match(over.row("room").found, /; the clean that made it read the take's room at -\d+ dBFS in the quiet stretch before the first word or after the last$/);
  // A clean that took the room's level from a stretch at the edges, read
  // here between the words: said only where that clean said it.
  const paused = synth.voice(8, [[0.4, 2.2], [3.0, 5.0], [5.8, 7.6]], { seed: 93 });
  synth.addNoise(paused, { level: 0.002, seed: 94 });
  const levelFrom = { ...kept, room: { ...kept.room, where: "between", levelFrom: "edges" } };
  const saidFrom = check(made("made-level-edges", paused, levelFrom), "check-made-level-edges");
  assert.match(saidFrom.row("room").found, /; the clean that made it read the take's room at -\d+ dBFS in the quiet stretch before the first word or after the last$/);
  const unsaidFrom = check(made("made-level-edges-unsaid", paused, { ...levelFrom, notes: stripped }), "check-made-level-edges-unsaid");
  assert.doesNotMatch(unsaidFrom.row("room").found, /quiet stretch/);
  assert.doesNotMatch(above(unsaidFrom), /quiet stretch before the first word|trim it off/);
  // Those stretches trimmed to under 0.15 s past the words.
  const y = samples();
  const short = check(made("made-short-ends", y.slice(Math.round(0.2 * 48000), y.length - Math.round(0.35 * 48000))), "check-made-short-ends");
  assert.match(short.row("room").found, said("this track keeps too little of that stretch to read it in"));
  // A clean that read its room between the words, beside a track with no
  // pause to read: the reason any such track gets, not where that clean
  // read it.
  const json = read(path.join(dir, "clean-nearsil-tail-kept", "clean.json"));
  const flat = synth.voice(6, [[0.02, 5.98]], { seed: 77 });
  synth.addNoise(flat, { level: 0.002, seed: 78 });
  const between = check(made("made-between-flat", flat, { ...json, room: { ...json.room, where: "between" } }), "check-made-between-flat");
  assert.equal(between.row("room").found, "not measured: no pause between the words is long enough to hear the room in, and the stretches before the first word and after the last were not read as its room");
});

test("a video's sound whose room was read in the quiet stretch before its first word gives the way out for a sound that keeps the picture's timeline, trimmed with its picture or cleaned alone, in clean's note and VOICE.md, check of the video and check of what clean made of it (A67, the eighteenth fix round)", () => {
  const take = edgeTake("nearsil-screen");
  const video = path.join(dir, "nearsil-screen.mp4");
  ffmpeg(["-f", "lavfi", "-i", "testsrc=size=160x90:rate=25:duration=20.5", "-i", take, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-shortest", video]);
  const way = "Where that stretch is a recorder's near silence and not the room, trim it off the video itself, picture and sound together, as its sound keeps the picture's timeline";
  const c = clean(video, "clean-nearsil-screen");
  assert.equal(c.room.where, "edges");
  assert.ok(c.notes.includes(`The room tone was read in the quiet stretch before the first word or after the last. ${way}, and clean again, or clean the video's sound alone with that stretch trimmed off.`), JSON.stringify(c.notes));
  assert.ok(fs.readFileSync(path.join(dir, "clean-nearsil-screen", "VOICE.md"), "utf8").includes(`${way}, and clean again, or clean the video's sound alone with that stretch trimmed off.`));
  assert.doesNotMatch(c.stdout, /trim it off and clean again/);
  const k = check(video, "check-nearsil-screen");
  assert.ok(k.md.includes(`- The room tone was read in the quiet stretch before the first word or after the last. ${way}, and check again, or clean the video's sound alone with that stretch trimmed off.`), k.md);
  const kc = check(path.join(dir, "clean-nearsil-screen", "clean.mp4"), "check-nearsil-screen-clean");
  assert.match(kc.row("room").found, /, where the clean that made it read the room of the video's sound$/);
  assert.ok(kc.md.includes(`- The clean that made it read the room of the video's sound in the quiet stretch before the first word or after the last. ${way}, and clean again, or clean the video's sound alone with that stretch trimmed off.`), kc.md);
});

test("check of a fit's voice.wav made of line files whose room the fit read at their edges, their names with a ? in them, which check does not say, counts them as the fit's VOICE.md names them, with the way out off those files, in its fix, where it said nothing of where the fit read the room and gave the edge stretch's drop as the room's; with --no-clean, over lines that hold pauses check reads the room in, neither its row nor a fix says where the fit read it, as the README and CHECK.md now say (A67, the twentieth fix round)", () => {
  const cond = "Where that stretch is a recorder's near silence and not the room";
  const files = path.join(dir, "nearsil-asked");
  fs.mkdirSync(files, { recursive: true });
  fs.copyFileSync(edgeTake("nearsil-asked-1"), path.join(files, "01 Ready?.wav"));
  fs.copyFileSync(edgeTake("nearsil-asked-2", { head: -66 }), path.join(files, "02 Go?.wav"));
  const f = path.join(dir, "fit-nearsil-asked");
  assert.equal(run([files, "--cues", "0,22", "--length", "44", "--out", f]).status, 0);
  const cues = read(path.join(f, "cues.json"));
  assert.deepEqual(cues.before.edgeFiles, [{ file: "01 Ready?.wav" }, { file: "02 Go?.wav" }], JSON.stringify(cues.before));
  const md = fs.readFileSync(path.join(f, "VOICE.md"), "utf8");
  assert.ok(md.includes("Line files `01 Ready?.wav` and `02 Go?.wav` have their room tone read in the quiet stretch before the first word or after the last."), md);
  const kf = check(path.join(f, "voice.wav"), "check-nearsil-asked-fit");
  assert.deepEqual(kf.madeBy.edgeCount, 2, JSON.stringify(kf.madeBy));
  assert.ok(kf.md.includes(`read the room of 2 line files, which its VOICE.md names, in the quiet stretch before the first word or after the last. ${cond}, trim it off those files and fit again`), kf.md);
  assert.doesNotMatch(kf.md, /Ready|Go\?/);
  // With --no-clean, whose lines here hold pauses check reads the room in
  // itself: neither its row nor a fix says where the fit read the room, as
  // CHECK.md, the README and SKILL.md promise that only of a clean, or a fit
  // that cleaned (the twentieth fix round, D1').
  const nc = path.join(dir, "fit-nearsil-asked-nc");
  assert.equal(run([files, "--cues", "0,22", "--length", "44", "--no-clean", "--out", nc]).status, 0);
  assert.equal(read(path.join(nc, "cues.json")).before.edgeFiles.length, 2);
  const kn = check(path.join(nc, "voice.wav"), "check-nearsil-asked-nc");
  assert.equal(kn.row("room").fitEdges, undefined);
  assert.doesNotMatch(kn.md.slice(0, kn.md.indexOf("## How it was measured")), /quiet stretch before the first word/);
});

test("line files of one name whose room the fit read at their edges, line.wav in three folders, are named with their lines in VOICE.md, the note, the step and check's fix, as cues.json keeps their lines, where \"line files line.wav and line.wav\" said neither which two of the three to trim (v8 round)", () => {
  const cond = "Where that stretch is a recorder's near silence and not the room";
  const at = (k) => {
    fs.mkdirSync(path.join(dir, "edge-shared", k), { recursive: true });
    return path.join(dir, "edge-shared", k, "line.wav");
  };
  // One sentence with a second of the room before and after it, whose room
  // is read there, and a take with pauses, whose room is read between its
  // words.
  const sentence = (seed) => synth.addNoise(synth.voice(5, [[1.0, 4.0]], { seed, peak: 0.5 }), { level: 0.003 });
  synth.wav(at("a"), [sentence(5)]);
  take("line.wav", { seconds: 12, noise: 0.003, seed: 7, at: path.dirname(at("b")) });
  synth.wav(at("c"), [sentence(9)]);
  const f = path.join(dir, "fit-edge-shared");
  assert.equal(run([at("a"), at("b"), at("c"), "--cues", "0,8,22", "--length", "30", "--out", f]).status, 0);
  const cues = read(path.join(f, "cues.json"));
  assert.deepEqual(cues.before.edgeFiles, [{ file: "line.wav" }, { file: "line.wav" }], JSON.stringify(cues.before));
  assert.deepEqual(cues.before.edgeLines, [1, 3]);
  const md = fs.readFileSync(path.join(f, "VOICE.md"), "utf8");
  assert.ok(md.includes("Line files `line.wav` (line 1) and `line.wav` (line 3) have their room tone read in the quiet stretch before the first word or after the last."), md);
  assert.match(md, /: in line files line\\\.wav \(line 1\) and line\\\.wav \(line 3\), in the quiet stretch before the first word or after the last/);
  assert.ok(cues.notes.some((n) => n.startsWith("Line files line.wav (line 1) and line.wav (line 3): the room tone was read in the quiet stretch before the first word or after the last.")), cues.notes.join("\n"));
  assert.doesNotMatch(md, /line\.wav and line\.wav/);
  const k = check(path.join(f, "voice.wav"), "check-edge-shared");
  assert.ok(k.md.includes(`read the room of line files \`line.wav\` (line 1) and \`line.wav\` (line 3) in the quiet stretch before the first word or after the last. ${cond}, trim it off those files and fit again`), k.md);
  // A cues.json that keeps no such lines, as one written before them,
  // counts those files, as VOICE.md names them.
  const r0 = read(path.join(f, "cues.json"));
  delete r0.before.edgeLines;
  fs.writeFileSync(path.join(f, "cues.json"), JSON.stringify(r0, null, 2) + "\n");
  const n = check(path.join(f, "voice.wav"), "check-edge-shared-nolines");
  assert.ok(n.md.includes(`read the room of 2 line files, which its VOICE.md names, in the quiet stretch before the first word or after the last. ${cond}, trim it off those files and fit again`), n.md);
  assert.doesNotMatch(n.md, /line\.wav and line\.wav/);
});

test("a take whose long pauses hold sparse clicks that the room reading takes for neither a room nor digital silence, as what clean leaves of a take whose pauses held a DC offset alone, has its room tone given as not measured and no more, by check, a clean of it and a fit of it, its line files named nowhere for it, where each said that no pause between the words is long enough to hear the room in beside a pause of 15 s (D18 of the v9 decisions)", () => {
  const x = synth.voice(30, [[0.5, 4.5], [20.0, 25.5]], { seed: 77, peak: 0.5 });
  // Clicks of 3e-4 in one sample in a hundred, here and there, as the
  // pauses of input_assistant.wav cleaned hold stray bits near -93 dBFS.
  let s = 12345;
  const rnd = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  for (let i = 0; i < x.length; i++) if (rnd() < 0.01) x[i] += rnd() < 0.5 ? 3e-4 : -3e-4;
  const file = path.join(dir, "clicks-in-pauses.wav");
  synth.wav(file, [x], { rate: 48000, float: true });
  const k = check(file, "check-clicks-in-pauses");
  assert.equal(k.row("room").found, "not measured");
  assert.equal(k.row("pause").status, "warn", k.row("pause").found);
  assert.doesNotMatch(k.md, /no pause between the words is long enough/);
  const c = clean(file, "clean-clicks-in-pauses", "--max-pause", "0");
  const md = fs.readFileSync(path.join(dir, "clean-clicks-in-pauses", "VOICE.md"), "utf8");
  assert.ok(c.pauses.longestBefore >= 0.25, JSON.stringify(c.pauses));
  assert.ok(md.includes("The take's room tone is not measured. Loudness is measured"), md);
  assert.doesNotMatch(md, /no pause between its words long enough/);
  const fit = path.join(dir, "fit-clicks-in-pauses");
  assert.equal(run([file, "--cues", "0,15", "--length", "30", "--out", fit]).status, 0);
  assert.equal(read(path.join(fit, "cues.json")).before.longPause, true);
  const fmd = fs.readFileSync(path.join(fit, "VOICE.md"), "utf8");
  assert.ok(fmd.includes("The take's room tone is not measured. The gaps between lines on the timeline are silence."), fmd);
  assert.doesNotMatch(fmd, /no pause between its words long enough/);
  const lines = path.join(dir, "clicks-lines");
  fs.mkdirSync(lines, { recursive: true });
  for (const n of ["01.wav", "02.wav"]) fs.copyFileSync(file, path.join(lines, n));
  const lf = path.join(dir, "fit-clicks-lines");
  assert.equal(run([lines, "--cues", "0,30", "--length", "60", "--out", lf]).status, 0);
  const lmd = fs.readFileSync(path.join(lf, "VOICE.md"), "utf8");
  assert.doesNotMatch(lmd, /no pause between their words long enough|no pause between its words long enough/);
  assert.equal(read(path.join(lf, "cues.json")).before.unmeasured, undefined);
});

test("a take whose pauses of 0.25 s or more hold a noise that swells and falls nine times a second, in which the room is read nowhere, has the note of its clean and of a fit of it say no more than that its room tone is not measured, as its room sentence does, and a fit of it with a line file that has no pause names that file alone for no pause long enough, where each note said no pause between the words is long enough to hear the room in beside a pause of 0.47 s (D18 of the v9 decisions)", () => {
  // Three stretches of words 0.4 s apart over a noise swelling from -70 to
  // -48 dBFS and back nine times a second, under the words and between them.
  const x = synth.voice(8, [[0.3, 2.4], [2.8, 5.1], [5.5, 7.7]], { seed: 5 });
  const rnd = synth.random(9);
  for (let i = 0; i < x.length; i++) {
    const db = -70 + 22 * (0.5 + 0.5 * Math.sin((2 * Math.PI * 9 * i) / 48000));
    x[i] += (rnd() * 2 - 1) * Math.pow(10, db / 20) * 1.7;
  }
  const file = path.join(dir, "swelling-noise.wav");
  synth.wav(file, [x], { float: true });
  const note = "The room tone is not measured, so no noise reduction ran. A recording with any near silence trimmed off its start and end, and a second of the room's own sound kept before the first word, can be cleaned of it; silence an editor puts there does not help, and a line of text to speech has no room to take out.";
  const k = check(file, "check-swelling-noise");
  assert.equal(k.row("room").found, "not measured");
  const c = clean(file, "clean-swelling-noise");
  assert.equal(c.room.before, null);
  assert.ok(c.pauses.longestBefore >= 0.25, JSON.stringify(c.pauses));
  assert.deepEqual(c.notes, [note]);
  const md = fs.readFileSync(path.join(dir, "clean-swelling-noise", "VOICE.md"), "utf8");
  assert.ok(md.includes("The take's room tone is not measured. Loudness is measured"), md);
  assert.doesNotMatch(md, /long enough to hear the room in/);
  assert.doesNotMatch(c.stdout, /long enough to hear the room in/);
  const fit = path.join(dir, "fit-swelling-noise");
  assert.equal(run([file, "--cues", "0,10", "--length", "20", "--out", fit]).status, 0);
  const f = read(path.join(fit, "cues.json"));
  assert.equal(f.before.longPause, true);
  assert.ok(f.notes.includes(note), JSON.stringify(f.notes));
  assert.doesNotMatch(fs.readFileSync(path.join(fit, "VOICE.md"), "utf8"), /long enough to hear the room in/);
  // As a line file beside one with no pause at all, in a noisy room.
  const lines = path.join(dir, "swelling-lines");
  fs.mkdirSync(lines, { recursive: true });
  fs.copyFileSync(file, path.join(lines, "01.wav"));
  const busy = synth.voice(3, [[0.05, 2.95]], { seed: 4 });
  synth.addNoise(busy, { level: 0.006, seed: 5 });
  synth.wav(path.join(lines, "02.wav"), [busy]);
  const lf = path.join(dir, "fit-swelling-lines");
  assert.equal(run([lines, "--cues", "0,10", "--length", "20", "--out", lf]).status, 0);
  const l = read(path.join(lf, "cues.json"));
  assert.deepEqual(l.before.unmeasured, ["02.wav"]);
  assert.ok(l.notes.includes(`Line file 01.wav: t${note.slice(1)}`), JSON.stringify(l.notes));
  assert.ok(l.notes.some((n) => n.startsWith("Line file 02.wav: no pause between the words is long enough to hear the room in")), JSON.stringify(l.notes));
  assert.ok(!l.notes.some((n) => /^Line files 01\.wav and 02\.wav: no pause between the words/.test(n)), JSON.stringify(l.notes));
  assert.match(fs.readFileSync(path.join(lf, "VOICE.md"), "utf8"), /Line file `02\.wav` has no pause between its words long enough to hear the room in/);
});

test("a fit's track whose line holds a pause of 0.25 s or more has no reports say that no pause inside a line is long enough to hear the room in: check of the swelling take fitted on two cues gives its room as not measured alone, a clean of that track says no more than that the room's sound was not learned and no noise reduction ran, with no word of how the fit read the take (v10 round), three lines of text to speech fitted on one cue have check give the fit's reading and that clean's VOICE.md that the room tone is not measured, with no reason, and a take whose room the fit read at its edges, fitted with --no-clean on one cue, has check give that reading with no reason (v9 round: check gave the reason beside a pause of 0.42 s inside a fit's one line, and the note of a clean of such a track beside its own longest pause of 0.41 s)", () => {
  // Words 0.4 s apart over a noise that swells and falls nine times a
  // second, as in the test above, the room read nowhere, fitted on two cues:
  // line 2 holds two pauses of about 0.45 s.
  const x = synth.voice(8, [[0.3, 2.4], [2.8, 5.1], [5.5, 7.7]], { seed: 5 });
  const rnd = synth.random(9);
  for (let i = 0; i < x.length; i++) {
    const db = -70 + 22 * (0.5 + 0.5 * Math.sin((2 * Math.PI * 9 * i) / 48000));
    x[i] += (rnd() * 2 - 1) * Math.pow(10, db / 20) * 1.7;
  }
  const file = path.join(dir, "swelling-in-lines.wav");
  synth.wav(file, [x], { float: true });
  const fit = path.join(dir, "fit-swelling-in-lines");
  assert.equal(run([file, "--cues", "0,10", "--length", "20", "--out", fit]).status, 0);
  assert.equal(read(path.join(fit, "cues.json")).before.room, null);
  const k = check(path.join(fit, "voice.wav"), "check-fit-swelling-in-lines");
  assert.equal(k.row("room").found, "not measured");
  assert.match(k.row("pause").found, /, a gap between lines where the fit placed them$/);
  assert.doesNotMatch(k.md, /no pause inside a line here is long enough/);
  const c = clean(path.join(fit, "voice.wav"), "clean-fit-swelling-in-lines", "--max-pause", "0");
  assert.ok(c.notes.includes("The room's sound was not learned here, so no noise reduction ran."), JSON.stringify(c.notes));
  assert.doesNotMatch(c.stdout, /kept too little|not measured either/);
  assert.doesNotMatch(c.stdout, /long enough to (hear the room in|learn)/);
  // Three quiet lines of text to speech, a model's floor at -105 dBFS where
  // they are silent, as in rule 18's test, fitted on one cue: the line
  // holds their pauses of digital silence, half a second each.
  const parts = [synth.ttsLine(2.6, 0.25, 2.35, { seed: 21 }), synth.ttsLine(2.4, 0.25, 2.15, { seed: 22 }), synth.ttsLine(2.8, 0.25, 2.55, { seed: 23 })];
  const t = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    t.set(p, at);
    at += p.length;
  }
  const rnd1 = synth.random(5);
  const floor = 10 ** (-105 / 20) * Math.sqrt(3);
  for (let i = 0; i < t.length; i++) t[i] = t[i] === 0 ? floor * (rnd1() * 2 - 1) : t[i] * 0.25;
  const tts = path.join(dir, "tts-one-cue.wav");
  synth.wav(tts, [t], { float: true });
  const tf = path.join(dir, "fit-tts-one-cue");
  assert.equal(run([tts, "--cues", "0", "--length", "9", "--out", tf]).status, 0);
  const kt = check(path.join(tf, "voice.wav"), "check-fit-tts-one-cue");
  // The fit's reading stands in, what check's reading of its voice.wav
  // gives of the model's floor its gain lifted, digital silence or a level
  // (D23 of the v10 decisions), with no reason beside the pause in the line.
  assert.match(kt.row("room").found, /^(digital silence, so no room can be heard in it|-\d+ dBFS, \d+ dB under the voice), as the fit read it in the take$/);
  const ct = clean(path.join(tf, "voice.wav"), "clean-fit-tts-one-cue", "--max-pause", "0");
  const md = fs.readFileSync(path.join(dir, "clean-fit-tts-one-cue", "VOICE.md"), "utf8");
  assert.ok(/\nThe (take's )?room tone is not measured\. Loudness/.test(md), md);
  assert.doesNotMatch(md, /long enough to hear the room in|the fit read/);
  // A steady room before the first word and after the last, read there,
  // and the noise that swells between the words, fitted with --no-clean on
  // one cue: the fit's reading stands in, beside a pause of about 0.48 s
  // inside the line.
  const e = synth.voice(10, [[1.3, 3.4], [3.8, 6.1], [6.5, 8.7]], { seed: 5 });
  const rnd2 = synth.random(9);
  for (let i = 0; i < e.length; i++) {
    const edge = i / 48000 < 1.2 || i / 48000 > 8.8;
    const db = edge ? -66 : -70 + 22 * (0.5 + 0.5 * Math.sin((2 * Math.PI * 9 * i) / 48000));
    e[i] += (rnd2() * 2 - 1) * Math.pow(10, db / 20) * 1.7;
  }
  const edgy = path.join(dir, "edge-room-swelling.wav");
  synth.wav(edgy, [e], { float: true });
  const ef = path.join(dir, "fit-edge-room-swelling");
  assert.equal(run([edgy, "--cues", "0", "--length", "12", "--no-clean", "--out", ef]).status, 0);
  assert.equal(read(path.join(ef, "cues.json")).before.where, "edges");
  const ke = check(path.join(ef, "voice.wav"), "check-fit-edge-room-swelling");
  assert.match(ke.row("room").found, /^-\d+ dBFS, \d+ dB under the voice, as the fit read it in the take; it read it in the quiet stretch before the first word or after the last$/);
  assert.doesNotMatch(ke.md, /no pause inside a line here is long enough/);
});

test("a take, or a line file, that holds an earlier fit's lines and whose only pauses are digital silence has that said in its note, the mark or report first and then what the reading read, several such line files each said to hold them, as the fit's mark or the cues.json beside it says, never an edit or text to speech, nor the advice for a recording, where a fit's note on such a line file, its only word in the summary, said an edit or text to speech made that silence (D22 of the v10 decisions, item 1 of the v9 rechecks), and where it gave holding a fit's lines as the reason the room is not known (v11 round, items 10 and 12 of the v10 second rechecks)", () => {
  // A dense take over a room under its words, with one mute: its only
  // pauses are digital silence (A19), fitted with --no-clean on one cue.
  const y = synth.voice(9, [[0.05, 8.95]], { seed: 123 });
  synth.addNoise(y, { level: 0.004, seed: 124 });
  y.fill(0, Math.round(5.0 * 48000), Math.round(5.4 * 48000));
  const dense = write("d22-dense.wav", y);
  const fitted = path.join(dir, "d22-fit");
  assert.equal(run([dense, "--cues", "0", "--length", "10", "--no-clean", "--out", fitted]).status, 0);
  const own = (said) => said.split("\n").filter((l) => /holds? an earlier voiceoverfit fit's lines, and its only pauses are digital silence, so its room is not known|only pauses are digital silence/.test(l));
  // As a line file beside another, known by the fit's mark its copy keeps.
  const lines = path.join(dir, "d22-lines");
  fs.mkdirSync(lines, { recursive: true });
  fs.copyFileSync(take("d22-other.wav", { seconds: 6, noise: 0.002 }), path.join(lines, "01.wav"));
  fs.copyFileSync(path.join(fitted, "voice.wav"), path.join(lines, "02.wav"));
  const lf = run([lines, "--cues", "0,12", "--length", "24", "--out", path.join(dir, "d22-lines-fit")]);
  assert.equal(lf.status, 0, lf.stderr);
  assert.deepEqual(own(lf.stdout), ["  Note     Line file 02.wav: it holds an earlier voiceoverfit fit's lines, and its only pauses are digital silence, so its room is not known and no noise reduction ran."], lf.stdout);
  assert.ok(fs.readFileSync(path.join(dir, "d22-lines-fit", "VOICE.md"), "utf8").includes(`- ${prose("Line file 02.wav: it holds an earlier voiceoverfit fit's lines, and its only pauses are digital silence, so its room is not known and no noise reduction ran.")}`));
  // Two such line files share the note, each named, and each holds those
  // lines (v10 round: "Line files mix.mp4, mix.wav and voice.wav: it holds
  // ...").
  const two = path.join(dir, "d22-two");
  fs.mkdirSync(two, { recursive: true });
  fs.copyFileSync(path.join(lines, "01.wav"), path.join(two, "01.wav"));
  for (const n of ["02.wav", "03.wav"]) fs.copyFileSync(path.join(fitted, "voice.wav"), path.join(two, n));
  const lf2 = run([two, "--cues", "0,12,24", "--length", "36", "--out", path.join(dir, "d22-two-fit")]);
  assert.equal(lf2.status, 0, lf2.stderr);
  assert.deepEqual(own(lf2.stdout), ["  Note     Line files 02.wav and 03.wav: each holds an earlier voiceoverfit fit's lines, and its only pauses are digital silence, so its room is not known and no noise reduction ran."], lf2.stdout);
  // As a fit's take.
  const again = run([path.join(fitted, "voice.wav"), "--cues", "0", "--length", "10", "--out", path.join(dir, "d22-again")]);
  assert.equal(again.status, 0, again.stderr);
  assert.deepEqual(own(again.stdout), ["  Note     The take holds an earlier voiceoverfit fit's lines, and its only pauses are digital silence, so its room is not known and no noise reduction ran."], again.stdout);
  // As a clean's take, changed in place since the fit wrote it, which its
  // cues.json names but no longer vouches for: it can hold them.
  ffmpeg(["-i", path.join(fitted, "voice.wav"), "-map_metadata", "-1", "-af", "volume=0.5dB", "-c:a", "pcm_s24le", path.join(dir, "d22-up.wav")]);
  fs.copyFileSync(path.join(dir, "d22-up.wav"), path.join(fitted, "voice.wav"));
  const c = clean(path.join(fitted, "voice.wav"), "d22-clean");
  assert.deepEqual(own(c.stdout), ["  Note    The take can hold an earlier voiceoverfit fit's lines, and its only pauses are digital silence, so its room is not known and no noise reduction ran."], c.stdout);
  for (const said of [lf.stdout, again.stdout, c.stdout]) assert.doesNotMatch(said, /as an edit leaves|text to speech does|A recording with any near silence trimmed off its start and end, and a second of the room's own sound kept before the first word, can be cleaned of it, and a line of text to speech/);
});

test("a take, a fit's track or a line file known to hold an earlier fit's lines has the silence between them called that fit's only where that fit laid more than one line, as a report the kit wrote that still vouches for the track gives them, and a take whose only pauses are digital silence has that said with no fit named as what laid them; a track trimmed in place, or a copy known by its mark alone, says no more than that it holds that fit's lines; a line file the cues.json beside it names but no longer vouches for can hold them, each of two such (D22 of the v10 decisions, v10 round: VOICE.md said a fit lays its only pauses between its lines, of a fit on one cue whose only pause was a mute inside its line, and CHECK.md and the fit of a gated take's one-line fit called the silence between its lines that fit's; D26 of the v11 decisions: a four-line fit's track trimmed in place was said to hold silence a fit laid between its lines by the mark's count)", () => {
  const md = (out) => fs.readFileSync(path.join(out, "VOICE.md"), "utf8");
  const fitted = (file, name, ...flags) => {
    const out = path.join(dir, name);
    const r = run([file, ...flags, "--out", out]);
    assert.equal(r.status, 0, r.stderr);
    return out;
  };
  // A dense take over a room under its words with one mute, its only
  // pauses digital silence, fitted with --no-clean on one cue, and that
  // fit's voice.wav fitted as a take.
  const y = synth.voice(9, [[0.05, 8.95]], { seed: 123 });
  synth.addNoise(y, { level: 0.004, seed: 124 });
  y.fill(0, Math.round(5.0 * 48000), Math.round(5.4 * 48000));
  const one = fitted(write("d22n-dense.wav", y), "d22n-one", "--cues", "0", "--length", "10", "--no-clean");
  const again = fitted(path.join(one, "voice.wav"), "d22n-again", "--cues", "0", "--length", "10");
  assert.ok(md(again).includes("The take holds an earlier voiceoverfit fit's lines, and its only pauses are digital silence, so its room tone is not measured."), md(again));
  assert.doesNotMatch(md(again), /which a voiceoverfit fit lays between its lines|silence between (its lines|them)/);
  // A gated take whose voice falls away into the gate's digital silence
  // between its words, fitted on one cue and on four; each fit's voice.wav
  // trimmed in place and checked, read as a take; the one-cue track fitted
  // as a take.
  const spans = [[0.4, 3.0], [3.8, 6.4], [7.2, 9.6], [10.4, 13.0], [13.8, 16.4], [17.2, 19.6], [20.4, 23.0], [23.8, 26.4]];
  const g = synth.voice(27, spans, { seed: 127 });
  const key = Float32Array.from(g);
  synth.addNoise(g, { level: 0.002, seed: 128 });
  const open = Array.from({ length: Math.floor(g.length / 480) }, (_, k) => Math.sqrt(key.subarray(k * 480, (k + 1) * 480).reduce((t, v) => t + v * v, 0) / 480) > 0.01);
  const held = open.map((_, k) => open.slice(Math.max(0, k - 5), k + 1).some(Boolean));
  let gain = 0;
  for (let i = 0; i < g.length; i++) {
    gain = held[Math.min(held.length - 1, Math.floor(i / 480))] ? Math.min(1, gain + 1 / 240) : Math.max(0, gain - 1 / 1440);
    g[i] *= gain;
  }
  const gated = write("d22n-gated.wav", g);
  const trimmed = (out) => {
    const file = path.join(out, "voice.wav");
    ffmpeg(["-i", file, "-t", "29", "-map_metadata", "0", "-c:a", "pcm_s24le", path.join(out, "cut.wav")]);
    fs.renameSync(path.join(out, "cut.wav"), file);
    return file;
  };
  const single = fitted(gated, "d22n-g1", "--cues", "0", "--length", "30");
  const four = fitted(gated, "d22n-g4", "--cues", "0,7,14,21", "--length", "30");
  assert.equal(read(path.join(single, "cues.json")).lines.length, 1);
  assert.equal(read(path.join(four, "cues.json")).lines.length, 4);
  // The four-line fit's track as its cues.json still vouches for it, fitted
  // again as a take and cleaned: the silence between its lines is that
  // fit's, by the count of lines that report keeps; a copy of it away from
  // its cues.json, known by its mark alone, says no more than that the
  // take holds that fit's lines, as the mark cannot tell an edit (D26 of
  // the v11 decisions).
  const whole = fitted(path.join(four, "voice.wav"), "d22n-g4-again", "--cues", "0", "--length", "30");
  assert.equal(read(path.join(whole, "cues.json")).before.laidLines, 4);
  assert.ok(md(whole).includes("The take holds an earlier voiceoverfit fit's lines: the silence between them is that fit's, not the take's room, and this reading can take it for the room."), md(whole));
  // A clean of that fit's track keeps the count of lines laid in its
  // clean.json; trimmed in place, that report no longer vouches for what it
  // made, so check of it says no more than that the take holds that fit's
  // lines, as the clean's mark of the fit cannot tell the edit (D26 of the
  // v11 decisions; v11 round, item 6 of its first rechecks: no test held
  // the gate on the count clean.json keeps).
  const cw = clean(path.join(whole, "voice.wav"), "d22n-g4-again-clean", "--max-pause", "0");
  assert.equal(cw.room.laidLines, 4, JSON.stringify(cw.room));
  const kcw = check(trimmed(path.join(dir, "d22n-g4-again-clean")), "check-d22n-g4-again-clean");
  assert.ok(kcw.md.includes("so it is read as a take. The take holds an earlier voiceoverfit fit's lines.\n"), kcw.md);
  assert.doesNotMatch(kcw.md, /The silence between its lines/);
  const copied = path.join(dir, "d22n-g4-copy.wav");
  fs.copyFileSync(path.join(four, "voice.wav"), copied);
  const away = fitted(copied, "d22n-g4-copy", "--cues", "0", "--length", "30");
  assert.equal(read(path.join(away, "cues.json")).before.fitSilence, "laid");
  assert.equal(read(path.join(away, "cues.json")).before.laidLines, undefined);
  assert.ok(md(away).includes("The take holds an earlier voiceoverfit fit's lines. "), md(away));
  assert.doesNotMatch(md(away), /silence between them/);
  const k1 = check(trimmed(single), "check-d22n-g1");
  const k4 = check(trimmed(four), "check-d22n-g4");
  assert.equal(k1.row("room").fitSilence, "laid", JSON.stringify(k1.row("room")));
  assert.equal(k4.row("room").fitSilence, "laid", JSON.stringify(k4.row("room")));
  assert.ok(k1.md.includes("so it is read as a take. The take holds an earlier voiceoverfit fit's lines.\n"), k1.md);
  assert.doesNotMatch(k1.md, /The silence between its lines/);
  // Trimmed in place, the four-line track keeps the fit's mark and its
  // cues.json still lists four lines, but that report no longer vouches
  // for it: it says no more than that the take holds that fit's lines,
  // where it said the silence between them is that fit's, as of a track
  // trimmed to its first line (D26 of the v11 decisions).
  assert.equal(k4.row("room").laidLines, undefined, JSON.stringify(k4.row("room")));
  assert.ok(k4.md.includes("so it is read as a take. The take holds an earlier voiceoverfit fit's lines.\n"), k4.md);
  assert.doesNotMatch(k4.md, /The silence between its lines/);
  const again1 = fitted(path.join(single, "voice.wav"), "d22n-g1-again", "--cues", "0", "--length", "30");
  assert.equal(read(path.join(again1, "cues.json")).before.laidLines, undefined);
  assert.ok(md(again1).includes("The take holds an earlier voiceoverfit fit's lines. "), md(again1));
  assert.doesNotMatch(md(again1), /silence between them/);
  const again4 = fitted(path.join(four, "voice.wav"), "d22n-g4-trimmed-again", "--cues", "0", "--length", "30");
  assert.equal(read(path.join(again4, "cues.json")).before.laidLines, undefined);
  assert.ok(md(again4).includes("The take holds an earlier voiceoverfit fit's lines. "), md(again4));
  assert.doesNotMatch(md(again4), /silence between them/);
  // A clean of either trimmed track keeps no count of lines laid, and
  // neither it nor check of what it made names the silence between its
  // lines that fit's.
  for (const [from, name] of [[single, "d22n-g1-clean"], [four, "d22n-g4-clean"]]) {
    const c1 = clean(path.join(from, "voice.wav"), name);
    assert.equal(c1.room.fitSilence, "laid", JSON.stringify(c1.room));
    assert.equal(c1.room.laidLines, undefined, JSON.stringify(c1.room));
    assert.ok(md(path.join(dir, name)).includes("The take holds an earlier voiceoverfit fit's lines."), md(path.join(dir, name)));
    const kc1 = check(c1.voice, `check-${name}`);
    assert.equal(kc1.row("room").laidLines, undefined, JSON.stringify(kc1.row("room")));
    assert.ok(kc1.md.includes("The take holds an earlier voiceoverfit fit's lines."), kc1.md);
    for (const said of [md(path.join(dir, name)), kc1.md]) assert.doesNotMatch(said, /silence between (its lines|them)/);
  }
  // Fits' voice.wav changed in place since, each beside its cues.json,
  // which names it and no longer vouches for it, given as line files: each
  // can hold such lines, where the fit's note said it holds them.
  const folders = ["d22n-l1", "d22n-l2"].map((name) => {
    const out = fitted(write(`${name}.wav`, y), name, "--cues", "0", "--length", "10", "--no-clean");
    ffmpeg(["-i", path.join(out, "voice.wav"), "-map_metadata", "-1", "-af", "volume=0.5dB", "-c:a", "pcm_s24le", path.join(out, "up.wav")]);
    fs.renameSync(path.join(out, "up.wav"), path.join(out, "voice.wav"));
    return out;
  });
  const other = take("d22n-other.wav", { seconds: 6, noise: 0.002 });
  fs.copyFileSync(other, path.join(folders[0], "01.wav"));
  const a = run([folders[0], "--cues", "0,12", "--length", "24", "--out", path.join(dir, "d22n-named")]);
  assert.equal(a.status, 0, a.stderr);
  assert.ok(a.stdout.includes("  Note     Line file voice.wav: it can hold an earlier voiceoverfit fit's lines, and its only pauses are digital silence, so its room is not known and no noise reduction ran."), a.stdout);
  const b = run([path.join(folders[0], "voice.wav"), path.join(folders[1], "voice.wav"), other, "--cues", "0,12,24", "--length", "36", "--out", path.join(dir, "d22n-named2")]);
  assert.equal(b.status, 0, b.stderr);
  assert.ok(b.stdout.includes("  Note     Line files voice.wav (line 1) and voice.wav (line 2): each can hold an earlier voiceoverfit fit's lines, and its only pauses are digital silence, so its room is not known and no noise reduction ran."), b.stdout);
});

test("a quiet room that the loudness asked for brings under -100 dBFS is given as the take's own reading gave it, a level before, in a clean's VOICE.md, its summary and its picture, and in a fit's VOICE.md; where the fit's reading stands in for the room of its voice.wav, check gives it as that level too, and the fit's VOICE.md as check reads it; digital silence after only where check of voice.wav reads it so (D25 of the v11 decisions, where all of them called that room digital silence)", () => {
  // A room at about -92 dBFS under a voice at about -20 LUFS.
  const x = synth.voice(12, [[0.5, 3.6], [4.5, 7.4], [8.4, 11.6]], { seed: 131 });
  synth.addNoise(x, { level: 0.00004, seed: 132 });
  const file = write("d25-quiet.wav", x);
  const c = clean(file, "d25-clean", "--lufs", "-30");
  assert.ok(c.room.recorded > -100 && c.room.before <= -100, JSON.stringify(c.room));
  const vmd = fs.readFileSync(path.join(dir, "d25-clean", "VOICE.md"), "utf8");
  const before = `${Math.round(c.room.before)} dBFS`;
  assert.match(vmd, new RegExp(`\\| (Quiet stretches|Room tone at the new loudness) \\| ${before} \\| `), vmd);
  assert.ok(vmd.includes(`As recorded it was ${Math.round(c.room.recorded)} dBFS; the table shows it as it would be at the new loudness had only the level changed, `), vmd);
  assert.doesNotMatch(vmd, /The pauses between the words are digital silence|\| digital silence \| (digital silence|-?\d+ dBFS|not measured) \|/);
  // The summary gives After as check reads it, the line opened by the
  // level before (v11 round, item 9 of the v10 second rechecks: no test
  // held its "digital silence after" and "not measured after").
  // After as check of that voice.wav reads it, as its row shows it, the
  // reading rounded once (v12 round, item 6 of the v11 second rechecks).
  const k = check(c.voice, "check-d25-clean");
  const shown = c.room.after !== null && c.room.after > -100 ? Number(k.row("room").found.replace(/ dBFS,.*/, "")) : null;
  assert.ok(c.stdout.includes(c.room.after === null ? `Room    ${before} before at the new loudness; not measured after\n` : c.room.after <= -100 ? `Room    ${before} before at the new loudness; digital silence after\n` : `Room    ${before} to ${shown} dBFS at the new loudness\n`), c.stdout);
  assert.doesNotMatch(c.stdout, /not heard/);
  assert.match(pngText(path.join(dir, "d25-clean", "wave.png")).Description, new RegExp(`ROOM ${before.toUpperCase()} (BEFORE|->)`));
  if (c.room.after !== null && c.room.after <= -100) {
    assert.match(k.row("room").found, /^digital silence/, k.row("room").found);
    assert.ok(vmd.includes(`| Quiet stretches | ${before} | digital silence |`), vmd);
  } else if (c.room.after !== null) assert.ok(vmd.includes(`| Room tone at the new loudness | ${before} | ${shown} dBFS |`), vmd);
  // A fit of the take at that loudness keeps the take's reading as recorded
  // beside its room at the new loudness, and gives that room as a level.
  const f = run([file, "--cues", "0,4,8", "--length", "12", "--lufs", "-30", "--out", path.join(dir, "d25-fit")]);
  assert.equal(f.status, 0, f.stderr);
  const cues = read(path.join(dir, "d25-fit", "cues.json"));
  assert.ok(cues.before.roomRecorded > -100 && cues.before.room <= -100, JSON.stringify(cues.before));
  const fmd = fs.readFileSync(path.join(dir, "d25-fit", "VOICE.md"), "utf8");
  assert.match(fmd, new RegExp(`\\| (Quiet stretches|Room tone at the new loudness) \\| ${Math.round(cues.before.room)} dBFS \\| `), fmd);
  assert.doesNotMatch(fmd, /The pauses between the words are digital silence/);
  // The take fitted as one line played faster, its pauses tightened under
  // a quarter of a second: check of its voice.wav gives the fit's reading
  // of the take as the level it is, as its VOICE.md does.
  const g = run([file, "--cues", "0", "--length", "9", "--lufs", "-30", "--out", path.join(dir, "d25-dense")]);
  assert.equal(g.status, 0, g.stderr);
  const dense = read(path.join(dir, "d25-dense", "cues.json"));
  assert.ok(dense.before.roomRecorded > -100 && dense.before.roomAfter <= -100, JSON.stringify(dense.before));
  const kd = check(path.join(dir, "d25-dense", "voice.wav"), "check-d25-dense");
  const row = kd.row("room");
  assert.equal(row.byFit, true, JSON.stringify(row));
  assert.match(row.found, new RegExp(`^${Math.round(dense.before.roomAfter)} dBFS, \\d+ dB under the voice, as the fit read it in the take`), row.found);
  assert.equal(row.status, "pass", row.found);
  // Its picture's header gives that level too (v11 round, item 6 of its
  // first rechecks: no test held it).
  assert.match(pngText(path.join(dir, "check-d25-dense", "wave.png")).Description, new RegExp(`ROOM ${Math.round(dense.before.roomAfter)} DBFS`));
  assert.equal(dense.room, dense.before.roomAfter, JSON.stringify(dense.room));
  const dmd = fs.readFileSync(path.join(dir, "d25-dense", "VOICE.md"), "utf8");
  assert.ok(dmd.includes(`| Room tone at the new loudness | ${Math.round(dense.before.room)} dBFS | ${Math.round(dense.before.roomAfter)} dBFS |`), dmd);
  assert.ok(dmd.includes("beside the room tone check of voice.wav reads."), dmd);
  assert.ok(kd.md.includes("as digital silence only where the fit's reading of the take as recorded took its pauses for no sound, else at the level the fit read at the new loudness, however far down,"), kd.md);
  // A clean of that track keeps no digital silence by the fit, whose
  // reading of the take was a level.
  const kc2 = clean(path.join(dir, "d25-dense", "voice.wav"), "d25-dense-clean", "--max-pause", "0");
  assert.equal(kc2.room.byFit, undefined, JSON.stringify(kc2.room));
  assert.doesNotMatch(fs.readFileSync(path.join(dir, "d25-dense-clean", "VOICE.md"), "utf8"), /fit read the take's pauses as digital silence|\| Quiet stretches \| digital silence \|/);
  // With --no-clean the fit's reading of that take as recorded, a level,
  // is what the note of a clean of its track goes by: the fit cleaned
  // nothing and is run again without that flag, as for any room it read at
  // a level.
  const nc = run([file, "--cues", "0", "--length", "9", "--lufs", "-30", "--no-clean", "--out", path.join(dir, "d25-noclean")]);
  assert.equal(nc.status, 0, nc.stderr);
  assert.ok(read(path.join(dir, "d25-noclean", "cues.json")).before.room <= -100);
  const kn = clean(path.join(dir, "d25-noclean", "voice.wav"), "d25-noclean-clean", "--max-pause", "0");
  assert.ok(kn.notes.some((n) => / The fit cleaned nothing \(--no-clean\): run the fit again without that flag\.$/.test(n)), kn.notes.join("\n"));
});
