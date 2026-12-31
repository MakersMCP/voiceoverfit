"use strict";

// A video with more than one sound track, as a Mac's recorder writes the
// computer's own sound on one and the microphone on another: which of them a
// fit, a clean and a check read, alone or as one, and what the reports say of
// it. tracks.test.js holds the rule and the adding.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const childProcess = require("node:child_process");
const test = require("node:test");

// The programs the kit starts in this process, as their arguments. While
// `untold` is set ffprobe does not say how the samples of a sound track come.
const calls = [];
let untold = false;
const { spawn, spawnSync } = childProcess;
childProcess.spawn = (program, args, ...more) => {
  calls.push(args);
  return spawn(program, untold ? args.map((arg) => arg.replace("sample_fmt,", "")) : args, ...more);
};
const { dir, ffmpeg, runParams, take, read } = require("./helpers");
const synth = require("./synth");
const labels = require("./fixtures/chan");
const lib = (name) => require(`../skills/voiceoverfit/scripts/lib/${name}`);
const { probe, decode, decodeAll, soundGaps, INPUT, TIMELINE } = lib("ffmpeg");

const ENCODE = ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"];
// The computer's sound, quiet and in stereo, and a voice of one channel at another
// rate: [hertz, peak, channels, rate].
const SYSTEM = [300, 0.03, 2, 48000];
const VOICE = [1000, 0.25, 1, 44100];

// A video of 4 seconds with those two. `on` says which a player has on, `peaks`
// how high each goes, `begins` and `lasts` when the voice is there, `first` how
// long the other is, `together` false makes one stand for the other, and `jump` is
// how many seconds the voice's times jump at 2.
function two(name, { on = [true, true], peaks = [SYSTEM[1], VOICE[1]], begins = 0, lasts = 4, picture = 4, first = picture, together = true, jump = 0 } = {}) {
  const file = path.join(dir, name);
  const sound = ([hz, , channels, rate], peak, d, late = 0) => [...(late ? ["-itsoffset", String(late)] : []), "-f", "lavfi", "-i", `aevalsrc=${Array.from({ length: channels }, () => `${peak}*sin(2*PI*${hz}*t)`).join("|")}:s=${rate}:d=${d}`];
  ffmpeg([
    "-f", "lavfi", "-i", `testsrc2=s=160x90:r=10:d=${picture}`, ...sound(SYSTEM, peaks[0], first), ...sound(VOICE, peaks[1], lasts, begins),
    "-map", "0:v", "-map", "1:a", "-map", "2:a", ...ENCODE, ...(jump ? ["-filter:a:1", `asetpts='PTS+gte(T,2)*${jump}/TB'`] : []), "-c:a", "aac", "-b:a", "160k", "-disposition:a:0", on[0] ? "default" : "0", "-disposition:a:1", on[1] ? "default" : "0", file,
  ]);
  if (!together) {
    const bytes = fs.readFileSync(file);
    for (let at = bytes.indexOf("tkhd"); at >= 0; at = bytes.indexOf("tkhd", at + 4)) bytes.writeInt16BE(7, at + 38);
    fs.writeFileSync(file, bytes);
  }
  return file;
}

// How loud a tone is in a file between two of its seconds, on one side of it.
const samples = new Map();
function level(file, [hz], from = 1.8, to = 3.5, side = 0) {
  if (!samples.has(file)) {
    const r = spawnSync("ffmpeg", ["-nostdin", "-v", "error", "-i", file, "-map", "0:a:0", "-ac", "2", "-ar", "48000", "-f", "f32le", "-"], { maxBuffer: 1 << 28 });
    assert.equal(r.status, 0, String(r.stderr));
    samples.set(file, new Float32Array(new Uint8Array(r.stdout).buffer));
  }
  const x = samples.get(file);
  let [s, c] = [0, 0];
  for (let i = Math.round(from * 48000); i < Math.round(to * 48000); i++) {
    const w = (2 * Math.PI * hz * i) / 48000;
    s += (x[2 * i + side] || 0) * Math.sin(w);
    c += (x[2 * i + side] || 0) * Math.cos(w);
  }
  return (2 * Math.hypot(s, c)) / Math.round((to - from) * 48000);
}
const db = (x) => 20 * Math.log10(x);
// The voice is that much louder than the other in the videos.
const APART = db(VOICE[1] / SYSTEM[1]);
const both = (file, from, to) => {
  for (const side of [0, 1]) {
    const apart = db(level(file, VOICE, from, to, side) / level(file, SYSTEM, from, to, side));
    assert.ok(Math.abs(apart - APART) < 0.5, `the voice is ${apart.toFixed(2)} dB over the other, not ${APART.toFixed(2)}`);
  }
};
const alone = (file, one, other, from, to) => assert.ok(db(level(file, one, from, to) / level(file, other, from, to)) > 40, `the other tone is ${db(level(file, one, from, to) / level(file, other, from, to)).toFixed(1)} dB under it`);

const inNotes = (report) => (report.notes || []).filter((note) => /sound track/i.test(note));
// A fit of one short line at the start of the video, whose mix.mp4 has the
// video's own sound at its own level once the line is over.
const LINE = take("line.wav", { seconds: 1.2, spans: [[0.15, 1]] });
function fit(video, more = {}, name = path.basename(video)) {
  const out = path.join(dir, `fit-${name}`);
  const r = runParams({ voice: LINE, cues: "0", video, out, json: true, ...more });
  assert.equal(r.status, 0, r.stderr);
  const report = read(path.join(out, "cues.json"));
  return { out, report, file: path.join(out, "mix.mp4"), notes: inNotes(report) };
}
const OWN = "highpass,hum,denoise,deess,compress";
function clean(voice, more = {}, name = path.basename(voice)) {
  const out = path.join(dir, `clean-${name}`);
  const r = runParams({ command: "clean", voice, skip: OWN, "max-pause": 0, out, json: true, ...more });
  assert.equal(r.status, 0, r.stderr);
  const report = read(path.join(out, "clean.json"));
  return { out, report, file: path.join(out, "voice.wav"), notes: inNotes(report) };
}

