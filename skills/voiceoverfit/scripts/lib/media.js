"use strict";

// What a file a run reads is, told by its own first bytes before ffprobe or
// ffmpeg opens it (kinds.js, which the MakersMCP kits share), and the format
// every call that opens it names with -f (see formatOf). Given -f, ffmpeg
// reads the file with that one demuxer, so no name and no content can make
// it read another way: image2, which takes a name with % in it for a
// numbered sequence or a glob of other files, and one ending in .y for the
// .U and .V beside it, or a list demuxer, which opens the files and
// addresses an HLS playlist, a DASH manifest, an ffconcat list, an IMF
// composition or an SDP description names. A name like c%d.png, %*/a.png or
// frame.y had ffprobe open and list the files beside it and in other
// folders, and wait for good on a named pipe there; a DASH manifest saved as
// take.wav brought any file the user can read into voice.wav and mix.mp4,
// and on ffmpeg 4.4.2 sent a request to the address it names (kit-lessons
// 2.4, 2.6, 2.10 and 2.11; V19 and V20 of the injection audit of
// 2026-11-23). Here are the formats voiceoverfit reads (see TABLE), the
// opening and holding of the files and what a refusal says of one.

const fs = require("node:fs");
const path = require("node:path");
const { ArgumentError, notFile } = require("./errors");
const kinds = require("./kinds");
const { oneFile, keepLed, forgetLed } = require("./led");

// Whether the ffprobe and the ffmpeg a run uses each list a demuxer, as
// asked of each once a run (kit-lessons 2.30): ffmpeg 9 reads an animated
// WebP with webp_anim, which 8.0.1 and 4.4.2 do not have.
const LISTED = new Map();
function listed(demuxer) {
  const { ffprobePath, ffmpegPath } = require("./ffmpeg");
  return [ffprobePath(), ffmpegPath()].every((program) => {
    const key = `${program}\0${demuxer}`;
    if (!LISTED.has(key)) {
      const r = require("node:child_process").spawnSync(program, ["-hide_banner", "-h", `demuxer=${demuxer}`], { encoding: "utf8", timeout: 120000, maxBuffer: 1 << 20, env: require("./children").programEnv() });
      LISTED.set(key, new RegExp(`^Demuxer ${demuxer}\\b`, "m").test(`${r.stdout || ""}`));
    }
    return LISTED.get(key);
  });
}

