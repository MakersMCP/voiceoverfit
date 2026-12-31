"use strict";

// The picture of a video that is cut (lib/picture.js): which frames stay and
// where, at what rate and size and in which colors, and how it is encoded.
// The films are painted here, frame by frame, so a test reads in the finished
// file which frame of the film each of its frames is.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { dir, ffmpeg, ffmpegOneOf, run, read, take } = require("./helpers");
const synth = require("./synth");
const { gridOf, cutPicture, graphLength, rateOf, busiestOf } = require("../skills/voiceoverfit/scripts/lib/picture");
const { claim, stage } = require("../skills/voiceoverfit/scripts/lib/out");
const media = require("../skills/voiceoverfit/scripts/lib/media");
const { probe, decode } = require("../skills/voiceoverfit/scripts/lib/ffmpeg");
const { toPlain, tableOf, tableName } = require("../skills/voiceoverfit/scripts/lib/hdr");
const { COMMAND } = require("../skills/voiceoverfit/scripts/lib/players");
const { statedEnd } = require("../skills/voiceoverfit/scripts/lib/tracks");
const { asNine } = require("./fixtures/nine");

const range = (n) => Array.from({ length: n }, (_, i) => i);

// Every frame with the time it has, none left out or shown again: ffmpeg 5.1
// has -fps_mode, 4.4 -vsync, which 9 has no more.
const EACH = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=s=16x16:d=0.1", "-fps_mode", "passthrough", "-f", "null", "-"]).status === 0 ? ["-fps_mode", "passthrough"] : ["-vsync", "0"];

// A frame's number as sixteen bars side by side, light where its bit is 1.
const [W, H] = [160, 90];
const numbered = (i, y) => {
  for (let b = 0; b < 16; b++) y.fill((i >> b) & 1 ? 200 : 40, b * 10, b * 10 + 10);
  for (let r = 1; r < H; r++) y.copyWithin(r * W, 0, W);
};

// A film of `n` frames, `rate` of them a second as ffmpeg takes it, each
// painted by `paint(i, y, u, v)` into its three planes, the colors of which
// come in gray. `input` are ffmpeg's options before the frames and `output`
// those after them. Near lossless, so what is painted is what is read.
function film(name, { width = W, height = H, rate = "30", n, paint = numbered, input = [], output = [] }) {
  const file = path.join(dir, name);
  const size = width * height;
  const all = Buffer.alloc(((size * 3) / 2) * n, 128);
  for (let i = 0; i < n; i++) {
    const at = (i * size * 3) / 2;
    paint(i, all.subarray(at, at + size), all.subarray(at + size, at + (size * 5) / 4), all.subarray(at + (size * 5) / 4, at + (size * 3) / 2));
  }
  const args = ["-v", "error", "-y", ...input, "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", `${width}x${height}`, "-framerate", rate, "-i", "pipe:0", "-c:v", "libx264", "-preset", "veryfast", "-qp", "4", "-g", "30", ...output, file];
  const r = spawnSync("ffmpeg", args, { input: all, timeout: 120000, maxBuffer: 1 << 26 });
  assert.equal(r.status, 0, `ffmpeg ${args.join(" ")}\n${r.stderr}`);
  return file;
}
// A sound of `seconds` before the frames, as the film's first input, and the
// two as one file.
const tone = (seconds) => ["-f", "lavfi", "-i", `sine=f=330:r=48000:d=${seconds}`];
const BOTH = ["-map", "1:v", "-map", "0:a"];
const AAC = [...BOTH, "-c:a", "aac", "-b:a", "64k"];
const PCM = [...BOTH, "-c:a", "pcm_s16le"];

// The numbers of a file's frames, in order.
function numbers(file) {
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-map", "0:v:0", "-vf", "scale=16:1:flags=area,format=gray", ...EACH, "-f", "rawvideo", "-"], { maxBuffer: 1 << 28 });
  assert.equal(r.status, 0, String(r.stderr));
  return range(r.stdout.length / 16).map((k) => range(16).reduce((sum, b) => sum + (r.stdout[k * 16 + b] > 120 ? 2 ** b : 0), 0));
}

// What ffprobe says of a file's picture, and its packets by their times.
function pictureOf(file) {
  const r = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_streams", "-show_packets", "-show_format", "-of", "json", file], { encoding: "utf8", maxBuffer: 1 << 28 });
  assert.equal(r.status, 0, r.stderr);
  const { streams, packets, format } = JSON.parse(r.stdout);
  return { ...streams[0], format, packets: packets.sort((a, b) => a.pts - b.pts) };
}

// The picture of a film cut by its module, in a folder of its own, where
// nothing but the finished file is left: what it gives back, the film's
// probe and grid, and the file.
async function cut(file, cuts, { grid: change = (g) => g, name = "picture.mp4" } = {}) {
  const work = fs.mkdtempSync(path.join(dir, "work-"));
  const out = path.join(work, name);
  const info = await probe(file);
  const grid = change(await gridOf(file, info));
  const said = [];
  const made = await cutPicture(file, info, { cuts, grid, out, work, log: (line) => said.push(line) });
  assert.deepEqual(fs.readdirSync(work), [name]);
  return { ...made, info, grid, out, said };
}

// Films whose frames lie on the border between two places of the grid, or
// near it.
const TIMED = ["-enc_time_base", "1:1000", ...EACH];
const HARD = [
  // Matroska counts in milliseconds and puts AAC's lead in, 21 ms, before
  // the picture, half a frame, which ffprobe counts as sound before 9.0. The
  // times of the first two of a film with B-frames ffmpeg 4.4 writes without it.
  ["24 in Matroska with AAC", { name: "n24.mkv", rate: "24", n: 120, input: tone(5), output: [...AAC, "-bf", "0"] }],
  ["23.976 in Matroska with AAC", { name: "n23976.mkv", rate: "24000/1001", n: 120, input: tone(5), output: [...AAC, "-bf", "0"] }],
  ["24, half a frame after the sound", { name: "n24-half.mkv", rate: "24", n: 120, input: tone(5), output: [...PCM, "-vf", "settb=1/1000,setpts='N*1000/24+21.5'", ...TIMED] }],
  ["60, off by 2 ms, 7 ms after the sound", { name: "n60.mkv", rate: "60", n: 300, input: tone(5), output: [...PCM, "-vf", "settb=1/1000,setpts='N*1000/60+7+1.9*sin(1.7*N)'", ...TIMED] }],
  ["60, off by 2 ms, 7 ms after AAC's lead in", { name: "n60-aac.mkv", rate: "60", n: 300, input: tone(5), output: [...AAC, "-bf", "0", "-vf", "settb=1/1000,setpts='N*1000/60+7+1.9*sin(1.7*N)'", ...TIMED] }],
  // One tick of its clock is one frame, a longer step than what is taken off
  // its times.
  ["25 counted in frames, three quarters of one after the sound", { name: "n25.mov", rate: "25", n: 125, input: ["-itsoffset", "0.01", ...tone(5)], output: [...PCM, "-vf", "setpts=PTS+1", "-video_track_timescale", "25", ...EACH] }],
  ["29.97 in MP4", { name: "n2997.mp4", rate: "30000/1001", n: 150 }],
  ["25 in MP4", { name: "n25.mp4", rate: "25", n: 125, input: tone(5), output: AAC }],
];
// How many places a film's first frame is held before its own, as its picture
// starts after the sound: one half way between two goes to the later.
const leadOf = ({ info, rate: [n, d] }) => Math.floor((info.video.offset * n) / d + 0.51);

test("with nothing cut every frame of a film is there once, in its order and a place of the grid after the one before it, the first from the start on, also where the film's times lie on the border between two places", async () => {
  for (const [name, how] of HARD) {
    const made = await cut(film(how.name, how), []);
    const count = leadOf(made) + how.n;
    assert.deepEqual(numbers(made.out), [...Array(leadOf(made)).fill(0), ...range(how.n)], name);
    assert.deepEqual([made.frames, made.grid.frames, made.encoder], [count, count, "libx264"], name);
    const [n, d] = made.rate;
    const { packets, time_base: base } = pictureOf(made.out);
    const [tn, td] = base.split("/").map(Number);
    assert.deepEqual(packets.map((p) => (p.pts * tn * n) / (td * d)), range(count), `${name}: a place apart, from 0 on`);
  }
});

test("exactly the frames of the cuts are gone, the rest in their order with no gap", async () => {
  const [, how] = HARD.find(([name]) => /half a frame/.test(name));
  const file = film(how.name, how);
  const all = [0, ...range(how.n)];
  const many = range(38).map((k) => [3 * k + 3, 3 * k + 4 + (k % 2)]);
  for (const cuts of [[[0, 2]], [[0, 1], [5, 9], [40, 41], [118, 121]], many]) {
    const made = await cut(file, cuts);
    const stay = all.filter((_, i) => !cuts.some(([a, b]) => i >= a && i < b));
    assert.deepEqual(numbers(made.out), stay);
    assert.equal(made.frames, stay.length);
    assert.ok(Math.abs(made.seconds - stay.length / 24) < 1e-9);
    assert.deepEqual(pictureOf(made.out).packets.map((p) => Math.round(Number(p.pts_time) * 24)), range(stay.length));
  }
});

// The times of `n` frames, `rate` of them a second, in whole milliseconds as
// Matroska and a browser write them, with about `still` seconds of no frame
// after each second of them. `late` is how much later than its time a frame
// comes, by its number, and `without` leaves some of them out.
const timesAt = (rate, { n = 600, still = 0, late = () => 0, without = () => false } = {}) =>
  range(n)
    .filter((i) => !without(i))
    .map((i) => Math.round(1000 * ((i + Math.round(still * rate) * Math.floor(i / rate + 1e-9)) / rate + late(i))) / 1000);

test("the grid has the picture's own rate, one over 60 a second divided and one under 24 multiplied by a whole number, and where the file states none the pace its frames have while they move", () => {
  for (const [what, base, average, times, wanted] of [
    ...["24000/1001", "24/1", "25/1", "30000/1001", "30/1", "48/1", "50/1", "60000/1001", "60/1"].map((r) => r.split("/").map(Number)).map((r) => [`${r}`, r, r, [], r]),
    ["a phone's, some frames short", [30, 1], [2951, 100], [], [30, 1]],
    ["120", [120, 1], [120, 1], [], [60, 1]],
    ["119.88", [120000, 1001], [120000, 1001], [], [60000, 1001]],
    ["119.88 in Matroska", [29011, 242], [29011, 242], [], [60000, 1001]],
    ["59.94 in Matroska", [19001, 317], [19001, 317], [], [60000, 1001]],
    ["144", [144, 1], [144, 1], [], [48, 1]],
    ["240", [240, 1], [240, 1], [], [60, 1]],
    ["100", [100, 1], [100, 1], [], [50, 1]],
    ["15", [15, 1], [15, 1], [], [30, 1]],
    ["12.5", [25, 2], [25, 2], [], [25, 1]],
    ["10", [10, 1], [10, 1], [], [30, 1]],
    ["5", [5, 1], [5, 1], [], [25, 1]],
    ["a slide every two seconds", [1, 2], [1, 2], [], [24, 1]],
    ["a browser's screen that stands still between", [1000, 1], null, timesAt(30, { still: 3 }), [30, 1]],
    ["the same in Matroska", [1000, 1], [1000, 1], timesAt(30, { still: 3 }), [30, 1]],
    ["a browser's whose frames come up to 11 ms late", [1000, 1], null, timesAt(30, { late: (i) => 0.003 * Math.sin(1.1 * i) + 0.004 * (i % 3) }), [30, 1]],
    ["a browser's of which every third frame is left out", [80, 1], null, timesAt(30, { late: (i) => 0.004 * Math.sin(2.1 * i), without: (i) => i % 3 === 1 }), [30, 1]],
    ["a phone's screen, of which most frames are left out", [60, 1], [21, 1], timesAt(60, { n: 1800, without: (i) => i % 7 > 1 || i % 11 === 3 }), [60, 1]],
    ["an hour of a camera whose clock is a little fast", [1000, 1], [27, 1], timesAt(30.003, { n: 100000, late: (i) => 0.003 * Math.sin(1.7 * i) }), [30, 1]],
    ["a phone's whose screen goes at 59.86", [60000, 1001], [38, 1], timesAt(59.86, { n: 6000, without: (i) => i % 5 === 2 || i % 7 === 3 }), [60000, 1001]],
    ["frames that follow no pace, two of them 4 ms apart", [1000, 1], [13, 1], [0, 0.004, ...range(300).slice(1).map((i) => i * 0.04 + 0.03 * ((i * 0.618034) % 1))], [48, 1]],
    ["a browser's of 60", [1000, 1], null, timesAt(60), [60, 1]],
    ["a browser's of 59.94", [1000, 1], null, timesAt(60 / 1.001), [60000, 1001]],
    ["a browser's of 23.976", [1000, 1], null, timesAt(24 / 1.001), [24000, 1001]],
    ["a browser's of 17", [1000, 1], null, timesAt(17), [34, 1]],
    ["two fields a frame", [50, 1], [25, 1], timesAt(25), [25, 1]],
    ["24 in a stream of 60", [60, 1], [24, 1], timesAt(24), [24, 1]],
    ["one of every four of 59.94, that stands still between", [60000, 1001], [9, 1], timesAt(15 / 1.001, { still: 2 }), [30000, 1001]],
    ["a raw DV's average on ffprobe 6", [25, 1], [60000, 1], [], [25, 1]],
    ["no time and no rate", [1000, 1], null, [], [30, 1]],
    ["no time and two rates", [50, 1], [25, 1], [], [50, 1]],
    ["no time and an average", null, [30000, 1001], [], [30000, 1001]],
    ["one frame", null, null, [0], [30, 1]],
    ["two an hour apart", null, null, [0, 3600], [24000, 1001]],
  ]) {
    assert.deepEqual(rateOf(base, average, times), wanted, what);
  }
});

