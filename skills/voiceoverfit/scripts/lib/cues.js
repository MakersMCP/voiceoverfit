"use strict";

// Where the lines go. The cues come from easyscreenshotkit's steps.json
// (each step's start, and the notes written for the narration), from
// launch-film's timeline (each clip's start), from an earlier fit's
// cues.json (each line's cue and words), from a JSON list of seconds, in a
// file or given as the value itself, from
// a file of cuts in frames at its own rate ({ fps, cuts }), or from seconds
// typed in. The script has one line per cue; a line can start with [n] to
// go with cue n.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { ArgumentError, refuseLarge, readRegular, noFile } = require("./errors");
const { whereItBreaks } = require("./json");
const { cut } = require("./params");
const { wordsOf, partOf, asWhole, oneLine, shownWhole } = require("./text");
const media = require("./media");

// A count with its noun, one or more: "1 line", "2 lines".
const counted = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// One time: seconds (12, 12.5s), frames (375f), minutes (1:05.5, 1:05s,
// with under 60 seconds after the colon) or hours (1:30:00, with under 60
// minutes and seconds after theirs), the same that parseTime takes, so a
// list of them is never taken for a file's name nor refused once read.
const TIME = "(?:\\d+:[0-5]?\\d(?::[0-5]?\\d)?(?:\\.\\d+)?[sS]?|\\d+(?:\\.\\d+)?[sSfF]?)";
const TIMES = new RegExp(`^\\s*${TIME}(?:\\s*,\\s*${TIME})*\\s*$`);

// Seconds from "12", "12.5s", "375f" (frames at fps), "1:05.5" or
// "1:30:00". The one reading of a time, for the command line and the cues
// files alike. `examples` are the times named when it is none of those.
// A value as a refusal quotes it: on one line, each character that acts on
// a terminal or that no screen shows as ? (see text's oneLine), and cut to
// its first 40 characters where it has more, never inside a character, as a
// cues file's item can hold anything, where the refusal quoted all of it,
// line breaks and escapes with them (the round of 2026-11-25).
function quotedValue(value) {
  const shown = Array.from(oneLine(value));
  return shown.length > 40 ? `${shown.slice(0, 40).join("")}...` : shown.join("");
}

function parseTime(name, value, fps, examples = "12, 12.5s, 375f, 1:05 or 1:30:00") {
  const text = String(value).trim();
  let t = NaN;
  let m;
  if ((m = /^(\d+(?:\.\d+)?)f$/i.exec(text))) t = Number(m[1]) / fps;
  else if ((m = /^(\d+(?:\.\d+)?)s?$/i.exec(text))) t = Number(m[1]);
  else if ((m = /^(\d+):([0-5]?\d(?:\.\d+)?)s?$/i.exec(text))) t = Number(m[1]) * 60 + Number(m[2]);
  else if ((m = /^(\d+):([0-5]?\d):([0-5]?\d(?:\.\d+)?)s?$/i.exec(text))) t = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  if (!Number.isFinite(t)) throw new ArgumentError(`${name} takes a time such as ${examples}, not ${quotedValue(value)}`);
  return t;
}

// A time a cues file gives, read as parseTime reads it, and refused by the
// cue's place in that file and the file's name (`where`), quoting none of
// it: a cues file can come from anyone, and the refusal quoted up to 40
// characters of a cue that was no time, so a short secret a cues file was
// steered to reached the terminal and the JSON whole (S7 of the round 1
// review). `of` names the part of the cue, as its start. A time typed in,
// on the command line or in the parameters, is quoted as parseTime quotes
// it.
function timeIn(where, n, value, fps, of = "") {
  try {
    return parseTime("--cues", value, fps);
  } catch (err) {
    if (!(err instanceof ArgumentError)) throw err;
    throw new ArgumentError(`${where}: ${of}cue ${n} is not a time such as 12, 12.5s, 375f, 1:05 or 1:30:00`);
  }
}

const isTimes = (value) => TIMES.test(String(value));

function readJson(file, what) {
  refuseLarge(file, { most: 16 * 1048576, kind: "a cues file", what });
  let text;
  try {
    text = readRegular(file, { most: 16 * 1048576, given: true }).replace(/^﻿/, "");
  } catch (err) {
    const missing = noFile(err) || err.code === "EISDIR" || err.code === "ENOTREG";
    throw new (missing ? ArgumentError : Error)(`Cannot read ${file}: ${noFile(err) ? "no such file" : err.code === "EISDIR" ? "it is a folder" : err.message}`);
  }
  // Where it breaks, and none of what it holds (see json's whereItBreaks).
  try {
    return JSON.parse(text);
  } catch {
    throw new ArgumentError(`${path.basename(file)} is not JSON (${whereItBreaks(text)}); ${what}`);
  }
}

// A path an earlier fit's cues.json gives from its own folder, in the shape
// a fit writes it: up through .. and down through plain names, in forward
// slashes, with nothing absolute, no drive (C:foo is a path on drive C:),
// and nothing in it a name cannot hold.
const relative = (p) => p.length > 0 && p.length <= 1024 && !path.posix.isAbsolute(p) && !path.win32.isAbsolute(p) && !/^[a-z]:/i.test(p) && !/[\x00-\x1f\\]/.test(p) && /^(\.\.\/)*([^/]+\/)*[^/]+$/.test(p) && p.split("/").every((part, i, all) => (part === ".." ? all.slice(0, i).every((x) => x === "..") : part !== "." && part !== ""));

function isFile(f) {
  try {
    return fs.statSync(f).isFile();
  } catch {
    return false;
  }
}

// A file a document names by a plain name next to it (a steps.json's or a
// timeline's video, an earlier fit's video beside its cues.json), as taken:
// "ok" for a regular file of its own there, with one name and no link;
// "link" for a link, and "names" for a regular file with more than one
// name, neither of which a fit takes; null where no such file is there
// (none, a folder, a named pipe). The fit opens what it takes once, without
// following a link, and reads it through that descriptor alone (see
// voice-fit's planFit and media's tellFile `hold`), so no later look by its
// name decides anything. A link left next to a steps.json, a timeline or a cues.json, as a
// shared repository, an archive or a folder another user can write brings
// one, had a fit put a private video's picture and sound in mix.mp4
// (kit-lessons 3.1 and 3.14; V21 and V22 of the injection audit of
// 2026-11-23).
function beside(file) {
  let st;
  try {
    st = fs.lstatSync(file);
  } catch {
    return null;
  }
  if (st.isSymbolicLink()) return "link";
  if (!st.isFile()) return null;
  return st.nlink === 1 ? "ok" : "names";
}