// The formats voiceoverfit reads, each as the -f that names ffmpeg's demuxer
// for it, which is the id of its row in kinds.js too, a name for messages and
// the extension of a copy. A file of any other row is told as none, and a
// kind the shared table gains is read only once it stands here. The pictures
// are told only so that a run refuses them as stills by what ffprobe reads, as
// it did: their pipe demuxers read the one file and open nothing else, as
// image2 would.
const TABLE = [
  { format: "wav", name: "WAV", said: "a WAV", copy: "wav" },
  { format: "w64", name: "Wave64", said: "a Wave64", copy: "w64" },
  { format: "aiff", name: "AIFF", said: "an AIFF", copy: "aiff" },
  { format: "caf", name: "CAF", said: "a CAF", copy: "caf" },
  { format: "flac", name: "FLAC", said: "a FLAC", copy: "flac" },
  { format: "ogg", name: "Ogg", said: "an Ogg", copy: "ogg" },
  { format: "mov", name: "MP4 or MOV", said: "an MP4 or a MOV", copy: "mp4" },
  { format: "matroska", name: "Matroska or WebM", said: "a Matroska or WebM file", copy: "mkv" },
  { format: "asf", name: "ASF (WMA or WMV)", said: "an ASF (a WMA or a WMV)", copy: "asf" },
  { format: "avi", name: "AVI", said: "an AVI", copy: "avi" },
  { format: "flv", name: "FLV", said: "an FLV", copy: "flv" },
  { format: "amr", name: "AMR", said: "an AMR", copy: "amr" },
  // A camera's or a broadcast's MXF, a raw DV from a tape and an AU: 0.1.1
  // read them, and with -f each demuxer opens no file but the one it is
  // given, as strace showed on 8.0.1 and 9.0.2.
  { format: "mxf", name: "MXF", said: "an MXF", copy: "mxf" },
  { format: "dv", name: "DV", said: "a DV", copy: "dv" },
  { format: "au", name: "AU", said: "an AU", copy: "au" },
  // An animated PNG is a moving picture, read with apng, as ffmpeg's own
  // probe reads it, where png_pipe made it a still; an animated WebP too,
  // with webp_anim where the build has it, else as a still, as before.
  { format: "apng", name: "animated PNG", said: "an animated PNG", copy: "png" },
  { format: "webp_anim", name: "animated WebP", said: "an animated WebP", copy: "webp" },
  { format: "png_pipe", name: "PNG picture", said: "a PNG picture", copy: "png", picture: true },
  { format: "jpeg_pipe", name: "JPEG picture", said: "a JPEG picture", copy: "jpg", picture: true },
  { format: "gif", name: "GIF picture", said: "a GIF picture", copy: "gif", picture: true },
  { format: "webp_pipe", name: "WebP picture", said: "a WebP picture", copy: "webp", picture: true },
  { format: "bmp_pipe", name: "BMP picture", said: "a BMP picture", copy: "bmp", picture: true },
  { format: "tiff_pipe", name: "TIFF picture", said: "a TIFF picture", copy: "tif", picture: true },
  { format: "mpegts", name: "MPEG-TS", said: "an MPEG-TS", copy: "ts" },
  { format: "mpeg", name: "MPEG-PS", said: "an MPEG-PS", copy: "mpg" },
  { format: "mp3", name: "MP3", said: "an MP3", copy: "mp3" },
  { format: "aac", name: "AAC (ADTS)", said: "an AAC (ADTS)", copy: "aac" },
];
const ROWS = new Map(TABLE.map((row) => [row.format, row]));
// Three more rows of kinds.js are read as one of these: a HEIF or an AVIF,
// whose boxes are an MP4's, an MPEG-PS that QuickTime wrapped in a MOV, in which
// ffmpeg's MOV demuxer finds no sound, and the file of a Video CD, whose sectors
// hold an MPEG-PS.
ROWS.set("heif", ROWS.get("mov")).set("mpeg_in_mov", ROWS.get("mpeg")).set("vcd", ROWS.get("mpeg"));
// How far in, after its ID3v2 tags, the start of an MPEG-TS or an MPEG-PS may
// lie, as in a broadcast recorded from its middle or behind a recorder's own
// head. kinds.js tells one further in too, and a film that lies as it is in a
// zip, a tar or a disc's image behind that pack's own head: voiceoverfit takes
// neither, as the pack is no recording.
const FAR = 64 * 1024;
const elsewhere = ({ at, skip, pack, tagged }) => !tagged && (at - skip > FAR || (at > skip && Boolean(pack)));
// The sound and video formats, in words, as a refusal names them.
const READS = "WAV (with RF64 and BW64), Wave64, AIFF, CAF, AU, FLAC, Ogg, MP3, AAC (ADTS), MP4, M4A, MOV and 3GP, Matroska and WebM, MXF, DV, ASF (WMA and WMV), MPEG-TS and M2TS, MPEG-PS, FLV, AVI or AMR";
// The formats ffmpeg 9 reads behind an ID3v2 tag as they are. 4.4.2 and
// 8.0.1 hand every demuxer the file past its tags, and 9.0.2 only these; it
// reads no WAV, AIFF, CAF, Matroska, WebM, ASF, AVI, FLV or AMR behind one,
// -f named or not (kit-lessons 2.30). So every other format behind a tag
// is read with -skip_initial_bytes and the tags' length before -f, in every
// call that opens it, which gives its samples as the copy with no tag has
// them on every build. Not an MP4 or a MOV: it counts where its samples lie
// from the file's first byte, so a tag in front sends every read to the
// wrong place, which 8.0.1 reads as its sound and 9.0.2 not at all; it is
// refused, with a copy without the tag as the way out.
const BEHIND_TAG = new Set(["mp3", "aac", "flac", "ogg", "mpegts", "mpeg", "w64"]);

