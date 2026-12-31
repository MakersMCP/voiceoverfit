"use strict";

// The picture of a video that is cut: its frames on one steady grid, those
// of the cuts left out, and what stays encoded once, into an MP4 without
// sound. The grid starts where the video's timeline does, which is where
// voice.wav starts, and a place of it is `d / n` seconds long, so the sound
// is cut by the same numbers and stays with the picture however many cuts
// there are.

const fs = require("node:fs");
const path = require("node:path");
const { INPUT, LAST_STANDS, noTurn, ffmpeg, eachPacket, twoFields, wrote, readError } = require("./ffmpeg");
const { madeWhole } = require("./fields");
const { ArgumentError } = require("./errors");
const { kindOf, toPlain, tableOf, tableName } = require("./hdr");

// The rates most videos have, and the ones a grid may have: a rate over MOST
// is divided and one under LEAST multiplied by a whole number, so each frame
// is shown as long as before.
const USUAL = [[24000, 1001], [24, 1], [25, 1], [30000, 1001], [30, 1], [48, 1], [50, 1], [60000, 1001], [60, 1]];
const MOST = 60.5;
const LEAST = 23.9;
const valueOf = ([n, d]) => n / d;
const lowest = ([n, d]) => {
  let [a, b] = [n, d];
  while (b) [a, b] = [b, a % b];
  return [n / a, d / a];
};

// How many frames a second follow each other, by the times of the frames, in
// order, or 0 where no two of them state one: by the mean of the steps about
// as long as the middle one, so a picture that stands still for a while counts
// as what it is when it moves, and a file that counts in milliseconds, where
// most frames of 60 a second lie 17 ms apart, is right to the thousandth.
function paceOf(times) {
  const steps = times.slice(1).map((t, i) => t - times[i]).sort((a, b) => a - b);
  const middle = steps[steps.length >> 1];
  const alike = steps.filter((s) => s > 0.44 * middle && s < 1.56 * middle);
  return alike.length ? alike.length / alike.reduce((a, b) => a + b, 0) : 0;
}

// How well the frames lie on a grid of `rate` places a second, wherever it
// starts: 1 where each lies at the same spot of its place, about 0 where they
// lie anywhere. By ten seconds at a time, as a camera's or a browser's clock
// goes a little faster or slower than the grid's.
function fitOf(times, rate) {
  let [sum, x, y, now] = [0, 0, 0, null];
  for (const t of times) {
    if (Math.floor(t / 10) !== now) {
      sum += Math.hypot(x, y);
      [x, y, now] = [0, 0, Math.floor(t / 10)];
    }
    x += Math.cos(2 * Math.PI * rate * t);
    y += Math.sin(2 * Math.PI * rate * t);
  }
  return (sum + Math.hypot(x, y)) / times.length;
}

// The rate of a grid for frames that come unevenly: the lowest of the usual
// ones on whose places they lie, as those of a browser's recording or a
// phone's do, some of them late and some left out, else the file's own
// (`base`), else the one they come at, or a usual one within a hundredth of
// it. Where they lie on none, the lowest usual one with a place for each of
// nine in ten of them.
function rateBy(times, base) {
  const told = (rate) => ({ rate, fit: fitOf(times, valueOf(rate)) });
  const usual = USUAL.map(told);
  const all = [...usual, ...(base && valueOf(base) <= 480 ? [told(base)] : []), told([Math.max(1, Math.round(1000 * paceOf(times))), 1000])];
  const best = Math.max(...all.map(({ fit }) => fit));
  if (best < 0.5) {
    const steps = times.slice(1).map((t, i) => t - times[i]).sort((a, b) => a - b);
    return USUAL.find((r) => valueOf(r) * steps[Math.floor(steps.length / 10)] >= 0.97) || USUAL[USUAL.length - 1];
  }
  const found = all.find(({ fit }) => fit >= 0.9 * best);
  const off = ({ rate }) => Math.abs(valueOf(rate) / valueOf(found.rate) - 1);
  // 29.97 and 30 lie so near each other that the better one is taken.
  if (usual.includes(found)) return usual.filter((one) => off(one) < 0.002).sort((a, b) => b.fit - a.fit)[0].rate;
  const [nearest] = usual.filter((one) => off(one) < 0.01).sort((a, b) => off(a) - off(b));
  return (nearest || found).rate;
}