// The refusal of a fit that would take such a video ("link" or "names"),
// in the words of the cues file it is named by: `where` that file's name,
// `name` the video's, `timeline` for launch-film's timeline.
function besideWords(why, { where, name, timeline = false }) {
  const named = timeline ? `${where} is the timeline of ${name}` : `${where} names ${name} as its video`;
  return `${named}, and ${name} there ${why === "names" ? "has more than one name" : "is a link"}; voiceoverfit takes the video a cues file names only as a file of its own next to it, with one name and never through a link, so that a link left there leads no fit to another file: give the video with --video`;
}

// A file's size and a hash of its first and last 64 KB, as voiceoverfit 0.1
// kept them in cues.json for a fit's video: they vouch for no file, as a
// video changed in its middle at the same size has the same, and tell only
// a cues.json that kept them (see vouchVideo). Opened without waiting, and
// read only as a regular file. Null when it cannot be read so.
function sumOf(file) {
  let fd;
  try {
    fd = fs.openSync(media.inputName(file), fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return null;
    const size = stat.size;
    const hash = crypto.createHash("sha256");
    const piece = (at, length) => {
      const buf = Buffer.alloc(length);
      let got = 0;
      while (got < length) {
        const n = fs.readSync(fd, buf, got, length - got, at + got);
        if (!n) break;
        got += n;
      }
      hash.update(buf.subarray(0, got));
    };
    const head = Math.min(size, 65536);
    piece(0, head);
    if (size > head) piece(Math.max(head, size - 65536), size - Math.max(head, size - 65536));
    return `${size}:${hash.digest("hex").slice(0, 32)}`;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

// A file's size and a hash of all of it, read a megabyte at a time. A fit
// keeps it in cues.json for the take it was made from (`voiceSum`), and a
// clean in clean.json for the file it cleaned (`inputSum`) and for the
// voice.wav it wrote (`outputSum`): a later fit on that fit's mix.mp4 takes
// either as that fit's own voice only while each holds the same (see
// voice-check's fitOwnVoice), so "not moved or changed since" holds as the
// texts say it, where with its ends alone (see sumOf) a take with a phrase
// replaced in its middle at the same size was taken for the recording that
// mix holds. Given the sum a report keeps (`expect`), a file of another
// size is not read at all. Only a regular file of SUM_MOST bytes or less is
// read, and no further than its size: a device or a pipe that a report
// from anyone names, through a link beside the mix, was read for minutes,
// with no signal heard while the read held the process. It is opened
// without waiting, as a pipe with nothing writing to it would have it wait,
// and then known for what it is. Null when it cannot be read so.
// A file is hashed once a run: the sum is kept by its full path and what
// tells it from a file that came in its place, its device, inode, size and
// times, as a check reads what made a track more than once. A file the run
// holds by its descriptor, as a folder's line file on Linux, is read
// through that descriptor (see media's inputName), here and in every sum
// below, where the checks that hold a line file to what an earlier run's
// report beside it keeps opened its name (round 1b's open item).
const SUM_MOST = 8 * 2 ** 30;
const sums = new Map();
function wholeSumOf(file, expect = null) {
  let fd;
  try {
    fd = fs.openSync(media.inputName(file), fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > SUM_MOST) return null;
    const size = stat.size;
    if (typeof expect === "string" && expect.slice(0, expect.indexOf(":")) !== String(size)) return null;
    const key = `${path.resolve(String(file))}\0${stat.dev}:${stat.ino}:${size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    if (sums.has(key)) return sums.get(key);
    const hash = crypto.createHash("sha256");
    const buf = Buffer.alloc(1 << 20);
    for (let at = 0; at < size; ) {
      const n = fs.readSync(fd, buf, 0, Math.min(buf.length, size - at), at);
      if (!n) break;
      hash.update(buf.subarray(0, n));
      at += n;
    }
    const sum = `${size}:${hash.digest("hex").slice(0, 32)}`;
    sums.set(key, sum);
    return sum;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

// The same sum of a file the run has just written, its voice.wav, read a
// megabyte at a time without holding the main thread, so a stop is heard
// while a long file is read: read in one go, a fit's voice.wav of 30
// minutes held a stop off for some 0.4 s, and a clean's of four hours for
// several seconds, with the work folder made (kit-lessons 3.8).
async function writtenSumOf(file) {
  let handle;
  try {
    handle = await fs.promises.open(media.inputName(file), fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > SUM_MOST) return null;
    const size = stat.size;
    const key = `${path.resolve(String(file))}\0${stat.dev}:${stat.ino}:${size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    if (sums.has(key)) return sums.get(key);
    const hash = crypto.createHash("sha256");
    const buf = Buffer.alloc(1 << 20);
    for (let at = 0; at < size; ) {
      const { bytesRead } = await handle.read(buf, 0, Math.min(buf.length, size - at), at);
      if (!bytesRead) break;
      hash.update(buf.subarray(0, bytesRead));
      at += bytesRead;
    }
    const sum = `${size}:${hash.digest("hex").slice(0, 32)}`;
    sums.set(key, sum);
    return sum;
  } catch {
    return null;
  } finally {
    if (handle !== undefined) await handle.close();
  }
}

// What a run keeps of each file it wrote, in its report's `sums` (see out's
// writeReport): its size and a hash of all of it, as wholeSumOf hashes it,
// read a megabyte at a time without holding the main thread. A file over
// SUM_MOST keeps its size and a hash of its first and last ENDS bytes
// instead, which a size over SUM_MOST in the sum says: read whole, a clean's
// voice.wav of a take of more than eight hours, or the mix.mp4 of a video
// that large, would be read again before every run into its folder. So an
// edit inside the middle of such a file, at the same size, goes unseen, as
// the README's Limits say. Never taken to say which recording a file holds
// (see wholeSumOf): only that a file a run wrote is still as it wrote it.
// Null where the file is no regular file.
const ENDS = 64 * 2 ** 20;
const endsKey = (file, stat) => `ends\0${path.resolve(String(file))}\0${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
const sizeOf = (sum) => (typeof sum === "string" && /^\d+:[0-9a-f]{32}$/.test(sum) ? Number(sum.slice(0, sum.indexOf(":"))) : null);

async function keptSumOf(file) {
  let handle;
  try {
    handle = await fs.promises.open(media.inputName(file), fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
    const stat = await handle.stat();
    if (!stat.isFile()) return null;
    if (stat.size <= SUM_MOST) {
      await handle.close();
      handle = undefined;
      return await writtenSumOf(file);
    }
    return await endsAsync(handle, stat, file);
  } catch {
    return null;
  } finally {
    if (handle !== undefined) await handle.close();
  }
}

// The hash of a file's first and last ENDS bytes, with its size, as
// keptSumOf keeps it of a file over SUM_MOST: async, and sync for a run
// that reads a report before any work (see holdsSum).
async function endsAsync(handle, stat, file) {
  const key = endsKey(file, stat);
  if (sums.has(key)) return sums.get(key);
  const hash = crypto.createHash("sha256");
  const buf = Buffer.alloc(1 << 20);
  for (const [from, to] of [[0, ENDS], [stat.size - ENDS, stat.size]]) {
    for (let at = from; at < to; ) {
      const { bytesRead } = await handle.read(buf, 0, Math.min(buf.length, to - at), at);
      if (!bytesRead) break;
      hash.update(buf.subarray(0, bytesRead));
      at += bytesRead;
    }
  }
  const sum = `${stat.size}:${hash.digest("hex").slice(0, 32)}`;
  sums.set(key, sum);
  return sum;
}

function endsSync(fd, stat, file) {
  const key = endsKey(file, stat);
  if (sums.has(key)) return sums.get(key);
  const hash = crypto.createHash("sha256");
  const buf = Buffer.alloc(1 << 20);
  for (const [from, to] of [[0, ENDS], [stat.size - ENDS, stat.size]]) {
    for (let at = from; at < to; ) {
      const n = fs.readSync(fd, buf, 0, Math.min(buf.length, to - at), at);
      if (!n) break;
      hash.update(buf.subarray(0, n));
      at += n;
    }
  }
  const sum = `${stat.size}:${hash.digest("hex").slice(0, 32)}`;
  sums.set(key, sum);
  return sum;
}

// Whether a file still holds what a report keeps of it (see keptSumOf),
// hashed once a run: a file of another size, or no regular file, does not,
// and is not read. holdsSum reads on the main thread, for what has to know
// at once (see voice-check's changedSince), once heldSum has hashed the
// file without holding it, as each run does first for the files beside
// the track it reads (see primeSums).
function holdsSum(file, sum) {
  const size = sizeOf(sum);
  if (size === null) return false;
  if (size <= SUM_MOST) return wholeSumOf(file, sum) === sum;
  let fd;
  try {
    fd = fs.openSync(media.inputName(file), fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
    const stat = fs.fstatSync(fd);
    return stat.isFile() && stat.size === size && endsSync(fd, stat, file) === sum;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

async function heldSum(file, sum) {
  const size = sizeOf(sum);
  if (size === null) return false;
  let handle;
  try {
    handle = await fs.promises.open(media.inputName(file), fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== size) return false;
    if (size > SUM_MOST) return (await endsAsync(handle, stat, file)) === sum;
    await handle.close();
    handle = undefined;
    return (await writtenSumOf(file)) === sum;
  } catch {
    return false;
  } finally {
    if (handle !== undefined) await handle.close();
  }
}

// The video an earlier fit's cues.json names where that fit had it (its
// `vouch`, see readCues), taken as the cues' video once the file there is
// the one that fit was on: of the size kept and the hash of all of it, read
// a megabyte at a time without holding the main thread, a file over
// SUM_MOST never, and a file of another size not read at all (kit-lessons
// 3.7 and 3.8). A hash of its first and last 64 KB alone, as voiceoverfit
// 0.1 kept it, took a video changed in its middle at the same size for the
// one, and vouches for no file now. Sets `video` on the cues read, or says
// why none is taken: `namedOther` where a file is there that is not the
// one, `namedUnvouched` where the cues.json keeps no hash of all of it,
// none at all or one of the file's ends alone (see sumOf).
async function vouchVideo(cueSet) {
  const v = cueSet && cueSet.vouch;
  if (!v || cueSet.video) return cueSet;
  const size = sizeOf(v.sum);
  if (size === null) {
    cueSet.namedUnvouched = true;
    return cueSet;
  }
  let stat = null;
  try {
    stat = fs.statSync(v.at);
  } catch {
    // Nothing there: the run says where it was looked for.
  }
  if (!stat || !stat.isFile()) return cueSet;
  if (stat.size === size && size <= SUM_MOST) {
    // Opened once and held for the run, and hashed from that descriptor,
    // so every read after is of the file the hash vouched for (see media's
    // tellFile `hold`), where a link put in its place after the hash had a
    // fit read a private video into mix.mp4.
    let held = false;
    try {
      await media.tellFile(v.at, { hold: true });
      held = true;
    } catch {
      // No media file there now: not the one.
    }
    if (held && (await handleSum(media.heldHandle(v.at))) === v.sum) {
      cueSet.video = v.at;
      cueSet.namedAt = null;
      delete cueSet.namedRefused;
      return cueSet;
    }
    if (held) await media.release(v.at);
  }
  if (stat.size === size && sumOf(v.at) === v.sum) cueSet.namedUnvouched = true;
  else cueSet.namedOther = true;
  return cueSet;
}

// The size and a hash of all of a file the run holds open (see media's
// tellFile `hold`), as wholeSumOf gives them, read a megabyte at a time from
// that descriptor without holding the main thread, each read at a place of
// its own, so no reader's offset moves; null for a file over SUM_MOST. Read
// once a run, kept by what tells the file from another or from itself
// changed since (its device, inode, size and times), so the sum the vouch
// for an earlier fit's video found is the one cues.json keeps of it, and a
// dry run's two looks at the cues file hash it once, where each hashed the
// whole video again (W3 of the whole review).
const handleSums = new Map();
async function handleSum(handle) {
  const stat = await handle.stat({ bigint: true });
  const size = Number(stat.size);
  if (!stat.isFile() || size > SUM_MOST) return null;
  const key = `${stat.dev}:${stat.ino}:${size}:${stat.mtimeNs}:${stat.ctimeNs}`;
  if (handleSums.has(key)) return handleSums.get(key);
  const hash = crypto.createHash("sha256");
  const buf = Buffer.alloc(1 << 20);
  for (let at = 0; at < size; ) {
    const { bytesRead } = await handle.read(buf, 0, Math.min(buf.length, size - at), at);
    if (!bytesRead) break;
    hash.update(buf.subarray(0, bytesRead));
    at += bytesRead;
  }
  const sum = `${size}:${hash.digest("hex").slice(0, 32)}`;
  handleSums.set(key, sum);
  return sum;
}

const WHAT = "--cues takes easyscreenshotkit's steps.json, launch-film's film.timeline.json, an earlier fit's cues.json, a JSON list of seconds, a JSON file of cuts in frames like {\"fps\": 30, \"cuts\": [96, 225]}, or seconds like 0,4.5,9";

// The frame rates voiceoverfit counts frames at, as --fps takes them.
const FPS_LOW = 1;
const FPS_HIGH = 240;
const counts = (fps) => Number.isFinite(fps) && fps >= FPS_LOW && fps <= FPS_HIGH;

// A frame rate a cues file states only to say what frames count at (a
// steps.json's, a timeline's, an earlier fit's cues.json's): { fps } when
// voiceoverfit counts frames at it, else { fps: null } and the rate stated
// as `fpsStated`, for the fit to count at the video's rate or 30 and say so.
function stated(value) {
  const fps = Number(value);
  if (value === undefined || value === null || !Number.isFinite(fps) || fps <= 0) return { fps: null };
  return counts(fps) ? { fps } : { fps: null, fpsStated: fps };
}

// The cues as [{ n, time, end, label, note, text }], in time order, with
// what else the source says: the video's length, frame rate and file
// (`video` when it is there, `named` as the file names it either way). Every
// error here is in what was given, so it is an argument error.
// Frames count at `fps`, else 30; with `ordered` off the order is not held
// against them, for a first reading made before the frame rate is known.
// A JSON list of seconds given as the value of --cues itself, like
// [0, 4.5, 9], where no file of that name is there: looked at once in a run,
// so a file of that name put there while it works does not make a report
// call the times typed in a file.
const LISTED = new Map();
function isList(value) {
  const text = String(value).trim();
  if (!/^\[[\s\S]*\]$/.test(text)) return false;
  const at = path.resolve(text);
  if (!LISTED.has(at)) LISTED.set(at, !isFile(at));
  return LISTED.get(at);
}

// Cues typed in, as seconds or as a JSON list, rather than a file's name.
const typed = (value) => isTimes(value) || isList(value);

// The label of a cue given as its time alone: that time as it was given, as
// a screen shows it, as a time can stand between a byte order mark and a
// line separator.
const labelOf = (time) => wordsOf(time).trim();

// `again` is the cues an earlier reading of the same file gave: what that
// reading took from the file is read again, now that the frame rate is
// known, and the file is not opened anew, so another one put in its place
// meanwhile gives a fit no cue and no word (kit-lessons 3.23).
const TAKEN = new WeakMap();
function readCues(value, { fps = null, ordered = true, again = null } = {}) {
  const check = (c) => {
    const set = checked(c, ordered);
    if (c.file) TAKEN.set(set, json);
    return set;
  };
  let json;
  if (isTimes(value)) {
    const items = String(value).split(",").map((s) => s.trim());
    const cues = items.map((item, i) => ({ n: i + 1, time: parseTime("--cues", item, fps || 30), label: labelOf(item) }));
    return check({ kind: "seconds", file: null, cues, framesNeedFps: items.some((i) => /f$/i.test(i)) });
  }
  // A JSON list of seconds given as the value itself, like [0, 4.5, 9], where
  // no file of that name is there: each a number of seconds, or text as
  // --cues takes it.
  const text = String(value).trim();
  if (isList(text)) {
    let list = null;
    try {
      list = JSON.parse(text);
    } catch {
      list = null;
    }
    // The text cut as a refusal cuts a value of the parameters, as cues
    // given as text may hold a megabyte, which the refusal gave whole.
    if (!Array.isArray(list)) throw new ArgumentError(`--cues ${cut(text)} is no JSON list; ${WHAT}`);
    const cues = list.map((item, i) => {
      if (typeof item !== "number" && typeof item !== "string") throw new ArgumentError(`--cues: cue ${i + 1} is not a time`);
      return { n: i + 1, time: parseTime("--cues", item, fps || 30), label: labelOf(item) };
    });
    return check({ kind: "seconds", file: null, cues, framesNeedFps: list.some((i) => /f$/i.test(String(i))) });
  }
  const file = path.resolve(String(value));
  json = again && TAKEN.has(again) ? TAKEN.get(again) : readJson(file, WHAT);
  const dir = path.dirname(file);
  const where = path.basename(file);
  // A video named next to the cues file, as a fit takes it (see beside):
  // { video } when it is a file of its own there, `besideVideo` so the run
  // opens it as such (see voice-fit's planFit), else { video: null } and,
  // for a link or a file of more names, the refusal a fit that would take
  // it gives (`namedRefused`).
  const nearBy = (named, { timeline = false } = {}) => {
    const near = named ? beside(named) : null;
    if (near === "ok") return { video: named, besideVideo: true };
    if (near === "link" || near === "names") return { video: null, namedRefused: besideWords(near, { where, name: path.basename(named), timeline }) };
    return { video: null };
  };
  // Why the name of a video found nowhere is not said, in words that follow
  // "a file whose name", or null where it is: a cues file may come from
  // anyone, and that name went into the run's warnings, where 4,600
  // characters no screen shows spelled a sentence of their own.
  const unsaid = (name) => (name.length > 255 ? "is longer than a disk takes" : shownWhole(name) ? null : "holds characters no screen shows");
  // A time a cues file gives: a number of seconds, or text as --cues takes
  // it; anything else (null, true, an object) is no time.
  const timeOf = (v) => {
    if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
    if (typeof v !== "string") return NaN;
    try {
      return parseTime(where, v, fps || 30);
    } catch {
      return NaN;
    }
  };
  // The first of these that is text with something in it a screen shows, as
  // a screen shows it (see text's wordsOf): a note, a label or a cue's words,
  // which go into the captions and the reports. None is a file's name. Their
  // direction marks stay as the lines made of them say (see assign).
  const textOf = (...values) => {
    for (const v of values) {
      const said = typeof v === "string" ? partOf(v).trim() : "";
      if (said) return said;
    }
    return null;
  };
  // Every item of a list in a cues file has to be an object of its kind.
  const each = (items, what) =>
    items.map((item, i) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) throw new ArgumentError(`${where}: ${what} ${i + 1} is not a ${what}`);
      return item;
    });
  if (json && json.kind === "demo" && Array.isArray(json.steps)) {
    // Its video by name, next to it, as easyscreenshotkit writes it.
    const given = json.video && typeof json.video === "object" ? json.video : {};
    const video = typeof given.file === "string" && given.file.trim() ? path.join(dir, path.basename(given.file.trim())) : null;
    const cues = each(json.steps, "step").map((s, i) => ({
      n: Number.isInteger(s.n) ? s.n : i + 1,
      time: timeOf(s.start),
      end: timeOf(s.end),
      label: textOf(s.label, s.action) || `step ${i + 1}`,
      note: textOf(s.note),
    }));
    const pages = Array.isArray(json.pages) ? each(json.pages, "page").map((p, i) => ({ n: i + 1, time: timeOf(p.start), end: timeOf(p.end), label: textOf(p.title, p.url) || `page ${i + 1}` })) : [];
    return check({
      kind: "steps",
      file,
      cues,
      pages,
      length: timeOf(given.duration) > 0 ? timeOf(given.duration) : null,
      ...stated(given.fps),
      ...nearBy(video),
      named: video,
      namedUnsaid: video ? unsaid(path.basename(video)) : null,
      tool: (typeof json.tool === "string" && wordsOf(json.tool).trim()) || "easyscreenshotkit",
    });
  }
  if (json && Array.isArray(json.clips) && json.clips.every((c) => c && typeof c === "object" && Number.isFinite(timeOf(c.start)))) {
    const cues = json.clips.map((c, i) => ({
      n: Number.isInteger(c.index) ? c.index : i + 1,
      time: timeOf(c.start),
      end: timeOf(c.start) + (Number.isFinite(timeOf(c.seconds)) ? timeOf(c.seconds) : 0),
      label: [textOf(c.kind), textOf(c.type)].filter(Boolean).join(" ") || `clip ${i + 1}`,
    }));
    // launch-film writes film.timeline.json next to film.mp4, and renders
    // every film at 25 frames a second, which the timeline does not state.
    const named = /\.timeline\.json$/i.test(file) ? path.join(dir, path.basename(file).replace(/\.timeline\.json$/i, ".mp4")) : null;
    const rate = stated(json.fps);
    return check({ kind: "timeline", file, cues, length: Number(json.seconds) || null, ...rate, fps: rate.fps || 25, ...nearBy(named, { timeline: true }), named, tool: "launch-film" });
  }
  // An earlier fit's cues.json: each line's cue, its number and its words,
  // the timeline's length and frame rate, and the video it was on, so a new
  // take goes on the same cues. A cue no line was placed on is not in it.
  if (json && json.voiceoverfit && json.kind === "fit" && Array.isArray(json.lines)) {
    const cues = each(json.lines, "line").map((l, i) => ({
      n: Number.isInteger(l.cue) ? l.cue : i + 1,
      time: timeOf(l.cueTime),
      label: textOf(l.label) || `cue ${i + 1}`,
      text: textOf(l.text),
    }));
    // Its video by name next to it, as a file of its own there (see
    // beside), else where it was from the fit's folder when that fit ran (a
    // fit on a steps.json or a timeline never has its video beside its own
    // cues.json), and never the fit's own mix.mp4. Where it was is taken
    // only as a fit writes it, ending in the video's name, and only for the
    // file that fit was on, by its size and a hash of all of it (see
    // vouchVideo), so a cues.json leads a fit to no other file.
    const source = json.source && typeof json.source === "object" ? json.source : {};
    const was = typeof source.videoFile === "string" ? path.basename(source.videoFile) : null;
    // A video named mix.mp4 is never the one next to the cues.json, that
    // fit's own mix: it is where that fit had it, as a fit laid on an
    // earlier fit's mix has it, which a run with that mix found nowhere
    // says, as it says of any video found nowhere.
    const mixName = was !== null && was.toLowerCase() === "mix.mp4";
    const at = was && typeof source.videoAt === "string" && relative(source.videoAt) && source.videoAt.split("/").pop() === was ? path.resolve(dir, source.videoAt) : null;
    const named = was ? (mixName ? at : path.join(dir, was)) : null;
    const own = (f) => path.dirname(f) === dir && path.basename(f).toLowerCase() === "mix.mp4";
    const near = !mixName && named && !own(named) ? nearBy(named) : { video: null };
    // Where that fit had it, to be taken once its size and hash are the
    // ones kept (see vouchVideo).
    const vouch = !near.video && at && !own(at) ? { at, sum: typeof source.videoSum === "string" ? source.videoSum : null } : null;
    // That fit laid on the picture of an earlier fit's mix, and the video
    // that mix was of, where it is known (see voice-check's fitMix).
    const mixed = json.videoSound && typeof json.videoSound === "object" && json.videoSound.fitMix && typeof json.videoSound.fitMix === "object" ? json.videoSound.fitMix : null;
    const mixVideo = mixed && typeof mixed.video === "string" && mixed.video.length <= 255 && /^[^/\\`]+$/.test(mixed.video) && shownWhole(mixed.video) ? mixed.video : null;
    // Whether that fit wrote mix.mp4, which a fit in its folder replaces;
    // and, when the video is found nowhere, where that fit had it, and
    // whether another file is there now.
    return check({ kind: "seconds", file, cues, length: Number(json.length) || null, ...stated(json.fps), ...near, named, namedUnsaid: was ? unsaid(was) : null, ...(at && !near.video && shownWhole(source.videoAt) ? { namedAt: source.videoAt } : {}), ...(vouch ? { vouch } : {}), ...(mixName ? { namedMix: true } : {}), ...(mixed ? { namedFitMix: { video: mixVideo } } : {}), mixed: json.video === "mix.mp4", tool: "voiceoverfit" });
  }
  if (json && json.musicfit) throw new ArgumentError(`${path.basename(file)} is musicfit's cues.json, the music's beats and bars; ${WHAT}`);
  let list = null;
  let framed = null;
  if (Array.isArray(json)) list = json;
  else if (json && Array.isArray(json.cuts) && Number(json.fps) > 0) framed = json;
  else if (json && Array.isArray(json.cues)) list = json.cues;
  if (framed) {
    // Its cuts are frames, counted at its own rate: one voiceoverfit does
    // not count at is no rate to read them by.
    const rate = Number(framed.fps);
    if (!counts(rate)) throw new ArgumentError(`${path.basename(file)} gives its frame rate as ${rate}; voiceoverfit counts frames at ${FPS_LOW} to ${FPS_HIGH} fps, as --fps takes them`);
    // A cut is a number of frames; anything else is no time. Each is where
    // one shot gives way to the next, as launch-film's check and reframekit
    // read such a file, so the opening shot, from 0, has a cue of its own,
    // and a cut at 0 adds none: given one cue a cut, the opening shot was
    // left with no line, and the count of lines one short.
    const opening = framed.cuts.length && framed.cuts[0] === 0 ? [] : [{ time: 0, label: "0f" }];
    const cues = [...opening, ...framed.cuts.map((f) => ({ time: typeof f === "number" ? f / rate : NaN, label: `${f}f` }))].map((c, i) => ({ n: i + 1, ...c }));
    return check({ kind: "seconds", file, cues, fps: rate });
  }
  if (list) {
    // A cue is a time, as a number of seconds or text as --cues takes it, or
    // an object with its own start (or time, or at), and a label or text.
    const cues = list.map((item, i) => {
      if (typeof item === "number" || typeof item === "string") return { n: i + 1, time: timeIn(where, i + 1, item, fps || 30), label: labelOf(item) };
      if (!item || typeof item !== "object" || Array.isArray(item)) throw new ArgumentError(`${where}: cue ${i + 1} is not a cue`);
      const own = (key) => (Object.hasOwn(item, key) ? item[key] : undefined);
      const at = [own("start"), own("time"), own("at")].find((v) => v !== undefined);
      const time = typeof at === "number" || typeof at === "string" ? timeIn(where, i + 1, at, fps || 30, "the start of ") : NaN;
      return { n: i + 1, time, end: typeof own("end") === "number" ? own("end") : undefined, label: textOf(own("label"), own("text")) || (Number.isFinite(time) ? labelOf(at) : `cue ${i + 1}`), text: textOf(own("text")) };
    });
    return check({ kind: "seconds", file, cues });
  }
  throw new ArgumentError(`${path.basename(file)} holds no cues; ${WHAT}`);
}

function checked(c, ordered = true) {
  const where = c.file ? path.basename(c.file) : "--cues";
  if (!c.cues.length) throw new ArgumentError(`${where} has no cues`);
  const unit = c.kind === "steps" ? "step" : c.kind === "timeline" ? "clip" : "cue";
  for (const cue of c.cues) if (!Number.isFinite(cue.time) || cue.time < 0) throw new ArgumentError(`${where}: ${unit} ${cue.n} has no start time`);
  for (let i = 1; ordered && i < c.cues.length; i++) {
    if (c.cues[i].time < c.cues[i - 1].time - 1e-6) throw new ArgumentError(`${where}: the cues go back in time at cue ${c.cues[i].n} (${c.cues[i].time} s after ${c.cues[i - 1].time} s)`);
  }
  return { pages: [], length: null, fps: null, video: null, named: null, ...c };
}

// Steps that start within a tenth of a second of the one before are one
// cue: a visit and the wait after it are one moment of the video.
function joined(cues) {
  const out = [];
  for (const cue of cues) {
    const last = out[out.length - 1];
    if (last && cue.time - last.time < 0.1) {
      last.members.push(cue.n);
      if (cue.note && !last.note) last.note = cue.note;
      continue;
    }
    out.push({ ...cue, members: [cue.n] });
  }
  return out;
}

// ─── the script ────────────────────────────────────────────────────────────

const TAG = /^[\u061c\u200e\u200f]*\[\s*(?:#|step\s+|scene\s+|clip\s+|cue\s+)?(\d{1,4})\s*\]\s*/i;

// SSML a text-to-speech script may carry: the tags go, the words inside stay.
const SSML = /<\/?(?:speak|break|prosody|emphasis|say-as|phoneme|sub|voice|audio|mark|p|s|lang|w|par|seq|media|desc|amazon:[\w-]+|mstts:[\w-]+)(?:\s[^<>]*)?\/?>/gi;
// A direction in square brackets, for the reader or a text-to-speech model,
// is not said: [pause], [laughs], [whispers], [2s], [SFX: door].
const DIRECTION = /^(?:(?:long |short )?pause|beat|breath|breathes|inhales|exhales|laughs?|laughing|chuckles?|giggles?|sighs?|whispers?|whispering|shouts?|shouting|clears throat|coughs?|gasps?|sniffs?|cries|crying|sobs?|sarcastic(?:ally)?|excited(?:ly)?|happy|sad|angry|curious|nervous|calm|serious|cheerful|silence|applause|(?:music|sfx|sound)\b.*|\d+(?:\.\d+)?\s*(?:s|sec|secs|seconds?|ms))$/i;

// Markdown and markup down to the words that are said and shown: links keep
// their text, images and directions go, and * and _ mark emphasis only at
// the edges of words, so my_var_name and 2 * 3 stay as they are. A bracket
// is looked for no further than the next one that opens, a link's address
// holds one pair of brackets at most (as a Wikipedia address can), and
// emphasis ends within 300 characters, before its mark comes again, unless
// that mark stands between two letters or digits (as in _my_var_) or two
// spaces, where Markdown reads it as text; so a line of marks that never
// close is read in time that grows with its length, not with its square.
// Emphasis inside emphasis (**y al _cuadrado_**) goes in a pass of its own,
// up to three deep. The line is read as a screen shows it (see text's
// partOf), so a mark, a tag or a direction with a character in it that no
// screen shows is the one a reader of the script sees.
const IMAGE = /!\[[^[\]]*\]\((?:[^()]|\([^()]*\))*\)/g;
const LINK = /\[([^[\]]+)\]\((?:[^()]|\([^()]*\))*\)/g;
const EMPHASIS = /(?<![\p{L}\p{N}])(\*\*|__|\*|_)(?=\S)((?:(?!\1).|(?<=[\p{L}\p{N}])\1(?=[\p{L}\p{N}])|(?<=\s)\1(?=\s)){1,300}?)(?<=\S)\1(?![\p{L}\p{N}])/gu;
function plainText(line) {
  let text = partOf(line)
    .replace(SSML, "\u0000")
    // The spaces beside a tag are looked for from each of them, in time that
    // grew with the square of a run of them: 200,000 took 80 s.
    .replace(/\s+/g, " ")
    .replace(/\s*\u0000\s*(?=[,.;:!?])/g, "")
    .replace(/\s*\u0000\s*/g, " ")
    .replace(IMAGE, "")
    .replace(LINK, "$1")
    .replace(/\[([^[\]]*)\]/g, (all, inside) => (DIRECTION.test(inside.trim()) || !inside.trim() ? " " : all))
    .replace(/`([^`]+)`/g, "$1");
  for (let k = 0; k < 3; k++) {
    const next = text.replace(EMPHASIS, "$2");
    if (next === text) break;
    text = next;
  }
  // Read once more, as a direction mark a direction or a tag stood beside is
  // no word.
  return partOf(text.replace(/\s+/g, " ")).trim();
}

// A script's text without its HTML comments, each from <!-- to the first
// --> after it; one that never closes runs to the end. Read once, however
// many comments open and never close.
function uncomment(text) {
  let out = "";
  let at = 0;
  for (;;) {
    const open = text.indexOf("<!--", at);
    if (open < 0) return out + text.slice(at);
    out += text.slice(at, open);
    const close = text.indexOf("-->", open + 4);
    if (close < 0) return out;
    at = close + 3;
  }
}

// The script: a file, or the text itself when it holds a line break, read
// as a screen shows it (see text's partOf). One line per cue; headings,
// comments, blank lines and front matter are not lines. Returns [{ text, cue }] where cue is the [n] a line starts with.
// `text` false where the script came from the command line, which takes it
// as a file alone, so no refusal offers the text there.
function readScript(value, { text: asText = true } = {}) {
  const inline = /\n/.test(String(value));
  let text = String(value);
  let file = null;
  if (!inline) {
    file = path.resolve(text);
    refuseLarge(file, { most: 4 * 1048576, kind: "a script", what: `--script takes the words, one line per cue, in a text file${asText ? " or as text with a line break in it" : ""}` });
    try {
      text = readRegular(file, { most: 4 * 1048576, given: true });
    } catch (err) {
      const missing = noFile(err) || err.code === "EISDIR" || err.code === "ENOTREG";
      throw new (missing ? ArgumentError : Error)(`Cannot read ${value}: ${noFile(err) ? `no such file${asText ? " (a script given as text needs a line break in it)" : ""}` : err.code === "EISDIR" ? "it is a folder" : err.message}`);
    }
  }
  text = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  text = uncomment(partOf(text).replace(/^---\n[\s\S]*?\n---\n/, ""));
  const lines = [];
  let fence = false;
  for (const rawLine of text.split("\n")) {
    let line = rawLine.trim();
    if (/^(```|~~~)/.test(line)) {
      fence = !fence;
      continue;
    }
    if (fence || !line || /^#{1,6}(\s|$)/.test(line) || /^(-{3,}|\*{3,}|_{3,})$/.test(line) || /^>\s*$/.test(line)) continue;
    line = line.replace(/^>\s*/, "").replace(/^(?:[-*+]|\d{1,3}[.)])\s+/, "");
    let cue = null;
    const tag = TAG.exec(line);
    if (tag) {
      cue = Number(tag[1]);
      // A direction mark before the tag is the line's.
      line = /^[\u061c\u200e\u200f]?/.exec(line)[0] + line.slice(tag[0].length);
    }
    const said = plainText(line);
    if (!said) continue;
    lines.push({ text: said, cue });
  }
  if (!lines.length) throw new ArgumentError(`${file ? path.basename(file) : "--script"} has no lines to say`);
  return { file, lines: asWhole(lines, "text") };
}

