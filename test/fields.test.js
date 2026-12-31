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
const { fieldsNamed, FIRST, firstHasTwo, LOOK, framesWhole, fieldsFound, linesTurned, madeWhole } = require(path.join(LIB, "fields.js"));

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

test("what a video's frames need is told by its file, its first frames and a minute of its pictures, and one that says it is whole is not looked at", async () => {
  // `two` is whether the first frames say that they have two fields, `counts` what the look counts.
  const found = async (video, two, counts) => {
    const asked = [];
    const is = await fieldsFound(video, async (args, level) => {
      asked.push(level);
      return args === FIRST ? (two ? "#tb 0: 1/25\n0,          0,          0,        1,   152064, 0x1" : "") : args === LOOK ? `Multi frame detection: TFF: ${counts[0]} BFF: ${counts[1]} Progressive: ${counts[2]} Undetermined: 0\n` : assert.fail(String(args));
    });
    return [is, asked.join(" ")];
  };
  const h264 = (fieldOrder) => ({ codec: "h264", fieldOrder });
  assert.deepEqual(await found(h264("progressive"), true, [99, 0, 0]), [null, ""]);
  assert.deepEqual(await found(h264("unknown"), false, [99, 0, 0]), [null, "error"]);
  assert.deepEqual(await found(h264("unknown"), true, [99, 0, 0]), [{ whole: false, order: null }, "error info"]);
  assert.deepEqual(await found(h264("tt"), true, [0, 0, 99]), [{ whole: true, order: null }, "error info"]);
  // A decoder that leaves it off its frames.
  for (const [fieldOrder, order] of [["tt", "tff"], ["tb", "tff"], ["bb", "bff"], ["bt", "bff"]]) assert.deepEqual(await found({ codec: "cfhd", fieldOrder }, false, [99, 0, 0]), [{ whole: false, order }, "error info"]);
});

test("the lines of a video lie as its matrix has them, also where that mirrors it", () => {
  const sides = (a, b, c, d) => [{ side_data_type: "Frame Cropping", crop_top: 0 }, { side_data_type: "Display Matrix", displaymatrix: `\n00000000: ${[a, b, 0].map((n) => String(n * 65536).padStart(12)).join("")}\n00000001: ${[c, d, 0].map((n) => String(n * 65536).padStart(12)).join("")}\n00000002:            0           0  1073741824\n`, rotation: 5 }];
  for (const [clockwise, ...matrix] of [[0, 1, 0, 0, 1], [90, 0, 1, -1, 0], [180, -1, 0, 0, -1], [270, 0, -1, 1, 0]]) assert.equal(linesTurned(sides(...matrix), 5), clockwise);
  // Mirrored from side to side, upside down, and both ways round over a corner.
  assert.deepEqual([sides(-1, 0, 0, 1), sides(1, 0, 0, -1), sides(0, 1, 1, 0), sides(0, -1, -1, 0)].map((one) => linesTurned(one, 5)), [0, 180, 270, 90]);
  assert.deepEqual([undefined, [], [{ rotation: 90 }]].map((one) => linesTurned(one, 270)), [270, 270, 270]);
});

test("grain, and titles that go up two lines a frame, hide neither whole pictures nor fields, and such titles stay as they are behind a minute of whole pictures", { skip: missing }, () => {
  const films = {
    grain: (rate) => `mandelbrot=s=320x240:r=${rate}:start_scale=1.5:end_scale=0.3:end_pts=${2 * rate},trim=duration=2,lutyuv=y=val/5+16,noise=alls=12:all_seed=7:allf=t+u`,
    // Dashes three rows high, and two on the left, fifty rows a second.
    titles: (rate) => `nullsrc=s=320x1440:r=${rate}:d=2,geq=lum='16+200*lt(mod(floor(Y/16)*37+floor(X/5)*(floor(Y/16)+3),11),5)*lt(mod(Y,16),if(lt(X,48),2,3))':cb=128:cr=128,crop=320:240:0:'floor(${50 / rate}*n)':exact=1`,
  };
  const looked = (graph) => framesWhole(ffmpeg(["-v", "info", "-nostats", "-f", "lavfi", "-i", `${graph}`, ...LOOK]).stderr);
  for (const [name, at] of Object.entries(films)) assert.deepEqual([looked(`${at(25)},format=yuv420p`), looked(`${at(50)},format=yuv420p,interlace=scan=tff:lowpass=0`)], [true, false], name);
  const sum = (how) => ffmpeg(["-v", "error", "-f", "lavfi", "-i", `${films.titles(25)},format=yuv420p`, "-vf", `setfield=tff,${how}`, "-f", "md5", "-"]).stdout;
  assert.equal(sum(madeWhole(0, { whole: true })), sum("null"));
  assert.notEqual(sum(madeWhole()), sum("null"));
});