// The rate of the grid, as [n, d], from the picture's two rates as ffprobe
// states them, each [n, d] or null, and the times of its frames, in order.
// `base` is the one every frame fits into, `average` their number in a
// second. Where the two do not agree, or say 1000, as a browser's recording
// does, the frames themselves tell it.
function rateOf(base, average, times) {
  const agree = base && average && Math.abs(valueOf(base) / valueOf(average) - 1) <= 0.03 && valueOf(base) <= 480;
  const usable = (r) => Boolean(r) && valueOf(r) >= 1 && valueOf(r) <= 120;
  let [n, d] = lowest(agree ? base : times.length > 1 ? rateBy(times, base) : [base, average].find(usable) || [30, 1]);
  if (n / d > MOST) d *= Math.ceil(n / d / MOST);
  if (n / d < LEAST) n *= Math.ceil((LEAST * d) / n);
  // Matroska states nanoseconds, of which ffprobe makes 19001/317 for 59.94.
  return USUAL.find((r) => Math.abs((valueOf(r) * d) / n - 1) < 0.0001) || lowest([n, d]);
}

// How far the frames are moved so that each comes clearly nearest to one
// place, in seconds, a quarter of a place at most. ffmpeg's fps gives a frame
// to the place it lies nearest to. Frames on the border between two places,
// where a picture that starts a third of a frame after its sound has them,
// land on either side with every hundredth of a millisecond their times are
// off by: one in three was dropped and the one before it shown twice.
// 0 where the frames lie nearest to their places by themselves, as they do
// in most files, and where they follow no pace at all. A video of more frames
// a second than the grid has two or more to a place, up to eight.
function nudgeOf(times, rate) {
  for (let per = 1; times.length && per <= 8; per++) {
    let [x, y] = [0, 0];
    // The angle is 0 on a border.
    for (const t of times) {
      const angle = 2 * Math.PI * per * (t * rate - 0.5);
      x += Math.cos(angle);
      y += Math.sin(angle);
    }
    if (Math.hypot(x, y) < 0.5 * times.length) continue;
    const off = Math.atan2(y, x) / (2 * Math.PI);
    // On the border itself a frame goes to the place after it, as fps has it.
    return Math.abs(off) < 0.25 ? ((off > -1e-4 ? 0.25 : -0.25) - off) / (per * rate) : 0;
  }
  return 0;
}

// The most bits a second of the picture brings, from when its packets are
// shown and their bytes, second by second in steps of a tenth.
function busiestOf(times, bytes) {
  const tenths = new Map();
  times.forEach((t, i) => tenths.set(Math.floor(t * 10), (tenths.get(Math.floor(t * 10)) || 0) + bytes[i]));
  let most = 0;
  for (const from of tenths.keys()) {
    let sum = 0;
    for (let k = from; k < from + 10; k++) sum += tenths.get(k) || 0;
    most = Math.max(most, sum);
  }
  return most * 8;
}