// The lists of other files or streams, by the ids kinds.js has for them, as a
// refusal calls each. A sound whose first bytes read as one of these too, as a
// WAV with a manifest in its first chunk does to a probe of ffmpeg's, is read as
// the sound it is, with -f, and nothing it names is opened.
const LISTS = {
  hls: "an HLS playlist",
  ffconcat: "an ffconcat list",
  dash: "a DASH manifest",
  imf: "an IMF composition",
  sdp: "an SDP description",
  vobsub: "a VobSub index",
};

// The reads that tell a file (kinds.js telling) are handed out as [at, length]
// and their bytes taken back, so the one telling runs on a file open for
// reading by readsSync, as a dry run's look does, or by readsAsync, as
// probe does, which reads without holding the main thread (kit-lessons 3.8).
function readAt(fd, at, length) {
  const buf = Buffer.alloc(length);
  let got = 0;
  while (got < length) {
    const n = fs.readSync(fd, buf, got, length - got, at + got);
    if (!n) break;
    got += n;
  }
  return buf.subarray(0, got);
}
function readsSync(fd, telling) {
  let r = telling.next();
  while (!r.done) r = telling.next(readAt(fd, r.value[0], r.value[1]));
  return r.value;
}
async function readsAsync(handle, telling) {
  let r = telling.next();
  while (!r.done) {
    const [at, length] = r.value;
    const buf = Buffer.alloc(length);
    let got = 0;
    while (got < length) {
      const { bytesRead } = await handle.read(buf, got, length - got, at + got);
      if (!bytesRead) break;
      got += bytesRead;
    }
    r = telling.next(buf.subarray(0, got));
  }
  return r.value;
}

// The format told of each file, by its full path, with what tells it from a
// file that came in its place since (see asTold) and how it was opened.
const TOLD = new Map();
// Every look at a file is one of bigints, as NTFS numbers files past what a
// double holds (see led's oneFile).
const WHOLE = { bigint: true };
// Whether a file is the one told, and nothing changed it since, by two looks.
const asTold = (now, was) => oneFile(now, was) && !written(now, was) && now.ctimeNs === was.ctimeNs;
const flags = (follow) => fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0) | (follow ? 0 : fs.constants.O_NOFOLLOW || 0);

// What the look before the open, `st` (stat, or lstat without `follow`),
// and the look at what was opened, `now` (fstat), refuse.
function looked(file, st, { follow = true, refuse = null }) {
  if (!follow && st.isSymbolicLink()) throw new ArgumentError(refuse ? refuse("link") : `${file} is a link`);
  if (st.isDirectory()) throw new ArgumentError(`${file} is a folder, not a file`);
  const kind = notFile(st);
  if (kind) throw new ArgumentError(`${file} is ${kind}, not a file`);
}
function opened(file, st, now, { follow = true, oneName = false, refuse = null }) {
  looked(file, now, { follow: true });
  // Another file came in its place between the look and the open.
  if (!follow && !oneFile(now, st)) throw new ArgumentError(refuse ? refuse("link") : `${file} is a link`);
  if (oneName && now.nlink !== 1n) throw new ArgumentError(refuse ? refuse("names") : `${file} has more than one name`);
}
// Keeps where its name led, for the notes (see led.js). A folder's line files
// lie in one folder: where a link the user gave as that folder turned between
// two opens, the rest came from another folder, and were laid as its lines.
function ledAt(file, fd, { folder = null }) {
  if (!keepLed(file, fd, folder)) throw new ArgumentError(`${path.basename(folder)} led to another folder while the run opened its line files: run it again`);
}
// What the system is short of when it opens no more files, in words, as
// each such refusal names it (`shortOf`, see voice-fit's holdLines).
const SHORT = {
  EMFILE: "this process has as many files open as it may (ulimit -n): raise that limit and run it again",
  ENFILE: "the system has too many files open: run it again once fewer are",
  ENOMEM: "the system has not enough memory free: free some and run it again",
};
function openError(file, err, refuse) {
  if (err.code === "ELOOP") return new ArgumentError(refuse ? refuse("link") : `${file} is a link`);
  if (err.code === "EACCES" || err.code === "EPERM") return new ArgumentError(`Cannot read ${file}: permission denied`);
  if (err.code === "ENOENT") return new ArgumentError(`Cannot read ${file}: no such file`);
  if (Object.hasOwn(SHORT, err.code)) return Object.assign(new ArgumentError(`Cannot read ${file}: ${SHORT[err.code]}`), { shortOf: err.code });
  return new ArgumentError(`Cannot read ${file}: ${err.code || err.message}`);
}