// 50 moments a second: a bar goes to the right over a picture that stands still, a line of the
// file two fields of them, `first` the one that comes first, or 25 whole pictures.
const MOMENTS = ["-f", "lavfi", "-i", "smptebars=s=320x240:r=50:d=2", "-f", "lavfi", "-i", "color=white:s=24x120:r=50:d=2"];
const BAR = "[0][1]overlay=x='100*t':y=60,format=yuv420p";
const film = (dir, name, filter, more) => ffmpeg(["-v", "error", ...MOMENTS, "-filter_complex", `${BAR},${filter}[v]`, "-map", "[v]", "-r", "25", "-c:v", "libx264", "-crf", "8", ...more, name], dir) && name;
const FIELDS = (first) => ["-flags", "+ilme+ildct", "-x264-params", `${first}=1`];
// What turns a film by so many degrees, and back.
const TURNS = [[90, "transpose=clock", "transpose=cclock"], [180, "hflip,vflip", "hflip,vflip"], [270, "transpose=cclock", "transpose=clock"], [-90, "transpose=cclock", "transpose=clock"]];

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
  for (const [name, order] of [[upper, "tff"], [lower, "bff"]]) {
    const [upright, comb] = [madeWhole(), "null"].map((how) => unlike(name, how));
    assert.ok(upright > comb + 6, `${name}: ${upright} against ${comb}`);
    // Whose decoder says nothing of the frames.
    assert.deepEqual([madeWhole(), madeWhole(0, { order })].map((how) => unlike(name, `setfield=prog,${how}`)), [comb, upright], name);
    for (const [clockwise, turn, back] of TURNS) assert.equal(unlike(name, `${turn},${madeWhole(clockwise)},${back}`), upright, `${name} turned by ${clockwise}`);
  }
});

test("behind a first minute of whole pictures the frames that hold fields are made whole, and all others stay as they are", { skip: missing }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fields-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // A second of whole pictures, then one of fields, and the same film whole all through.
  const halves = (second) => `split[a][b];[a]trim=end=1,select='not(mod(n,2))',setpts=N/25/TB,setfield=tff[x];[b]trim=start=1,setpts=N/50/TB,${second},setfield=tff[y];[x][y]concat=n=2:v=1`;
  const mixed = film(dir, "mixed.mp4", halves("interlace=scan=tff:lowpass=0"), FIELDS("tff"));
  const whole = film(dir, "whole.mp4", halves("select='not(mod(n,2))',setpts=N/25/TB"), FIELDS("tff"));
  // How much each frame has of the lines of two moments: rows against those above and below.
  const combs = (name, filter) => {
    const { stdout } = spawnSync("ffmpeg", ["-nostdin", "-v", "error", "-i", name, "-vf", `${filter},format=gray`, "-f", "rawvideo", "-"], { cwd: dir, maxBuffer: 1 << 28 });
    assert.equal(stdout.length, 50 * 320 * 240, name);
    return Array.from({ length: 50 }, (_, n) => {
      let off = 0;
      for (let row = 70; row < 170; row++) for (let x = 0; x < 320; x++) {
        const at = (n * 240 + row) * 320 + x;
        if (Math.abs(2 * stdout[at] - stdout[at - 320] - stdout[at + 320]) > 60) off++;
      }
      return off;
    });
  };
  // The bars behind have edges of their own in those rows, up to 364 points.
  const those = (list) => list.flatMap((off, n) => (off > 500 ? [n] : []));
  assert.ok(those(combs(mixed, "null")).length > 20 && Math.min(...those(combs(mixed, "null"))) >= 25);
  const left = those(combs(mixed, madeWhole(0, { whole: true })));
  assert.ok(left.length <= 4 && left.every((n) => n >= 25 && n < 29), `frames ${left}`);
  for (const [clockwise, turn, back] of TURNS) assert.deepEqual(those(combs(mixed, `${turn},${madeWhole(clockwise, { whole: true })},${back}`)), left, `turned by ${clockwise}`);
  const hash = (name, filter) => ffmpeg(["-v", "error", "-i", name, "-vf", filter, "-f", "md5", "-"], dir).stdout;
  assert.equal(hash(whole, madeWhole(0, { whole: true })), hash(whole, "null"));
  assert.notEqual(hash(whole, madeWhole()), hash(whole, "null"));
});
