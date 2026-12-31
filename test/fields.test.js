"use strict";

// Whether the frames of a video hold two fields, and what makes a whole picture of each
// (fields.js). The file is the same in every kit that has it, as fields.js is.

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const LIB = path.join(__dirname, "..", "skills", require("../package.json").name, "scripts", "lib");
const { fieldsNamed, FIRST, firstHasTwo, LOOK, framesWhole, madeWhole } = require(path.join(LIB, "fields.js"));

const missing = spawnSync("ffmpeg", ["-version"]).error && !process.env.CI ? "ffmpeg is not installed" : false;
const ffmpeg = (args, dir) => {
  const { status, stdout, stderr } = spawnSync("ffmpeg", ["-hide_banner", "-nostdin", ...args], { cwd: dir, encoding: "utf8", timeout: 120_000 });
  assert.equal(status, 0, stderr);
  return { stdout, stderr };
};

test("whether its frames hold two fields is read from the name of their order, and asked where there is none", () => {
  for (const fieldOrder of ["tt", "bb", "tb", "bt"]) assert.equal(fieldsNamed({ codec: "h264", fieldOrder }), true);
  assert.equal(fieldsNamed({ codec: "h264", fieldOrder: "progressive" }), false);
  for (const codec of ["h264", "dvvideo", "mpeg4", "dnxhd"]) for (const fieldOrder of ["", "unknown", undefined]) assert.equal(fieldsNamed({ codec, fieldOrder }), null, codec);
  for (const codec of ["hevc", "vp9", "av1"]) assert.equal(fieldsNamed({ codec, fieldOrder: "" }), false, codec);
});

test("a film has fields where one of the two comes first in nearly all frames that tell, and is whole where neither does", () => {
  const counted = (upper, lower, whole, not = 0) => framesWhole(`[Parsed_idet_0 @ 0x1] Single frame detection: TFF:     9 BFF:     9 Progressive:     9 Undetermined:     9\n[Parsed_idet_0 @ 0x1] Multi frame detection: TFF: ${String(upper).padStart(5)} BFF: ${String(lower).padStart(5)} Progressive: ${String(whole).padStart(5)} Undetermined: ${String(not).padStart(5)}\n`);
  assert.deepEqual([counted(95, 0, 6, 49), counted(0, 1480, 20), counted(300, 2, 1100)], [false, false, false]);
  assert.deepEqual([counted(0, 0, 1500), counted(38, 37, 25), counted(60, 3, 1400)], [true, true, true]);
  // Nothing moves, or nothing was read: as the file says.
  assert.deepEqual([counted(0, 0, 0, 100), framesWhole(""), framesWhole("Conversion failed!")], [false, false, false]);
});

// 50 moments a second: a bar goes to the right over a picture that stands still, a line of the
// file two fields of them, `first` the one that comes first, or 25 whole pictures.
const MOMENTS = ["-f", "lavfi", "-i", "smptebars=s=320x240:r=50:d=2", "-f", "lavfi", "-i", "color=white:s=24x120:r=50:d=2"];
const BAR = "[0][1]overlay=x='100*t':y=60,format=yuv420p";
const film = (dir, name, filter, more) => ffmpeg(["-v", "error", ...MOMENTS, "-filter_complex", `${BAR},${filter}[v]`, "-map", "[v]", "-r", "25", "-c:v", "libx264", "-crf", "8", ...more, name], dir) && name;
const FIELDS = (first) => ["-flags", "+ilme+ildct", "-x264-params", `${first}=1`];

test("the first frame says whether it has two fields, and a minute of them whether they are two moments", { skip: missing }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fields-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const upper = film(dir, "upper.mp4", "interlace=scan=tff:lowpass=0", FIELDS("tff"));
  const lower = film(dir, "lower.mp4", "interlace=scan=bff:lowpass=0", FIELDS("bff"));
  const whole = film(dir, "whole.mp4", "select='not(mod(n,2))',setpts=N/25/TB", FIELDS("tff"));
  const plain = film(dir, "plain.mp4", "select='not(mod(n,2))',setpts=N/25/TB", []);
  const first = (name) => firstHasTwo(ffmpeg(["-v", "error", "-i", name, ...FIRST], dir).stdout);
  const looked = (name) => framesWhole(ffmpeg(["-v", "info", "-nostats", "-i", name, ...LOOK], dir).stderr);
  assert.deepEqual([upper, lower, whole, plain].map(first), [true, true, true, false]);
  assert.deepEqual([upper, lower, whole].map(looked), [false, false, true]);

  // Each frame is whole then, upright or turned: what is left of the comb where the bar has
  // passed is hardly anything beside the film's own.
  const unlike = (name, filter) => {
    const { stderr } = ffmpeg(["-v", "info", "-nostats", "-i", name, "-i", plain, "-filter_complex", `[0]${filter},trim=start_frame=5,setpts=PTS-STARTPTS[a];[1]trim=start_frame=5,setpts=PTS-STARTPTS[b];[a][b]psnr`, "-f", "null", "-"], dir);
    return Number(/PSNR y:([\d.]+|inf)/.exec(stderr)[1].replace("inf", "99"));
  };
  for (const name of [upper, lower]) {
    const upright = unlike(name, madeWhole());
    assert.ok(upright > unlike(name, "null") + 6, `${name}: ${upright} against ${unlike(name, "null")}`);
    for (const [clockwise, turn, back] of [[90, "transpose=clock", "transpose=cclock"], [180, "hflip,vflip", "hflip,vflip"], [270, "transpose=cclock", "transpose=clock"], [-90, "transpose=cclock", "transpose=clock"]]) assert.equal(unlike(name, `${turn},${madeWhole(clockwise)},${back}`), upright, `${name} turned by ${clockwise}`);
  }
});