// What kinds.js told of a file, refused in words or kept (see formatOf):
// { format, name, said, picture, copy, tag, tags, lead }, its row of TABLE,
// `tag`, the bytes of the `tags` ID3v2 tags before it, and `lead`, those after
// them before the first frame of an MP3 or an AAC, whatever they are: zero
// bytes, a stream's own before its long run of frames, or a tag whose size an
// old tagger wrote as a plain number.
function verdict(file, told, now, how) {
  const name = path.basename(file);
  // A list with a byte order mark or a space first is one to no ffmpeg.
  if (told.list && !told.loose) throw new ArgumentError(`Cannot read ${name}: it is ${LISTS[told.list]}, a list of other files or streams for ffmpeg to open, and voiceoverfit reads media files: give the recording or the video itself`);
  if (told.empty) throw new ArgumentError(`Cannot read ${name}: it is empty`);
  if (told.seen) throw new ArgumentError(`Cannot read ${name}: ${told.seen.before} bytes${told.tag ? " after its ID3 tags" : ""} come before what reads as its first ${ROWS.get(told.seen.row).name} frame, and only ${told.seen.frames} frames of one kind follow it in a row, where voiceoverfit reads a stream whose frames start after other bytes only when ${kinds.RUN} or more do, or run to its end, as one recorded from its middle or cut at a byte does. A copy converted reads, and this command writes one: ffmpeg -i <this file> <the copy>.wav`);
  const row = ROWS.get(told.row === "webp_anim" && !listed("webp_anim") ? "webp_pipe" : told.row);
  if (!row || elsewhere(told)) throw new ArgumentError(`Cannot read ${name}: voiceoverfit reads sound and video in ${READS}, and its first bytes are those of none of them`);
  const what = { format: row.format, name: row.name, said: row.said, picture: Boolean(row.picture), copy: row.copy, tag: told.tag, tags: told.tags, lead: Math.max(0, told.skip - told.tag) };
  if (told.tagged) {
    const tags = what.tags === 1 ? "an ID3 tag" : `${what.tags} ID3 tags`;
    const them = what.tags === 1 ? "the tag" : "the tags";
    throw new ArgumentError(`Cannot read ${name}: it starts with ${tags} of ${what.tag} bytes before ${what.said}, which counts where its samples lie from the file's first byte, so ${them === "the tag" ? "the tag sends" : "the tags send"} every read to the wrong place: ffmpeg 9 reads none of it, and ffmpeg 8 and 4.4 read other bytes as its sound. A copy without ${them} reads, and this command writes one: ffmpeg -skip_initial_bytes ${what.tag} -f data -i <this file> -map 0 -c copy -f data <the copy>.${what.copy}`);
  }
  // An MP3 or an AAC is read from its first frame, its tags and the bytes
  // before it passed by: ffmpeg's aac demuxer took a sync in random bytes
  // before it for a frame, and its mp3 one looks right where it starts for what
  // LAME says there of its own delay, and with zero bytes there took the sound
  // without it, 40 ms too long.
  const skip = what.lead ? what.tag + what.lead : what.tag && !BEHIND_TAG.has(what.format) ? what.tag : 0;
  TOLD.set(path.resolve(file), { format: what.format, skip, start: what.tag + what.lead, st: now, follow: how.follow !== false, given: Boolean(how.given), oneName: Boolean(how.oneName), refuse: how.refuse || null });
  return what;
}