// The grid of a video's picture: its `rate` as [n, d], how many places it has
// (`frames`), how far the frames are moved to meet them (`nudge`), and the
// bits of the picture's busiest second. It reads the whole file once, so it
// is asked for only where something is cut. `heard` is where the video's sound
// ends, as decoded.
//
// A file whose clock starts again part way, as two recordings put end to end
// in an MPEG-TS have it, is refused: both parts have the same times there, so
// a cut would leave out what comes after. By when its packets are decoded
// alone: a frame can be shown well before the one ahead of it in the file, and
// a Matroska says of its first ones, or of a few slides, no more than that.
async function gridOf(file, info, heard = 0) {
  const { video } = info;
  const at = [];
  const bytes = [];
  let [till, before, again] = [0, NaN, null];
  await eachPacket(path.resolve(file), video.index, (packet) => {
    if (again === null && before - packet.decoded > 1) again = till;
    if (Number.isFinite(packet.decoded)) before = packet.decoded;
    const shown = packet.at - info.start;
    if (shown + (packet.length || 0) > till) till = shown + (packet.length || 0);
    at.push(shown);
    bytes.push(packet.size);
  });
  // ffmpeg sets such a clock right where it copies an MPEG-TS or an MPEG-PS.
  // Its copy of any other file leaves out the picture of what comes after, so
  // there the way goes back to the recordings.
  const way = /^mpeg(ts)?$/.test(info.format) ? "Make one file of it first, as ffmpeg -i in.ts -c copy out.mp4 does" : "Put those recordings together with ffmpeg -f concat -i list.txt -c copy out.mkv instead";
  if (again !== null) throw new ArgumentError(`${path.basename(file)}'s clock starts again at ${clock(again)}, as where two recordings were put end to end, and a cut would lose what comes after it. ${way}, and clean that.`);
  const times = at
    .filter((t) => t > -0.0005)
    .sort((a, b) => a - b)
    .filter((t, i, all) => !i || t - all[i - 1] > 0.0005);
  const rate = rateOf(video.rFrameRate, video.avgFrameRate, times);
  const each = valueOf(rate);
  const nudge = nudgeOf(times, each);
  // The last frame has a place of its own too, where the file does not say how
  // long it is shown, as one written while it recorded (`open`), or ends its picture
  // before it, as ffprobe reckons the end of an MPEG-PS. A header that is wrong
  // can state days, all of which would be written: an end more than an hour
  // past the last frame counts only while the sound runs, as under a talk with
  // one picture.
  const last = times.length ? times[times.length - 1] : 0;
  const stated = !video.open && video.end <= Math.max(last + LAST_STANDS, heard + 1) ? video.end : 0;
  const end = Math.max(stated, last + 1 / Math.max(each, paceOf(times)));
  const interlaced = await twoFields(file, video);
  return { rate, frames: Math.max(1, Math.round((end + nudge) * each)), nudge, interlaced, busiest: busiestOf(at.map((t, i) => (Number.isFinite(t) ? t : i / each)), bytes) };
}

// Whether frame n lies in one of the cuts, as an expression of ffmpeg's:
// [a, b) pairs of frames, in order and apart, in halves until eight are left,
// as ffmpeg 9 takes no row of a hundred.
function inside(cuts) {
  if (cuts.length <= 8) return cuts.map(([a, b]) => `between(n,${a},${b - 1})`).join("+") || "0";
  const middle = cuts.length >> 1;
  return `if(lt(n,${cuts[middle][0]}),${inside(cuts.slice(0, middle))},${inside(cuts.slice(middle))})`;
}

const RGB = /^(rgb|bgr|argb|abgr|rgba|bgra|gbr|0rgb|0bgr|rgb0|bgr0|pal8|ya8|gray)/;

// What the picture's colors go through: { filters, hdr, kind, full }, `hdr` "hlg" or
// "pq" for a picture in HDR, else null, `kind` the table it is turned by, HDR in
// Display P3 having its own (hdr.js), `full` whether it says that it takes
// the full range. The limited range of a TV with a named matrix stays as it is
// named; with none what it does not name is named as players take it, by the
// height the picture is stored with. Full range and RGB are stored by the
// matrix of BT.709 in the limited range, which every player shows right, and
// nothing else of them is changed, so the primaries and the transfer stay as
// the video names them, each BT.709's where it names none: a screen's P3
// called BT.709 looks pale. HDR becomes BT.709 whole.
function colorsOf(video) {
  const { pixFmt, colorSpace, colorPrimaries, colorTransfer, colorRange, height } = video;
  const rgb = RGB.test(pixFmt);
  const hdr = colorTransfer === "arib-std-b67" ? "hlg" : colorTransfer === "smpte2084" ? "pq" : null;
  const kind = hdr && kindOf({ primaries: colorPrimaries, transfer: colorTransfer });
  const full = colorRange === "pc" || /^yuvj/.test(pixFmt);
  const says = (name) => Boolean(name) && !/^(unknown|reserved.*)$/.test(name);
  const named = says(colorSpace);
  const wide = /bt2020/.test(named ? colorSpace : colorPrimaries) || (hdr && !named);
  const usual = height >= 720 ? "bt709" : "smpte170m";
  const as = (all) => `color_primaries=${all}:color_trc=${all}:colorspace=${all}:`;
  // The matrix, and of the other two what the video does not name.
  const own = (all) => `${says(colorPrimaries) ? "" : `color_primaries=${all}:`}${says(colorTransfer) ? "" : `color_trc=${all}:`}colorspace=${all}:`;
  if (!rgb && !hdr && !full) return { filters: ["format=yuv420p", `setparams=${named ? "" : wide ? "colorspace=bt2020nc:" : own(usual)}range=tv`], hdr, kind, full };
  const matrix = wide ? "bt2020" : !named ? usual : /^(bt470bg|smpte170m)$/.test(colorSpace) ? "smpte170m" : "bt709";
  const read = `scale=flags=accurate_rnd${rgb ? "" : `:in_color_matrix=${matrix}:in_range=${full ? "pc" : "tv"}`}`;
  const stored = `${hdr ? `${read},${toPlain(kind)},scale=flags=accurate_rnd` : read}:out_color_matrix=bt709:out_range=tv`;
  // What came beside an HDR picture speaks of colors it no longer has.
  return { filters: [stored, "format=yuv420p", `setparams=${hdr ? as("bt709") : own("bt709")}range=tv`, ...(hdr ? ["sidedata=mode=delete"] : [])], hdr, kind, full };
}