// A file as a browser records it: nothing in it says how long a frame is
// (Matroska's DefaultDuration, made an element that says nothing).
function forgetsRate(file) {
  const bytes = fs.readFileSync(file);
  const at = bytes.indexOf(Buffer.from([0x23, 0xe3, 0x83]));
  assert.ok(at > 0 && at < 4000, "it says so once");
  const length = bytes[at + 3] & 0x7f;
  bytes.fill(0, at, at + 4 + length);
  bytes.writeUInt16BE(0xec80 | (length + 2), at);
  fs.writeFileSync(file, bytes);
  return file;
}

test("a film of any rate is on a grid it fits, each of its frames shown as long as before, or one of every two, three or four", async () => {
  const VP8 = ["-map", "0:a", "-map", "1:v", "-c:v", "libvpx", "-deadline", "realtime", "-cpu-used", "8", "-b:v", "1M", "-c:a", "libopus"];
  // It moves for a second and stands still for two, and its frames come up to
  // 11 ms late, so ffprobe finds no rate for it and says 1000.
  const moves = ["-vf", "settb=1/1000,setpts='(N+60*floor(N/30))*1000/30+3*sin(1.1*N)+4*mod(N,3)'", ...TIMED];
  const still = range(5 * 90 - 60).map((k) => 30 * Math.floor(k / 90) + Math.min(29, k % 90));
  for (const [name, how, rate, wanted] of [
    ["240", { rate: "240", n: 480 }, [60, 1], range(120).map((k) => 4 * k + 1)],
    ["144", { rate: "144", n: 288 }, [48, 1], range(96).map((k) => 3 * k + 1)],
    ["120", { rate: "120", n: 240 }, [60, 1], range(120).map((k) => 2 * k)],
    // ffmpeg reads raw frames at 119.88 as 120.
    ["119.88", { rate: "120", n: 240, output: ["-vf", "settb=1001/120000,setpts=N", "-enc_time_base", "1001:120000", ...EACH] }, [60000, 1001], range(120).map((k) => 2 * k)],
    ["15", { rate: "15", n: 60 }, [30, 1], range(120).map((k) => k >> 1)],
    ["12.5", { rate: "25/2", n: 50 }, [25, 1], range(100).map((k) => k >> 1)],
    ["10", { rate: "10", n: 40 }, [30, 1], range(120).map((k) => Math.floor(k / 3))],
    ["5", { rate: "5", n: 20 }, [25, 1], range(100).map((k) => Math.floor(k / 5))],
    ["a browser's WebM", { ext: "webm", n: 150, input: tone(20), output: [...VP8, ...moves] }, [30, 1], still],
    ["a browser's Matroska", { ext: "mkv", n: 150, input: tone(20), output: [...PCM, ...moves] }, [30, 1], still],
  ]) {
    const file = film(`rate-${name.replace(/[^0-9a-z]+/gi, "-")}.${how.ext || "mp4"}`, how);
    const made = await cut(how.ext ? forgetsRate(file) : file, []);
    assert.deepEqual(made.rate, rate, name);
    // Its first frame is held from the start to its own place.
    const first = Math.floor(((made.info.video.offset + made.grid.nudge) * rate[0]) / rate[1] + 0.5);
    assert.deepEqual(numbers(made.out).slice(first), wanted, name);
  }
});

test("the last frame is shown, also where nothing says how long it is and where it comes close after the one before it", async () => {
  // Where ffmpeg takes the last frame's own time for the end of the picture, or
  // the little time between the last two for its length, no more of it is left
  // than its time.
  for (const [name, at] of [
    ["at its place", "N*1000/30"],
    ["4 ms after the one before it", "if(eq(N,46),45*1000/30+4,N*1000/30)"],
    ["before its place", "N*1000/30+4.5*sin(1.1*N)+4.5*sin(2.3*N)"],
    ["two seconds after the one before it", "(N+60*gte(N,46))*1000/30"],
  ]) {
    const file = forgetsRate(film(`last-${name.replace(/[^0-9a-z]+/g, "-")}.mkv`, { n: 47, input: tone(6), output: [...PCM, "-bf", "0", "-vf", `settb=1/1000,setpts='${at}'`, ...TIMED] }));
    const made = await cut(file, []);
    const [n, d] = made.rate;
    const places = pictureOf(file).packets.map((p) => Math.floor(((Number(p.pts_time) + made.grid.nudge) * n) / d + 0.5));
    assert.deepEqual(numbers(made.out), range(made.grid.frames).map((k) => places.filter((p) => p <= k).length - 1), name);
    assert.equal(numbers(made.out).at(-1), 46, name);
  }
});

// Gives a Matroska or a WebM the length a web app writes into a browser's
// recording once it is over, in seconds, and takes out what ffmpeg alone adds,
// a stream's own and its name as what wrote the file.
function saysLength(file, seconds) {
  const bytes = fs.readFileSync(file);
  const at = bytes.indexOf(Buffer.from([0x44, 0x89, 0x88]));
  assert.ok(at > 0 && at < 4000, "it says how long it is near its start");
  bytes.writeDoubleBE(seconds * 1000, at + 3);
  for (const word of ["DURATION", "Lavf"]) for (let i = bytes.indexOf(word); i >= 0; i = bytes.indexOf(word)) bytes.write("X", i);
  fs.writeFileSync(file, bytes);
  return file;
}

// What a browser records of a page: a frame where something moved, here 97 of them 64 to 86
// ms apart, under a voice, in a file that names no rate, with the length a web app wrote.
const UNEVEN = "N*70+10*mod(N,3)+7*mod(N,5)";
const PICTURED = ["-enc_time_base:v", "1:1000", ...EACH];
const page = (name, codec) => {
  const voice = take("page-voice.wav", { seconds: 7.5, spans: [[0.5, 3], [4, 6.5]], noise: 0.002 });
  return saysLength(forgetsRate(film(name, { n: 97, input: ["-i", voice], output: [...BOTH, ...codec, "-vf", `settb=1/1000,setpts='${UNEVEN}'`, ...PICTURED] })), 7.5);
};
const timesOf = (file) => pictureOf(file).packets.map((p) => Number(p.pts_time));