// A file of the run's opened and told (see verdict) before ffprobe or
// ffmpeg opens it, and kept for every call that opens it after (see
// formatOf). Opened as a regular file without waiting, as a named pipe with
// nothing writing to it would have it wait, and known for what it is: a
// folder, a named pipe, a socket or a device is refused before any read. A
// link is followed where the user gave the path, as they chose it; with
// `follow` off, as for a file a folder holds or a document names, a link
// is refused in the words `refuse` gives for "link", and with `oneName`, a
// file with more than one name in those for "names" (kit-lessons 3.1, 3.2
// and 3.14). A list of other files, a file of no format of the table, and
// one behind an ID3v2 tag that ffmpeg 9 does not read there, are refused
// before any work, the dry run too, with exit code 2. tellFile reads it
// without holding the main thread; tell, for a look that has to know at
// once, on it. With `given`, as for a file the user gave by its name that
// the run does not hold, another file at that name later is refused (see
// toldOf).
function tell(file, how = {}) {
  const follow = how.follow !== false;
  let st;
  try {
    st = follow ? fs.statSync(file, WHOLE) : fs.lstatSync(file, WHOLE);
  } catch {
    throw new ArgumentError(`Cannot read ${file}: no such file`);
  }
  looked(file, st, how);
  let fd;
  try {
    fd = fs.openSync(file, flags(follow));
  } catch (err) {
    throw openError(file, err, how.refuse);
  }
  try {
    const now = fs.fstatSync(fd, WHOLE);
    opened(file, st, now, how);
    ledAt(file, fd, how);
    let what;
    try {
      what = readsSync(fd, kinds.telling(Number(now.size)));
    } catch (err) {
      throw new ArgumentError(`Cannot read ${file}: ${err.code || err.message}`);
    }
    return verdict(file, what, now, how);
  } finally {
    fs.closeSync(fd);
  }
}

async function tellFile(file, how = {}) {
  // A held file is told once, from its descriptor, whatever its name
  // leads to now.
  if (HELD.has(path.resolve(file))) return TOLD.get(path.resolve(file));
  const follow = how.follow !== false;
  let st;
  try {
    st = follow ? await fs.promises.stat(file, WHOLE) : await fs.promises.lstat(file, WHOLE);
  } catch {
    throw new ArgumentError(`Cannot read ${file}: no such file`);
  }
  looked(file, st, how);
  let handle;
  try {
    handle = await fs.promises.open(file, flags(follow));
  } catch (err) {
    throw openError(file, err, how.refuse);
  }
  try {
    const now = await handle.stat(WHOLE);
    opened(file, st, now, how);
    ledAt(file, handle.fd, how);
    let what;
    try {
      what = await readsAsync(handle, kinds.telling(Number(now.size)));
    } catch (err) {
      throw new ArgumentError(`Cannot read ${file}: ${err.code || err.message}`);
    }
    const told = verdict(file, what, now, how);
    if (how.hold) {
      const entry = { handle, fd: handle.fd, file: path.resolve(file), st: now };
      HELD.set(path.resolve(file), entry);
      BY_FD.set(handle.fd, entry);
      SHOWN.set(handle.fd, file);
      handle = null;
    }
    return told;
  } finally {
    if (handle) await handle.close();
  }
}

