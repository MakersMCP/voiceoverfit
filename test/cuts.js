"use strict";

// What the tests of --max-pause, --words, --cut and --keep on whole files
// share: a run of clean and what it wrote, where a sound lies in another,
// and a video whose every frame carries its own number.

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { dir, run, decode, read, ffmpeg, ffmpegOneOf } = require("./helpers");

const RATE = 48000;
// The steps that change a sound left out, so what stays is the take's own
// samples at another level, and a run is quick.
const PLAIN = ["--skip", "highpass,hum,denoise,deess,compress"];
let runs = 0;
const freshOut = () => path.join(dir, `out-${++runs}`);
// The folders runs work in, each beside the one its run was given, and gone
// with it.
const atWork = () => fs.readdirSync(dir).filter((n) => n.startsWith(".voiceoverfit-"));
function clean(file, more = [], options = {}) {
  const out = freshOut();
  const r = run(["clean", file, "--out", out, "--json", ...more], options);
  assert.equal(r.status, 0, r.stderr);
  return { out, c: read(path.join(out, "clean.json")), said: JSON.parse(r.stdout), md: fs.readFileSync(path.join(out, "VOICE.md"), "utf8"), x: decode(path.join(out, "voice.wav")), log: r.stderr };
}
function refuses(file, more, words, code = 2) {
  const out = freshOut();
  const r = run(["clean", file, "--out", out, ...more]);
  assert.equal(r.status, code, `${r.stdout}${r.stderr}`);
  for (const w of [words].flat()) assert.match(r.stderr, w);
  assert.ok(!fs.existsSync(out), "nothing is left of a run that was refused");
  assert.deepEqual(atWork(), []);
}
const at = (cuts) => cuts.map((c) => [c.from, c.to]);
const kinds = (c) => c.cuts.map((x) => x.kind);
const about = (got, want, by = 0.006, text = "") => {
  assert.equal(got.length, want.length, `${text} ${JSON.stringify(got)}`);
  got.forEach((g, i) => [0, 1].forEach((k) => assert.ok(Math.abs(g[k] - want[i][k]) <= by, `${text} ${JSON.stringify(got)} is not ${JSON.stringify(want)}`)));
};

// Where the sound of `x` from `from` to `to` lies in `y`, looked for within
// `reach` seconds of `near`: the time and how alike the two are, 1 the same.
function find(x, y, from, to, near, reach = 0.06) {
  const a = Math.round(from * RATE);
  const n = Math.round(to * RATE) - a;
  let best = { like: -1, at: NaN };
  const alike = (b, step) => {
    let xy = 0;
    let xx = 0;
    let yy = 0;
    for (let i = 0; i < n; i += step) {
      const p = x[a + i];
      const q = y[b + i] || 0;
      xy += p * q;
      xx += p * p;
      yy += q * q;
    }
    return xy / Math.sqrt(xx * yy + 1e-30);
  };
  const mid = Math.round(near * RATE);
  const far = Math.round(reach * RATE);
  for (let b = Math.max(0, mid - far); b <= mid + far; b++) {
    const like = alike(b, 7);
    if (like > best.like) best = { like, at: b / RATE, b };
  }
  return { like: alike(best.b, 1), at: best.at };
}

// A video whose every frame carries its own number, in twelve blocks side by
// side, each black or white, so what a frame of a cut video shows is known to
// the frame. `sound` lies under it as it is, `late` seconds after the first
// frame, or before it where that is under 0.
const BITS = 12;
const BLOCK = 16;
function numbered(name, { sound, seconds, rate = "30", late = 0, audio = ["-c:a", "pcm_s16le"] }) {
  const [n, d = 1] = rate.split("/").map(Number);
  const width = BITS * BLOCK;
  const height = 64;
  const one = Buffer.alloc(width * height);
  const raw = path.join(dir, `${name}.raw`);
  const fd = fs.openSync(raw, "w");
  for (let k = 0; k < Math.round((seconds * n) / d); k++) {
    for (let x = 0; x < width; x++) one[x] = (k >> Math.floor(x / BLOCK)) & 1 ? 235 : 16;
    for (let y = 1; y < height; y++) one.copy(one, y * width, 0, width);
    fs.writeSync(fd, one);
  }
  fs.closeSync(fd);
  const picture = path.join(dir, `picture-of-${name}`);
  ffmpeg(["-f", "rawvideo", "-pix_fmt", "gray", "-s", `${width}x${height}`, "-r", rate, "-i", raw, "-c:v", "libx264", "-preset", "ultrafast", "-crf", "20", "-pix_fmt", "yuv420p", picture]);
  fs.rmSync(raw);
  const file = path.join(dir, name);
  const from = (seconds) => (seconds > 0 ? ["-itsoffset", String(seconds)] : []);
  if (sound) ffmpeg([...from(-late), "-i", picture, ...from(late), "-i", sound, "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", ...audio, file]);
  else fs.renameSync(picture, file);
  return file;
}
// The frames of such a video, or of what was cut from one: the number each
// carries and the time it shows at.
function framesOf(file) {
  const raw = path.join(dir, `frames-${++runs}.raw`);
  const as = ["-i", file, "-map", "0:v:0", "-vf", `scale=${BITS}:1:flags=area,format=gray`];
  ffmpegOneOf([...as, "-fps_mode", "passthrough", "-f", "rawvideo", raw], [...as, "-vsync", "0", "-f", "rawvideo", raw]);
  const px = fs.readFileSync(raw);
  fs.rmSync(raw);
  const r = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "frame=best_effort_timestamp_time", "-of", "json", file], { encoding: "utf8", maxBuffer: 1 << 28 });
  assert.equal(r.status, 0, r.stderr);
  const times = JSON.parse(r.stdout).frames.map((f) => Number(f.best_effort_timestamp_time));
  assert.equal(px.length, times.length * BITS, `${px.length / BITS} pictures for ${times.length} frames`);
  return times.map((t, i) => ({ t, n: [...px.subarray(i * BITS, (i + 1) * BITS)].reduce((sum, v, bit) => sum + (v > 125 ? 1 << bit : 0), 0) }));
}

module.exports = { RATE, PLAIN, freshOut, atWork, clean, refuses, at, kinds, about, find, numbered, framesOf };