// Whether a script, a file or text, reads as these lines, each with the cue
// it goes with where `tagged`.
function readsAs(value, lines, tagged) {
  let read;
  try {
    read = readScript(value).lines;
  } catch {
    return false;
  }
  return read.length === lines.length && read.every((l, i) => l.text === lines[i].text && l.cue === (tagged ? lines[i].cue : null));
}

// The lines of a script as text that reads as them again, for the fit a
// report gives, or null where none does, as a line that starts with # is a
// heading there. From the lines and not from the text as given, whose front
// matter and comments, with the line breaks of Windows or a byte order
// mark, read as other lines once such characters were out of it.
function scriptOf(lines, tagged) {
  const text = `${lines.map((l) => (tagged ? `[${l.cue}] ${l.text}` : l.text)).join("\n")}\n`;
  return readsAs(text, lines, tagged) ? text : null;
}

// Which cue each line goes with. Tagged lines go with their cue and the
// lines after one follow on; otherwise the count decides: the steps with
// notes, the steps as moments (a visit and its wait together), the pages,
// or every cue.
// `names` are the voice files' names, in their order, which the refusal of
// files and cues that differ in count lists, as a folder can hold files a
// fit or a clean wrote there (v9 round: "6 voice files, and --cues has 3
// cues" named none of them, beside a folder of three that a fit with a
// video had left its voice.wav, mix.wav and mix.mp4 in).
// `orderKnown`, where some of the cues' times are not known yet, as times
// in frames a video's rate decides (see voiceoverfit.js planned()), tells
// whether the order of two cues is known all the same: a line that starts
// with [n] is held to coming after the line above it only where it is.
function assign(script, cues, { voices = null, names = null, orderKnown = null } = {}) {
  const where = cues.file ? path.basename(cues.file) : "--cues";
  const unit = cues.kind === "steps" ? "step" : cues.kind === "timeline" ? "clip" : "cue";
  // The voice files by name in every refusal of a count that differs, as a
  // folder can hold files a fit or a clean wrote there (v10 round: against
  // a script or step notes the refusal counted them and named none).
  // Each name on one line, its line breaks and other control characters as
  // ?, as the terminal shows the rest of a message (kit-lessons 3.18), where
  // a name with a line break wrote a line of its own into the refusal, one
  // that could start "Next:" (v11 round, items 8 and 21 of the v10 second
  // rechecks).
  const one = Array.isArray(names) ? names.map((n) => oneLine(n)) : null;
  const shown = (count) => (one && one.length === count && count > 1 ? ` (${one.length > 12 ? `${one.slice(0, 12).join(", ")} and ${one.length - 12} more` : `${one.slice(0, -1).join(", ")} and ${one[one.length - 1]}`})` : "");
  let lines = script ? script.lines.map((l) => ({ ...l })) : null;
  let from = script ? "script" : null;
  if (!lines) {
    const noted = cues.cues.filter((c) => c.note);
    const texted = cues.cues.filter((c) => c.text);
    if (noted.length) {
      lines = noted.map((c) => ({ text: plainText(c.note), cue: c.n }));
      from = "notes";
    } else if (texted.length) {
      lines = texted.map((c) => ({ text: plainText(c.text), cue: c.n }));
      from = "cues";
    }
    if (lines) asWhole(lines, "text");
  }
  // Each line's label is the source's own word for its cue, which only the
  // JSON gives: it counts for its own direction marks and for no line's.
  const placed = (out) => asWhole(out, "label");
  const byN = new Map(cues.cues.map((c) => [c.n, c]));
  const pick = (cueList) => cueList.map((c) => ({ cue: c.n, time: c.time, label: c.label, members: c.members || [c.n] }));
  if (lines && lines.some((l) => l.cue !== null)) {
    let next = cues.cues[0].n;
    const out = [];
    lines.forEach((l, i) => {
      const n = l.cue !== null ? l.cue : next;
      const c = byN.get(n);
      if (!c) throw new ArgumentError(`Line ${i + 1} of the script goes with ${unit} ${n}, and ${where} has no ${unit} ${n}`);
      out.push({ text: l.text, cue: c.n, time: c.time, label: c.label, members: [c.n] });
      const k = cues.cues.indexOf(c);
      next = k + 1 < cues.cues.length ? cues.cues[k + 1].n : n + 1;
    });
    for (let i = 1; i < out.length; i++) {
      if (out[i].cue === out[i - 1].cue) throw new ArgumentError(`Lines ${i} and ${i + 1} of the script both go with ${unit} ${out[i].cue}; put them on one line`);
      if ((!orderKnown || orderKnown(out[i - 1], out[i])) && out[i].time < out[i - 1].time) throw new ArgumentError(`Line ${i + 1} of the script goes with ${unit} ${out[i].cue}, which comes before ${unit} ${out[i - 1].cue} of the line above it`);
    }
    if (voices !== null && voices !== out.length) throw new ArgumentError(`${counted(voices, "voice file", "voice files")}${shown(voices)} for ${counted(out.length, "line", "lines")}; give one file per line, or one take to split`);
    return { lines: placed(out), from, by: from === "notes" ? "notes" : from === "cues" ? "cue texts" : "tags" };
  }
  const count = lines ? lines.length : voices;
  if (count === null) {
    // One take, nothing to say how many lines: one line per moment.
    const moments = joined(cues.cues);
    return { lines: placed(pick(moments).map((p) => ({ ...p, text: null }))), from: null, by: cues.kind === "steps" ? "moments" : "cues" };
  }
  if (lines && voices !== null && voices !== lines.length) throw new ArgumentError(`${counted(voices, "voice file", "voice files")}${shown(voices)} for ${counted(lines.length, "line", "lines")} in the ${from === "notes" ? "step notes" : "script"}; give one file per line, or one take to split`);
  const options = [];
  const noted = cues.cues.filter((c) => c.note);
  if (noted.length) options.push(["the steps with notes", noted, `${noted.length} ${noted.length === 1 ? "step" : "steps"} with notes`]);
  if (cues.kind === "steps") {
    const moments = joined(cues.cues);
    options.push(["the steps", moments, `${moments.length} ${moments.length === 1 ? "moment" : "moments"} (a step and the wait after it count once)`]);
  }
  if (cues.pages.length > 1) options.push(["the pages", cues.pages, `${cues.pages.length} pages`]);
  options.push([`the ${unit}s`, cues.cues, `${cues.cues.length} ${cues.cues.length === 1 ? unit : `${unit}s`}`]);
  const fits = options.find(([, list]) => list.length === count);
  if (!fits) {
    const counts = [...new Set(options.map(([, , said]) => said))];
    const said = counts.length > 1 ? `${counts.slice(0, -1).join(", ")} and ${counts[counts.length - 1]}` : counts[0];
    // Lines starting with [n] go on cues n, each its own: with fewer lines
    // than cues they can say which, and with more they cannot, as two lines
    // cannot share a cue (see above), where the refusal asked for them.
    if (lines) throw new ArgumentError(`${counted(count, "line", "lines")} in the ${from === "notes" ? "step notes" : "script"}, and ${where} has ${said}. ${count < cues.cues.length ? `Start a script line with [n] to put it on ${unit} n, or give as many lines as ${unit}s` : `Put the lines that go on one ${unit} on one line, or give as many ${unit}s as lines`}`);
    // Line files and cues that differ in count, the files by name: with as
    // many files as cues or fewer, a script of one line per file starting
    // with [n] puts each on its own cue, and with more, no script can, as
    // two lines cannot share a cue (see above), where the refusal asked
    // for one.
    const fewer = options.some(([, list]) => list.length > count);
    throw new ArgumentError(`${counted(count, "voice file", "voice files")}${shown(count)}, and ${where} has ${said}. Give one file per ${unit}${fewer ? `, or a script of one line per file that starts each line with [n] to put it on ${unit} n` : ""}`);
  }
  return { lines: placed(pick(fits[1]).map((p, i) => ({ ...p, text: lines ? lines[i].text : null }))), from, by: fits[0] };
}

module.exports = { typed, readCues, vouchVideo, handleSum, beside, besideWords, readScript, readsAs, scriptOf, assign, parseTime, isTimes, joined, plainText, counts, sumOf, wholeSumOf, writtenSumOf, keptSumOf, holdsSum, heldSum, relative, TIMES, FPS_LOW, FPS_HIGH, SUM_MOST, ENDS };