// The files the run holds open from the look that told them to its end (see
// tellFile's `hold`), by full path: { handle, fd, file, st }, `fd` the
// descriptor, which a child process that reads it is given at that same
// number, so a name through it is the same in both (see passed). A
// video a document names, or that an earlier fit's cues.json vouches for,
// was told and hashed by its name and opened by it again by every call, so
// a link put in its place between two of them brought another file's
// picture into mix.mp4 and its hash into cues.json (S2 and S3 of the first
// review round). Held, it is hashed from its descriptor, and on Linux every
// ffprobe and ffmpeg reads it through that descriptor, inherited, at
// /proc/self/fd/<fd>, whose open starts at an offset of its own (see
// inputName). macOS's /dev/fd shares one offset between two readers, and
// Windows has neither, so there they open its name, and README's Limits
// says that a file another user puts in its place between the look and
// ffmpeg's open is not caught there. A folder's line files are held so on
// Linux alone (`THROUGH`), where the reads go through them (see voice-fit's
// holdLines): each look by a line file's name before a read found the file
// told, and ffmpeg then opened the name, so a link put in its place and
// taken out again between two reads laid another recording, a private one,
// as that line of voice.wav (round 1b). So is every file the user gives by
// its name, a recording, a track, a voice, a video or a track of music: each
// was told by its first bytes and then opened by its name again in every
// call, so a file another user put in its place while the run worked was
// cleaned, checked or laid as if the user had given it, with exit 0
// (kit-lessons 3.23). A link the user gives is followed as it is told, and
// the file it led to then is the one read to the end.
const HELD = new Map();
// The same by descriptor, and the folders the run holds open (see out's
// stage), each by its descriptor with the name it was made under.
const BY_FD = new Map();
const FOLDERS = new Map();
// The names of both by descriptor, also once they are let go, as a failed
// run's words are given after that (see inWords).
const SHOWN = new Map();
const THROUGH = process.platform === "linux";
// How a file the user gives by its name is opened, a take, a track, a video
// or music: held for the run, and off Linux, where its name is opened by
// every call, refused once another file stands there.
const GIVEN = Object.freeze({ hold: true, given: true });
const isHeld = (file) => HELD.has(path.resolve(file));
const heldHandle = (file) => (HELD.get(path.resolve(file)) || {}).handle || null;
// The name ffprobe and ffmpeg open a file by: its descriptor's, for a file
// held on Linux, else the name as given.
function inputName(file) {
  const held = HELD.get(path.resolve(file));
  return held && THROUGH ? `/proc/self/fd/${held.fd}` : file;
}
// The descriptor a name reaches through, /proc/self/fd/<n> or a name inside
// the folder that is: n, else null.
function throughOf(name) {
  const m = /^\/proc\/self\/fd\/(\d+)(?=\/|$)/.exec(String(name));
  return m ? Number(m[1]) : null;
}
// The descriptors a child process that reads or writes `args` is to be
// given, as [child's, parent's], the same number: each held file and each
// held folder they name through /proc/self/fd, an output in the run's
// hidden folder among them (see out's stage).
function passed(args) {
  const fds = new Set();
  for (const a of args) {
    const n = throughOf(a);
    if (n !== null && (BY_FD.has(n) || FOLDERS.has(n))) fds.add(n);
  }
  return [...fds].map((n) => [n, n]);
}
// A name as a message gives it: a held file's own for its descriptor's, and
// a name in a held folder by that folder's own name.
function shownAs(name) {
  const m = /^\/proc\/self\/fd\/(\d+)(\/.*)?$/.exec(String(name));
  if (!m) return name;
  const n = Number(m[1]);
  if (!m[2] && BY_FD.has(n)) return BY_FD.get(n).file;
  if (FOLDERS.has(n)) return `${FOLDERS.get(n)}${m[2] || ""}`;
  return name;
}
// A folder the run holds by its descriptor (see out's stage), for the
// children that reach it so and the messages that name it; and let go.
const holdFolder = (fd, name) => {
  FOLDERS.set(fd, name);
  SHOWN.set(fd, name);
};
const letFolderGo = (fd) => FOLDERS.delete(fd);
// The system's words on a failed call, with the name of each file and folder
// the run held for the descriptor it was reached through.
const inWords = (text) => String(text).replace(/\/proc\/self\/fd\/(\d+)/g, (whole, n) => SHOWN.get(Number(n)) || whole);
// Lets a held file go, as when it turned out not to be the one vouched for.
async function release(file) {
  const held = HELD.get(path.resolve(file));
  if (!held) return;
  HELD.delete(path.resolve(file));
  BY_FD.delete(held.fd);
  TOLD.delete(path.resolve(file));
  await held.handle.close();
}
// Lets every held file go, as the run ends, and before a failed run removes
// its work folder, which takes descriptors of its own (kit-lessons 5.25).
async function releaseAll() {
  for (const file of [...HELD.keys()]) await release(file);
  forgetLed();
}
// Whether the descriptors the run's work needs are left beside the files it
// holds and Node's own: ROOM of them, taken and given back at once, five
// times what a fit of two line files took at most (it ran with 34 files open
// allowed, and not with 30): its programs' pipes, three each, with two
// programs at once reading a file's sound, and the files it writes and
// reads back. Null when they are, else the code of what the system is short
// of. A fit of 70 line files with 100 files open allowed held them all and
// then could not start ffmpeg for its first line, a run that ends with 1
// once its work has begun, and one that runs out later cannot remove its
// work folder (kit-lessons 5.25).
const ROOM = 64;
function roomLeft() {
  const fds = [];
  try {
    while (fds.length < ROOM) fds.push(fs.openSync(__filename, "r"));
    return null;
  } catch (err) {
    if (err.code === "EMFILE" || err.code === "ENFILE") return err.code;
    throw err;
  } finally {
    for (const fd of fds) fs.closeSync(fd);
  }
}