test("a video's sound that lacks a few packets, or has a few too many, stays beside the picture, alone and as one of two, and what it lacks is told", () => {
  // A tone for a second, then a voice half a second into the next part, which begins some
  // hundredths of a second after the tone's end, or before it.
  const part = (name, sound) => {
    ffmpeg(["-f", "lavfi", "-i", `aevalsrc=${sound}`, "-c:a", "aac", "-b:a", "128k", path.join(dir, name)]);
    return `file '${path.join(dir, name)}'`;
  };
  const [a, b] = [part("hole-a.m4a", "0.2*sin(2*PI*300*t):s=48000:d=1"), part("hole-b.m4a", "0.25*sin(2*PI*1000*t)*gte(t\\,0.5):s=48000:d=2.5")];
  const begin = (file, more = []) => {
    const r = spawnSync("ffmpeg", ["-nostdin", "-v", "error", "-i", file, "-map", "0:a:0", ...more, "-ac", "1", "-ar", "48000", "-f", "f32le", "-"], { maxBuffer: 1 << 28 });
    assert.equal(r.status, 0, String(r.stderr));
    return new Float32Array(new Uint8Array(r.stdout).buffer).findIndex((v, i) => i > 48000 * 1.2 && Math.abs(v) > 0.1) / 48000;
  };
  for (const [begins, told] of [[1.08, /^The sound has a gap of 0\.06 s at 1\.02 s, where the file holds no sound; voice\.wav has silence there, so what comes after stays in step with the picture\.$/], [0.96, null]]) {
    const list = path.join(dir, `hole-${begins}.txt`);
    fs.writeFileSync(list, [a, `duration ${begins}`, b].join("\n"));
    const film = path.join(dir, `hole-${begins}.mp4`);
    const sources = ["-f", "lavfi", "-i", "testsrc2=s=160x90:r=10:d=4", "-f", "concat", "-safe", "0", "-i", list];
    ffmpeg([...sources, "-map", "0:v", "-map", "1:a", ...ENCODE, "-c:a", "copy", film]);
    // Where the voice is by the times of its packets, and where ffmpeg has it that lets a
    // tenth of a second go.
    const [held, loose] = [":min_hard_comp=0.001", ""].map((most) => begin(film, ["-af", `aresample=48000:async=1:first_pts=0${most}`]));
    assert.ok(Math.abs(held - loose) > 0.03, `${held}, ${loose}`);
    const { file, report } = clean(film);
    assert.ok(Math.abs(begin(file) - held) < 0.004, `${begin(file)}, not ${held}`);
    const gaps = report.notes.filter((note) => /holds no sound/.test(note));
    if (told) assert.match(gaps[0], told);
    assert.equal(gaps.length, told ? 1 : 0, gaps.join("\n"));
    const pair = path.join(dir, `hole-two-${begins}.mp4`);
    ffmpeg([...sources, "-f", "lavfi", "-i", "aevalsrc=0.01*sin(2*PI*300*t):s=48000:d=4", "-map", "0:v", "-map", "1:a", "-map", "2:a", ...ENCODE, "-c:a:0", "copy", "-c:a:1", "aac", "-disposition:a", "default", pair]);
    const one = clean(pair, { "sound-tracks": "1,2" });
    assert.ok(Math.abs(begin(one.file) - held) < 0.004, `${begin(one.file)}, not ${held}, of two`);
  }
});

test("a track whose times jump, as in a damaged file, is read as far as the picture goes, alone too, and no silence of that length is written", async () => {
  // By hours, and by the minutes a computer slept.
  for (const video of [two("jump.mp4", { jump: 7200 }), two("jump-11.mp4", { jump: 660 })]) {
    const { file, notes } = clean(video);
    both(file, 0.3, 1.7);
    assert.ok(level(file, SYSTEM, 2.3, 3.5) > 0.001);
    assert.ok(level(file, VOICE, 2.3, 3.5) < 0.0001);
    assert.ok(Math.abs(samples.get(file).length / 96_000 - 4) < 0.1, `${samples.get(file).length / 96_000} s of sound`);
    assert.equal(notes.length, 2, notes.join("\n"));
    assert.match(notes[0], /both play together/);
    assert.equal(notes[1], "The times of sound track 2 of the video jump to long after the rest of it, as in a damaged file, so it is heard up to 4.0 s.");
    // By itself on the video's clock, as its clipped places are looked for.
    await probe(video);
    let n = 0;
    await decode(video, { channels: 1, timeline: 0, only: [1], onChunk: (x) => (n += x.length) });
    assert.ok(n / 48_000 < 4.1, `${n / 48_000} s of the second track`);
  }
});

test("a track that begins after all that is read of the video, or hours later, stops no fit, no clean and no check of the others", () => {
  const after = two("after.mp4", { begins: 20 });
  alone(fit(after).file, SYSTEM, VOICE);
  const hours = two("hours-late.mp4", { begins: 7200 });
  const laid = fit(hours);
  alone(laid.file, SYSTEM, VOICE);
  assert.match(laid.notes[1], /^The times of sound track 2 of the video jump to long after the rest of it, .* heard up to 4\.0 s\.$/);
  // A recording with a voice, and a third track that is hours late.
  const talk = path.join(dir, "talk-late.mp4");
  ffmpeg(["-i", narrated("talk-on-time.mp4").file, "-itsoffset", "7200", "-i", after, "-map", "0", "-map", "1:a:0", "-c", "copy", "-disposition:a", "default", talk]);
  const cleaned = clean(talk);
  // The tone of its first track is there, and no silence behind the 12 seconds.
  assert.ok(level(cleaned.file, [330], 0.8, 2.2) > 0.01);
  assert.ok(Math.abs(samples.get(cleaned.file).length / 96_000 - 12) < 0.1, `${samples.get(cleaned.file).length / 96_000} s of sound`);
  assert.match(cleaned.notes[1], /sound track 3 of the video jump/);
  const checked = runParams({ command: "check", voice: talk, out: path.join(dir, "check-talk-late"), json: true });
  assert.ok(checked.status <= 1 && !/voiceoverfit: Cannot read/.test(checked.stderr), checked.stderr);
  assert.match(checked.stdout, /sound track 3 of the video jump/);
});

test("two tracks of which the file states less than they hold are read to their end", () => {
  const video = two("short-header.mp4");
  const bytes = fs.readFileSync(video);
  // The lengths in the headers of the second and the third track, halved.
  let n = 0;
  for (let at = bytes.indexOf("mdhd"); at >= 0; at = bytes.indexOf("mdhd", at + 4)) if (n++) bytes.writeUInt32BE(bytes.readUInt32BE(at + 20) >>> 1, at + 20);
  fs.writeFileSync(video, bytes);
  both(fit(video).file, 2.3, 3.6);
});

test("two sound tracks a player plays together are both under the lines in mix.mp4, as loud beside each other as in the video", () => {
  const { file, notes, out, report } = fit(two("both.mp4"));
  both(file);
  assert.equal(notes.length, 1);
  const said = /^The video has 2 sound tracks, and both play together: 1 \(stereo, (-\d+\.\d) LUFS\) and 2 \(mono, (-\d+\.\d) LUFS\)\. mix\.mp4 has them as one\. For one alone give its number, as --sound-tracks 2\.$/.exec(notes[0]);
  assert.ok(said, notes[0]);
  // The meter hears both tones on two sides, the higher one a little louder.
  assert.ok(Math.abs(Number(said[2]) - Number(said[1]) - APART) < 1.5, notes[0]);
  // Together a little louder than the voice alone.
  assert.ok(Math.abs(report.videoSound.loudness - Number(said[2])) < 0.5, String(report.videoSound.loudness));
  assert.ok(fs.readFileSync(path.join(out, "VOICE.md"), "utf8").includes("both play together"));
});