test("a picture that is encoded keeps each frame, and at its own time, as a browser records a page, whose file names no rate", () => {
  // ffmpeg 4.4 and 6.1 made a thousand frames a second of it.
  const file = page("page.webm", ["-c:v", "libvpx", "-deadline", "realtime", "-cpu-used", "8", "-b:v", "1M", "-c:a", "libopus"]);
  const out = path.join(dir, "page-clean");
  const r = run(["clean", file, "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  const made = path.join(out, "clean.mp4");
  assert.deepEqual(numbers(made), range(97));
  // The picture starts where it did, but for the few milliseconds Opus states before its sound.
  const [was, is] = [timesOf(file), timesOf(made)];
  const late = is[0] - was[0];
  assert.ok(Math.abs(late) < 0.03 && is.every((time, i) => Math.abs(time - was[i] - late) < 0.002), is.map((time, i) => Math.round(1000 * (time - was[i]))).join(" "));
  // And one at a steady rate of an editor, which an MP4 cannot hold either, stays at it.
  const steady = film("steady.mov", { n: 72, rate: "24000/1001", input: ["-i", take("page-voice.wav", { seconds: 7.5, spans: [[0.5, 3], [4, 6.5]], noise: 0.002 })], output: [...BOTH, "-c:v", "prores_ks", "-c:a", "pcm_s16le", "-t", "3"] });
  const other = path.join(dir, "steady-clean");
  assert.equal(run(["clean", steady, "--out", other]).status, 0);
  const plain = pictureOf(path.join(other, "clean.mp4"));
  assert.deepEqual([numbers(path.join(other, "clean.mp4")), plain.avg_frame_rate, plain.r_frame_rate], [range(72), "24000/1001", "24000/1001"]);
});

// The same of a page that stands still from 3 s on, of which Chrome writes a frame a second,
// while the voice speaks until 7.9 s: 36 frames, the last at 7.07 s, in a file that states
// neither its length nor that of its last frame.
const STILL = "if(lt(N,32),93*N,3070+1000*(N-31))";
const talk = (name, codec, sound = true) => {
  const voice = take("still-voice.wav", { seconds: 8, spans: [[0.4, 3], [3.8, 7.9]], noise: 0.002 });
  return forgetsRate(film(name, { n: 36, input: sound ? ["-i", voice] : [], output: [...(sound ? BOTH : ["-map", "0:v"]), ...codec, "-vf", `settb=1/1000,setpts='${STILL}'`, ...PICTURED] }));
};
// Where an MP4's last frame starts, and where the list of its edits ends its picture.
const lastOf = (file) => {
  const fd = fs.openSync(file);
  try {
    return { at: Number(pictureOf(file).packets.at(-1).pts_time), to: statedEnd(fd).until };
  } finally {
    fs.closeSync(fd);
  }
};
// How loud a file's sound is from one second to another, in dBFS.
const levelIn = (file, from, to) => Number(/RMS level dB: (-?[\d.]+|-inf)/.exec(spawnSync("ffmpeg", ["-hide_banner", "-i", file, "-vn", "-af", `atrim=${from}:${to},astats=measure_perchannel=none`, "-f", "null", "-"], { encoding: "utf8" }).stderr)[1]);

test("a browser's recording of a page that stands still at its end, while the voice goes on, keeps its last frames and the voice's last words in clean.mp4, the last frame held to the end of the sound", () => {
  for (const [name, codec, how] of [["still.mkv", ["-g", "250", "-bf", "0", "-c:a", "aac"], "copied"], ["still.webm", ["-c:v", "libvpx", "-deadline", "realtime", "-cpu-used", "8", "-b:v", "1M", "-c:a", "libopus"], "libx264"]]) {
    const file = saysLength(talk(name, codec), 8);
    const out = path.join(dir, `clean-${name}`);
    const r = run(["clean", file, "--out", out]);
    assert.equal(r.status, 0, r.stderr);
    const made = path.join(out, "clean.mp4");
    const { format } = pictureOf(made);
    assert.deepEqual([read(path.join(out, "clean.json")).video.picture, numbers(made)], [how, range(36)], name);
    assert.ok(Math.abs(Number(format.duration) - 8) < 0.06, `${name}: ${format.duration} s`);
    const last = lastOf(made);
    assert.ok(Math.abs(last.at - 7.07) < 0.03 && (SETS ? Math.abs(last.to - 8) < 0.06 : last.to < 7.3), `${name}: from ${last.at} to ${last.to} s`);
    assert.ok(levelIn(made, 7.3, 7.8) > -30, `${name}: the voice's last words are there, ${levelIn(made, 7.3, 7.8)} dB`);
    const held = `The picture ends at 7.1\\d s and the sound runs on to 8.0\\d s: clean.mp4 holds its last frame to there.${SETS ? "" : " This ffmpeg has no way to write that into the file"}`;
    assert.match(r.stdout, new RegExp(`Note    ${held}`), name);
    assert.match(fs.readFileSync(path.join(out, "VOICE.md"), "utf8"), new RegExp(`- ${held}`));
    assert.equal(read(path.join(out, "clean.json")).video.ends, undefined);
  }
  // Cut, it is held after what stays.
  const out = path.join(dir, "clean-still-cut");
  const r = run(["clean", path.join(dir, "still.mkv"), "--cut", "3.1-3.6", "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  const [made, c] = [path.join(out, "clean.mp4"), read(path.join(out, "clean.json"))];
  assert.ok(Math.abs(Number(pictureOf(made).format.duration) - c.length.after) < 0.03 && c.length.after > 7.3 && c.length.after < 7.7, `${pictureOf(made).format.duration} s of ${c.length.after}`);
  assert.equal(numbers(made).at(-1), 35);
  assert.ok(levelIn(made, 6.8, 7.3) > -30);
  assert.match(r.stdout, /Note {4}clean\.mp4's picture ends at 6\.\d\d s and its sound runs on to 7\.\d\d s: its last frame is held to there\./);
  if (SETS) assert.ok(Math.abs(lastOf(made).to - c.length.after) < 0.06, `${lastOf(made).to}`);
  // Where all that goes lies past the picture, it is held for less.
  const other = path.join(dir, "clean-still-less");
  const less = run(["clean", path.join(dir, "still.mkv"), "--cut", "7.5-7.7", "--out", other]);
  assert.equal(less.status, 0, less.stderr);
  assert.match(less.stdout, /Note {4}All that was cut lies past the end of still\.mkv's picture, so that is as it was, and its last frame is held for less\./);
  const after = read(path.join(other, "clean.json")).length.after;
  assert.ok(after > 7.3 && after < 7.95 && Math.abs(Number(pictureOf(path.join(other, "clean.mp4")).format.duration) - after) < 0.03, `${after} s`);
  assert.deepEqual(numbers(path.join(other, "clean.mp4")), range(36));
});

test("a recording whose file says nothing of its last frame ends after that frame, not where it starts: mix.mp4 has it", () => {
  const line = take("still-line.wav", { seconds: 1.4, spans: [[0.2, 1.1]], noise: 0.002 });
  // Of a page that changes four times a second its last slide stands for as long as one does.
  const slides = () => forgetsRate(film("slides.mkv", { n: 36, output: ["-map", "0:v", "-g", "250", "-bf", "0", "-vf", "settb=1/1000,setpts='N*250+11*mod(N*N,7)'", ...PICTURED] }));
  const vp8 = ["-c:v", "libvpx", "-deadline", "realtime", "-cpu-used", "8", "-b:v", "1M"];
  for (const [name, drawn, starts, least, most] of [["mute.mkv", () => talk("mute.mkv", ["-g", "250", "-bf", "0"], false), 7.07, 7.1, 7.2], ["mute.webm", () => talk("mute.webm", vp8, false), 7.07, 7.1, 7.2], ["slides.mkv", slides, 8.75, 8.99, 9.01]]) {
    const file = drawn();
    const bytes = fs.readFileSync(file);
    const at = bytes.indexOf(Buffer.from([0x44, 0x89, 0x88]));
    bytes.writeUInt16BE(0xec89, at);
    for (const word of ["DURATION", "Lavf"]) for (let i = bytes.indexOf(word); i >= 0; i = bytes.indexOf(word)) bytes.write("X", i);
    fs.writeFileSync(file, bytes);
    const out = path.join(dir, `mix-${name}`);
    const r = run([line, "--cues", "0.5", "--video", file, "--out", out]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(numbers(path.join(out, "mix.mp4")), range(36), name);
    const last = lastOf(path.join(out, "mix.mp4"));
    // An ffmpeg that sets no length gives it a frame's.
    assert.ok(Math.abs(last.at - starts) < 0.01 && last.to > (SETS ? least : starts + 0.01) && last.to < (SETS ? most : starts + 0.3), `${name}: from ${last.at} to ${last.to} s`);
  }
});

test("a picture an AVI stores in another order than it is shown in is encoded, as an AVI has no times to show a copied one by, and each of its frames comes at its own", () => {
  const voice = take("stored-voice.wav", { seconds: 6, spans: [[0.5, 2.5], [3.5, 5.5]], noise: 0.002 });
  const file = film("stored.avi", { n: 180, input: ["-i", voice], output: [...BOTH, "-bf", "3", "-c:a", "pcm_s16le"] });
  const line = take("stored-line.wav", { seconds: 2, spans: [[0.2, 1.8]] });
  for (const [name, how, args] of [["clean.mp4", /clean\.mp4, its picture encoded again with libx264/, ["clean", file]], ["mix.mp4", /mix\.mp4.*encoded again/, [line, "--cues", "1", "--video", file, "--video-sound", "drop"]], ["clean.mp4", /its picture encoded anew/, ["clean", file, "--cut", "2.6-3.2"]]]) {
    const out = path.join(dir, `stored-${args.length}-${name.slice(0, -4)}`);
    const r = run([...args, "--out", out]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, how);
    const made = path.join(out, name);
    assert.ok(pictureOf(made).packets.some((p) => p.pts !== p.dts), "each frame is shown when it is stored");
    const seen = numbers(made);
    if (args.includes("--cut")) assert.ok(seen.every((n, i) => !i || n >= seen[i - 1]) && new Set(seen).size > 155, seen.join(" "));
    else {
      assert.deepEqual(seen, range(180));
      assert.ok(timesOf(made).every((at, n) => Math.abs(at - n / 30) < 0.002), timesOf(made).join(" "));
    }
  }
  // MPEG-2 is said to be stored so where it is not, and one that begins after its sound does.
  for (const [name, late, codec] of [["disc", 0, ["-c:v", "mpeg2video", "-q:v", "2"]], ["late", 5, ["-bf", "3"]]]) {
    const other = film(`${name}.avi`, { n: 180 - late, input: ["-i", voice, ...(late ? ["-itsoffset", (late / 30).toFixed(4)] : [])], output: [...BOTH, ...codec, "-c:a", "pcm_s16le"] });
    const out = path.join(dir, `stored-${name}`);
    const r = run(["clean", other, "--out", out]);
    assert.equal(r.status, 0, r.stderr);
    const made = path.join(out, "clean.mp4");
    const [seen, at] = [numbers(made), timesOf(made)];
    // One that begins later ends as many frames early as its decoder holds back, as the AVI
    // says no other length.
    const there = [...new Set(seen)];
    assert.ok(there.every((n, i) => n === i) && there.length >= 180 - late - (late ? 2 : 0), `${name}: ${seen.join(" ")}`);
    assert.ok(there.slice(1).every((n) => Math.abs(at[seen.indexOf(n)] - (n + late) / 30) < 0.002), `${name}: ${at.map((t) => Math.round(t * 30)).join(" ")}`);
  }
});

test("the picture of clean.mp4 is stated to end with its sound where its last frame is held, also of an AVI and of one that stood still shortly before its end", { skip: spawnSync("ffmpeg", ["-hide_banner", "-h", "bsf=setts"], { encoding: "utf8" }).stdout.includes("duration") ? false : "this ffmpeg writes no such length" }, () => {
  const voice = take("runs-on-voice.wav", { seconds: 8, spans: [[0.5, 2.5], [3.5, 7.5]], noise: 0.002 });
  // 75 frames in 3 s, 3 s of stillness, and 3 frames more.
  const still = ["-vf", "setpts='if(gte(N,75),PTS+3/TB,PTS)'", ...TIMED, "-c:a", "aac"];
  for (const [name, made] of [["recorder.avi", { rate: "25", n: 175, output: [...BOTH, "-bf", "0", "-c:a", "pcm_s16le"] }], ["stood.mp4", { rate: "25", n: 78, output: [...BOTH, "-bf", "3", ...still] }]]) {
    const out = path.join(dir, `ends-${name}`);
    const r = run(["clean", film(name, { ...made, input: ["-i", voice] }), "--out", out]);
    assert.equal(r.status, 0, r.stderr);
    const { duration, format } = pictureOf(path.join(out, "clean.mp4"));
    assert.ok(Math.abs(duration - 8) < 0.03 && Math.abs(format.duration - 8) < 0.05, `${name}: its picture ${duration} s, the file ${format.duration} s`);
    assert.match(r.stdout, /its last frame is held to there|holds its last frame to there/);
  }
});

test("the copy that the note on a copied picture gives keeps the frames of such a recording too", () => {
  const file = page("page.mkv", ["-c:v", "mpeg4", "-q:v", "2", "-c:a", "aac"]);
  const out = path.join(dir, "page-told");
  const r = run(["clean", file, "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  const [, line] = COMMAND.exec((/^ {2}Note +(clean\.mp4's picture is .*)$/m.exec(r.stdout) || [])[1]);
  const copy = spawnSync("ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", ...line.match(/"[^"]*"|\S+/g).slice(1).map((one) => one.replace(/^"|"$/g, ""))], { cwd: out, encoding: "utf8" });
  assert.equal(copy.status, 0, copy.stderr);
  const [was, is, shown] = [timesOf(path.join(out, "clean.mp4")), timesOf(path.join(out, "clean-copy.mp4")), numbers(path.join(out, "clean-copy.mp4"))];
  assert.deepEqual([...new Set(shown)], range(97));
  // Each comes within half a place of 60 a second, the first from the start on.
  assert.ok(range(97).every((n) => Math.abs(is[shown.indexOf(n)] - (n && was[n])) < (n ? 0.0095 : 0.03)), range(97).map((n) => Math.round(1000 * (is[shown.indexOf(n)] - was[n]))).join(" "));
});

// Whether an ffmpeg says how long a packet it copies stands: 4.4's setts has no
// `duration`.
const SETS = /\bduration\b/.test(spawnSync("ffmpeg", ["-hide_banner", "-h", "bsf=setts"], { encoding: "utf8" }).stdout);

test("a silent recording of a screen runs to the length a web app wrote into it: a line is laid on its last screen, which stands to the end of mix.mp4, its picture copied where an MP4 can carry it", async () => {
  // 12 frames a second, the last at 3.83 s, and nothing changed on the screen
  // until the recording was over at 6 s.
  const times = ["-vf", "settb=1/1000,setpts='N*1000/12'", ...TIMED];
  const vp8 = ["-c:v", "libvpx", "-deadline", "realtime", "-cpu-used", "8", "-b:v", "1M"];
  const [one, two] = [1, 2].map((seed) => take(`stands-${seed}.wav`, { seconds: 1.4, spans: [[0.2, 1.1]], noise: 0.002, seed }));
  // An older ffmpeg in this one's place, whose setts knows no such option: the
  // picture is then as long as its own packets say.
  const at = path.join(dir, "stands-older");
  fs.mkdirSync(at);
  fs.writeFileSync(path.join(at, "ffmpeg"), `#!/bin/sh\ncase "$*" in *setts=*) echo "[setts_bsf @ 0x5] Option 'duration' not found" >&2; exit 1 ;; esac\nexec ffmpeg "$@"\n`, { mode: 0o755 });
  const ways = [["this", process.env, SETS], ...(SETS && process.platform !== "win32" ? [["older", { ...process.env, FFMPEG_PATH: path.join(at, "ffmpeg") }, false]] : [])];
  for (const [name, codec, encoder] of [["stands.webm", vp8, "libx264"], ["stands.mkv", ["-bf", "2"], "copied"]]) {
    const file = saysLength(forgetsRate(film(name, { n: 47, output: [...codec, ...times] })), 6);
    const { duration, video } = await probe(file);
    assert.deepEqual([duration, video.end, video.stands], [6, 6, 3.833], name);
    for (const [way, env, held] of ways) {
      const out = path.join(dir, `${name}-${way}`);
      const r = run([one, two, "--cues", "0.2,4.2", "--video", file, "--out", out], { env });
      assert.equal(r.status, 0, r.stderr);
      const c = read(path.join(out, "cues.json"));
      assert.deepEqual([c.length, c.lines.map((l) => l.fit), c.picture], [6, ["fits", "fits"], encoder], `${name}, ${way}`);
      // Each frame comes when it came, and the last one stands to the end.
      const mixed = pictureOf(path.join(out, "mix.mp4"));
      assert.deepEqual(numbers(path.join(out, "mix.mp4")), range(47), `${name}, ${way}`);
      mixed.packets.forEach((p, i) => assert.ok(Math.abs(Number(p.pts_time) - i / 12) < 0.002, `${name}, ${way}: frame ${i} at ${p.pts_time} s`));
      assert.ok(Math.abs(Number(mixed.format.duration) - 6) < 0.03 && (held ? Math.abs(Number(mixed.duration) - 6) < 0.001 : Number(mixed.duration) < 4), `${name}, ${way}: ${mixed.duration} s`);
      const md = fs.readFileSync(path.join(out, "VOICE.md"), "utf8").replace(/[`\\]/g, "");
      assert.ok(md.includes(`${name}'s last screen stands from 3.83 s to the end at 6.00 s, and only the length the file states says so. ${held ? "It stands to there in mix.mp4 too." : "This ffmpeg has no way to write that into mix.mp4"}`), md);
    }
  }
  // One MKVToolNix packed keeps the tag of the film it was given, which can name
  // ffmpeg, that did not write this file.
  const packed = path.join(dir, "stands-packed.webm");
  const bytes = fs.readFileSync(path.join(dir, "stands.webm"));
  bytes.write("Lavf", bytes.lastIndexOf("Xavf"));
  fs.writeFileSync(packed, bytes);
  assert.match(pictureOf(packed).format.tags.ENCODER, /^Lavf/);
  const { video: kept } = await probe(packed);
  assert.deepEqual([kept.end, kept.stands], [6, 3.833]);
  // Nor has one a sound whose track for it holds nothing, as no sound came.
  const { audio: none, video: unheard } = await probe(saysLength(forgetsRate(film("stands-unheard.webm", { n: 47, input: ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo,atrim=end_sample=0"], output: ["-map", "0:a", "-map", "1:v", ...vp8, "-c:a", "libopus", ...times] })), 6));
  assert.deepEqual([none, unheard.end, unheard.stands], [null, 6, 3.833]);
  // Its bound says where such a length comes from.
  const hour = path.join(dir, "stands-hour.webm");
  fs.copyFileSync(path.join(dir, "stands.webm"), hour);
  const over = run([one, two, "--cues", "0.2,2.2", "--video", saysLength(hour, 3000), "--out", path.join(dir, "stands-hour")]);
  assert.equal(over.status, 2, over.stderr);
  assert.match(over.stderr, /The timeline is 3000 s long; voiceoverfit places voice on up to 1800 s \(30 minutes\) of video\. Only the length stands-hour\.webm states says so: its last frame starts at 3\.83 s, and a copy of it that ffmpeg makes with -c copy ends with that frame/);
  // The length counts from the clock's 0, the picture from its first frame.
  const { video: later } = await probe(saysLength(film("stands-later.webm", { n: 47, output: [...vp8, "-vf", "settb=1/1000,setpts='N*1000/12+700'", ...TIMED] }), 6));
  assert.deepEqual([later.end, later.stands], [5.3, 3.833]);
  // One that breaks off, as a download that stopped early, ends with its
  // frames, and so does one with a sound, which would have run on, and one
  // whose header is wrong by hours.
  const whole = path.join(dir, "stands.webm");
  const cutOff = path.join(dir, "stands-cut.webm");
  fs.writeFileSync(cutOff, fs.readFileSync(whole).subarray(0, Math.round(fs.statSync(whole).size * 0.6)));
  const heard = saysLength(forgetsRate(film("stands-heard.webm", { n: 47, input: tone(2), output: ["-map", "0:a", "-map", "1:v", ...vp8, "-c:a", "libopus", ...times] })), 6);
  const wrong = path.join(dir, "stands-wrong.webm");
  fs.copyFileSync(whole, wrong);
  for (const file of [cutOff, heard, saysLength(wrong, 86400)]) {
    const { video } = await probe(file);
    assert.ok(video.stands === null && video.end < 3.95, `${path.basename(file)}: ${video.end}, ${video.stands}`);
  }
  const r = run([one, two, "--cues", "0.2,4.2", "--video", cutOff, "--out", path.join(dir, "stands-cut")]);
  assert.ok(r.status === 2 && /Cue 2 starts at 4\.2 s, past the end of the video/.test(r.stderr), r.stderr);
});

test("a silent file that states more than it holds ends with its frames: a clip ffmpeg wrote into a pipe out of a longer film, and a recording whose bytes go wrong part way", async () => {
  const long = film("holds-less.mkv", { rate: 12, n: 240, output: ["-g", "12", "-bf", "0"] });
  const clip = path.join(dir, "holds-less-clip.mkv");
  const fd = fs.openSync(clip, "w");
  const piped = spawnSync("ffmpeg", ["-v", "error", "-ss", "5", "-t", "3", "-i", long, "-c", "copy", "-f", "matroska", "pipe:1"], { stdio: ["ignore", fd, "pipe"] });
  fs.closeSync(fd);
  assert.equal(piped.status, 0, String(piped.stderr));
  const { duration, video } = await probe(clip);
  assert.ok(Math.abs(duration - 20) < 0.1 && video.stands === null && Math.abs(video.end - 3) < 0.1, `${duration} s, ${video.end} s`);
  // As a copy that broke off leaves it in a file that had its whole size from the start.
  const whole = fs.readFileSync(saysLength(forgetsRate(film("holds-less-whole.mkv", { n: 47, output: ["-bf", "0", "-vf", "settb=1/1000,setpts='N*1000/12'", ...TIMED] })), 6));
  for (const [name, byte] of [["zeros", () => 0], ["others", (i) => (i * 7919) % 251]]) {
    const file = path.join(dir, `holds-less-${name}.mkv`);
    fs.writeFileSync(file, whole.map((b, i) => (i < whole.length * 0.6 ? b : byte(i))));
    const read = (await probe(file)).video;
    assert.ok(read.stands === null && read.end > 1 && read.end < 3.8, `${name}: ${read.end} s`);
  }
});

test("an MP4 whose frames go on past the length it states for them runs to the last of them, and a line is laid on it", async () => {
  // As ffmpeg writes a recording it left the repeated frames out of: frame i of 25 a
  // second for i up to 49, then those of 4 and 7 s, stored out of their order.
  const uneven = ["-bf", "3", "-vf", "select='lt(n,50)+eq(n,100)+eq(n,175)'", ...EACH];
  const [one, two] = [1, 2].map((seed) => take(`past-${seed}.wav`, { seconds: 1.4, spans: [[0.2, 1.1]], noise: 0.002, seed }));
  for (const [name, more] of [["past.mp4", {}], ["past-heard.mov", { input: tone(5) }]]) {
    const file = film(name, { rate: "25", n: 176, ...more, output: [...(more.input ? AAC : []), ...uneven] });
    assert.equal(Number(pictureOf(file).duration), 2.08, `${name} states less for its picture than that lasts`);
    const { duration, video, audio } = await probe(file);
    assert.deepEqual([duration, video.end, video.duration, video.stands].map((v) => v && Math.round(v * 1000) / 1000), [7.04, 7.04, 7.04, null], name);
    assert.equal(audio && Math.round(audio.duration), more.input ? 5 : null, name);
    const out = path.join(dir, `${name}-out`);
    const r = run([one, two, "--cues", "0.2,4.2", "--video", file, "--out", out]);
    assert.equal(r.status, 0, r.stderr);
    const c = read(path.join(out, "cues.json"));
    assert.deepEqual([c.length, c.lines.map((l) => l.fit)], [7.04, ["fits", "fits"]], name);
    assert.deepEqual(numbers(path.join(out, "mix.mp4")), [...range(50), 100, 175], name);
    assert.ok(Math.abs(Number(pictureOf(path.join(out, "mix.mp4")).format.duration) - 7.04) < 0.03, name);
  }
  // The last of a few frames, seconds apart, stands for no longer than one of the
  // recording's: the file has that beside it, or, where a frame shown before it is
  // stored after it, the 2.8 s until that one is decoded. ffmpeg 4.4 takes 0.4 s for
  // any of them, and 9.1 has 7.16 s beside the one stored last, the time until the next
  // one is shown. mix.mp4 says of its picture that it ends there too, and of the one
  // stored last that it stands no longer, by which its length is read.
  const five = [0, 20, 50, 120, 299];
  const late = ["-bf", "1", "-x264-params", "b-adapt=0"];
  const picked = (name, frames, order) => film(`${name}.mp4`, { rate: "25", n: frames.at(-1) + 1, output: [...order, "-vf", `select='${frames.map((n) => `eq(n,${n})`).join("+")}'`, ...EACH] });
  const fits = (name, few, frames, end, env = process.env) => {
    const out = path.join(dir, `${name}-out`);
    const r = run([one, "--cues", "0.2", "--video", few, "--out", out], { env });
    assert.equal(r.status, 0, r.stderr);
    const made = path.join(out, "mix.mp4");
    assert.deepEqual(numbers(made), frames, name);
    const { length } = read(path.join(out, "cues.json"));
    assert.ok(length > end - 0.001 && length < end + 0.38, `${name}: ${length}`);
    const fd = fs.openSync(made);
    const { lasts, until } = statedEnd(fd);
    fs.closeSync(fd);
    assert.ok(Math.abs(until - length) < (SETS ? 0.03 : 0.38) && lasts < 0.41, `${name}: ${lasts} to ${until} of ${length}`);
  };
  for (const [name, frames, end, order] of [["past-few", [0, 50, 110, 150, 220, 260, 330, 375], 15.04, ["-bf", "3"]], ["past-late", five, 12, late]]) {
    const few = picked(name, frames, order);
    assert.ok(Number(pictureOf(few).duration) < end - 0.05, name);
    fits(name, few, frames, end);
    fits(`${name}-nine`, few, frames, end, asNine(dir));
  }
  // One whose every picture says how long it stands, made again by ffmpeg, has those
  // times beside its packets, on any version.
  const again = path.join(dir, "past-again.mp4");
  ffmpeg(["-i", picked("past-each", five, ["-bf", "0"]), ...EACH, "-c:v", "libx264", "-qp", "4", ...late, again]);
  fits("past-again", again, five, 12);
  // What an editor cut off without coding it again stays off, and so does a frame
  // that comes hours later.
  const cutOff = film("past-cut.mp4", { rate: "25", n: 100, output: ["-bf", "2", "-g", "100"] });
  const bytes = fs.readFileSync(cutOff);
  bytes.writeUInt32BE(2.4 * bytes.readUInt32BE(bytes.indexOf("mvhd") + 16), bytes.indexOf("elst") + 12);
  fs.writeFileSync(cutOff, bytes);
  const far = film("past-far.mp4", { rate: "25", n: 51, output: ["-bf", "3", "-vf", "setpts='if(eq(N,50),4000/TB,PTS)'", ...EACH] });
  for (const [file, seconds] of [[cutOff, 2.4], [far, Number(pictureOf(far).duration)]]) {
    const { video } = await probe(file);
    assert.ok(seconds < 3 && Math.abs(video.duration - seconds) < 0.001, `${path.basename(file)}: ${video.duration} s of ${seconds} s`);
  }
});

test("a flash stays with its click through forty cuts, at the end as at the start, whatever the film's rate, also where it varies", async () => {
  // A white frame in every half a second, and a click of a millisecond where it
  // comes.
  for (const [name, ext, rate, seconds, times] of [
    ["25", "mov", "25", 21, null],
    ["29.97", "mkv", "30000/1001", 21, null],
    ["60", "mov", "60", 21, null],
    ["one that varies", "mov", "27", 21, (i) => i / 27 + 0.012 * Math.sin(1.3 * i) + 0.012],
  ]) {
    const each = rate.split("/").reduce((a, b) => a / b);
    const at = times || ((i) => i / each);
    const n = Math.round(seconds * each);
    const white = range(42).map((j) => Math.round((0.5 * j + 0.21) * each));
    // Two frames of a film that varies can come to one place, so a flash
    // takes two there.
    const bright = new Set(times ? white.flatMap((i) => [i, i + 1]) : white);
    const x = new Float32Array(seconds * 48000);
    for (const i of white) x.fill(0.8, Math.round(at(i) * 48000), Math.round(at(i) * 48000) + 48);
    const sound = path.join(dir, `clicks-${ext}-${parseInt(rate, 10)}.wav`);
    synth.wav(sound, [x]);
    const said = times ? ["-vf", "settb=1/90000,setpts='(N/27+0.012*sin(1.3*N)+0.012)/TB'", "-enc_time_base", "1:90000", ...EACH] : [];
    const file = film(`flash-${parseInt(rate, 10)}.${ext}`, { rate, n, paint: (i, y) => y.fill(bright.has(i) ? 235 : 60), input: ["-i", sound], output: [...PCM, ...said] });
    const info = await probe(file);
    const grid = await gridOf(file, info);
    const [num, den] = grid.rate;
    // Between two flashes a stretch of any length is cut, on whole frames.
    const cuts = range(40).map((j) => [at(white[j]) + 0.06 + 0.0113 * (j % 7), at(white[j + 1]) - 0.05 - 0.0137 * (j % 5)]).map(([a, b]) => [Math.ceil((a * num) / den), Math.floor((b * num) / den)]);
    const made = await cut(file, cuts);
    const shades = spawnSync("ffmpeg", ["-v", "error", "-i", made.out, "-vf", "scale=1:1:flags=area,format=gray", ...EACH, "-f", "rawvideo", "-"]).stdout;
    const flashes = range(shades.length).filter((k) => shades[k] > 150 && !(shades[k - 1] > 150)).map((k) => (k * den) / num);
    // The sound is cut in samples, by the frames cut so far.
    const voice = [];
    await decode(file, { channels: 1, timeline: info.start, onChunk: (chunk) => voice.push(Float32Array.from(chunk)) });
    const whole = Float32Array.from(voice.flatMap((chunk) => [...chunk]));
    const sample = (k) => Math.round((k * 48000 * den) / num);
    const left = [];
    let [from, gone] = [0, 0];
    for (const [a, b] of cuts) {
      left.push(whole.subarray(from, sample(a)));
      from = sample(a) + sample(gone + b - a) - sample(gone);
      gone += b - a;
    }
    const kept = Float32Array.from([...left, whole.subarray(from)].flatMap((piece) => [...piece]));
    const clicks = [];
    for (let i = 0; i < kept.length; i++) if (kept[i] > 0.4) i = clicks.push(i / 48000) && i + 4800;
    assert.deepEqual([flashes.length, clicks.length], [42, 42], name);
    // A film with a steady rate lies on its places. One that varies lies
    // within half a place of them, and a quarter it is moved by.
    const most = times ? (0.75 * den) / num + 0.0001 : 0.0006;
    flashes.forEach((t, j) => assert.ok(Math.abs(t - clicks[j]) <= most, `${name}: flash ${j} is shown at ${t}, its click is at ${clicks[j]}`));
    assert.ok(Math.abs(kept.length / 48000 - made.seconds) < 0.05, name);
  }
});

test("a picture keeps its place under the sound and its length, where it starts after the sound or before it, ends before it or after it, has a last frame that stands for seconds, comes by a clock a day old, beside a cover, or under the first of two sounds of which the second starts earlier", async () => {
  const late = (seconds) => ["-vf", `setpts=PTS+${seconds}/TB`, ...EACH];
  // The last of these frames comes three seconds after the one before it, and
  // is left out as the film gets its sound, so that one stands that long.
  const stands = path.join(dir, "stands.mp4");
  ffmpeg(["-i", film("stands-all.mp4", { n: 61, output: ["-bf", "0", "-vf", "setpts='if(lt(N,60),N,150)/30/TB'", ...EACH] }), ...tone(5), "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-frames:v", "60", stands]);
  // What Matroska says of a picture's length, a second longer.
  const goesOn = film("goes-on.mkv", { n: 60, input: tone(3), output: PCM });
  const bytes = fs.readFileSync(goesOn);
  bytes.write("00:00:03", bytes.indexOf("00:00:02.000000000"));
  fs.writeFileSync(goesOn, bytes);
  const cover = path.join(dir, "cover.png");
  ffmpeg(["-f", "lavfi", "-i", "color=c=red:s=64x64", "-frames:v", "1", cover]);
  const covered = path.join(dir, "covered.mp4");
  ffmpeg(["-i", film("cover-none.mp4", { n: 60, input: tone(2), output: ["-map", "0:a", "-map", "1:v", "-c:a", "aac"] }), "-i", cover, "-map", "0", "-map", "1", "-c", "copy", "-disposition:v:1", "attached_pic", covered]);
  const day = ["-output_ts_offset", "80000"];
  // What the film is, how many places its first frame is held before its own,
  // and how many its grid has.
  for (const [name, file, before, places] of [
    ["late", film("late.mov", { n: 60, input: tone(6), output: [...PCM, ...late(1.5)] }), 45, 105],
    ["late, in Matroska", film("late.mkv", { n: 60, input: tone(6), output: [...PCM, ...late(1.5)] }), 45, 105],
    ["early", film("early.mov", { n: 60, input: ["-itsoffset", "1.2", ...tone(3)], output: PCM }), 0, 60],
    ["longer than its sound", film("longer.mp4", { n: 120, input: tone(2), output: AAC }), 0, 120],
    ["a last frame that stands", stands, 0, 150],
    ["a last frame that stands for longer than its packet says", goesOn, 0, 90],
    ["a clock a day old", film("day.ts", { n: 90, input: tone(3), output: [...AAC, ...day] })],
    ["a clock a day old, late", film("day-late.ts", { n: 90, input: tone(5), output: [...AAC, ...late(1), ...day] })],
    ["beside a cover", covered, 0, 60],
    ["under two sounds", film("two.mov", { n: 60, input: ["-itsoffset", "1", ...tone(3), ...tone(4)], output: ["-map", "2:v", "-map", "0:a", "-map", "1:a", "-c:a", "pcm_s16le", ...late(0.5)] }), 15, 75],
  ]) {
    const made = await cut(file, []);
    const n = pictureOf(file).packets.length;
    const held = before === undefined ? leadOf(made) : before;
    const all = places || held + n;
    assert.deepEqual(numbers(made.out), [...Array(held).fill(0), ...range(n), ...Array(all - held - n).fill(n - 1)], name);
    assert.equal(made.frames, all, name);
  }
});

// How bright the four quarters of a picture are stored, as ffmpeg shows it:
// left and right above, then below.
function quarters(file) {
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-map", "0:v:0", "-frames:v", "1", "-vf", "scale=2:2:flags=area,format=yuv420p", "-f", "rawvideo", "-"]);
  assert.equal(r.status, 0, String(r.stderr));
  return [...r.stdout.subarray(0, 4)];
}

// An MP4 of which this part is shown, the middle one, as an iPhone's Live Photo hides
// the edges of its picture: that stands in a box of the picture's description. The
// index stands last, so no place in it moves.
function showsPart(file, width, height) {
  const bytes = fs.readFileSync(file);
  const box = Buffer.alloc(40);
  box.writeUInt32BE(40, 0);
  box.write("clap", 4, "latin1");
  [width, 1, height, 1, 0, 1, 0, 1].forEach((n, i) => box.writeInt32BE(n, 8 + 4 * i));
  const inside = [];
  let [from, to] = [0, bytes.length];
  for (const name of ["moov", "trak", "mdia", "minf", "stbl", "stsd", "avc1"]) {
    let at = from;
    while (at < to && bytes.toString("latin1", at + 4, at + 8) !== name) at += bytes.readUInt32BE(at);
    assert.ok(at < to, `${name} is in the file`);
    inside.push(at);
    [from, to] = [at + (name === "stsd" ? 16 : 8), at + bytes.readUInt32BE(at)];
  }
  for (const at of inside) bytes.writeUInt32BE(bytes.readUInt32BE(at) + box.length, at);
  fs.writeFileSync(file, Buffer.concat([bytes.subarray(0, to), box, bytes.subarray(to)]));
  return file;
}

test("the picture is stored at the size it is shown at: turned, its pixels square, without the edges the file hides, an odd side a row or a column shorter, and at its first size where it changes on the way", async () => {
  // Each quarter in a gray of its own.
  const four = (i, y) => {
    for (let r = 0; r < 96; r++) for (const [k, x] of [0, 80].entries()) y.fill(50 + 40 * k + 80 * (r >= 48), r * 160 + x, r * 160 + x + 80);
  };
  const plain = film("size.mp4", { height: 96, n: 10, paint: four });
  const as = (name, filters) => (ffmpeg(["-i", plain, "-vf", filters, "-c:v", "libx264", "-qp", "4", path.join(dir, name)]), path.join(dir, name));
  // ffmpeg 8 turns with -display_rotation, 4.4 with a rotate tag, which it
  // takes as the same turn.
  const turned = (file, degrees) => {
    const to = file.replace(".mp4", `-${degrees}.mp4`);
    ffmpegOneOf(["-display_rotation", String(degrees), "-i", file, "-c", "copy", to], ["-i", file, "-c", "copy", "-metadata:s:v:0", `rotate=${degrees}`, to]);
    return to;
  };
  // By a message in some of its frames, which players do not follow.
  const said = (degrees) => {
    const to = path.join(dir, `size-said-${degrees}.mp4`);
    ffmpeg(["-i", plain, "-c", "copy", "-bsf:v", `h264_metadata=display_orientation=insert:rotate=${degrees}`, to]);
    return to;
  };
  const flat = as("size-flat.mp4", "scale=90:96,setsar=59/54");
  // ffmpeg cuts hidden edges off from 7.1 on; one before it knows of none.
  const hiding = showsPart(as("size-hiding.mp4", "null"), 128, 72);
  const cuts = spawnSync("ffmpeg", ["-v", "error", "-i", hiding, "-frames:v", "1", "-pix_fmt", "gray", "-f", "rawvideo", "-"]).stdout.length === 128 * 72;
  for (const [what, file, width, height, wanted] of [
    ["turned to the left", turned(plain, 90), 96, 160, [90, 170, 50, 130]],
    ["turned to the right", turned(plain, 270), 96, 160, [130, 50, 170, 90]],
    ["upside down", turned(plain, 180), 160, 96, [170, 130, 90, 50]],
    ["wide pixels", flat, 98, 96, [50, 90, 130, 170]],
    ["wide pixels, turned", turned(flat, 90), 96, 98, [90, 170, 50, 130]],
    ["odd sides", as("size-odd.mp4", "scale=161:97:flags=neighbor,format=yuv444p"), 160, 96, [50, 90, 130, 170]],
    ["hidden edges", hiding, ...(cuts ? [128, 72] : [160, 96]), [50, 90, 130, 170]],
    ["hidden edges, turned", turned(hiding, 90), ...(cuts ? [72, 128] : [96, 160]), [90, 170, 50, 130]],
    ["turned by its frames alone", said(90), 160, 96, [50, 90, 130, 170]],
    ["turned by its frames alone by an odd angle", said(45), 160, 96, [50, 90, 130, 170]],
  ]) {
    const made = await cut(file, [[3, 5]]);
    const { width: w, height: h, sample_aspect_ratio: pixels, side_data_list: beside, tags } = pictureOf(made.out);
    assert.deepEqual([w, h, pixels || "1:1", beside, (tags || {}).rotate], [width, height, "1:1", undefined, undefined], what);
    const grays = quarters(made.out);
    assert.ok(grays.every((n, i) => Math.abs(n - wanted[i]) <= 3), `${what}: ${grays}, not ${wanted}`);
    assert.match(made.said.join("\n"), new RegExp(`^Encoding the picture anew, 0:00 of ${width}x${height} at 30 frames a second$`));
  }
  const parts = [[W, H], [320, 180]].map(([w, h], i) => film(`size-${i}.ts`, { n: 30, output: ["-vf", `scale=${w}:${h}:flags=neighbor`] }));
  const list = path.join(dir, "size.txt");
  fs.writeFileSync(list, parts.map((part) => `file ${path.basename(part)}\n`).join(""));
  const grows = path.join(dir, "size-grows.ts");
  ffmpeg(["-f", "concat", "-i", list, "-c", "copy", grows]);
  const made = await cut(grows, [[10, 20], [50, 55]]);
  assert.deepEqual([pictureOf(made.out).width, numbers(made.out)], [W, [...range(30), ...range(30)].filter((_, i) => !(i >= 10 && i < 20) && !(i >= 50 && i < 55))]);
  // Each key frame names a turn here and no other does, and ffmpeg 6.1 begins its filters
  // anew at each such change.
  const named = path.join(dir, "size-named.mp4");
  ffmpeg(["-i", film("size-keys.mp4", { n: 60, output: ["-g", "10"] }), "-c", "copy", "-bsf:v", "h264_metadata=display_orientation=insert:rotate=90", named]);
  assert.deepEqual(numbers((await cut(named, [[10, 20], [50, 55]])).out), range(60).filter((i) => !(i >= 10 && i < 20) && !(i >= 50 && i < 55)));
});

// The light of all the frames of a file, which the filters `lay` turn before.
const light = (name, lay = "null") => spawnSync("ffmpeg", ["-v", "error", "-i", name, "-map", "0:v:0", "-vf", `${lay},format=gray`, ...EACH, "-f", "rawvideo", "-"], { maxBuffer: 1 << 26 }).stdout;

// How much of a picture 160 wide and 96 high differs from row to row.
const comb = (name) => {
  const stdout = light(name);
  let off = 0;
  for (let k = 0; k < stdout.length; k++) if (k % (160 * 96) >= 160 && Math.abs(stdout[k] - stdout[k - 160]) > 60) off++;
  return off / (stdout.length / 160);
};

test("a picture of 50 fields a second comes out as 25 whole frames, with no comb where it moves", async () => {
  // A bar that goes four pixels a field, so the rows of the two fields of a
  // frame stand beside each other.
  const bar = (i, y) => {
    y.fill(60);
    for (let r = 0; r < 96; r++) y.fill(220, r * 160 + 4 * (i % 25) + 20, r * 160 + 4 * (i % 25) + 40);
  };
  const film50 = film("fields.mp4", { height: 96, rate: "50", n: 100, paint: bar, output: ["-vf", "interlace=scan=tff:lowpass=0", "-flags", "+ildct+ilme"] });
  // Whether its first frame says that it has two fields: ffprobe 4.4 says it
  // of the stream only in some files.
  const fields = (name) => String(spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-read_intervals", "%+#1", "-show_entries", "frame=interlaced_frame", "-of", "csv=p=0", name]).stdout)[0];
  assert.ok(comb(film50) > 4, `the film has a comb: ${comb(film50)}`);
  for (const ext of ["mp4", "mov", "mkv", "ts"]) {
    const file = path.join(dir, `fields-as.${ext}`);
    ffmpeg(["-i", film50, "-c", "copy", file]);
    const made = await cut(file, []);
    assert.deepEqual([made.rate, made.frames, fields(file), fields(made.out)], [[25, 1], 50, "1", "0"], ext);
    assert.ok(comb(made.out) < 0.1, `${ext}: ${comb(made.out)} pixels a row differ from the row above`);
  }
});

// An H.264 of `n` frames whose two fields are pictures of their own, as some
// camcorders and broadcasts have them and no encoder of ffmpeg's writes: the
// same bar, its samples stored as they are.
function fieldByField(name, n) {
  const [width, height] = [160, 96];
  const bits = () => {
    const bytes = [];
    let last = 0;
    let k = 0;
    const u = (v, l) => {
      for (let i = l - 1; i >= 0; i--) {
        last = (last << 1) | ((v >> i) & 1);
        if (++k < 8) continue;
        bytes.push(last);
        last = k = 0;
      }
    };
    const ue = (v) => u(v + 1, 2 * (32 - Math.clz32(v + 1)) - 1);
    const align = () => {
      while (k) u(0, 1);
    };
    const end = () => {
      u(1, 1);
      align();
      return bytes;
    };
    return { bytes, u, ue, align, end };
  };
  const unit = (head, bytes) => {
    const out = [0, 0, 0, 1, head];
    let zeros = 0;
    for (const x of bytes) {
      if (zeros >= 2 && x <= 3) {
        out.push(3);
        zeros = 0;
      }
      out.push(x);
      zeros = x ? 0 : zeros + 1;
    }
    return Buffer.from(out);
  };
  const set = (...fields) => {
    const b = bits();
    for (const [v, l] of fields) {
      if (l) b.u(v, l);
      else b.ue(v);
    }
    return b.end();
  };
  // The stream's own values, then the picture's: main profile, frames that may
  // be two fields, one slice a field.
  const sps = unit(0x67, set([77, 8], [0, 8], [30, 8], [0], [0], [0], [4], [1], [0, 1], [width / 16 - 1], [height / 32 - 1], [0, 1], [0, 1], [1, 1], [0, 1], [0, 1]));
  const pps = unit(0x68, set([0], [0], [0, 1], [0, 1], [0], [0], [0], [0, 1], [0, 2], [0], [0], [0], [1, 1], [0, 1], [0, 1]));
  const out = [];
  for (let i = 0; i < 2 * n; i++) {
    const [frame, field] = [i >> 1, i % 2];
    const first = i % 50 === 0;
    if (first) out.push(sps, pps);
    const b = bits();
    b.ue(0);
    b.ue(7);
    b.ue(0);
    b.u((frame % 25) % 16, 4);
    b.u(1, 1);
    b.u(field, 1);
    if (first) b.ue((i / 50) % 2);
    b.u((i % 50) & 255, 8);
    b.u(0, first ? 2 : 1);
    b.ue(0);
    b.ue(1);
    const bar = 4 * (i % 25) + 20;
    for (let m = 0; m < (width * height) / 512; m++) {
      b.ue(25);
      b.align();
      const left = (m % (width / 16)) * 16 - bar;
      for (let y = 0; y < 16; y++) for (let x = left; x < left + 16; x++) b.bytes.push(x >= 0 && x < 20 ? 220 : 60);
      for (let c = 0; c < 128; c++) b.bytes.push(128);
    }
    out.push(unit(first ? 0x65 : 0x61, b.end()));
  }
  const file = path.join(dir, name);
  fs.writeFileSync(file, Buffer.concat(out));
  return file;
}

test("a picture whose two fields are pictures of their own has no comb either, also in an MP4 or a MOV it was put into as it is, where no ffprobe names its fields", async () => {
  const ts = path.join(dir, "by-field.ts");
  ffmpeg(["-framerate", "25", "-i", fieldByField("by-field.h264", 50), "-c", "copy", ts]);
  assert.ok(comb(ts) > 4, `the film has a comb: ${comb(ts)}`);
  for (const ext of ["ts", "mp4", "mov"]) {
    const file = path.join(dir, `by-field-as.${ext}`);
    ffmpeg(["-i", ts, "-c", "copy", file]);
    const made = await cut(file, []);
    assert.ok(comb(made.out) < 0.1, `${ext}: ${comb(made.out)} pixels a row differ from the row above`);
  }
});

test("whole pictures a film writes as interlaced stay as they are, the fields of an MPEG-4 are found by its frames, and those of a film its file turns as they lie in it", async () => {
  const CODED = ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-qp", "4", "-flags", "+ildct+ilme", "-x264-params", "tff=1"];
  // Fine lines all over that move: how far each row is from the two beside it. Made whole
  // once more, the picture would lose them.
  const whole = path.join(dir, "whole-as-fields.mp4");
  ffmpeg(["-f", "lavfi", "-i", "mandelbrot=s=320x180:r=25:start_scale=1.5:end_scale=0.3:end_pts=100", "-t", "2", ...CODED, whole]);
  const fine = (file) => {
    const y = light(file);
    let off = 0;
    for (let k = 0; k < y.length; k++) if (k % 57_600 >= 320 && k % 57_600 < 57_280) off += Math.abs(2 * y[k] - y[k - 320] - y[k + 320]);
    return off / y.length;
  };
  const kept = await cut(whole, []);
  assert.deepEqual(kept.grid.interlaced, { whole: true, order: null });
  const [was, is] = [whole, kept.out].map(fine);
  assert.ok(Math.abs(is - was) < 0.1 * was, `${was}, then ${is}`);

  // A bar that goes four pixels a field, in an MPEG-4 as older cameras wrote it: no ffprobe
  // names its fields.
  const bar = (i, y) => {
    y.fill(60);
    for (let r = 0; r < 96; r++) y.fill(220, r * 160 + 4 * (i % 25) + 20, r * 160 + 4 * (i % 25) + 40);
  };
  const fields = film("lies.mp4", { height: 96, rate: "50", n: 100, paint: bar, output: ["-vf", "interlace=scan=tff:lowpass=0", "-flags", "+ildct+ilme"] });
  const older = path.join(dir, "older.avi");
  ffmpeg(["-i", fields, "-c:v", "mpeg4", "-q:v", "2", "-flags", "+ildct+ilme", older]);
  assert.ok(comb(older) > 4, `the film has a comb: ${comb(older)}`);
  // A HuffYUV, whose decoder says nothing of its frames, by what the file names.
  const huff = path.join(dir, "huff.mkv");
  ffmpeg(["-i", fields, "-c:v", "huffyuv", "-pix_fmt", "yuv422p", "-flags", "+ildct+ilme", huff]);
  assert.ok(comb(huff) > 4, `the HuffYUV has a comb: ${comb(huff)}`);
  for (const file of [older, huff]) {
    const { out } = await cut(file, []);
    assert.ok(comb(out) < 0.1, `${path.basename(file)}: ${comb(out)} pixels a row differ from the row above`);
  }

  // Turned a quarter either way and upside down it comes out as it does upright.
  const upright = light((await cut(fields, [])).out);
  for (const [turn, back] of [[90, "transpose=clock"], [180, "hflip,vflip"], [270, "transpose=cclock"]]) {
    const file = path.join(dir, `lies-${turn}.mp4`);
    ffmpegOneOf(["-display_rotation", String(turn), "-i", fields, "-c", "copy", file], ["-i", fields, "-c", "copy", "-metadata:s:v:0", `rotate=${turn}`, file]);
    const y = light((await cut(file, [])).out, back);
    assert.equal(y.length, upright.length);
    const most = y.reduce((far, one, k) => Math.max(far, Math.abs(one - upright[k])), 0);
    assert.ok(most < 40, `turned by ${turn} a point is off by ${most}`);
  }
  // Mirrored too. ffmpeg 4.4 has no such option, nor does it mirror a picture whose file says so.
  for (const [flip, back] of [["-display_hflip", "hflip"], ["-display_vflip", "vflip"]]) {
    const file = path.join(dir, `lies${flip}.mp4`);
    if (spawnSync("ffmpeg", ["-nostdin", "-v", "error", "-y", flip, "-i", fields, "-c", "copy", file]).status) continue;
    const y = light((await cut(file, [])).out, back);
    const most = y.reduce((far, one, k) => Math.max(far, Math.abs(one - upright[k])), 0);
    assert.ok(most < 40, `with ${flip} a point is off by ${most}`);
  }
});

test("a tape's picture, which no MP4 holds as it is, is made whole too where nothing of it is cut, in a clean and under a fit", () => {
  const voice = take("tape-voice.wav", { seconds: 4, spans: [[0.5, 1.6], [2.2, 3.4]] });
  const tape = path.join(dir, "tape.avi");
  // A bar as high as the picture that goes eight pixels a field.
  ffmpeg(["-f", "lavfi", "-i", "color=c=0x303030:s=720x576:r=50:d=4", "-f", "lavfi", "-i", "color=c=white:s=40x576:r=50:d=4", "-i", voice, "-filter_complex", "[0][1]overlay=x=mod(400*t\\,660),format=yuv420p,interlace=scan=bff:lowpass=0,setsar=16/15[v]", "-map", "[v]", "-map", "2:a", "-r", "25", "-c:v", "dvvideo", "-c:a", "pcm_s16le", tape]);
  const lines = (file) => {
    const y = light(file);
    let off = 0;
    for (let k = 0; k < y.length; k++) if (k % 414_720 >= 720 && Math.abs(y[k] - y[k - 720]) > 60) off++;
    return off / (y.length / 720);
  };
  assert.ok(lines(tape) > 4, `the tape has a comb: ${lines(tape)}`);
  for (const [name, args] of [["clean.mp4", ["clean", tape]], ["mix.mp4", [voice, "--cues", "0", "--video", tape, "--video-sound", "drop"]]]) {
    const out = path.join(dir, `tape-${name}-out`);
    const r = run([...args, "--out", out]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(lines(path.join(out, name)) < 0.1, `${name}: ${lines(path.join(out, name))} pixels a row differ from the row above`);
  }
});

// Twelve patches of known colors, four across, and what a Mac shows of an HDR
// video on an ordinary screen, measured with macOS 26.7 (AVFoundation) on
// patches stored as inHdr() stores them: a color, then what it came out as
// from HLG and from PQ. 255 is a white of 203 cd/m2, and what is above it is
// brighter: 345 is twice that light, 508 4.9 times.
const PATCHES = [[238, 238, 233], [255, 255, 255], [128, 128, 128], [0, 0, 0], [26, 107, 69], [200, 30, 30], [30, 60, 200], [240, 200, 20], [246, 245, 241], [255, 0, 255], [90, 140, 200], [60, 60, 70]];
const MAC = [
  [[115, 82, 68], [93, 65, 54], [116, 82, 68]],
  [[194, 150, 130], [134, 102, 88], [196, 152, 132]],
  [[112, 224, 128], [70, 145, 80], [111, 222, 128]],
  [[0, 255, 255], [0, 159, 159], [0, 243, 242]],
  [[224, 163, 46], [151, 108, 27], [225, 165, 46]],
  [[56, 61, 150], [44, 48, 122], [56, 62, 152]],
  [[175, 54, 60], [135, 39, 44], [176, 55, 61]],
  [[52, 52, 52], [49, 49, 49], [52, 52, 52]],
  [[243, 243, 242], [150, 150, 149], [225, 225, 225]],
  [[154, 304, 176], [88, 181, 102], [134, 255, 151]],
  [[345, 345, 345], [194, 194, 194], [250, 250, 250]],
  [[508, 508, 508], [255, 255, 255], [255, 255, 255]],
];
const MATRIX = { smpte170m: [0.299, 0.114], bt470bg: [0.299, 0.114], bt709: [0.2126, 0.0722], bt2020nc: [0.2627, 0.0593] };

// Red, green and blue, 0 to 255, as brightness and two color differences, 0
// to 255 too, and back.
function stored([r, g, b], matrix, full = false) {
  const [kr, kb] = MATRIX[matrix];
  const y = (kr * r + (1 - kr - kb) * g + kb * b) / 255;
  const [u, v] = [(b / 255 - y) / (2 - 2 * kb), (r / 255 - y) / (2 - 2 * kr)];
  return full ? [255 * y, 128 + 255 * u, 128 + 255 * v] : [16 + 219 * y, 128 + 224 * u, 128 + 224 * v];
}
function shown([Y, U, V], matrix) {
  const [kr, kb] = MATRIX[matrix];
  const [y, u, v] = [(Y - 16) / 219, (U - 128) / 224, (V - 128) / 224];
  const [r, b] = [y + (2 - 2 * kr) * v, y + (2 - 2 * kb) * u];
  return [r, (y - kr * r - kb * b) / (1 - kr - kb), b].map((n) => Math.min(255, Math.max(0, 255 * n)));
}

// A plain color as BT.2100 stores it, white at 203 cd/m2: PQ, or HLG for a
// screen of 1000 cd/m2, in the red, green and blue of BT.2020 or of Display P3.
const FROM_709 = {
  bt2020: [[0.6274, 0.3293, 0.0433], [0.0691, 0.9195, 0.0114], [0.0164, 0.088, 0.8956]],
  p3: [[0.8225, 0.1775, 0], [0.0332, 0.9668, 0], [0.0171, 0.0724, 0.9105]],
};
const LUMA = { bt2020: [0.2627, 0.678, 0.0593], p3: [0.229, 0.6917, 0.0793] };
function inHdr(rgb, kind, of = "bt2020") {
  const light = rgb.map((n) => (n / 255 <= 0.04045 ? n / 255 / 12.92 : ((n / 255 + 0.055) / 1.055) ** 2.4));
  const wide = FROM_709[of].map((row) => 203 * row.reduce((sum, k, i) => sum + k * light[i], 0));
  if (kind === "pq") return wide.map((n) => 255 * ((0.8359375 + 18.8515625 * (n / 10000) ** 0.1593017578125) / (1 + 18.6875 * (n / 10000) ** 0.1593017578125)) ** 78.84375);
  const all = LUMA[of].reduce((sum, k, i) => sum + k * wide[i], 0) / 1000;
  return wide.map((n) => {
    const e = all > 0 ? (n / 1000) * all ** (1 / 1.2 - 1) : 0;
    return 255 * (e <= 1 / 12 ? Math.sqrt(3 * e) : 0.17883277 * Math.log(12 * e - 0.28466892) + 0.55991073);
  });
}

// Two tenths of a second of the patches, stored without loss in Matroska.
// `matrix` is what they are stored by (none for red, green and blue), `tags`
// what the file says of its colors: range, matrix, transfer, primaries.
// `animation` is a screen recorder's, which says nothing of them, in a MOV,
// `pixels` how much wider than high the video's pixels are, and `of` whose red,
// green and blue an HDR one is stored in, where they are not BT.2020's.
function patches(name, { width = 640, height = 360, pixels: shape = 1, matrix, full = false, hdr = null, of, animation = false, tags: [range = null, space = null, transfer = null, primaries = null] = [], colors: own = PATCHES }) {
  const file = path.join(dir, `colors-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.${animation ? "mov" : "mkv"}`);
  const [pixels, raw] = hdr ? ["yuv420p10le", "yuv420p10le"] : matrix ? ["yuv420p", "yuv420p"] : [animation ? "rgb24" : "bgr0", "gbrp"];
  const colors = own.map((rgb) => (matrix ? stored(hdr ? inHdr(rgb, hdr, of) : rgb, matrix, full) : [rgb[1], rgb[2], rgb[0]]).map((n) => Math.round(hdr ? 4 * n : n)));
  const plane = (w, h, i) => {
    const out = hdr ? new Uint16Array(w * h) : new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = colors[Math.floor((4 * x) / w) + 4 * Math.floor((3 * y) / h)][i];
    return Buffer.from(out.buffer);
  };
  const half = matrix ? 2 : 1;
  const one = Buffer.concat([plane(width, height, 0), plane(width / half, height / half, 1), plane(width / half, height / half, 2)]);
  const said = [["range", range], ["colorspace", space], ["color_trc", transfer], ["color_primaries", primaries]].filter(([, is]) => is);
  const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", raw, "-s", `${width}x${height}`, ...(range ? ["-color_range", range] : []), "-framerate", "30", "-i", "pipe:0", "-vf", [`setsar=${shape}`, ...(said.length ? [`setparams=${said.map(([key, is]) => `${key}=${is}`).join(":")}`] : [])].join(","), ...said.flatMap(([key, is]) => [`-${key === "range" ? "color_range" : key}`, is]), "-c:v", animation ? "qtrle" : "ffv1", "-pix_fmt", pixels, file], { input: Buffer.concat(Array(6).fill(one)), maxBuffer: 1 << 26 });
  assert.equal(r.status, 0, String(r.stderr));
  return file;
}
// What a file says of its colors, in the order of `tags`, "" for what it does
// not name.
const saysOf = (file) => {
  const { color_range: range, color_space: space, color_transfer: transfer, color_primaries: primaries } = pictureOf(file);
  return [range, space, transfer, primaries].map((is) => (!is || is === "unknown" ? "" : is));
};
const T709 = ["tv", "bt709", "bt709", "bt709"];
const T601 = ["tv", "smpte170m", "smpte170m", "smpte170m"];
const HD = { width: 1280, height: 720 };

test("the finished file says how its colors are stored and shows those of the video: as the video names them in the range of a TV, by its height where it names none, by the matrix of BT.709 and the primaries and the transfer the video names from full range and from red, green and blue, and in BT.709 from HDR, which it shows as a Mac does on an ordinary screen", async () => {
  for (const [name, how, says, wanted = PATCHES] of [
    ["HD that says nothing", { ...HD, matrix: "bt709" }, T709],
    ["HD that says BT.709", { ...HD, matrix: "bt709", tags: T709 }, T709],
    ["HD in full range", { ...HD, matrix: "bt709", full: true, tags: ["pc", "bt709", "bt709", "bt709"] }, T709],
    ["HD in full range, its pixels wide", { ...HD, pixels: "3/2", matrix: "bt709", full: true, tags: ["pc", "bt709", "bt709", "bt709"] }, T709],
    // Its range is a TV's now, its colors those of the screen it was taken on.
    ["HD in full range of a P3 screen", { ...HD, matrix: "bt709", full: true, tags: ["pc", "bt709", "iec61966-2-1", "smpte432"] }, ["tv", "bt709", "iec61966-2-1", "smpte432"]],
    ["HD in full range that names its primaries alone", { ...HD, matrix: "bt709", full: true, tags: ["pc", null, null, "smpte432"] }, ["tv", "bt709", "bt709", "smpte432"]],
    ["BT.2020 in full range without HDR", { ...HD, matrix: "bt2020nc", full: true, tags: ["pc", "bt2020nc", "bt2020-10", "bt2020"] }, ["tv", "bt709", "bt2020-10", "bt2020"]],
    // Named by its primaries or its transfer alone, it keeps that name.
    ["HD of a P3 screen that names its primaries alone", { ...HD, matrix: "bt709", tags: ["tv", null, null, "smpte432"] }, ["tv", "bt709", "bt709", "smpte432"]],
    ["SD that names its transfer alone", { matrix: "smpte170m", tags: ["tv", null, "iec61966-2-1"] }, ["tv", "smpte170m", "iec61966-2-1", "smpte170m"]],
    ["SD that says nothing", { matrix: "smpte170m" }, T601],
    ["SD that says BT.601", { matrix: "smpte170m", tags: T601 }, T601],
    ["SD that says PAL's BT.601", { matrix: "bt470bg", tags: ["tv", "bt470bg", "smpte170m", "bt470bg"] }, ["tv", "bt470bg", "smpte170m", "bt470bg"]],
    ["SD that says BT.709", { matrix: "bt709", tags: T709 }, T709],
    ["SD that names its matrix alone", { matrix: "bt709", tags: ["tv", "bt709"] }, ["tv", "bt709", "", ""]],
    ["SD in full range that says no more", { matrix: "smpte170m", full: true, tags: ["pc"] }, T709],
    ["BT.2020 without HDR", { ...HD, matrix: "bt2020nc", tags: ["tv", "bt2020nc", "bt2020-10", "bt2020"] }, ["tv", "bt2020nc", "bt2020-10", "bt2020"]],
    ["red, green and blue", HD, T709],
    ["red, green and blue that say their range", { ...HD, tags: ["pc"] }, T709],
    ["red, green and blue of a screen", { ...HD, animation: true }, T709],
    ["red, green and blue of a P3 screen", { ...HD, tags: ["pc", null, "iec61966-2-1", "smpte432"] }, ["tv", "bt709", "iec61966-2-1", "smpte432"]],
    ["HLG", { ...HD, matrix: "bt2020nc", hdr: "hlg", tags: ["tv", "bt2020nc", "arib-std-b67", "bt2020"], colors: MAC.map(([rgb]) => rgb) }, T709, MAC.map(([, hlg]) => hlg)],
    ["PQ", { ...HD, matrix: "bt2020nc", hdr: "pq", tags: ["tv", "bt2020nc", "smpte2084", "bt2020"], colors: MAC.map(([rgb]) => rgb) }, T709, MAC.map(([, , pq]) => pq)],
    ["HLG in Display P3", { ...HD, matrix: "bt2020nc", hdr: "hlg", of: "p3", tags: ["tv", "bt2020nc", "arib-std-b67", "smpte432"], colors: MAC.map(([rgb]) => rgb) }, T709, MAC.map(([, hlg]) => hlg)],
    // As a Mac records its HDR screen. The red of the strong cyan is just black, where a color between two
    // points of the table is off by the most steps, and by none that anybody sees.
    ["PQ in Display P3", { ...HD, matrix: "bt2020nc", hdr: "pq", of: "p3", most: 11, tags: ["tv", "bt2020nc", "smpte2084", "smpte432"], colors: MAC.map(([rgb]) => rgb) }, T709, MAC.map(([, , pq]) => pq)],
  ]) {
    const file = patches(name, how);
    const made = await cut(file, [[2, 4]]);
    assert.deepEqual(saysOf(made.out), says, name);
    assert.equal(made.hdr, how.hdr || null, name);
    const { width, height } = pictureOf(made.out);
    assert.deepEqual([width, height], [name.endsWith("wide") ? 1920 : how.width || 640, how.height || 360], name);
    const { stdout } = spawnSync("ffmpeg", ["-v", "error", "-i", made.out, "-frames:v", "1", "-f", "rawvideo", "-"], { maxBuffer: 1 << 26 });
    assert.equal(stdout.length, width * height * 1.5, name);
    // What stands in the middle of each patch.
    const off = wanted.map((rgb, i) => {
      const [x, y] = [Math.floor((((i % 4) + 0.5) * width) / 8), Math.floor(((Math.floor(i / 4) + 0.5) * height) / 6)];
      const at = width * height + (y * width) / 2 + x;
      const got = shown([stdout[2 * y * width + 2 * x], stdout[at], stdout[at + (width * height) / 4]], says[1]);
      const by = got.map((n, k) => n - rgb[k]);
      assert.ok(by.every((n) => Math.abs(n) <= (how.most || 5)), `${name}: ${rgb} came out as ${got.map(Math.round)}`);
      return by;
    }).flat();
    // All of them a little brighter or darker is a fault no single one shows.
    const mean = off.reduce((sum, n) => sum + n, 0) / off.length;
    assert.ok(Math.abs(mean) <= (how.hdr ? 1.5 : 2.5), `${name}: the patches are off by ${mean.toFixed(2)} on average`);
  }
});

// Three colors as an HDR video stores them (of 1023), each with a channel that
// the table gets wrong first: with stored values in place of light in it by 32
// to 54 of 255, at 33 points by 4 to 16, with ffmpeg's white taken for lut3d's
// by 3 to 30. What they come to was worked out apart from the kit's code.
test("a strong color between the points of an HDR video's table comes out as the formula has it", () => {
  const [side, white] = [16, 255 * 256];
  for (const [kind, held, wanted] of [
    ["hlg", [838, 1021, 857], [35.9, 255, 163.2]],
    ["pq", [657, 614, 967], [57.1, 147.6, 255]],
    ["pq", [674, 389, 1017], [0, 0, 255]],
  ]) {
    const work = fs.mkdtempSync(path.join(dir, "table-"));
    fs.writeFileSync(path.join(work, tableName(kind)), tableOf(kind));
    const [r, g, b] = held.map((n) => Math.round((white * n) / 1023));
    const plain = Buffer.concat([g, b, r].map((n) => Buffer.from(new Uint16Array(side * side).fill(n).buffer)));
    const run = spawnSync("ffmpeg", ["-v", "error", "-f", "rawvideo", "-pix_fmt", "gbrp16le", "-s", `${side}x${side}`, "-i", "pipe:0", "-vf", toPlain(kind), "-f", "rawvideo", "-pix_fmt", "gbrp16le", "pipe:1"], { cwd: work, input: plain });
    assert.equal(run.status, 0, String(run.stderr));
    const got = [2, 0, 1].map((plane) => (255 * run.stdout.readUInt16LE(2 * side * side * plane)) / white);
    got.forEach((n, k) => assert.ok(Math.abs(n - wanted[k]) <= 2, `${kind} ${held} came out as ${got.map((one) => one.toFixed(1))}, not as ${wanted}`));
  }
});

// An MP4 as an iPhone's HDR one is in this: it says how bright the room was that
// its colors are made for (the box amve: 314 lux, white D65). The box goes into the
// description of its picture; the index stands last, so no place in it moves.
function saysItsRoom(file) {
  const bytes = fs.readFileSync(file);
  const box = Buffer.alloc(16);
  box.writeUInt32BE(16, 0);
  box.write("amve", 4, "latin1");
  box.writeUInt32BE(3140000, 8);
  box.writeUInt16BE(15635, 12);
  box.writeUInt16BE(16450, 14);
  const inside = [];
  let [from, to] = [0, bytes.length];
  for (const name of ["moov", "trak", "mdia", "minf", "stbl", "stsd", "avc1"]) {
    let at = from;
    while (at < to && bytes.toString("latin1", at + 4, at + 8) !== name) at += bytes.readUInt32BE(at);
    assert.ok(at < to, `${name} is in the file`);
    inside.push(at);
    [from, to] = [at + (name === "stsd" ? 16 : 8), at + bytes.readUInt32BE(at)];
  }
  for (const at of inside) bytes.writeUInt32BE(bytes.readUInt32BE(at) + box.length, at);
  fs.writeFileSync(file, Buffer.concat([bytes.subarray(0, to), box, bytes.subarray(to)]));
}

test("the picture of an HDR video says nothing of HDR any more, neither of its colors nor of the screen and the room it was made for", async () => {
  // PQ as HDR10 is, with the screen it was made on and its brightest light, which
  // the x264 beside ffmpeg 4.4 does not write, and the room, which ffmpeg reads
  // from 6.1 on.
  const screen = "mastering-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,50):cll=1000,200";
  const tags = ["-color_range", "tv", "-colorspace", "bt2020nc", "-color_trc", "smpte2084", "-color_primaries", "bt2020"];
  const file = film("hdr10.mp4", { n: 12, output: ["-vf", "setparams=range=tv:colorspace=bt2020nc:color_trc=smpte2084:color_primaries=bt2020", "-pix_fmt", "yuv420p10le", "-x264-params", screen, ...tags] });
  saysItsRoom(file);
  const said = (video) => {
    const r = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_frames", "-show_streams", "-read_intervals", "%+#1", video], { maxBuffer: 1 << 26 });
    assert.equal(r.status, 0, String(r.stderr));
    return String(r.stdout);
  };
  assert.match(said(file), /smpte2084/);
  const made = await cut(file, []);
  assert.equal(made.hdr, "pq");
  assert.doesNotMatch(said(made.out), /mastering display|content light|max_luminance|max_content|ambient|smpte2084|bt2020/i);
  assert.equal(fs.readFileSync(made.out).indexOf("amve"), -1);
});

// A film of noise, which x264 takes a lot of bits for.
const noise = (name, n) => {
  let seed = 12345;
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  return film(name, { width: 320, height: 180, rate: "60", n, paint: (i, y) => y.forEach((_, k) => (y[k] = 40 + 170 * next())) });
};
// The bits of each second of a file's picture.
const bitsOf = (file) => pictureOf(file).packets.reduce((all, p) => {
  const k = Math.floor(Number(p.pts_time) + 1e-6);
  all[k] = (all[k] || 0) + 8 * Number(p.size);
  return all;
}, []);

test("the finished picture keeps under a ceiling of twice the bits of the video's busiest second, 4 Mbit/s at least", async () => {
  // Thirty frames of 1000 bytes a second, and from 1.6 s on for a second of 5000.
  const times = range(120).map((i) => i / 30);
  assert.equal(busiestOf(times, times.map((t) => (t >= 1.6 && t < 2.6 ? 5000 : 1000))), 8 * 30 * 5000);
  assert.equal(busiestOf([], []), 0);
  const file = noise("noise.mp4", 240);
  const grid = await gridOf(file, await probe(file));
  const most = Math.max(...bitsOf(file));
  assert.ok(grid.busiest >= most && grid.busiest < 1.02 * most, `${grid.busiest} of ${most}`);
  // Two seconds of the ceiling are let through at the start.
  const under = async (busiest) => (await cut(file, [], { grid: (g) => ({ ...g, busiest }) })).out;
  for (const [busiest, least, highest] of [[1e5, 3.2e6, 4.4e6], [3e6, 5e6, 6.6e6], [grid.busiest, 8e6, Infinity]]) {
    const bits = bitsOf(await under(busiest)).slice(2);
    assert.ok(Math.min(...bits) > least && Math.max(...bits) < highest, `${busiest}: ${bits}`);
  }
  // x264 names the level a player has to have by the ceiling, and few have 6.
  assert.ok(pictureOf(await under(4e8)).level < 60, "whatever the video brings");
});

test("a picture's end that its file states far past its last frame counts where the sound still runs there, and else no further than an hour, so a broken header asks for no days of picture", async () => {
  const file = film("stated.mp4", { n: 30 });
  const info = await probe(file);
  const frames = async (end, heard) => (await gridOf(file, { ...info, video: { ...info.video, end } }, heard)).frames;
  assert.equal(await frames(1), 30);
  assert.equal(await frames(29 / 30 + 3600), 29 + 3600 * 30);
  for (const end of [3700, 86400 * 9, 1e9, NaN, null]) assert.equal(await frames(end), 30, `${end}`);
  // One picture shown under a long talk.
  assert.equal(await frames(5400, 5400), 5400 * 30);
  assert.equal(await frames(5400.4, 5400), 5400 * 30 + 12);
  assert.equal(await frames(86400, 5400), 30);
});

test("an encoder that fails is followed by the next one, the picture of a run that a signal stops, whose encoders all fail or whose file has other frames than stay is not left, nor the table of an HDR one, and the run says why, with the video's name", { skip: process.platform === "win32" && "the stand-ins are shell scripts" }, async (t) => {
  const file = film("encoders.mp4", { n: 30 });
  const hdr = film("encoders-hdr.mp4", { n: 30, output: ["-vf", "setparams=range=tv:colorspace=bt2020nc:color_trc=arib-std-b67:color_primaries=bt2020", "-color_range", "tv", "-colorspace", "bt2020nc", "-color_trc", "arib-std-b67", "-color_primaries", "bt2020"] });
  const short = film("encoders-short.mp4", { n: 7 });
  // An ffmpeg that writes down each encoder it is asked for, and does as `how`
  // has it with one of `encoders`.
  const before = { FFMPEG_PATH: process.env.FFMPEG_PATH, FFPROBE_PATH: process.env.FFPROBE_PATH };
  const stand = path.join(dir, "stand-in", "ffmpeg");
  const log = path.join(dir, "stand-in", "asked.txt");
  fs.mkdirSync(path.dirname(stand));
  t.after(() => Object.entries(before).forEach(([key, was]) => (was === undefined ? delete process.env[key] : (process.env[key] = was))));
  const through = async (encoders, how, run) => {
    fs.writeFileSync(stand, `#!/bin/sh\nfor last in "$@"; do :; done\nfor codec in libx264 h264_videotoolbox mpeg4; do case " $* " in *" -c:v $codec "*) echo $codec >> '${log}' ;; esac; done\ncase " $* " in ${encoders.map((one) => `*" -c:v ${one} "*`).join("|")}) ${how} ;; esac\nexec '${before.FFMPEG_PATH || "ffmpeg"}' "$@"\n`, { mode: 0o755 });
    fs.writeFileSync(log, "");
    Object.assign(process.env, { FFMPEG_PATH: stand, FFPROBE_PATH: before.FFPROBE_PATH || "ffprobe" });
    const got = await run();
    return { ...got, asked: fs.readFileSync(log, "utf8").trim().split("\n") };
  };
  const ALL = ["libx264", "h264_videotoolbox", "mpeg4"];
  // Each says which one it is, after a first part of the file.
  const fails = `echo part > "$last"; echo "no $(tail -1 '${log}') here" >&2; exit 1`;

  const last = await through(ALL.slice(0, 2), fails, () => cut(file, [[0, 10]]));
  assert.deepEqual([last.asked, last.encoder, numbers(last.out)], [ALL, "mpeg4", range(30).slice(10)]);
  // The filters are one argument, whose length the kit asks for beforehand.
  const args = path.join(dir, "stand-in", "arguments.txt");
  const cuts = range(9).map((k) => [3 * k, 3 * k + 1]);
  const one = await through(ALL.slice(0, 1), `printf '%s\\n' "$@" > '${args}'`, () => cut(file, cuts));
  const given = fs.readFileSync(args, "utf8").split("\n");
  assert.equal(given[given.indexOf("-filter_complex") + 1].length, graphLength(cuts, one.grid, one.info));

  const failed = async (video) => {
    const work = fs.mkdtempSync(path.join(dir, "work-"));
    const info = await probe(video);
    const err = await cutPicture(video, info, { cuts: [[0, 10]], grid: await gridOf(video, info), out: path.join(work, "picture.mp4"), work }).then(() => null, (e) => e);
    return { said: err && err.message, left: fs.readdirSync(work) };
  };
  for (const [encoders, how, asked, said] of [
    [ALL, fails, ALL, /: no libx264 here$/],
    [ALL, 'echo part > "$last"; kill -9 $$', ["libx264"], /: ffmpeg was stopped by SIGKILL, as the system stops a program that runs out of memory, among other reasons$/],
    [ALL, `cp '${short}' "$last"; exit 0`, ["libx264"], /: the new picture has 7 frames, where 20 stay$/],
    [ALL, 'echo part > "$last"; exit 0', ["libx264"], /: the new picture cannot be read back, as where the disk filled up while it was written$/],
  ]) {
    for (const video of [file, hdr]) {
      const got = await through(encoders, how, () => failed(video));
      assert.deepEqual([got.asked, got.left], [asked, []], how);
      assert.ok(got.said.startsWith(`Could not cut the picture of ${path.basename(video)}: `), got.said);
      assert.match(got.said, said);
    }
  }
});

test("a cut that leaves nothing, and a run whose folder is gone, are said in plain words", async () => {
  const file = film("words.mp4", { n: 30 });
  const info = await probe(file);
  const grid = await gridOf(file, info);
  const gone = path.join(dir, "gone");
  await assert.rejects(cutPicture(file, info, { cuts: [[0, 12], [12, 30]], grid, out: path.join(dir, "nothing.mp4"), work: dir }), { message: "Could not cut the picture of words.mp4: the cuts leave nothing of it" });
  await assert.rejects(cutPicture(file, info, { cuts: [[0, 12]], grid, out: path.join(gone, "picture.mp4"), work: gone }), (err) => /^Could not cut the picture of words\.mp4: Cannot start \S+ in .*gone: that folder is gone$/.test(err.message));
});

test("a picture is cut as a run cuts it, from a video the run holds open into its hidden folder, an HDR one with its table there too, whatever their names hold", async () => {
  const tags = ["-color_range", "tv", "-colorspace", "bt2020nc", "-color_trc", "arib-std-b67", "-color_primaries", "bt2020"];
  for (const [name, output, hdr] of [["it's a [take], 1:2;.mp4", [], null], ["it's in HDR, 'x' = 3.mp4", ["-vf", "setparams=range=tv:colorspace=bt2020nc:color_trc=arib-std-b67:color_primaries=bt2020", ...tags], "hlg"]]) {
    const file = film(name, { n: 30, output });
    const folder = path.join(dir, `cut [of], ${hdr}; it's`);
    const out = stage(await claim(folder, { kind: "check", inputs: [file] }));
    try {
      const info = await probe(file, media.GIVEN);
      const to = out.tempFile("picture.mp4");
      const made = await cutPicture(file, info, { cuts: [[4, 9]], grid: await gridOf(file, info), out: to, work: out.temp });
      assert.deepEqual([made.hdr, fs.readdirSync(out.temp).filter((one) => one !== "picture.mp4" && /mp4|cube/.test(one))], [hdr, []]);
      // Here the run's folder is reached through the run alone, on Linux.
      const copy = path.join(dir, "as-a-run.mp4");
      fs.copyFileSync(to, copy);
      assert.deepEqual(numbers(copy), range(30).filter((k) => k < 4 || k >= 9));
    } finally {
      out.abort();
      await media.releaseAll();
    }
    assert.equal(fs.existsSync(folder), false);
  }
});

test("a video whose clock starts again part way, as in two recordings put end to end, is not taken for a grid, and one whose frames are only decoded out of the order they show in is", async () => {
  const frames = (first) => (i, y) => numbered(first + i, y);
  const TS = ["-f", "mpegts", "-muxdelay", "0"];
  const [one, two] = [film("one.ts", { rate: "25", n: 100, input: tone(4), output: [...AAC, ...TS] }), film("two.ts", { rate: "25", n: 75, input: tone(3), paint: frames(100), output: [...AAC, ...TS] })];
  const joined = path.join(dir, "joined.ts");
  fs.writeFileSync(joined, Buffer.concat([one, two].map((f) => fs.readFileSync(f))));
  const words = "joined.ts's clock starts again at 0:04, as where two recordings were put end to end, and a cut would lose what comes after it. Make one file of it first, as ffmpeg -i in.ts -c copy out.mp4 does, and clean that.";
  await assert.rejects(async () => gridOf(joined, await probe(joined)), (err) => err.name === "ArgumentError" && err.message === words);
  // The way out: one file with the frames of both, and so in the cut of it.
  const whole = path.join(dir, "whole.mp4");
  assert.equal(spawnSync("ffmpeg", ["-v", "error", "-y", "-i", joined, "-c", "copy", whole]).status, 0);
  assert.deepEqual(numbers(whole), range(175));
  const made = await cut(whole, [[10, 20], [120, 150]]);
  const places = [...range(leadOf(made)).map(() => 0), ...range(175)];
  assert.deepEqual(numbers(made.out), places.filter((_, k) => !(k >= 10 && k < 20) && !(k >= 120 && k < 150)));
  // A copy of a Matroska joined so holds hardly a frame of the second part, so
  // its way out begins with the two recordings. An ffmpeg that stops at the end
  // of the first leaves nothing to refuse.
  const [a, b] = [film("one.mkv", { rate: "25", n: 50, input: tone(2), output: PCM }), film("two.mkv", { rate: "25", n: 50, input: tone(2), paint: frames(50), output: PCM })];
  const both = path.join(dir, "both.mkv");
  fs.writeFileSync(both, Buffer.concat([a, b].map((f) => fs.readFileSync(f))));
  if (pictureOf(both).packets.length > 50) await assert.rejects(async () => gridOf(both, await probe(both)), (err) => err.name === "ArgumentError" && err.message === "both.mkv's clock starts again at 0:02, as where two recordings were put end to end, and a cut would lose what comes after it. Put those recordings together with ffmpeg -f concat -i list.txt -c copy out.mkv instead, and clean that.");
  fs.writeFileSync(path.join(dir, "list.txt"), "file 'one.mkv'\nfile 'two.mkv'\n");
  const again = path.join(dir, "again.mkv");
  assert.equal(spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "concat", "-i", path.join(dir, "list.txt"), "-c", "copy", again]).status, 0);
  assert.deepEqual([...new Set(numbers(again))], range(100));
  const there = await cut(again, [[10, 20], [60, 70]]);
  assert.deepEqual(numbers(there.out), [...range(leadOf(there)).map(() => 0), ...range(100)].filter((_, k) => !(k >= 10 && k < 20) && !(k >= 60 && k < 70)));
  // Two frames a second, three of them B-frames: shown up to 1.5 s before
  // the packet ahead of them.
  const slow = film("slow.mkv", { rate: "2", n: 40, output: ["-bf", "3", "-b_strategy", "0"] });
  assert.equal((await gridOf(slow, await probe(slow))).frames >= 40, true);
  // Three slides, for which ffprobe has no decoding time at all.
  const slides = film("slides.mkv", { rate: "1/5", n: 3, output: ["-bf", "3", "-b_strategy", "0"] });
  assert.equal((await gridOf(slides, await probe(slides))).frames >= 3, true);
});