// The size the picture is encoded at: the one it is shown at, an odd side a
// row or a column shorter, as H.264 has none.
const sizeOf = ({ shown }) => ({ width: shown.width - (shown.width % 2), height: shown.height - (shown.height % 2) });

// The filters that put the picture on its grid and leave the cuts out. Its
// clock is a microsecond's first, as a move by less than a tick of a file
// that counts in frames would be rounded away. The input is read a second
// late (see cutPicture). The scale stands there where the size stays too: a
// picture that changes its size on the way, as a recorded call's does, is
// brought to its first one. Full range is said to stay so there, as ffmpeg 4.4
// takes it to the TV's by itself. The frames of an interlaced picture are made
// whole with it (fields.js). The colors come last, so nothing is
// converted that is cut.
function graphOf(cuts, grid, info) {
  const { video } = info;
  const { width, height } = sizeOf(video);
  const { filters, full } = colorsOf(video);
  const { width: wide, height: high } = video.shown;
  const sized = (onSide) => `scale=${onSide ? `${high}:${wide}` : `${wide}:${high}`}${full ? ":in_range=pc:out_range=pc" : ""}`;
  // A frame goes to the place nearest to it: half a place later, then down.
  const half = grid.rate[1] / grid.rate[0] / 2;
  const chain = [
    ...(video.placed ? [] : ["sidedata=mode=delete:type=DISPLAYMATRIX"]),
    "settb=AVTB",
    `setpts=PTS-(${(info.start + 1 - grid.nudge - half).toFixed(6)})/TB+1`,
    grid.interlaced ? madeWhole(video.clockwise, { ...grid.interlaced, scaled: (onSide) => `${sized(onSide)}:interl=-1,setsar=1,` }) : `${sized()},setsar=1`,
    ...(width === video.shown.width && height === video.shown.height ? [] : [`crop=${width}:${height}:0:0`]),
    // From the grid's first place on, so a picture that starts after the
    // sound has its first frame held from there, and its last to the end. fps
    // leaves the last frame out unless the picture ends in a later place, and
    // where a file does not say how long a frame is, as a browser's recording,
    // ffmpeg ends its picture at that frame's own time or a little after it. So
    // the end is rounded up, and every time, the microsecond added above with
    // it, lies past the start of its place.
    `fps=${grid.rate.join("/")}:start_time=0:round=down:eof_action=pass`,
    `tpad=stop_mode=clone:stop=${grid.frames}`,
    `trim=end_frame=${grid.frames}`,
    ...(cuts.length ? [`select='not(${inside(cuts)})'`] : []),
    // One tick of fps's clock is one place.
    "setpts=N",
    ...filters,
  ];
  return `[0:${video.index}]${chain.join(",")}[v]`;
}

// How many characters the filters take, which ffmpeg is given as one
// argument, and a system takes only so long a one.
const graphLength = (cuts, grid, info) => graphOf(cuts, grid, info).length;

// The encoders to try, in order: x264, the one macOS has, and MPEG-4, which
// every ffmpeg has. x264 holds the quality, under a ceiling of twice the
// source's busiest second, as the noise of a dark room can take it to several
// times that for nothing anyone sees; its buffer goes with it, without which
// it holds no ceiling. It ends at 150 Mbit/s, as x264 goes by the two for the
// level it writes on the picture, and few players open one of level 6.
function encodersOf({ width, height }, busiest) {
  const ceiling = Math.round(Math.min(1.5e8, Math.max(4e6, 2 * busiest)));
  return [
    ["libx264", "-preset", "veryfast", "-crf", "18", "-profile:v", "high", "-maxrate", String(ceiling), "-bufsize", String(2 * ceiling)],
    ["h264_videotoolbox", "-b:v", String(Math.round(Math.max(1e6, (8e6 * width * height) / (1920 * 1080))))],
    ["mpeg4", "-q:v", "3"],
  ];
}