test("of several tracks each channel is on its side, also where ffmpeg's converter has no place for it, and a left and a right one are one sound", () => {
  // Each channel has a tone of its own, 300 Hz and on, in PCM, and the names given it.
  const made = (name, tracks, names) => {
    const file = path.join(dir, name);
    let n = 0;
    const tones = (count) => Array.from({ length: count }, () => `0.1*sin(2*PI*${300 * ++n}*t)`).join("|");
    ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=160x90:r=10:d=4", ...tracks.flatMap(([count, said]) => ["-f", "lavfi", "-i", `aevalsrc=${tones(count)}:s=48000:d=4${said}`]), "-map", "0:v", ...tracks.flatMap((_, i) => ["-map", `${i + 1}:a`]), ...ENCODE, "-c:a", "pcm_s16le", "-disposition:a", "default", file]);
    if (names) labels(file, names);
    return file;
  };
  // On which sides each of `count` tones is, once the line has ended.
  const where = (file, count) => Array.from({ length: count }, (_, n) => [0, 1].filter((side) => level(file, [300 * (n + 1)], 2.6, 3.5, side) > 0.02));
  const pair = fit(made("pair.mov", [[1, ":c=FL"], [1, ":c=FR"]]));
  assert.deepEqual(where(pair.file, 2), [[0], [1]]);
  // One microphone on a recorder with two inputs: its voice on the left one, on the right next to nothing.
  const hiss = path.join(dir, "pair-hiss.mov");
  ffmpeg(["-i", path.join(dir, "pair.mov"), "-map", "0", "-c:v", "copy", "-c:a", "pcm_s16le", "-filter:a:1", "volume=-34dB", "-disposition:a", "default", hiss]);
  assert.deepEqual(where(fit(hiss).file, 2), [[0, 1], []]);
  // Two behind and nothing before them, beside a track in stereo.
  const behind = fit(made("behind.mov", [[2, ":c=BL+BR"], [2, ""]]));
  assert.deepEqual(where(behind.file, 4), [[0], [1], [0], [1]]);
  assert.match(behind.notes[0], /1 \(stereo, -\d+\.\d LUFS\) and 2 \(stereo, -\d+\.\d LUFS\)/);
  // What iMovie makes of a MiniDV tape, two of its four channels not in use, which ffmpeg
  // before 7 takes for four in use.
  const tape = made("tape.mov", [[4, ""], [1, ""]], [1, 2, 0, 0]);
  const { stdout } = spawnSync("ffprobe", ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=channel_layout", "-of", "csv=p=0", tape], { encoding: "utf8" });
  if (/UNSD/.test(stdout)) {
    assert.deepEqual(where(fit(tape).file, 5), [[0], [1], [], [], [0, 1]]);
    // The same as the only track, at the level it has there, and a film's six in the order of
    // editing programs: left, middle, right, the two at the sides, the bass.
    const { file } = fit(made("only.mov", [[4, ""]], [1, 2, 0, 0]));
    assert.deepEqual(where(file, 4), [[0], [1], [], []]);
    for (const [side, hz] of [300, 600].entries()) assert.ok(Math.abs(level(file, [hz], 2.6, 3.5, side) - 0.1) < 0.01, `${hz} Hz is at ${level(file, [hz], 2.6, 3.5, side)}`);
    assert.deepEqual(where(fit(made("six.mov", [[6, ":c=5.1"]], [1, 3, 2, 10, 11, 4])).file, 6), [[0], [0, 1], [1], [0], [1], []]);
    // And a film's master, its six with a stereo mix of them beside.
    assert.deepEqual(where(fit(made("master.mov", [[8, ""]], [1, 2, 3, 4, 5, 6, 38, 39])).file, 8), [[0], [1], [0, 1], [], [0], [1], [], []]);
  }
});

test("a stretch is cut out of a video whose sound is two tracks, both of which go on after it", () => {
  const { file: video } = narrated("cut-two.mp4");
  const { report, file } = clean(video, { cut: ["5.2-6.1"] });
  const gone = report.length.before - report.length.after;
  assert.ok(gone > 0.7 && gone < 1, JSON.stringify(report.length));
  // The tone is under the voice before the cut and after it.
  for (const from of [0.8, 6.5]) assert.ok(level(file, [330], from, from + 1.4) > 0.03, `from ${from} on`);
  assert.match(inNotes(report)[0], /both play together: 1 \(stereo, .* and 2 \(mono, /);
});

test("a track that is off, or that stands for another one, is left out, and --sound-tracks takes any of them", () => {
  for (const [name, more] of [["off.mp4", { on: [true, false] }], ["instead.mov", { together: false }]]) {
    const video = two(name, more);
    const plain = fit(video);
    alone(plain.file, SYSTEM, VOICE);
    assert.deepEqual(plain.notes, ["The video has 2 sound tracks, and mix.mp4 has one of them, 1 (stereo). For another give its number, as --sound-tracks 2, or --sound-tracks 1,2 for two as one."]);
    assert.equal(plain.report.settings.soundTracks, undefined);
    const second = fit(video, { "sound-tracks": 2 }, `${name}-2`);
    alone(second.file, VOICE, SYSTEM);
    assert.deepEqual(second.notes, ["mix.mp4 has the video's sound track 2 (mono), as --sound-tracks says."]);
    assert.equal(second.report.settings.soundTracks, "2");
    const asked = fit(video, { "sound-tracks": [2, 1] }, `${name}-12`);
    both(asked.file);
    assert.match(asked.notes[0], /^mix\.mp4 has the video's sound tracks 1 \(stereo, -\d+\.\d LUFS\) and 2 \(mono, -\d+\.\d LUFS\) as one, as --sound-tracks says\.$/);
  }
  // The second alone is on.
  const { file, notes } = fit(two("second-on.mp4", { on: [false, true] }));
  alone(file, VOICE, SYSTEM);
  assert.match(notes[0], /mix\.mp4 has one of them, 2 \(mono\)\. For another give its number, as --sound-tracks 1,/);
});

test("a voice that begins later is heard from there on in mix.mp4", () => {
  const { file } = fit(two("later.mp4", { begins: 2 }));
  assert.ok(db(level(file, SYSTEM, 1.4, 1.9) / level(file, VOICE, 1.4, 1.9)) > 30, "the voice is there before it begins");
  both(file, 2.2, 3.7);
});

test("a track in which nothing is heard is left out where the other one is heard, whichever it is", async () => {
  for (const [name, peaks, one, other, words] of [["first-silent.mp4", [0, VOICE[1]], VOICE, SYSTEM, /1 \(stereo, silent\) and 2 \(mono, -\d+\.\d LUFS\)/], ["second-silent.mp4", [SYSTEM[1], 0], SYSTEM, VOICE, /1 \(stereo, -\d+\.\d LUFS\) and 2 \(mono, silent\)/]]) {
    const video = two(name, { peaks });
    const { file, notes } = fit(video);
    alone(file, one, other);
    assert.match(notes[0], words);
    // The one it says to take alone is the one that is heard.
    assert.ok(notes[0].endsWith(`as --sound-tracks ${one === VOICE ? 2 : 1}.`), notes[0]);
    // Read as one with that track alone.
    const { audio } = await probe(video);
    assert.deepEqual([audio.channels, audio.sampleRate, audio.several], [one[2], one[3], undefined]);
  }
});

test("a sound shorter than the four tenths of a second a meter reads at a time is not taken for silence", async () => {
  const click = two("click.mp4", { begins: 2, lasts: 0.2 });
  const { tracks } = await probe(click);
  assert.deepEqual(tracks.heard.map(({ track }) => track), [1, 2]);
  assert.ok(tracks.levels[1] > -40, String(tracks.levels));
  const { file, notes } = fit(click);
  assert.match(notes[0], /1 \(stereo, -\d+\.\d LUFS\) and 2 \(mono, -\d+\.\d LUFS\)/);
  assert.ok(level(file, VOICE, 2.05, 2.15) > 0.1);
});

test("a track this ffmpeg does not read, as an iPhone's second one, is not counted, and is refused where it is asked for", () => {
  // One of a form ffmpeg has no name for, and one it names and has no decoder for,
  // which is MPEG-H here, as every ffmpeg names that.
  for (const [name, form, more] of [["phone.mov", "zqzq", { together: false }], ["named.mov", "mhm1", {}]]) {
    const video = two(name, more);
    const bytes = fs.readFileSync(video);
    // The second sound track is the last one of the index: its form, and what tells its codec behind that.
    const at = bytes.lastIndexOf("stsd");
    bytes.write(form, bytes.indexOf("mp4a", at), "latin1");
    bytes.write("zqzq", bytes.indexOf("esds", at), "latin1");
    fs.writeFileSync(video, bytes);
    const { file, notes } = fit(video);
    alone(file, SYSTEM, VOICE);
    assert.deepEqual(notes, []);
    const refused = runParams({ voice: LINE, cues: "0", video, "sound-tracks": 2, out: path.join(dir, `fit-${name}-2`) });
    assert.equal(refused.status, 2, refused.stderr);
    assert.ok(refused.stderr.includes(`--sound-tracks asks for 2, which this ffmpeg does not read in ${name}`), refused.stderr);
  }
});

// The .qta an iPhone 16 or newer writes: a QuickTime file with no picture, a stereo track first and one of Apple's
// spatial sound beside it, in a codec no ffmpeg decodes.
test("an iPhone's voice memo is cleaned, checked and taken as a line of a folder by its stereo track", () => {
  const folder = path.join(dir, "memos");
  fs.mkdirSync(folder);
  const memo = (name, seed) => {
    const [voice, file] = [take(`memo-${seed}.wav`, { seconds: 5, spans: [[0.4, 2.2], [3.6, 4.5]], seed, stereo: "both" }), path.join(folder, name)];
    ffmpeg(["-i", voice, "-map", "0:a", "-map", "0:a", "-c:a", "aac", "-b:a", "160k", "-disposition:a:0", "default", "-disposition:a:1", "0", "-f", "mov", file]);
    const bytes = fs.readFileSync(file);
    const at = bytes.lastIndexOf("stsd");
    bytes.write("zqzq", bytes.indexOf("mp4a", at), "latin1");
    bytes.write("zqzq", bytes.indexOf("esds", at), "latin1");
    fs.writeFileSync(file, bytes);
    return file;
  };
  const first = memo("New Recording 1.qta", 5);
  memo("New Recording 2.qta", 6);
  const out = (name) => path.join(dir, `memo-${name}`);
  const clean = runParams({ command: "clean", voice: first, out: out("clean") });
  assert.equal(clean.status, 0, clean.stderr);
  const { before, after } = read(path.join(out("clean"), "clean.json")).length;
  assert.ok(Math.abs(before - 5) < 0.05 && after < 4.8, `the pause of 1.4 seconds is cut to one: ${before} to ${after}`);
  const check = runParams({ command: "check", voice: first, out: out("check") });
  assert.equal(check.status, 0, check.stderr);
  const lines = runParams({ voice: folder, cues: "0,6", out: out("lines") });
  assert.equal(lines.status, 0, lines.stderr);
  assert.deepEqual(read(path.join(out("lines"), "cues.json")).lines.map(({ source }) => source.file), ["New Recording 1.qta", "New Recording 2.qta"]);
  for (const { stdout } of [clean, check, lines]) assert.ok(!/sound-tracks/.test(stdout), stdout);
});

test("a track is heard whose samples ffprobe does not describe, as of one that begins far into the file, where ffmpeg decodes it", async () => {
  const video = two("undescribed.mp4");
  untold = true;
  try {
    calls.length = 0;
    const { audio, tracks } = await probe(video);
    assert.deepEqual([tracks.of, tracks.heard.map(({ track }) => track), audio.several.length], [2, [1, 2], 2]);
    assert.equal(calls.filter((args) => args.join(" ").endsWith("-frames:a 1 -f null -")).length, 2);
  } finally {
    untold = false;
  }
});

test("each of several tracks is read from an input of its own", async () => {
  const video = two("inputs.mp4");
  const { start } = await probe(video);
  calls.length = 0;
  await decode(video, { timeline: start, onChunk: () => {} });
  const [first] = calls;
  assert.equal(first.filter((word) => word === "-i").length, 2);
  assert.deepEqual([...first[first.indexOf("-filter_complex") + 1].matchAll(/\[(\d+:\d+)\]/g)].map((m) => m[1]), ["0:1", "1:2"]);
});

test("a file that says nothing of its tracks gives the first, and both where --sound-tracks asks", () => {
  const video = two("two.mkv");
  const plain = fit(video);
  alone(plain.file, SYSTEM, VOICE);
  assert.match(plain.notes[0], /mix\.mp4 has one of them, 1 \(stereo\)\./);
  both(fit(video, { "sound-tracks": "1,2" }, "mkv-both").file);
  const stream = path.join(dir, "two.ts");
  ffmpeg(["-i", video, "-map", "0", "-c", "copy", stream]);
  both(fit(stream, { "sound-tracks": "1, 2" }, "ts-both").file);
  alone(fit(stream, { "sound-tracks": "2" }, "ts-second").file, VOICE, SYSTEM);
});

test("a track that holds nothing is said to, and the others are in mix.mp4", () => {
  const video = path.join(dir, "hollow.mkv");
  ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=160x90:r=10:d=4", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo,atrim=end_sample=0", "-f", "lavfi", "-i", "sine=f=1000:r=44100:d=4", "-map", "0:v", "-map", "1:a", "-map", "2:a", ...ENCODE, "-c:a", "aac", video]);
  const { file, notes } = fit(video, { "sound-tracks": "1,2" });
  assert.ok(level(file, VOICE) > 0.05, String(level(file, VOICE)));
  assert.deepEqual(notes, ["Sound track 1 of the video holds nothing.", "mix.mp4 has the video's sound track 2 (mono), as --sound-tracks says."]);
  // The first alone, by the rule: there is no sound to mix.
  const first = fit(video, {}, "hollow-first");
  assert.deepEqual(first.notes, ["Sound track 1 of the video holds nothing. For another give its number, as --sound-tracks 2."]);
  const refused = runParams({ command: "clean", voice: video, out: path.join(dir, "clean-hollow") });
  assert.equal(refused.status, 2, refused.stderr);
  assert.match(refused.stderr, /ffprobe finds no sound in hollow\.mkv\. Sound track 1 of its 2 was read: for another give its number, as --sound-tracks 2/);
  // An MP4 as a recorder leaves it that opened both and got the voice alone.
  const recorded = path.join(dir, "hollow.mp4");
  ffmpeg(["-i", video, "-map", "0", "-c", "copy", "-disposition:a", "default", "-movflags", "+empty_moov+frag_keyframe", recorded]);
  const by = fit(recorded, {}, "hollow-mp4");
  assert.ok(level(by.file, VOICE) > 0.05);
  assert.deepEqual(by.notes, ["Sound track 1 of the video holds nothing.", "The video has 2 sound tracks, and mix.mp4 has one of them, 2 (mono)."]);
});

// A voice at 44.1 kHz in one channel that begins `late` seconds after the
// picture, beside a quiet tone, as two tracks of `name`, and mixed into one as
// `<name>-mixed.mov`.
function spoken(name, { late = 0, seconds = 6, picture = 6, on = [true, true], pictured = true } = {}) {
  const voice = take(`${name}.wav`, { seconds, spans: [[0.4, 1.8], [2.4, 3.9], [4.5, 5.6]], rate: 44100, noise: 0.0004 });
  const make = (file, inputs, maps) => ffmpeg([...(pictured ? ["-f", "lavfi", "-i", `testsrc2=s=160x90:r=10:d=${picture}`] : []), ...inputs, ...maps, ...(pictured ? ENCODE : []), "-c:a", "pcm_s24le", file]);
  const at = pictured ? 1 : 0;
  const head = pictured ? ["-map", "0:v"] : [];
  const tone = ["-f", "lavfi", "-i", `aevalsrc=0.02*sin(2*PI*300*t)|0.02*sin(2*PI*300*t):s=48000:d=${picture}`];
  const files = [path.join(dir, `${name}.mov`), path.join(dir, `${name}-mixed.mov`)];
  make(files[0], [...tone, "-itsoffset", String(late), "-i", voice], [...head, "-map", `${at}:a`, "-map", `${at + 1}:a`, "-disposition:a:0", on[0] ? "default" : "0", "-disposition:a:1", on[1] ? "default" : "0"]);
  // amix takes a half of each of two, which volume gives back.
  const lasts = Math.max(picture, late + seconds);
  make(files[1], [...tone, "-i", voice], ["-filter_complex", `[${at + 1}:a]aresample=48000,adelay=${late * 1000},pan=stereo|c0=c0|c1=c0,apad,atrim=end=${lasts}[v];[${at}:a]apad,atrim=end=${lasts}[t];[t][v]amix=inputs=2,volume=2[a]`, ...head, "-map", "[a]"]);
  return files;
}
// How far under a sound the difference of two reads of it is, in dB.
function under(a, b) {
  const n = Math.min(a.length, b.length);
  let [e, d] = [0, 0];
  for (let i = 0; i < n; i++) {
    e += a[i] * a[i];
    d += (a[i] - b[i]) * (a[i] - b[i]);
  }
  return 10 * Math.log10(e / (d + 1e-20));
}

test("a clean of a video with a voice on a track of its own is that of the video with both mixed into one, also where the voice begins later and goes on past the picture", async () => {
  const [apart, mixed] = spoken("later-voice", { late: 1.5 });
  const [one, other] = [clean(apart), clean(mixed)];
  assert.match(one.notes[0], /^The video has 2 sound tracks, and both play together: 1 \(stereo, -\d+\.\d LUFS\) and 2 \(mono, -\d+\.\d LUFS\)\. clean\.mp4 has them as one\./);
  assert.deepEqual(other.notes, []);
  assert.deepEqual([one.report.channels.input, one.report.channels.sampleRate], [2, 48000]);
  for (const { report } of [one, other]) assert.ok(Math.abs(report.length.after - 7.5) < 0.03, String(report.length.after));
  const [a, b] = await Promise.all([one, other].map(({ file }) => decodeAll(file)));
  assert.ok(under(a, b) > 40, `${under(a, b).toFixed(1)} dB`);
  // And the video itself as the voice of a fit on it.
  const again = fit(apart, { voice: apart, cues: "0" }, "own-voice");
  assert.match(again.notes[0], /both play together: .*\. The voice was read from them as one\. For one alone give its number, as --sound-tracks 2\.$/);
  const second = fit(apart, { voice: apart, cues: "0", "sound-tracks": 2 }, "own-voice-2");
  assert.deepEqual(second.notes, ["The voice was read from the video's sound track 2 (mono), as --sound-tracks says."]);
});

test("a recording with two tracks and no picture, or a still one, is read from its earliest track on, and a voice given beside the video goes by the rule alone", async () => {
  const [apart] = spoken("no-picture", { pictured: false });
  const one = clean(apart);
  assert.match(one.notes[0], /^The recording has 2 sound tracks, and both play together: .*\. voice\.wav has them as one\./);
  // One picture over both: clean cuts such a one as a recording.
  const still = path.join(dir, "still.mkv");
  ffmpeg(["-f", "lavfi", "-i", "color=c=navy:s=160x90:r=1:d=1", "-itsoffset", "1", "-i", apart, "-map", "0:v", "-map", "1:a", ...ENCODE, "-c:a", "pcm_s24le", still]);
  const over = clean(still, { "sound-tracks": "1,2" });
  assert.match(over.notes[0], /^clean\.mp4 has the video's sound tracks 1 \(stereo, -\d+\.\d LUFS\) and 2 \(mono, -\d+\.\d LUFS\) as one, as --sound-tracks says\.$/);
  for (const { report } of [one, over]) assert.ok(Math.abs(report.length.before - 6) < 0.05, String(report.length.before));
  assert.ok(under(await decodeAll(one.file), await decodeAll(over.file)) > 40, "the still's sound is not that of the recording");
  const beside = fit(two("plain.mp4", { on: [true, false] }), { voice: apart, "sound-tracks": 2 }, "beside");
  assert.match(beside.notes[0], /^no-picture\.mov has 2 sound tracks, and both play together: .*\. The voice was read from them as one\. For one alone clean it first with --sound-tracks 2\.$/);
  assert.equal(beside.notes[1], "mix.mp4 has the video's sound track 2 (mono), as --sound-tracks says.");
});

test("a stretch of several tracks read by itself is that stretch of the whole read, also where one of them has ended or not begun", async () => {
  const film = two("long.mp4", { picture: 16, begins: 2, lasts: 3 });
  const recording = path.join(dir, "long.m4a");
  ffmpeg(["-itsoffset", "1.5", "-i", film, "-i", film, "-map", "0:a:0", "-map", "1:a:1", "-c", "copy", "-disposition:a", "default", recording]);
  const stream = path.join(dir, "long.ts");
  ffmpeg(["-i", film, "-map", "0", "-c", "copy", stream]);
  const matroska = path.join(dir, "long.mkv");
  ffmpeg(["-i", film, "-map", "0", "-c", "copy", matroska]);
  for (const file of [film, recording, stream, matroska]) {
    const info = await probe(file, { tracks: [0, 1] });
    assert.equal(info.audio.several.length, 2, file);
    const how = { channels: 2, timeline: info.video ? info.start : false };
    const whole = await decodeAll(file, how);
    assert.ok(Math.abs(whole.length / 96000 - 16) < 0.1, `${file}: ${whole.length / 96000}`);
    for (const seek of [0.5, 4.5, 7, 11.25]) {
      const part = await decodeAll(file, { ...how, seek, length: 0.75 });
      assert.equal(part.length, 72000, `${file} at ${seek}`);
      // A Matroska counts in milliseconds, so a read from the middle of one can
      // lie half of one, 24 samples, beside the whole one, and a track at 44.1 kHz
      // a part of a sample, which is 18 dB under a tone of 1000 Hz at most.
      const from = Math.round(seek * 48000);
      const beside = Array.from({ length: 49 }, (_, n) => from + n - 24).map((n) => under(whole.slice(n * 2, n * 2 + part.length), part));
      assert.ok(Math.max(...beside) > 17, `${file} at ${seek}: ${Math.max(...beside).toFixed(1)} dB`);
    }
    for (const most of ["until", "length"]) assert.equal((await decodeAll(file, { ...how, [most]: 1 })).length, 96000, `${file} by ${most}`);
  }
});

test("a gap of several tracks is where none of them holds sound", async () => {
  const film = two("gap.mp4", { first: 1.5, begins: 2.5, lasts: 1.5 });
  const info = await probe(film);
  const gaps = await soundGaps(film, info);
  assert.equal(gaps.length, 1, JSON.stringify(gaps));
  assert.ok(Math.abs(gaps[0].from - 1.5) < 0.06 && Math.abs(gaps[0].to - 2.5) < 0.06, JSON.stringify(gaps));
  const covered = two("covered.mp4", { begins: 1.5, lasts: 1 });
  assert.deepEqual(await soundGaps(covered, await probe(covered)), []);
});

test("a video with one sound track is read by the commands it always was, and one whose other track is silent by the same on its own", async () => {
  const film = two("alone.mp4", { peaks: [0, VOICE[1]] });
  const one = path.join(dir, "alone-one.mp4");
  ffmpeg(["-i", film, "-map", "0:v", "-map", "0:a:1", "-c", "copy", one]);
  const started = async (file) => {
    const info = await probe(file);
    calls.length = 0;
    await decode(file, { timeline: info.start, onChunk: () => {} });
    await decode(file, { seek: 1, length: 1, onChunk: () => {} });
    await soundGaps(file, info);
    return { info, args: calls.map((args) => args.map((a) => (a === path.resolve(file) ? "FILM" : a))) };
  };
  calls.length = 0;
  await probe(one);
  // What reads the sound to tell what the file is: its first frame alone.
  assert.deepEqual(calls.filter((args) => args.some((a) => /^0:a|^\[0:/.test(a))).map((args) => args.slice(args.indexOf("-map"))), [["-map", "0:a:0", "-frames:a", "1", "-f", "framecrc", "-"]]);
  const alone = await started(one);
  const opened = INPUT(one).map((a) => (a === one ? "FILM" : a));
  const out = ["-ac", "1", "-ar", "48000", "-c:a", "pcm_f32le", "-f", "f32le", "pipe:1"];
  assert.deepEqual(alone.args.slice(0, 3), [
    ["-hide_banner", "-nostdin", "-v", "error", "-copyts", ...opened, "-map", "0:a:0", "-vn", "-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1", "-af", "asetpts=PTS-0.000000/TB", "-c:a", "pcm_f32le", "-f", "matroska", "pipe:1"],
    ["-hide_banner", "-v", "error", "-copyts", "-f", "matroska", "-i", "pipe:0", "-map", "0:a:0", "-af", TIMELINE, ...out],
    ["-hide_banner", "-nostdin", "-v", "error", "-t", "2.000000", ...opened, "-map", "0:a:0", "-vn", "-sn", "-dn", "-af", "atrim=start=1.000000:end=2.000000,asetpts=PTS-STARTPTS", ...out],
  ]);
  const beside = await started(film);
  assert.deepEqual(beside.args.map((args) => args.map((a, i) => (args[i - 1] !== "pipe:0" && a === "0:a:1" ? "0:a:0" : a === "a:1" ? "a:0" : a))), alone.args);
  assert.ok(beside.args.some((args) => args.includes("0:a:1")) && beside.args.some((args) => args.includes("a:1")));
});

test("a check says which tracks it read, and the runs it gives read the same", () => {
  const [video] = spoken("checked", { on: [true, false] });
  const check = (more, name) => {
    const out = path.join(dir, `check-${name}`);
    const r = runParams({ command: "check", voice: video, out, lufs: -5, ...more });
    assert.ok([0, 1].includes(r.status), r.stderr);
    return { said: r.stdout, report: read(path.join(out, "check.json")), text: fs.readFileSync(path.join(out, "CHECK.md"), "utf8") };
  };
  const first = check({}, "first");
  assert.match(first.said, /note {2}The video has 2 sound tracks, and the check read one of them, 1 \(stereo\)\. For another give its number, as --sound-tracks 2, or --sound-tracks 1,2 for two as one\./);
  assert.equal(first.report.audio.channels, 2);
  const second = check({ "sound-tracks": 2 }, "second");
  assert.match(second.said, /note {2}The check read the video's sound track 2 \(mono\), as --sound-tracks says\./);
  assert.deepEqual([second.report.audio.channels, second.report.audio.sampleRate, second.report.soundTracks], [1, 44100, "2"]);
  assert.match(second.text, /"command": ?"clean", ?"voice": ?"[^"]*checked\.mov", ?"sound-tracks": ?"2"/);
  // The clean and the fit that made what is checked, each given again: the
  // tone under the voice is read as its room, and the fit is not that loud.
  const cleaned = clean(video, { "sound-tracks": "1,2", skip: "denoise" }, "checked-clean");
  assert.equal(cleaned.report.settings.soundTracks, "1,2");
  assert.match(check({ voice: cleaned.file, lufs: undefined }, "of-clean").text, /"command": ?"clean", ?"voice": ?"[^"]*checked\.mov", ?"sound-tracks": ?"1,2"/);
  const laid = fit(video, { voice: path.join(dir, "checked.wav"), cues: "0,2,4", "sound-tracks": 2 }, "checked-fit");
  assert.match(check({ voice: path.join(laid.out, "voice.wav"), lufs: -12 }, "of-fit").text, /Run the fit `\{[^`]*"sound-tracks": ?"2"/);
  const silent = runParams({ command: "clean", voice: two("no-voice.mp4", { peaks: [0, 0.2], on: [true, false] }), out: path.join(dir, "clean-no-voice") });
  assert.equal(silent.status, 1);
  assert.match(silent.stderr, /no-voice\.mp4 holds no voice: .*\. Sound track 1 of its 2 was read: for another give its number, as --sound-tracks 2/);
});

// A recording of 12 seconds with speech on its second track and the computer's sound on
// its first, in two channels unless `sides` says one: a tone under all of it, or one that
// only sounds while nobody speaks.
const SAID = [[0.6, 2.4], [3.2, 5.1], [6.2, 8.4], [9.3, 11.2]];
function narrated(name, { peak = 0.06, spans = SAID, hz = 330, more = [], codec = ["-c:a", "aac", "-b:a", "192k"], gate = "1", seed = 41, sides = 2 } = {}) {
  const wav = path.join(dir, `${name}.voice.wav`);
  synth.wav(wav, [synth.voice(12, spans, { seed })]);
  const file = path.join(dir, name);
  ffmpeg([
    "-f", "lavfi", "-i", "testsrc2=s=160x90:r=10:d=12", "-f", "lavfi", "-i", `aevalsrc='${Array(sides).fill(`${peak}*sin(2*PI*${hz}*t)*${gate}`).join("|")}':s=48000:d=12`, "-i", wav, ...more.flatMap((other) => ["-i", other]),
    "-map", "0:v", "-map", "1:a", "-map", "2:a", ...more.flatMap((_, n) => ["-map", `${n + 3}:a`]), ...ENCODE, ...codec, "-disposition:a", "default", file,
  ]);
  return { file, wav };
}
// The loudest a file gets between two of its seconds, in dB.
function peakOf(file, from, to) {
  const x = samples.get(file) || (level(file, SYSTEM, 0, 1), samples.get(file));
  let top = 0;
  for (let i = Math.round(from * 48000) * 2; i < Math.round(to * 48000) * 2; i++) top = Math.max(top, Math.abs(x[i]));
  return db(top);
}
// A voice's lines laid again two seconds after they were said: where the third was, nothing is laid.
const AGAIN = "0.6,8.6,10.4";
const warned = (report) => report.warnings.filter((text) => /sound track|own sound/.test(text));

test("the sound under a video is written by the coder ffmpeg took before 9.1, whose own can code one frame for ever where a voice begins after silence", async () => {
  const { file, wav } = narrated("coder.mp4");
  const from = calls.length;
  await lib("mux").mux(file, wav, path.join(dir, "coder-out.mp4"), { seconds: 12 });
  const written = calls.slice(from).filter((args) => args.includes("aac"));
  assert.ok(written.length > 0);
  for (const args of written) assert.deepEqual(args.slice(args.indexOf("aac"), args.indexOf("aac") + 4), ["aac", "-aac_coder", "twoloop", "-b:a"]);
});

test("a voice cleaned from one of a video's sound tracks is heard once: that track is left out of the mix, and the others stay under the lines", () => {
  // The tone under all of the voice, and one that sounds while nobody speaks.
  for (const [name, more] of [["mic.mp4", {}], ["mic-between.mp4", { peak: 0.3, gate: "gt(sin(2*PI*t/3)\\,0.9)" }]]) {
    const { file: video } = narrated(name, more);
    const { file: voice } = clean(video, { "sound-tracks": 2 }, `${name}-2`);
    const { file, report } = fit(video, { voice, cues: "7", lead: 0 }, name);
    assert.deepEqual(warned(report).map((text) => text.replace(/-\d+\.\d LUFS/, "- LUFS")), [`The voice comes from sound track 2 of ${name}, so that track is left out of the mix and the voice is not heard twice. Sound track 1 (stereo, - LUFS) stays, ducked 10 dB under each line. --video-sound duck keeps them all.`]);
    assert.equal(report.source.fromVideo, false);
    assert.deepEqual(report.videoSound.voiceTracks, [2]);
    // Before the first line there is the computer's sound alone, as loud as in the video.
    if (name === "mic.mp4") {
      const said = peakOf(file, 0.8, 2.2);
      assert.ok(said < db(0.06) + 1.5, `the old narration is there, ${said.toFixed(1)} dB`);
      assert.ok(Math.abs(db(level(file, [330], 0.8, 2.2)) - db(0.06)) < 0.6, "the computer's sound is not");
    }
  }
});

test("a track of one channel that stays where the voice's track is left out is as loud as in the video, and the warning and the note say the same of it", () => {
  const { file: video } = narrated("mic-mono.mp4", { sides: 1 });
  const { file: voice } = clean(video, { "sound-tracks": 2 }, "mic-mono-2");
  const { file, report } = fit(video, { voice, cues: "7", lead: 0 }, "mic-mono");
  const said = /Sound track 1 \(mono, (-\d+\.\d) LUFS\) stays/.exec(warned(report)[0]);
  assert.ok(said, warned(report)[0]);
  assert.ok(Math.abs(report.videoSound.loudness - Number(said[1])) < 0.3, `${report.videoSound.loudness} and ${said[1]} LUFS`);
  for (const side of [0, 1]) assert.ok(Math.abs(db(level(file, [330], 0.8, 2.2, side)) - db(0.06)) < 0.6, `${db(level(file, [330], 0.8, 2.2, side)).toFixed(1)} dB on side ${side}`);
});

test("a voice made from all of a video's sound tracks as one leaves them all out, and one that comes from none keeps them all", () => {
  const { file: video } = narrated("mic-both.mp4", { peak: 0.04 });
  const { file: voice } = clean(video, {}, "mic-both-1");
  const { report } = fit(video, { voice, cues: "0", lead: 0 }, "mic-both");
  assert.equal(report.source.fromVideo, true, report.warnings.join(" "));
  assert.equal(report.videoSound.left, true);
  // Another voice.
  const other = take("other.wav", { seconds: 5, spans: [[0.4, 2.1], [2.9, 4.6]], seed: 77 });
  const kept = fit(video, { voice: other, cues: "1" }, "mic-other");
  assert.deepEqual(warned(kept.report), []);
  assert.equal(kept.report.videoSound.voiceTracks, undefined);
  assert.match(kept.notes[0], /mix\.mp4 has them as one/);
});

test("a voice that is part of what one of the tracks holds stays with it in the mix, and the warning names the number that leaves it out", () => {
  const { file: video } = narrated("mic-part.mp4");
  const { file: voice } = clean(video, { "sound-tracks": 2 }, "mic-part-2");
  const whole = path.join(dir, "mic-first.wav");
  ffmpeg(["-i", voice, "-t", "2.9", whole]);
  const { report } = fit(video, { voice: whole, cues: "7" }, "mic-part");
  assert.match(warned(report)[0], /^The voice comes from sound track 2 of mic-part\.mp4, which holds more than the voice: \d+ % of what is heard in it is not in the voice\. It stays in the mix, ducked 10 dB under each line, so what the two share is heard twice; --sound-tracks 1 leaves it out\.$/);
  // A microphone switched off halfway, beside a track that has all of the voice.
  const both = path.join(dir, "mic-twice.mp4");
  ffmpeg(["-i", video, "-filter_complex", "[0:a:1]asplit[all][half];[half]afade=t=out:st=5.3:d=0.1[mic]", "-map", "0:v", "-map", "[all]", "-map", "[mic]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-disposition:a", "default", both]);
  const half = clean(both, { "sound-tracks": 2 }, "mic-twice-2").file;
  const twice = fit(both, { voice: half, cues: "0" }, "mic-twice").report;
  assert.deepEqual(twice.videoSound.voiceTracks, [2], twice.warnings.join(" "));
  assert.match(warned(twice)[0], /^The voice comes from sound track 2 of mic-twice\.mp4, so that track is left out of the mix\. Sound track 1 \(mono, -\d+\.\d LUFS\) stays, ducked 10 dB under each line\. /);
  assert.match(warned(twice)[1], /^The voice is in sound track 1 of mic-twice\.mp4 too, which holds more than the voice: \d+ % of what is heard in it is not in the voice\. It stays in the mix, ducked 10 dB under each line, so what the two share is heard twice; --video-sound drop leaves it out\.$/);
});

test("tracks that go over full scale together are not clipped, and one that is clipped is named", () => {
  // Each is under full scale, and the two together over it.
  const { file: sum } = narrated("sum.mov", { peak: 0.6, codec: ["-c:a", "pcm_s16le"] });
  const check = (video, more = {}) => {
    const out = path.join(dir, `check-${path.basename(video)}${more["sound-tracks"] || ""}`);
    const r = runParams({ command: "check", voice: video, out, json: true, ...more });
    assert.ok([0, 1].includes(r.status), r.stderr);
    return { report: read(path.join(out, "check.json")), text: fs.readFileSync(path.join(out, "CHECK.md"), "utf8") };
  };
  const summed = check(sum);
  assert.ok(summed.report.audio.truePeak > 0, JSON.stringify(summed.report.audio));
  assert.equal(summed.report.audio.clipping.places, 0, JSON.stringify(summed.report.audio.clipping));
  assert.doesNotMatch(summed.text, /tops of those waves/);
  // The second track's own tops are cut flat.
  const flat = path.join(dir, "flat.wav");
  const x = synth.voice(12, SAID, { seed: 41 }).map((v) => Math.max(-0.4, Math.min(0.4, v * 2)));
  synth.wav(flat, [x]);
  const video = path.join(dir, "flat.mov");
  ffmpeg(["-i", narrated("soft.mov", { peak: 0.03, codec: ["-c:a", "pcm_s16le"] }).file, "-i", flat, "-map", "0:v", "-map", "0:a:0", "-map", "1:a", "-c:v", "copy", "-c:a", "pcm_s16le", "-disposition:a", "default", video]);
  const clipped = check(video);
  const second = check(video, { "sound-tracks": 2 });
  assert.ok(second.report.audio.clipping.places > 5, JSON.stringify(second.report.audio.clipping));
  assert.equal(clipped.report.audio.clipping.places, second.report.audio.clipping.places);
  assert.deepEqual(clipped.report.audio.clipping.tracks, [2]);
  assert.deepEqual(clipped.report.audio.clipping.first, second.report.audio.clipping.first);
  assert.match(clipped.text, /clipped in \d+ places \(first at [^)]*, in sound track 2\)/);
  assert.equal(clean(video, {}, "flat").report.clipping.tracks[0], 2);
});

test("--sound-tracks is refused where it names no track the video has, and for a fit with no video, and a dry run says it", () => {
  const video = two("few.mp4");
  const mute = path.join(dir, "mute.mp4");
  ffmpeg(["-i", video, "-map", "0:v", "-c", "copy", mute]);
  const plain = path.join(dir, "plain-one.mp4");
  ffmpeg(["-i", video, "-map", "0:v", "-map", "0:a:0", "-c", "copy", plain]);
  const refused = (params, words) => {
    for (const more of [{}, { "dry-run": true }]) {
      const r = runParams({ voice: LINE, cues: "0", video, out: path.join(dir, "refused"), ...params, ...more });
      assert.equal(r.status, 2, r.stdout + r.stderr);
      assert.ok(r.stderr.includes(words), r.stderr);
    }
  };
  for (const given of ["mic", "0", 0, 1.5, "1-2", "1,,2", [], ["1", null], true, { a: 1 }, 100]) refused({ "sound-tracks": given }, "--sound-tracks takes the numbers of the video's sound tracks, counted from 1, such as 2 or 1,2");
  refused({ "sound-tracks": 3 }, "--sound-tracks asks for 3, and few.mp4 has 2 sound tracks");
  refused({ "sound-tracks": "1,3,4" }, "--sound-tracks asks for 3 and 4, and few.mp4 has 2 sound tracks");
  refused({ "sound-tracks": 2, video: plain }, "--sound-tracks asks for 2, and plain-one.mp4 has one sound track");
  refused({ "sound-tracks": 1, video: mute }, "--sound-tracks asks for 1, and mute.mp4 has no sound track");
  // A track in a form no ffmpeg reads, as an iPhone writes one for headphones. Its
  // box of AAC's own goes with its name, as ffmpeg 9.1 else reads it by that one.
  const phone = path.join(dir, "phone.mp4");
  const bytes = fs.readFileSync(video);
  const second = bytes.lastIndexOf("mp4a");
  bytes.write("zqzq", bytes.indexOf("esds", second), "latin1");
  bytes.write("mhm1", second, "latin1");
  fs.writeFileSync(phone, bytes);
  refused({ "sound-tracks": "1,2", video: phone }, "--sound-tracks asks for 2, which this ffmpeg does not read in phone.mp4");
  refused({ "sound-tracks": 1, video: undefined }, "--sound-tracks takes sound tracks of the video the voice goes on, and this fit has none");
  for (const command of ["clean", "check"]) refused({ command, voice: video, cues: undefined, video: undefined, "sound-tracks": 3 }, "--sound-tracks asks for 3, and few.mp4 has 2 sound tracks");
  const dry = runParams({ voice: LINE, cues: "0", video, "sound-tracks": [2, 1], "dry-run": true, json: true });
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(JSON.parse(dry.stdout).settings.soundTracks, "1,2");
});