// A file the run wrote, in the format it wrote it in (wav, mov), kept as
// told, so the calls that read it back name that format with no read of
// their own (see formatOf).
function wrote(file, format) {
  try {
    TOLD.set(path.resolve(file), { format, skip: 0, start: 0, st: fs.statSync(file, WHOLE), follow: true, oneName: false, refuse: null });
  } catch {
    // Not there: a call that opens it tells it, and says what is wrong.
  }
}

// How a call opens a file of the run's: { format, skip, start }, the format
// it names with -f, the bytes it passes by before it (ID3v2 tags, and the
// bytes before an MPEG audio or ADTS stream's long run of frames, see
// verdict), and the first byte of what was told (see startOf), as told (see
// tell), while the file is the one told, else told again now in the same
// way, so no call opens a file of the run's without -f, a file it wrote and
// reads back included (its voice.wav, a video's MP4).
function toldOf(file) {
  const full = path.resolve(file);
  const kept = TOLD.get(full);
  // A held file is the one told, whatever its name leads to now, where it
  // is read through its descriptor; elsewhere its name is looked at first.
  if (kept && HELD.has(full)) {
    if (!THROUGH) stillHeld(file, full, kept);
    unwritten(HELD.get(full));
    return kept;
  }
  if (kept) {
    try {
      if (asTold(fs.statSync(full, WHOLE), kept.st)) return kept;
    } catch {
      // Told again below, which says what is wrong.
    }
    // A file the run takes only as a file of its own, as a folder's line
    // file is, and is not read through its descriptor, as on macOS and
    // Windows, is the one told or none: another file in its place since is
    // refused, as a link there is, where a line file swapped for another
    // recording between two reads was told again and laid as its line, the
    // run ending with exit 0 (D18 of the third review round). So is another
    // file at a name the user gave, looked at where a link there leads, and
    // the same one written over (see unwritten).
    if (!kept.follow || kept.given) {
      const st = lookedAt(full, kept);
      if (st && !st.isSymbolicLink() && !oneFile(st, kept.st)) throw new ArgumentError(`Cannot read ${file}: ${OTHER}`);
      if (st && !st.isSymbolicLink() && written(st, kept.st)) throw refuseWritten(file);
    }
  }
  tell(file, kept ? { follow: kept.follow, given: kept.given, oneName: kept.oneName, refuse: kept.refuse } : {});
  return TOLD.get(full);
}
const OTHER = "another file came in its place while the run worked";
const WRITTEN = "it changed while the run worked. Run it again once nothing writes to it";
// Stops the run at a file it holds that was written over in place since it was
// told, as by `cp new.wav take.wav` or a tool that renders to the same name:
// what was read before that is of one recording and what comes after of
// another, and the run ended with exit 0 and a sound that was neither's. Its
// size and the time it was written tell that; another name for it, or other
// rights, change neither.
const written = (now, was) => now.size !== was.size || now.mtimeNs !== was.mtimeNs;
const refuseWritten = (file) => new ArgumentError(`Cannot read ${path.basename(file)}: ${WRITTEN}`);
function unwritten({ fd, file, st, past }) {
  if (!past && written(fs.fstatSync(fd, WHOLE), st)) throw refuseWritten(file);
}
// The same a last time of a file the run holds and reads no more, as the music
// once musicfit has its copy: what is written to it after that is nothing to
// the run.
function readWhole(file) {
  const held = HELD.get(path.resolve(file));
  unwritten(held);
  held.past = true;
}
// The same of every file the user gave, once all of them are read, before the
// run's files go in (see out's finish): those it holds, and off Linux a
// folder's line files, which it reads by their names.
function unchanged() {
  for (const held of HELD.values()) unwritten(held);
  for (const [full, kept] of TOLD) {
    if (HELD.has(full) || (kept.follow && !kept.given)) continue;
    const st = lookedAt(full, kept);
    if (st && oneFile(st, kept.st) && written(st, kept.st)) throw refuseWritten(full);
  }
}
// What stands at a file's name now: where a link there leads, for one that
// was told so, else the link itself. Null for nothing there.
function lookedAt(full, kept) {
  try {
    return kept.follow ? fs.statSync(full, WHOLE) : fs.lstatSync(full, WHOLE);
  } catch {
    return null;
  }
}
// On macOS and Windows, where ffmpeg opens a held file by its name, that
// name is looked at before each call against the descriptor the file was
// told from: a link, or another file, in its place is refused, as a look by
// the name refused it before files were held (b639491), where a held video
// was looked at no more there and a link swapped in reached mix.mp4 (S13 of
// the second review round). A file the user gave, or that an earlier fit
// was given, can be reached through a link, so what stands where that link
// leads is held against the descriptor. A file put in its place between
// this look and ffmpeg's open is not caught there, as README's Limits says.
function stillHeld(file, full, kept) {
  const held = HELD.get(full);
  const st = lookedAt(full, kept);
  if (st && !st.isSymbolicLink() && oneFile(st, held.st)) return;
  if (!st) throw new ArgumentError(`Cannot read ${file}: no such file`);
  if (st.isSymbolicLink()) throw new ArgumentError(kept.refuse ? kept.refuse("link") : `${file} is a link`);
  throw new ArgumentError(`Cannot read ${file}: ${OTHER}`);
}
const formatOf = (file) => toldOf(file).format;
const skipOf = (file) => toldOf(file).skip;
// Where a copy of the file that holds what was told starts: after all its
// leading ID3v2 tags, and for an MPEG audio or ADTS stream told by a long
// run of frames after other bytes, at that run's first frame, as musicfit's
// copy of the music does (see its handOver), whatever ffmpeg's own reads
// pass by.
const startOf = (file) => toldOf(file).start;

module.exports = { tell, tellFile, wrote, toldOf, formatOf, skipOf, startOf, unchanged, readWhole, isHeld, heldHandle, inputName, passed, shownAs, inWords, holdFolder, letFolderGo, release, releaseAll, roomLeft, THROUGH, GIVEN, id3Length: kinds.id3Length, READS, BEHIND_TAG, TABLE, LISTS, HEAD: kinds.HEAD, LIST_MOST: kinds.TEXT_MOST };