// Seconds as a person reads a length: 0:42, 12:03, 1:02:03.
function clock(seconds) {
  const s = Math.round(seconds);
  const two = (v) => String(v).padStart(2, "0");
  return s < 3600 ? `${Math.floor(s / 60)}:${two(s % 60)}` : `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}

// Writes the picture of `file` without its cuts to `out`, an MP4 with no
// sound: `cuts` are [a, b) pairs of the grid's places, in order and apart,
// `grid` is gridOf's, `work` the run's folder for what it needs on the way.
// Gives back the encoder, the rate, how many frames stay and how long they
// last, and which HDR the video had, if any. Where it fails nothing of it is
// left in either place.
//
// The input keeps its own times (-copyts), and a second is added to them, as
// ffmpeg 4.4 moves those of a file read with no offset all the same. The
// filters stay as they are where the picture changes on its way
// (-reinit_filter), as new ones would count its frames from 0 again. A turn
// that the picture's frames name and the file does not, a message in an H.264
// stream or the Exif of a motion JPEG, is left out, as players leave it out:
// ffmpeg from 6.1 on follows it, and a damaged one in a recording of a TV
// channel turns the picture by any angle. graphOf takes it off the frames, or
// the new file would name it. ffmpeg runs in the work folder, where it opens the table of an HDR picture by its
// bare name, so the other files are named by their whole paths.
async function cutPicture(file, info, { cuts, grid, out, work, log = () => {} }) {
  const { video } = info;
  const name = path.basename(file);
  const [n, d] = grid.rate;
  const frames = cuts.reduce((left, [a, b]) => left - (b - a), grid.frames);
  if (!(frames > 0)) throw new Error(`Could not cut the picture of ${name}: the cuts leave nothing of it`);
  const { hdr, kind } = colorsOf(video);
  const size = sizeOf(video);
  const seconds = (frames * d) / n;
  log(`Encoding the picture anew, ${clock(seconds)} of ${size.width}x${size.height} at ${Math.round((100 * n) / d) / 100} frames a second`);
  const to = path.resolve(out);
  const table = hdr ? path.join(work, tableName(kind)) : null;
  const head = ["-v", "error", ...INPUT(path.resolve(file), ["-copyts", "-itsoffset", "1", "-reinit_filter:v", "0", ...(video.placed ? [] : await noTurn())]), "-filter_complex", graphOf(cuts, grid, info), "-map", "[v]"];
  const tail = ["-g", String(Math.round((2 * n) / d)), "-r", `${n}/${d}`, "-map_chapters", "-1", "-movflags", "+faststart", "-y", to];
  try {
    if (table) fs.writeFileSync(table, tableOf(kind));
    let encoder = null;
    let first = null;
    for (const [codec, ...options] of encodersOf(size, grid.busiest)) {
      try {
        await ffmpeg([...head, "-c:v", codec, ...options, ...tail], { cwd: work });
        encoder = codec;
        break;
      } catch (err) {
        // Stopped, as by the system when memory runs out: the next encoder
        // would be too.
        if (err.signal) throw err;
        first = first || err;
      }
    }
    if (!encoder) throw first;
    wrote(to, "mov");
    // ffmpeg 4.4 ends well too where the disk filled up under it, and leaves an
    // MP4 nothing can read.
    let written = 0;
    await eachPacket(to, 0, () => written++).catch((err) => {
      if (/Invalid data found/.test(err.said || "")) throw new Error("the new picture cannot be read back, as where the disk filled up while it was written");
      throw readError(to, err) || err;
    });
    if (written !== frames) throw new Error(`the new picture has ${written} frames, where ${frames} stay`);
    return { encoder, rate: grid.rate, frames, seconds, hdr };
  } catch (err) {
    fs.rmSync(to, { force: true });
    throw new Error(`Could not cut the picture of ${name}: ${err.message}`);
  } finally {
    if (table) fs.rmSync(table, { force: true });
  }
}

module.exports = { gridOf, cutPicture, graphLength, rateOf, nudgeOf, busiestOf, inside, colorsOf, encodersOf };
