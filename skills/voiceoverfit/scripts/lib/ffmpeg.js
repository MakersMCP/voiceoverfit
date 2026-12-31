"use strict";

// ffmpeg and ffprobe. Sound travels through pipes as raw 32-bit floats, in
// chunks, so a long recording is never held whole in memory. FFMPEG_PATH
// picks the ffmpeg; FFPROBE_PATH picks the ffprobe, which is otherwise the
// one next to FFMPEG_PATH, else ffprobe on PATH.

const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { track, kill, programEnv } = require("./children");
const { chunksOf } = require("./chunks");
const { ArgumentError } = require("./errors");
const programs = require("./programs");
const { programPath, placesOf, runnable, isBare } = require("./program");
const media = require("./media");
const { writerOf } = require("./matroska");
const { statedSound, statedEnd, lastStands, heardOf, inWords, placed, ownSide, lopsided, onTwoSides, TO_METER, asOne, soundEnd, readable, unsure, noDecoder, Clock, filling } = require("./tracks");
const { fieldsFound, linesTurned, madeWhole } = require("./fields");

const RATE = 48000;
// The comment a run writes on a track that sits on a video's timeline, so
// that check knows it wherever the file is copied: "voiceoverfit fit: the
// voice ..." or "voiceoverfit clean: the sound of ...".
const MARK = /^voiceoverfit (fit|clean): /;
// What a fit's mark says after its timeline, so that check reads a copy of
// the file as it reads the fit's own: where each line has its words on the
// timeline ("; lines at 0.20-2.48, 3.40-7.60"), which tells the fit's
// silence from the take's own (see fitRoom), the cleaning steps --skip
// left out of the fit ("; left out on request: denoise, hum"), which the
// fixes give the fit again without, that the fit found music or another
// sound under the voice in its take ("; music or another sound under the
// voice"), where the room and the hum are not measured, and that it
// cleaned nothing ("; not cleaned", with --no-clean), which the fixes give
// the clean of. A fit of more than 1,000 lines names none of its lines, to
// keep the mark short enough for a command line.
const MOST_MARKED = 1000;
const BED = "music or another sound under the voice";
function markTail({ lines = null, skipped = [], bed = false, cleaned = true } = {}) {
  const spans = lines && lines.length && lines.length <= MOST_MARKED ? `; lines at ${lines.map((l) => `${(Math.floor(l.from * 100) / 100).toFixed(2)}-${(Math.ceil(l.to * 100) / 100).toFixed(2)}`).join(", ")}` : "";
  return `${spans}${skipped && skipped.length ? `; left out on request: ${skipped.join(", ")}` : ""}${bed ? `; ${BED}` : ""}${cleaned ? "" : "; not cleaned"}`;
}
// What a mark says after its timeline (see markTail), read from its end:
// { lines (null when it names none), skipped, bed, cleaned, head (the mark
// before all of that) }. A mark may come from anyone: lines that are not in
// order, or not times, are none, and a mark without the last two parts
// says the take had no such sound and was cleaned, as marks did before
// they were written.
function markRead(comment) {
  let rest = typeof comment === "string" ? comment : "";
  const out = { lines: null, skipped: [], bed: false, cleaned: true, head: rest };
  for (let k = 0; k < 4; k++) {
    if (rest.endsWith("; not cleaned") && out.cleaned && !out.bed && !out.skipped.length && !out.lines) {
      out.cleaned = false;
      rest = rest.slice(0, -"; not cleaned".length);
      continue;
    }
    if (rest.endsWith(`; ${BED}`) && !out.bed && !out.skipped.length && !out.lines) {
      out.bed = true;
      rest = rest.slice(0, -`; ${BED}`.length);
      continue;
    }
    const m = /; (lines at|left out on request:) ([^;]*)$/.exec(rest);
    if (!m) break;
    if (m[1] === "left out on request:" && /^[a-z]+(?:, [a-z]+)*$/.test(m[2])) out.skipped = m[2].split(", ");
    if (m[1] === "lines at" && /^\d+(?:\.\d+)?-\d+(?:\.\d+)?(?:, \d+(?:\.\d+)?-\d+(?:\.\d+)?)*$/.test(m[2])) {
      const lines = m[2].split(", ").map((p) => p.split("-").map(Number)).map(([from, to]) => ({ from, to }));
      if (lines.length <= MOST_MARKED && lines.every((l, i) => l.to >= l.from && (!i || l.from >= lines[i - 1].from))) out.lines = lines;
    }
    rest = rest.slice(0, m.index);
  }
  out.head = rest;
  return out;
}
// A video's sound read on the video's own timeline: silence where the sound
// starts after the picture, or has a gap, so that a second into the sound is
// a second into the picture. It is the second of two ffmpegs (see soundFrom),
// and one track's `fill` says how small a gap it fills (see tracks' Clock).
const TIMELINE = "aresample=async=1:first_pts=0";
const INSTALL = "brew install ffmpeg, sudo apt install ffmpeg or winget install ffmpeg";
const HOW = `Install it (${INSTALL}) or set FFMPEG_PATH to it.`;

// ffmpeg as a run looks for it and asks it its version (see programs.find).
const FFMPEG = {
  name: "ffmpeg",
  variable: "FFMPEG_PATH",
  args: ["-version"],
  answers: (line) => /^ffmpeg version\b/.test(line),
  // What it prints on its output is the sound a run reads, from its first
  // byte: an empty line before its version would go into every sample.
  exact: true,
  names: [programs.exe("ffmpeg")],
  none: `voiceoverfit needs ffmpeg. ${HOW}`,
  advice: {
    variable: `Set FFMPEG_PATH to an ffmpeg that runs, or unset it and install one (${INSTALL}).`,
    found: `Install ffmpeg (${INSTALL}) or set FFMPEG_PATH to an ffmpeg that runs.`,
  },
};

// ffprobe: the one FFPROBE_PATH names, else the one next to the ffmpeg
// FFMPEG_PATH names, where there is one, else ffprobe on PATH.
const FFPROBE = {
  name: "ffprobe",
  variable: "FFPROBE_PATH",
  args: ["-version"],
  answers: (line) => /^ffprobe version\b/.test(line),
  names: [programs.exe("ffprobe")],
  first: () => {
    const named = process.env.FFMPEG_PATH;
    if (!named || isBare(named)) return [];
    // A whole path; a relative one ready() refuses with ffmpeg's.
    const { file } = programPath(named);
    if (!file) return [];
    return [{ file: path.join(path.dirname(file), programs.exe("ffprobe")), name: "ffprobe", where: `next to ${file}`, next: true }];
  },
  none: `voiceoverfit needs ffprobe, which comes with ffmpeg. ${HOW} Set FFPROBE_PATH when it sits somewhere else.`,
  advice: {
    variable: `Set FFPROBE_PATH to an ffprobe that runs, or unset it and install ffmpeg, which comes with ffprobe (${INSTALL}).`,
    next: "Set FFPROBE_PATH to an ffprobe that runs.",
    found: `Install ffmpeg, which comes with ffprobe (${INSTALL}), or set FFPROBE_PATH to an ffprobe that runs.`,
  },
};

// The ffmpeg and ffprobe a run uses, found and asked their versions before
// any work (see ready), for the FFMPEG_PATH, FFPROBE_PATH, PATH and folder
// they were found with.
let found = null;
const foundKey = () => {
  let here = "";
  try {
    here = process.cwd();
  } catch {
    // A folder taken away since: only a folder of PATH's or a setting from
    // the root of a drive left unnamed, on Windows, reads from it.
  }
  return JSON.stringify([process.env.FFMPEG_PATH, process.env.FFPROBE_PATH, process.env.PATH, here]);
};

// ffmpeg and ffprobe, each found and asked its version before any work:
// one that cannot be started or does not answer as itself stops the run
// there, with its place and what the system or the program said (see
// programs.find), ffmpeg's first. A failure is not kept, so a later call
// looks again.
async function ready(limit = programs.LIMIT) {
  const key = foundKey();
  if (found && found.key === key) return found;
  const ffmpeg = await programs.find(FFMPEG, limit);
  const ffprobe = await programs.find(FFPROBE, limit);
  found = { key, ffmpeg: ffmpeg.file, ffprobe: ffprobe.file, version: (/^ffmpeg version (\S+)/m.exec(ffmpeg.stdout) || [])[1] || "" };
  return found;
}

// The options that leave out a turn which a picture's frames alone name (see picture.js
// cutPicture()). ffmpeg 6.1 builds the filter graph again, whatever -reinit_filter says, at
// each frame that begins or ceases to name one: with a turn of 0 given for the whole
// picture, every frame names that.
const noTurn = async () => ["-noautorotate", ...(/^n?6\.1\b/.test((await ready()).version) ? ["-display_rotation", "0"] : [])];

// A program as a call made before ready() starts it, as a test of one part
// does: the whole path its setting gives, else the first by the name in
// PATH's absolute folders (program.js), never a bare name, which the system
// would look up itself, in the folder the call starts in too. Where neither
// gives one, the place the first of those folders would hold it, where
// nothing is, so the call fails as for a program that is not there.
function wholeOf(value, name) {
  const set = isBare(value) ? {} : programPath(value);
  if (set.file) return set.file;
  const bare = set.relative ? name : String(value);
  const places = placesOf(bare);
  return places.find((file) => runnable(file)) || places[0] || path.join(path.parse(process.execPath).root, bare);
}

// The ffmpeg a call runs: the one ready() found, else the one FFMPEG_PATH
// names or PATH's absolute folders hold (wholeOf).
function ffmpegPath() {
  if (found && found.key === foundKey()) return found.ffmpeg;
  return wholeOf(process.env.FFMPEG_PATH || "ffmpeg", "ffmpeg");
}

// The ffprobe a call runs, the same way: without FFPROBE_PATH, the one next
// to the ffmpeg FFMPEG_PATH names where one is there.
function ffprobePath() {
  if (found && found.key === foundKey()) return found.ffprobe;
  if (process.env.FFPROBE_PATH) return wholeOf(process.env.FFPROBE_PATH, "ffprobe");
  const next = FFPROBE.first().find((place) => fs.existsSync(place.file));
  if (next) return next.file;
  return wholeOf("ffprobe", "ffprobe");
}

// Why a call could not start a program, as an error: the system short of
// something to start it with, or one checked before any work that cannot
// be started now, as when it was taken away since; a program never found,
// as by a part of voiceoverfit used on its own, or by a call whose
// FFMPEG_PATH, FFPROBE_PATH, PATH or folder no longer give the one found
// before any work, by `missing`, a message that names the kit first and is
// marked as made for a program the run cannot use (`unusable`), so the
// terminal prints it with nothing before it, as it prints programs.js's
// (see voiceoverfit.js's stated), where it came after "voiceoverfit: " (v12
// third round, items 4 and 12 of the v12 second rechecks).
function startError(program, error, missing) {
  if (error.code === "ENOENT" && !(found && [found.ffmpeg, found.ffprobe].includes(program))) return missing ? Object.assign(new Error(missing), { unusable: true }) : new Error(`${program} was not found`);
  if (/^spawn\b/.test(error.syscall || "") || error.code === "EMFILE" || error.code === "ENFILE" || error.code === "EAGAIN" || error.code === "ENOMEM") return programs.startFailure(program, error);
  return error;
}

// What ffmpeg prints once it has given up, after the line that says why:
// how it stopped, which says nothing of the cause. ffmpeg 4.4 ends with the
// first four; 6.1 says it could not set up the filters after a filter said
// why, and 6.1 and newer that they could not open the output, after the
// line that says what was wrong with it.
const CLOSING = [
  /^Conversion failed!?$/,
  /^Error while processing the decoded data/,
  /^Failed to inject frame into filter network/,
  /^Error reinitializing filters!?$/,
  /^Error initializing a simple filtergraph$/,
  /^Error opening (input|output) files?\b/,
  /^Error selecting an encoder$/,
  /^Error closing file\b/,
  /^Error muxing a packet$/,
  /^Task finished with error code/,
  /^Terminating thread with return code/,
  /^Last message repeated \d+ times?$/,
];

// The names of files a call gives ffmpeg or ffprobe: each input after -i,
// and the last argument where it is a path, an output or ffprobe's input;
// never a pipe.
const PIPE_NAME = /^(-|pipe:\d*|fd:\d*)$/;
function namesOf(args) {
  return args.filter((a, i) => typeof a === "string" && a && !PIPE_NAME.test(a) && (args[i - 1] === "-i" || (i === args.length - 1 && /[\\/]/.test(a))));
}

// ffmpeg and ffprobe are started with their colors on, which they else give
// a terminal alone, and as in a terminal of 256 colors (inColor): a line of a
// warning or an error then starts with two color codes, the one behind the
// text and the text's own, and the "[name @ 0x...] " before one has two of
// its own (OWN). No word of a file or of a name they print in a message can
// do that, as their log writes the escape character of such a code as ?, and
// what they list of a file has no color. A script in their place that says a
// line of its own in a color, as many do, writes no such two codes: one that
// did so and started ffmpeg without its colors had every measurement read as
// missing. Whatever the user's own setting of their colors is, it is not
// theirs to read by: with AV_LOG_FORCE_COLOR set every check and fit ended
// with "ffmpeg's ebur128 meter printed no measurement".
const COLOR = /\x1b\[[\d;]*m/g;
const TWO = String.raw`\x1b\[48;5;\d+m\x1b\[38;5;\d+m`;
const COLORED = new RegExp(String.raw`^(?:\x1b\[0m)?${TWO}`, "m");
const OWN = new RegExp(String.raw`^(?:\x1b\[0m)?(?:(?:${TWO}\[[^\x1b\]]*\] \x1b\[0m)+|${TWO}(?!\[))`);
function inColor(env) {
  const colored = { ...env, AV_LOG_FORCE_COLOR: "1", AV_LOG_FORCE_256COLOR: "1" };
  for (const name of ["AV_LOG_FORCE_NOCOLOR", "NO_COLOR"]) delete colored[name];
  return colored;
}
// What they printed without its colors.
const plain = (text) => String(text || "").replace(COLOR, "");

// ffmpeg's and ffprobe's own lines in what they printed, where a name or a
// tag can stand for none of them (D29 of the v12 decisions, kit-lessons
// 2.11): every name the call gave them taken out, as given and as their
// log writes it, a control character under a backspace or between a
// carriage return and a space as ?, and then the lines that start with
// colors of theirs alone, without them. Where nothing they printed has them, as
// from a program in ffmpeg's place that hands none on, the lines that start
// at the line's start, as the tags an input's or an output's listing gives
// stand indented under it, all but one whose own name holds a line's end. A
// name stands as a mark (NAMED) where it was,
// for a message to give it back (see shown). The calls whose lines are
// read by their words print no listing of an input's tags (-v error), and
// a meter reads a pipe that carries none (see soundFrom). It was read by
// its words anywhere: a title tag "pts_time: 6" moved where a video's
// sound starts to 6 s, and a damaged file named "take Option not
// found.wav" was said to be refused by ffprobe, with exit 1 (v12 round,
// item 0 of the v11 second rechecks).
const NAMED = /\u0000(\d+)\u0000/g;
function ownLines(text, names = []) {
  let said = String(text || "");
  const forms = [];
  names.forEach((n, k) => {
    if (typeof n !== "string" || !n) return;
    for (const f of new Set([n, n.replace(/[\x00-\x07\x0e-\x1f]/g, "?")])) forms.push([f, k]);
  });
  forms.sort((a, b) => b[0].length - a[0].length);
  for (const [f, k] of forms) said = said.split(f).join(`\u0000${k}\u0000`);
  const own = COLORED.test(said) ? OWN : /^(?!\s)/;
  return said
    .split("\n")
    .filter((l) => own.test(l))
    .map((l) => plain(l).replace(/\r+$/, ""))
    .filter((l) => l.trim());
}
// Those lines with every name taken out, as their words are read.
const ownWords = (lines) => lines.map((l) => l.replace(NAMED, "")).join("\n");
// A line with its names given back, for a message, a held file's own name
// for its descriptor's (see media's shownAs).
const shown = (line, names) => line.replace(NAMED, (m, k) => media.shownAs(names[Number(k)]));

// The stdio of a child that reads or writes `args`: the three of `std`,
// then each held file and held folder the arguments name through
// /proc/self/fd, at the number they name it by, which is its number here,
// the run's hidden folder among them (see media's passed and out's stage).
function stdioFor(std, args) {
  const stdio = [...std];
  for (const [child, fd] of media.passed(args)) {
    while (stdio.length < child) stdio.push("ignore");
    stdio[child] = fd;
  }
  return stdio;
}

// The last line ffmpeg wrote that says something, for an error message: of
// its own lines (see ownLines), without the closing lines, and without the
// [name @ 0x...] a line starts with, as an input's or an output's own lines
// and a filter's do.
function lastLine(stderr, fallback, names = []) {
  const lines = ownLines(stderr, names)
    .map((l) => l.trim().replace(/^(\[[^\]]*\]\s*)+/, ""))
    .filter((l) => l && !CLOSING.some((c) => c.test(l.replace(NAMED, ""))));
  return lines.length ? shown(lines.pop(), names) : fallback;
}

// What ffmpeg and ffprobe say when they do not know an option, a section,
// a filter or a value voiceoverfit passes. They end such a line with
// "Invalid argument" too, which is no fault of the file being read.
const REFUSED = /No match for section|for option '|Unrecognized option|Option not found|Option '?[\w-]+'? not found|Error setting option|Error initializing filter|Error reinitializing filters|No such filter|Failed to inject frame into filter network/i;

// The version a program gives for itself, like 4.4.2-0ubuntu0.22.04.1.
function versionOf(program) {
  try {
    const r = require("node:child_process").spawnSync(program, ["-version"], { encoding: "utf8", timeout: 10000, env: programEnv() });
    const m = /version\s+(\S+)/.exec(r.stdout || "");
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

// What ffmpeg's resampler says of a layout of channels it will not mix
// down, as one with no front channel, two channels laid out as SL+SR or
// BL+BR, has none: a fault of no option voiceoverfit passes, but of the
// file's layout, which readError tells before the refusal ffmpeg's closing
// line after it reads as, "Error reinitializing filters", which had an
// ffmpeg that reads every other file called too old for voiceoverfit (v12
// third round, item 2 of the v12 second rechecks).
const UNMIXABLE = /Input channel layout '([^'\n]*)' is not supported/;
// Its line on a stream that gives neither its channels nor their layout, and
// the one ffmpeg 4.4 to 7.1 says there instead: they hand their filters a time
// base of one over the stream's rate first, and that rate is 0. voiceoverfit
// sets no time base itself.
const CHANNELLESS = /Neither number of channels nor channel layout specified/;
const RATELESS = /Error setting option time_base to value 1\/0(?!\d)/;

// An ffmpeg that refused something voiceoverfit passes is older than it
// needs, or built without it: said so, with its own words, read in its own
// lines alone (see ownLines), `names` those of the files the call gave it.
function refusal(program, stderr, names = []) {
  const line = ownLines(stderr, names).find((l) => REFUSED.test(l.replace(NAMED, "")));
  if (!line) return null;
  const name = path.basename(program).replace(/\.exe$/i, "");
  const version = versionOf(program);
  const where = /[\\/]/.test(program) ? ` (${program})` : "";
  return Object.assign(new Error(`${name}${version ? ` ${version}` : ""}${where} refused something voiceoverfit asks of it: ${shown(line.trim(), names).replace(/^\[[^\]]+\]\s*/, "").replace(/[.!\s]+$/, "")}. voiceoverfit works with ffmpeg 4.4 and newer, built with its usual filters; ${HOW.replace(/^Install it/, "install a newer one")}`), { refused: true, stderr, said: ownWords(ownLines(stderr, names)) });
}

// The format a call reads a pipe in, as the second of two ffmpegs reads
// what the first hands on (see soundFrom): the -f given before its -i of a
// pipe, else true where it names none; false where it reads no pipe.
function pipeFormat(args) {
  const at = args.findIndex((a, i) => args[i - 1] === "-i" && typeof a === "string" && PIPE_NAME.test(a));
  if (at < 0) return false;
  for (let i = at - 2; i >= 0 && args[i] !== "-i"; i--) if (args[i] === "-f" && typeof args[i + 1] === "string") return args[i + 1];
  return true;
}

// What a run says of an ffmpeg kept to some formats that will not open the
// raw floats voiceoverfit hands it the sound it works on in, f32le, as the
// call that read them tells (see failure and readError), where its own
// line, "Error opening input: Invalid argument", was all a clean said once
// the meter's pipe needed no raw floats (v12 third round, beside items 0,
// 3 and 11 of the v12 second rechecks).
const RAW_REFUSED = 'the ffmpeg this run uses will not open f32le, the raw floats in which voiceoverfit hands ffmpeg the sound it works on, as its whitelist of formats leaves it out ("Format not on whitelist"). That is how that ffmpeg is set up, not a fault of the file: give voiceoverfit an ffmpeg that opens f32le with FFMPEG_PATH.';

// How a call given `args` that failed ended, as an error: a refusal (see
// refusal), else its last line that says something, with `stderr` as it
// printed it, `said`, its own lines with the names taken out, which
// readError reads, `pipeIn`, the format of a pipe it read, as the
// second of two ffmpegs reads what the first hands on (see soundFrom), or
// false where it read none, and `tool`, which of the two programs the call
// ran, "ffmpeg" or "ffprobe", as the call says it. A call that read raw
// floats and was refused them by a whitelist says so (RAW_REFUSED). A call
// a signal ended (`signal`, where `code` is null) says that, whatever it
// printed before, as the system ends one that runs out of memory with
// SIGKILL: it said "ffmpeg exited with null" (v12 eighth round, items 4
// and 14 of the v12 seventh rechecks, kit-lessons 5.20). Its lines are no
// word on the file (`said` is empty, see readError), as it was cut off.
function failure(program, stderr, code, args, tool = "ffmpeg", signal = null) {
  const names = namesOf(args);
  const pipeIn = pipeFormat(args);
  const name = path.basename(program).replace(/\.exe$/i, "");
  if (code === null && signal) return Object.assign(new Error(`${name} was stopped by ${signal}${signal === "SIGKILL" ? ", as the system stops a program that runs out of memory, among other reasons" : ""}`), { stderr, code, signal, said: "", pipeIn, tool });
  const said = ownWords(ownLines(stderr, names));
  const raw = pipeIn === "f32le" && /Format not on whitelist/.test(said);
  return Object.assign(refusal(program, stderr, names) || Object.assign(new Error(raw ? RAW_REFUSED : lastLine(stderr, `${path.basename(program)} exited with ${code}`, names)), { stderr, code, said }), { pipeIn, tool });
}

// What a call printed on stderr, kept as text: decoded as UTF-8 as it
// comes, so a name's character split between two chunks stays whole, and
// past 400,000 characters cut to its last 200,000 from a line's start, as
// ffmpeg's summaries come last.
function keepStderr(stream) {
  const kept = { text: "" };
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    kept.text += chunk;
    if (kept.text.length > 400000) {
      const rest = kept.text.slice(-200000);
      kept.text = rest.slice(rest.indexOf("\n") + 1);
    }
  });
  return kept;
}

// Runs a program. stdin is a Buffer, a typed array, an async generator of
// them, or nothing; onData gets each chunk of stdout, else stdout is kept.
// `tool` says which program it is, "ffmpeg" or "ffprobe", for a failure to
// name (see failure). `cwd` is the folder it runs in, for a filter that
// opens a file by its bare name (see picture.js): the arguments then name
// every file by its whole path. A folder that is gone is said to be, as the
// system gives a program that is not there the same code, and so does Windows
// where the folder's whole path has more than START_MOST characters.
const START_MOST = 258;
function exec(program, args, { input = null, onData = null, missing = null, tool = "ffmpeg", cwd } = {}) {
  return new Promise((resolve, reject) => {
    const unstarted = (error) => {
      const gone = cwd && !fs.existsSync(cwd);
      const past = cwd && process.platform === "win32" ? path.resolve(cwd).length - START_MOST : 0;
      return gone || past > 0
        ? new Error(`Cannot start ${path.basename(program)} in ${media.shownAs(cwd)}: ${gone ? "that folder is gone" : `Windows starts no program in a folder whose whole path has more than ${START_MOST} characters. Give an --out whose whole path has at least ${past} fewer`}`)
        : startError(program, error, missing);
    };
    let child;
    try {
      child = track(spawn(program, args, { cwd, stdio: stdioFor([input ? "pipe" : "ignore", "pipe", "pipe"], args), env: inColor(programEnv()) }));
    } catch (err) {
      reject(unstarted(err));
      return;
    }
    // With no file descriptor left Node makes no pipes, and says why a
    // moment later.
    if (!child.stdout || !child.stderr) {
      child.on("error", (error) => reject(unstarted(error)));
      return;
    }
    // Of a program Windows does not start Node.js has an error for each pipe
    // too, which ends the run where nobody listens. The child's says why.
    for (const pipe of [child.stdout, child.stderr]) pipe.on("error", () => {});
    const out = [];
    let failed = null;
    child.stdout.on("data", (chunk) => {
      if (failed) return;
      if (!onData) {
        out.push(chunk);
        return;
      }
      try {
        onData(chunk);
      } catch (err) {
        failed = err;
        kill(child);
      }
    });
    const stderr = keepStderr(child.stderr);
    child.on("error", (error) => reject(unstarted(error)));
    child.on("close", (code, signal) => {
      if (failed) return reject(failed);
      if (code === 0) resolve({ stdout: Buffer.concat(out), stderr: stderr.text });
      else reject(failure(program, stderr.text, code, args, tool, signal));
    });
    if (input) {
      // ffmpeg may stop reading early when it fails; the error that follows
      // tells why, the broken pipe does not.
      child.stdin.on("error", () => {});
      // Waits for the pipe to take more, or to close; both listeners go once
      // either comes, so a long input leaves none behind.
      const writable = () =>
        new Promise((resolve) => {
          if (child.stdin.destroyed) return resolve();
          const done = () => {
            child.stdin.off("drain", done);
            child.stdin.off("close", done);
            resolve();
          };
          child.stdin.on("drain", done);
          child.stdin.on("close", done);
        });
      if (typeof input[Symbol.asyncIterator] === "function") {
        (async () => {
          try {
            for await (const piece of input) {
              // ffmpeg may have all it asked for while the next piece came.
              if (child.stdin.destroyed) break;
              const buf = Buffer.isBuffer(piece) ? piece : Buffer.from(piece.buffer, piece.byteOffset, piece.byteLength);
              if (!child.stdin.write(buf)) await writable();
              if (child.stdin.destroyed) break;
            }
          } catch (err) {
            failed = err;
            kill(child);
          }
          child.stdin.end();
        })();
      } else {
        const buf = Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
        child.stdin.end(buf);
      }
    }
  });
}

function ffmpeg(args, options = {}) {
  return exec(ffmpegPath(), ["-hide_banner", ...(options.input ? [] : ["-nostdin"]), ...args], { ...options, missing: `voiceoverfit needs ffmpeg. ${HOW}` });
}

// Every call of ffprobe, so a failure of one says it was the ffprobe's (see
// failure's `tool`).
function ffprobeCall(args, options = {}) {
  return exec(ffprobePath(), args, { ...options, tool: "ffprobe" });
}

// ffmpeg's output as a stream, for another ffmpeg to read in turn: `stdout`
// is read by chunksOf (chunks.js), so it waits while the reader is busy;
// `done` settles once ffmpeg ends, as ffmpeg() would; `stop` ends it early,
// and `done` then fails with `stopped` set. `input`, a stream, is piped into
// it.
function ffmpegStream(args, { input = null } = {}) {
  const program = ffmpegPath();
  const child = track(spawn(program, ["-hide_banner", ...(input ? [] : ["-nostdin"]), ...args], { stdio: stdioFor([input ? "pipe" : "ignore", "pipe", "pipe"], args), env: inColor(programEnv()) }));
  // With no file descriptor left Node makes no pipes, and says why a moment
  // later: the stream ends at once, and `done` fails with that.
  if (!child.stdout || !child.stderr) {
    const done = new Promise((resolve, reject) => child.on("error", (error) => reject(startError(program, error, `voiceoverfit needs ffmpeg. ${HOW}`))));
    done.catch(() => {});
    return { stdout: require("node:stream").Readable.from([]), done, stop() {} };
  }
  if (input) {
    // ffmpeg may stop reading early, when it has what it was asked for or
    // when it fails; the broken pipe says nothing more.
    child.stdin.on("error", () => {});
    input.on("error", () => {});
    input.pipe(child.stdin);
  }
  // Of a program Windows does not start each pipe has an error too (see exec).
  for (const pipe of [child.stdout, child.stderr]) pipe.on("error", () => {});
  const stderr = keepStderr(child.stderr);
  let ended = false;
  let stopped = false;
  const done = new Promise((resolve, reject) => {
    child.on("error", (error) => {
      ended = true;
      reject(startError(program, error, `voiceoverfit needs ffmpeg. ${HOW}`));
    });
    child.on("close", (code, signal) => {
      ended = true;
      if (code === 0) resolve({ stderr: stderr.text });
      else reject(Object.assign(failure(program, stderr.text, code, args, "ffmpeg", signal), stopped ? { stopped } : {}));
    });
  });
  // Whoever reads the stream waits for it; one stopped early is not.
  done.catch(() => {});
  return {
    stdout: child.stdout,
    done,
    stop() {
      if (ended) return;
      stopped = true;
      kill(child);
    },
  };
}

// Where a read of a file's sound takes it from, as the
// arguments of the ffmpeg that reads it (`input`, up to the filters) and the
// filter its chain starts with (`head`). Any file but a video is read as it
// is. Its sound is the one track of it that is heard, or several as one (see
// HEARD). A video's sound (`timeline`, the start of its clock as probe gives it)
// is read on the video's timeline by two ffmpegs, the first of which
// (`first`) feeds the second. The first reads the sound on the file's own
// clock (-copyts): ffmpeg starts a read of an MPEG-TS or MPEG-PS file's
// sound alone at that sound's first packet, so a sound that starts after
// the picture would lose its place. It takes the clock's start, and any
// seek, off the sound's times, and hands the sound on as floats in
// Matroska (PIPE), times and all. The second lays it on the timeline (TIMELINE) in a filter
// graph that never sees the sound change its sample rate or channels part
// way: where it does, ffmpeg builds the graph anew, and the padding would
// start again from 0 and put the time before the change in once more.
// `until` (seconds) stops the first there too, so it reads no further than
// the second asks for. With `steady`, a file that is not a video goes
// through the two ffmpegs too, without the timeline, for a filter that has
// to see the sound whole, in WAV (STEADY_PIPE).
// The format the first of those two ffmpegs hands the sound to the second
// in. Matroska carries the times as NUT does, and the second lays the sound
// out to the same sample, but it is one users' videos come in, so an ffmpeg
// kept to such formats, as a hosted service's guards keep theirs, opens it;
// NUT is not, and a video's sound went unread there.
const PIPE = "matroska";
// The format a file's sound off any timeline is handed on in: WAV, whose
// header carries the rate, the number of channels and their layout of what
// the first ffmpeg writes, which steadies a sound that changes them part
// way to its first decoded frame's, so the second reads every sample as
// written and its meter weighs each channel as it weighs it in the file
// itself, an LFE left out. A pipe of raw floats, given the channels ffprobe
// reports, read the interleaved samples of a take that starts on two
// channels and goes on on one, as two MP3s joined end to end or a capture
// whose sound switches, with the wrong number of channels, 3.3 dB too quiet
// where a0b6d21 measured it right, and gave the second ffmpeg's own guess of
// a layout for the number, which counted the LFE of an FC and LFE take as a
// front channel, 1 dB too loud (v12 third round, items 0 and 3 of the v12
// second rechecks). It is a format users' sound comes in, so an ffmpeg kept
// to such formats, as a hosted service's guards keep theirs, opens it, and
// it carries no tag or chapter of the file's.
const STEADY_PIPE = "wav";
// How far before a stretch (`seek`) a read of it seeks, seconds: the
// stretch is then cut out by its times (atrim), as ffmpeg's own seek cuts
// it. After a seek into an MP4 or M4A whose sound sits behind an edit
// list, as one cut with -c copy keeps it, the hosted worker's pinned FFmpeg
// 9.0.2 drops up to about a second of the sound that follows, whatever that
// list skips (measured on such cuts whose lists skip 2 s and 12 to 19 s),
// and an AAC file's priming, 1,024 samples: a stretch read with the seek at
// its start came back empty, the file then called damaged, or began with
// silence where that sound was. A seek this much earlier leaves that loss
// before the stretch, on every ffmpeg, and the first frames decoded after
// it, which a codec's overlap with the frame before leaves inexact, are
// cut off with it. A stretch within that of the file's start is read from
// its start, with no seek: a seek into an MPEG-TS or an MP4, even to 0,
// lands on its picture's first frame, so a sound that starts before the
// picture lost what came before that frame, the stretch came back empty
// and the video was refused, on 8.0.1, 9.0.2 and 4.4.2 alike (v12 seventh
// round, item 1 of the v12 sixth rechecks).
const EARLY = 5;
// Where each file's picture starts on its timeline, as probe() last read
// the file, by its full path (see soundFrom): 0 for a file with no picture.
const PICTURE_AT = new Map();
// Where each file's sound starts on its timeline, as probe()
// last read the file, by its full path: that stream's start time less the
// file's, as ffprobe gives them (see soundFrom).
const SOUND_AT = new Map();
// The files whose sound off any timeline is read with no seek, as probe()
// last read them, by their full paths (see soundFrom): an FLV or an
// MPEG-TS with a picture, and an MPEG-TS whose sound starts after the
// file's start.
const NO_SEEK = new Set();
// The files whose sound is WMA, as probe() last read them, by
// their full paths (see soundFrom).
const WMA_SOUND = new Set();
// Which of each file's sound tracks are heard, as probe() last read the file,
// by its full path: { place, fill }, the one of them, counted from 0, or, of
// several that are heard as one, { several, zero, end }: those tracks, where
// the file's clock starts and where the last of them ends on its timeline. One of
// several whose times jump hours on is read up to its `till` there, also by itself.
// A file probe() has not read is read by its first.
const HEARD = new Map();
// The same for one read, which takes of them only those at the places `only`
// names: one alone, or some of several as one.
function heardOnly(full, only) {
  const heard = HEARD.get(full) || {};
  if (!only) return heard;
  const some = (heard.several || []).filter(({ place }) => only.includes(place));
  return some.length > 1 ? { ...heard, several: some } : alone(some[0] || { place: only[0] });
}
const alone = ({ place, till, fill = null }) => ({ place, fill, ...(till !== undefined ? { till } : {}) });
function soundFrom(file, { timeline = false, seek = null, length = null, until = null, steady = false, only = null } = {}) {
  // true is a clock that starts at 0.
  const clock = timeline === true ? 0 : timeline;
  const onTimeline = typeof clock === "number" && Number.isFinite(clock);
  const full = path.resolve(file);
  // A read off any timeline takes the sound from its first sample, as a
  // recording's, so a stretch of it (`seek`) is on the sound's own clock,
  // where ffmpeg's -ss counts from the file's start: it lies on the file's
  // clock as much later as the sound starts after the file does (`lead`).
  // A still picture over a recording whose sound starts 3 s after it had
  // every stretch read with a seek, the room's quiet stretches and the
  // noise sample, read 3 s early, in a word or before the sound, so its
  // room was read louder than it is, or as digital silence, and its noise
  // learned in a word (item 8 of the v13 second rechecks, D36 of the v13
  // decisions).
  const lead = onTimeline ? 0 : SOUND_AT.get(full) || 0;
  const at = seek !== null ? Number(seek) + lead : null;
  // ffmpeg seeks a video by its picture, the stream it learned, as every
  // read learns it in the window (see ANALYZE): a seek to a time before
  // that picture starts lands on its first frame, past the sound before
  // it. So a stretch whose seek would start before the picture is read
  // from the file's start too, with no seek, as one within EARLY of that
  // start is; the window that learned the picture holds its start. Read
  // with ffmpeg's own window, a seek into an MPEG-PS whose sound starts
  // after its first 5 MB found no sound stream to read, and check, a clean
  // and a fit of it as the voice were refused as if the ffmpeg refused an
  // option, or the file said to have no sound; given the window, a seek
  // into an MPEG-TS whose picture starts 14 s after its sound landed on
  // that picture, past the stretch, and the clean was refused (D31 of the
  // v13 decisions, items 3, 5, 11 and 12 of the v13 first rechecks).
  // Off any timeline, a stretch whose seek would start before the sound
  // does is read from the file's start too, and so is every stretch of an
  // FLV with a picture, a still's over a recording: ffmpeg 8 and 9 put the
  // sound of an MPEG-TS or an MPEG-PS read after a seek before its start on
  // the sound's own clock, where a seek past its start goes by the file's,
  // and a seek into such an FLV gives no sound at all, on 4.4.2, 8.0.1 and
  // 9.0.2 alike, so a still in an MPEG-TS whose sound starts 3 s after it
  // had its noise learned 1.8 s late, and a still in an FLV had every
  // stretch more than 5 s in read empty, so its room was given as digital
  // silence, no noise reduction ran and its hum could go unmeasured (fix
  // step 2 of the lead's last step of v13, items 0 and 3 of its review).
  // So is every stretch of an MPEG-TS with a picture, and of an MPEG-TS
  // whose sound starts after the file's start. A seek into a still's
  // MPEG-TS lands where ffmpeg's search for the picture's one frame ends,
  // whatever the time asked, on 8.0.1 and 9.0.2 alike: every seek into
  // 60 s of sound under one frame, from it or from 3 s after it, landed
  // 8.2 s into that sound, so a stretch came back empty, short or from
  // another place in it, and check and a clean read the room of a still
  // over a 60 s take 3 dB louder than in that take alone, and learned its
  // noise in its words. And
  // ffmpeg 6.1 takes the start of a read after a seek into an MPEG-TS whose
  // sound starts after the file's start as the seek's time alone, where 8
  // and 9 add the file's start to it (correct_input_start_times in 6.1.1's
  // fftools/ffmpeg_opt.c, as in 6.0, 7.0 and 7.1), so the stretch 7.5 s
  // into a still's sound from 3 s after its frame came out 1.4 s early,
  // where that file's clock starts, and check read the room between its
  // words 3 dB louder than in that sound alone (Ubuntu 24.04's ffmpeg 6.1.1
  // in the 0.1.0 release's CI).
  // So is every stretch of a WMA sound off any timeline, cut from the read's
  // first sample (`own`): ffmpeg 8 and 9 decode such a sound from 0.086 s
  // after the start ffprobe gives it, so a stretch cut on the file's clock,
  // with a seek or without, lay that much before where the read of the
  // whole sound has it, and a take whose pauses are short had its room read
  // in the end of the word before each, 1 dB louder than the same samples
  // in WAV, and its noise learned in part in that word (fix step 3 of the
  // lead's last step of v13, item 1 of its review).
  const wma = !onTimeline && WMA_SOUND.has(full);
  const picture = PICTURE_AT.get(full) || 0;
  const from = at === null ? null : at - EARLY < Math.max(picture, lead) || (!onTimeline && NO_SEEK.has(full)) || wma ? 0 : at - EARLY;
  const { place = 0, several = null, zero: begins = 0, end = 0, till = Infinity, fill = null } = heardOnly(full, only);
  const span = at !== null && length !== null ? ["-t", (Number(length) + at - from).toFixed(6)] : length !== null ? ["-t", String(several ? Number(length) + lead : length)] : [];
  const seeks = from !== null && from > 0;
  const input = [...(seeks ? ["-ss", from.toFixed(6)] : []), ...span];
  // The file as this read opens it, with the window, a read that seeks too.
  const opened = INPUT(file, input);
  // The stretch by its times: on the file's own clock (-copyts), else from
  // where the seek landed, which ffmpeg takes for 0. A read off any
  // timeline with no seek of a sound that starts after the file does is
  // cut from its first sample, as the whole sound is read, since ffmpeg
  // starts such a read of an MPEG-TS or an MPEG-PS at that sound's first
  // packet, and of an MP4, a MOV, an FLV or a WebM where the sound starts
  // on the file's clock; and so is every read of a WMA sound off any
  // timeline, which starts where its decode does.
  const own = !onTimeline && !seeks && at !== null && (lead > 0 || wma);
  const zero = onTimeline ? clock + (at !== null ? at : 0) : 0;
  const start = onTimeline ? zero : own ? Number(seek) : at !== null ? at - from : 0;
  // Several tracks come from the first ffmpeg as one, cut and laid from the 0
  // of this read by the file's own clock (see tracks' asOne), off any
  // timeline too, where that 0 is the start of the earliest of them.
  if (several) {
    const since = at !== null ? at : lead;
    const seconds = Math.max(0.01, Math.min(end - since, ...[length, until].filter((x) => x !== null).map(Number)));
    const first = ffmpegStream(["-v", "error", "-copyts", ...several.flatMap(() => opened), "-filter_complex", asOne(several, { start: begins + since, seconds, rate: RATE, inputs: [...several.keys()] }), "-map", "[one]", "-map_metadata", "-1", "-map_chapters", "-1", "-c:a", "pcm_f32le", "-f", PIPE, "pipe:1"]);
    return { input: ["-copyts", "-f", PIPE, "-i", "pipe:0", "-map", "0:a:0"], head: TIMELINE, first, at: seek !== null ? Number(seek) : null, format: PIPE };
  }
  if (onTimeline && till < Infinity) until = Math.min(until === null ? Infinity : Number(until), Math.max(0.01, till - clock));
  const track = `0:a:${place}`;
  const cut = at !== null ? `${own ? "asetpts=PTS-STARTPTS," : ""}atrim=start=${start.toFixed(6)}${length !== null ? `:end=${(start + Number(length)).toFixed(6)}` : ""}` : "";
  if (!onTimeline && !steady) return { input: [...opened, "-map", track, "-vn", "-sn", "-dn"], head: cut ? `${cut},asetpts=PTS-STARTPTS` : "", first: null };
  const af = onTimeline ? [cut, `asetpts=PTS-${zero.toFixed(6)}/TB`].filter(Boolean).join(",") : cut ? `${cut},asetpts=PTS-STARTPTS` : "";
  // Off the timeline in WAV (see STEADY_PIPE), on it in Matroska. Neither
  // the rate nor the channels are set: what the first writes is what the
  // second reads, as ffmpeg steadies it.
  const format = onTimeline ? PIPE : STEADY_PIPE;
  // It hands on none of the file's tags or chapters: the second lists its
  // input, and a meter's lines are read in what it prints (see loudness).
  const first = ffmpegStream(["-v", "error", ...(onTimeline ? ["-copyts"] : []), ...opened, "-map", track, "-vn", "-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1", ...(af ? ["-af", af] : []), ...(until !== null ? ["-t", Number(until).toFixed(6)] : []), "-c:a", "pcm_f32le", "-f", format, "pipe:1"]);
  // `at`, for a refusal, is the stretch as it was asked for.
  return { input: [...(onTimeline ? ["-copyts"] : []), "-f", format, "-i", "pipe:0", "-map", "0:a:0"], head: onTimeline ? `${TIMELINE}${filling({ fill })}` : "", first, at: seek !== null ? Number(seek) : null, format };
}

// The speaker positions a WAV header's channel mask names, bit by bit, by
// ffmpeg's names for them.
const WAV_SPEAKERS = ["FL", "FR", "FC", "LFE", "BL", "BR", "FLC", "FRC", "BC", "SL", "SR", "TC", "TFL", "TFC", "TFR", "TBL", "TBC", "TBR"];
// Every channel ffmpeg 8 and 9 name, those of a WAV header's mask first;
// ffmpeg 4.4 knows the first 25, and its ffprobe gives no other.
const CHANNEL_NAMES = new Set([...WAV_SPEAKERS, "DL", "DR", "WL", "WR", "SDL", "SDR", "LFE2", "TSL", "TSR", "BFC", "BFL", "BFR", "SSL", "SSR", "TTL", "TTR", "BIL", "BIR"]);
// The channels of a file's layout as ffprobe gives one it has no name for,
// channel by channel ("2 channels (LFE+FC)"): their names, where each is
// one of ffmpeg's and named once; else null, as for a layout ffprobe gives
// by its name ("stereo", "5.1") or none.
function channelsOf(layout) {
  const m = /^(\d+) channels \(([A-Z0-9]+(?:\+[A-Z0-9]+)*)\)$/.exec(String(layout || ""));
  if (!m) return null;
  const names = m[2].split("+");
  return names.length === Number(m[1]) && new Set(names).size === names.length && names.every((n) => CHANNEL_NAMES.has(n)) ? names : null;
}
// The filter that names those channels for the filters after it, the
// samples left in their order.
const named = (names) => `channelmap=map=${names.map((n, i) => i).join("|")}:channel_layout=${names.join("+")}`;
const bitsOf = (mask) => {
  let n = 0;
  for (let m = mask >>> 0; m; m = (m & (m - 1)) >>> 0) n++;
  return n;
};

// What ffmpeg writes as WAV says of itself, from its first bytes (`head`):
// { at, rate, channels, layout }, `at` the byte after the header of its
// data chunk, found by walking its chunks from the start, as the fmt and
// LIST chunks before it keep their sizes, and `layout` the channels its
// extensible header's mask names, as ffmpeg names them ("FC+LFE"), where
// they are as many as its channels; null while that header has not all
// come. A head that is no RIFF WAVE holds samples from its first byte.
function wavHead(head) {
  if (head.length < 12) return null;
  if (head.toString("latin1", 0, 4) !== "RIFF" || head.toString("latin1", 8, 12) !== "WAVE") return { at: 0 };
  const out = {};
  let at = 12;
  while (at + 8 <= head.length) {
    const id = head.toString("latin1", at, at + 4);
    if (id === "data") return { ...out, at: at + 8 };
    const size = head.readUInt32LE(at + 4);
    if (id === "fmt " && size >= 16 && at + 8 + size <= head.length) {
      const body = at + 8;
      out.channels = head.readUInt16LE(body + 2);
      out.rate = head.readUInt32LE(body + 4);
      if (head.readUInt16LE(body) === 0xfffe && size >= 24) {
        const mask = head.readUInt32LE(body + 20);
        const names = WAV_SPEAKERS.filter((n, i) => mask & (1 << i));
        if (names.length && names.length === out.channels && bitsOf(mask) === names.length) out.layout = names.join("+");
      }
    }
    at += 8 + size + (size % 2);
  }
  return null;
}

// What the first of two ffmpegs hands on, for exec(), and how it ended: a
// failure of its own (a file it cannot read) says more than the second's,
// which only saw its stream end. `count.bytes` counts the sound it handed
// on: in WAV (`wav`), what follows the header, which ffmpeg writes also
// where it has no sample to write, so a pipe that holds the header alone
// counts as empty. With `head`, what came of it before its header was
// read, as wavHead read it (`at`), and the iterator that has the rest:
// that header is left out, and the samples alone are handed on, or with
// `whole` the header too, for a second that reads WAV.
async function* fed(first, count = { bytes: 0 }, { wav = false, head = null, whole = false } = {}) {
  if (head) {
    // The iterator is closed whichever way this ends, so the first's output
    // is let go and it can end once stopped, where a reader that stopped
    // early left it held and the run ended with no word, exit code 0.
    try {
      count.bytes += head.bytes.length - head.at;
      if (whole) yield head.bytes;
      else if (head.bytes.length > head.at) yield head.bytes.subarray(head.at);
      for (let r = await head.rest.next(); !r.done; r = await head.rest.next()) {
        count.bytes += r.value.length;
        yield r.value;
      }
    } finally {
      await head.rest.return();
    }
    await first.done;
    return;
  }
  let held = wav ? Buffer.alloc(0) : null;
  for await (const chunk of chunksOf(first.stdout)) {
    if (held) {
      held = Buffer.concat([held, chunk]);
      const w = wavHead(held) || (held.length > 1 << 20 ? { at: 0 } : null);
      if (!w) continue;
      count.bytes += held.length - w.at;
      yield held;
      held = null;
      continue;
    }
    count.bytes += chunk.length;
    yield chunk;
  }
  if (held && held.length) yield held;
  await first.done;
}

// The first ffmpeg's WAV header, read before the second is started, and
// the iterator that has what follows it (see fed's `head`): { at, rate,
// channels, layout, bytes, rest }, or null where the first ended before
// it wrote one, as with a file it could not read.
async function headOf(first) {
  const rest = chunksOf(first.stdout);
  let bytes = Buffer.alloc(0);
  for (let r = await rest.next(); !r.done; r = await rest.next()) {
    bytes = Buffer.concat([bytes, r.value]);
    const w = wavHead(bytes) || (bytes.length > 1 << 20 ? { at: 0 } : null);
    if (w) return { ...w, bytes, rest };
  }
  return null;
}

// ffmpeg on the sound of `file`, read as soundFrom says, with
// `level` (how much it says) and `rest`, which gives the arguments after
// the input from the filter its chain starts with. Where the second of two
// ffmpegs will not open the WAV the first hands a file's sound on in off
// any timeline, as its whitelist of formats leaves WAV out, the same sound
// goes to it again as raw floats, the format the run's own sound takes:
// their rate, channels and layout as the first wrote them in its WAV
// header, the layout named to the meter with channelmap, where an ffmpeg
// kept to formats without WAV measured no take, as a0b6d21's measured an
// MP3 take there (v12 third round, beside items 0 and 3 of the v12 second
// rechecks). With `layout`, the layout ffprobe reads in the file, its
// channels are named so at the head of the chain where that WAV header
// names none (see channelsOf), as a header names only the speaker
// positions of its mask, and ffmpeg's WAV writer gives no mask to a layout
// in an order of the file's own, as LFE and FC in a MOV, or with a channel
// past them, as FC and LFE2: the second then guessed a stereo layout for
// two channels, and the meter counted the LFE as a front channel, 1 dB
// over ffmpeg's meter on the file itself and over a0b6d21's reading (v12
// fourth round, items 0 and 6 of the v12 third rechecks).
async function readSound(file, options, rest, more = {}) {
  try {
    return await readSoundOnce(file, options, rest, more);
  } catch (err) {
    if (!err.wavRefused) throw err;
    return readSoundOnce(file, { ...options, raw: true }, rest, more);
  }
}

async function readSoundOnce(file, { timeline = false, seek = null, length = null, until = null, steady = false, only = null, raw = false, level = ["-v", "error"], layout = "" }, rest, options = {}) {
  const from = soundFrom(file, { timeline, seek, length, until, steady, only });
  // No other ffmpeg is named as the way out: none read such a stretch
  // where this one gave none (v12 seventh round, item 1 of the v12 sixth
  // rechecks). A video's sound, read on its timeline, can come back so
  // where it runs on more than EARLY seconds past the picture's end, as a
  // seek into an MPEG-TS or an FLV past it lands past the stretch: the way
  // out tried on such videos, the sound as a file of its own, is given as a
  // can, as it holds whatever made it, where the refusal named none (v12
  // eighth round, items 3, 7, 8 and 13 of the v12 seventh rechecks,
  // kit-lessons 3.22; D32 of the v13 decisions). A sound that starts before
  // the picture is read from the file's start up to the picture (see
  // soundFrom), so the refusal names it no more, nor a clean's clean.mp4 or
  // a fit's mix.mp4 over such a video, which a seek before the picture
  // made empty too (D31 of the v13 decisions, items 3, 5, 11 and 12 of the
  // v13 first rechecks). That holds where probe() learned where the picture
  // starts: a Matroska or WebM picture that starts more than 100 s after
  // its sound, or past the file's first 100 MB, is listed from the file's
  // start, so a stretch before it is read with a seek, which lands on its
  // first frame, and the refusal names that cause too, where it named a
  // sound past the picture's end alone, which such a video need not have
  // (items 3 and 6 of the v13 second rechecks, D36 of the v13 decisions).
  const clock = timeline === true ? 0 : timeline;
  const video = typeof clock === "number" && Number.isFinite(clock);
  const none = () => Object.assign(new Error(`Cannot read ${path.basename(file)}: the ffmpeg this run uses read the stretch of its sound from ${Number(from.at || 0).toFixed(2)} s without an error, but gave no sound for it.${video ? ` A video whose sound runs on more than ${EARLY} s past its picture's end, or whose picture starts more than 100 s after its sound or past the file's first 100 MB, can be refused so: give its sound as a file of its own, and to clean it, clean that file with --max-pause 0, which keeps its length and its pauses.` : ""}`), { pipe: true });
  const count = { bytes: 0 };
  let w = null;
  try {
    let input = from.input;
    let head = from.head;
    let feed = from.first ? fed(from.first, count, { wav: from.format === STEADY_PIPE }) : null;
    // The file's layout as ffprobe reads it, channel by channel, for a WAV
    // header that names none (see readSound).
    const probed = from.format === STEADY_PIPE ? channelsOf(layout) : null;
    if (raw && from.format === STEADY_PIPE) {
      w = await headOf(from.first);
      if (!w || !(w.channels > 0) || !(w.rate > 0)) {
        await from.first.done;
        throw none();
      }
      input = ["-f", "f32le", "-ar", String(w.rate), "-ac", String(w.channels), "-i", "pipe:0", "-map", "0:a:0"];
      const names = w.layout ? w.layout.split("+") : probed && probed.length === w.channels ? probed : null;
      head = names ? named(names) : "";
      feed = fed(from.first, count, { head: w });
    } else if (probed) {
      w = await headOf(from.first);
      if (!w) {
        await from.first.done;
        throw none();
      }
      if (!w.layout && probed.length === w.channels) head = [named(probed), head].filter(Boolean).join(",");
      feed = fed(from.first, count, { head: w, whole: true });
    }
    const done = await ffmpeg([...level, ...input, ...rest(head)], { ...options, input: feed });
    // The first writes a WAV header where it has no sample to write, so the
    // second reads such a pipe as a sound of no length, which a meter gives
    // peaks of 0 dB for, where Matroska's missing header stops it (see
    // below): a pipe with no sound after its header gave none.
    if (from.first && !count.bytes) throw none();
    return done;
  } catch (err) {
    // The second of two ffmpegs that could not open what the first handed
    // on, where the first read the file and ended without an error: it gave
    // no sound for that stretch, as FFmpeg 9.0.2 gave none after a seek
    // into an MP4 cut with -c copy, and the file was called damaged.
    if (from.first && !err.refused && !err.pipe) {
      from.first.stop();
      if (w && w.rest) await w.rest.return();
      const read = await from.first.done.then(
        () => true,
        () => false,
      );
      const said = saidOf(err, [file]);
      // The WAV pipe refused by the second's whitelist: read again as raw
      // floats (see readSound).
      if (!raw && from.format === STEADY_PIPE && err.pipeIn === STEADY_PIPE && /Format not on whitelist/.test(said)) throw Object.assign(err, { wavRefused: true });
      if (read && /End of file|Invalid data found|EBML/i.test(said) && !/Format not on whitelist/.test(said)) throw none();
    }
    throw err;
  } finally {
    if (from.first) from.first.stop();
    if (w && w.rest) await w.rest.return();
  }
}

// The same as a stream (see ffmpegStream): what the first ffmpeg failed on
// is what `done` fails with, unless the second was refused something.
function soundStream(file, { timeline = false, seek = null, length = null } = {}, rest) {
  const from = soundFrom(file, { timeline, seek, length });
  const args = ["-v", "error", ...from.input, ...rest(from.head)];
  if (!from.first) return ffmpegStream(args);
  const { first } = from;
  const second = ffmpegStream(args, { input: first.stdout });
  const done = (async () => {
    let failed = null;
    let said;
    try {
      said = await second.done;
    } catch (err) {
      failed = err;
    }
    first.stop();
    if (failed && failed.refused) throw failed;
    try {
      await first.done;
    } catch (err) {
      if (!err.stopped) throw err;
    }
    if (failed) throw failed;
    return said;
  })();
  done.catch(() => {});
  return {
    stdout: second.stdout,
    done,
    stop() {
      second.stop();
      first.stop();
    },
  };
}

// What a failed call said in its own lines, its names taken out (see
// ownLines): from an error of exec or ffmpegStream as it keeps them, or
// from what it printed, given as text, with `names` taken out. Nothing from
// any other error: one that started no program, or a run's own, as one
// that refuses a sample that is not a number, holds no line of ffmpeg's,
// and its message is read by no word here, where an ffprobe or an ffmpeg
// that went missing during the work had the take said to be not there, as
// its message says "no such file or directory" (v12 second round, beside
// items 0, 5, 11 and 18 of the v12 first rechecks).
const saidOf = (err, names = []) => (typeof err === "string" ? ownWords(ownLines(err, names)) : err && typeof err.said === "string" ? err.said : "");

// The files this run wrote, by their full paths, which a clean and a fit
// read back to measure them: their voice.wav, and a video's MP4 (see
// writeWav and mux), each kept with the format it was written in, which
// the calls that read it back name (see media's wrote).
const WRITTEN = new Set();
const wrote = (file, format) => {
  WRITTEN.add(path.resolve(file));
  media.wrote(file, format);
};

// A clear reason when ffmpeg cannot read a file at all, from what it said
// in its own lines alone, with the file's name taken out of them (see
// ownLines): `from` is the error of the call that failed, or what it
// printed. An option the ffmpeg does not know is its own error, never the
// file's (see refusal). With `given`, the file is one the command line
// names, read for the first time (probe): one that cannot be read at all is
// a wrong argument, as one that is not there is. A file that turns out to be
// damaged only once its sound is decoded is a failed run.
function readError(file, from, { given = false } = {}) {
  const name = path.basename(file);
  const As = given ? ArgumentError : Error;
  const said = saidOf(from, [file, path.resolve(file)]);
  // A layout of the file's channels ffmpeg will not mix down to the one or
  // two channels voiceoverfit reads, said in its own line, which holds no
  // name or tag: the file does not suit the run, as one with no sound.
  const unmixed = UNMIXABLE.exec(said);
  if (unmixed) return new ArgumentError(`Cannot read ${name}: ffmpeg will not mix its channels, laid out as ${unmixed[1].replace(/^\d+ channels \((.+)\)$/, "$1")}, down to the one or two channels voiceoverfit reads ("Input channel layout '${unmixed[1]}' is not supported"). Give the sound as mono, or as stereo with its channels as left and right.`);
  // A stream whose channels or rate nothing in it tells, as the first sound of
  // a piece cut out of a video in the MPEG formats and shorter than one of its
  // frames: ffmpeg can read none of it and says so in one of these lines,
  // which, or the closing one after it, REFUSED takes for an ffmpeg too old,
  // where no newer one reads it either.
  const untold = CHANNELLESS.test(said) ? "how many channels its sound has" : RATELESS.test(said) ? "the sample rate of its sound" : null;
  if (untold) return new ArgumentError(`Cannot read ${name}: ffmpeg cannot tell ${untold}, as in a piece of a recording too short to hold one whole frame of its sound. Give the whole recording, or a longer piece of it.`);
  if (REFUSED.test(said)) return null;
  // An ffmpeg kept to some formats (-format_whitelist), as a hosted
  // service's guard keeps its own, refuses the others with "Invalid
  // argument" too: its setting, never a fault of the file. The call that
  // refused it says whose format it was: the second of two ffmpegs reads
  // the pipe voiceoverfit hands the sound on in between them (`pipeIn`, its
  // format, see soundFrom), the others the file, where the file's name told
  // them apart (kit-lessons 2.11). Its demuxer's name says which format of
  // the file's it refused, where ffmpeg names it: 9.0.2 names none ("[in#0
  // @ ...] Format not on whitelist").
  const kept = /\[([\w,]+) @ [^\]]*\] Format not on whitelist/.exec(said) || (/Format not on whitelist/.test(said) ? [null, null] : null);
  if (kept) {
    const fmt = kept[1];
    const pipe = from && typeof from.pipeIn === "string" ? from.pipeIn : null;
    const quote = '"Format not on whitelist"';
    // The program whose call refused it, as the call says (see failure):
    // an ffprobe kept so, as FFPROBE_PATH can name one beside an ffmpeg
    // that opens the file, was said to be the ffmpeg, and the way out sent
    // the user to FFMPEG_PATH, which changes nothing there (v12 sixth round,
    // item 4 of the v12 fifth rechecks).
    const tool = from && from.tool === "ffprobe" ? "ffprobe" : "ffmpeg";
    const variable = tool === "ffprobe" ? "FFPROBE_PATH" : "FFMPEG_PATH";
    if (pipe === "f32le") return new Error(RAW_REFUSED);
    if (pipe) return new Error(`Cannot read ${name}: the ffmpeg this run uses will not open ${pipe}, the format voiceoverfit hands ${pipe === PIPE ? "a video's" : "a file's"} sound on in between two ffmpegs, as its whitelist of formats leaves it out (${quote}). That is how that ffmpeg is set up, not a fault of the file: give voiceoverfit an ffmpeg that opens ${pipe} with FFMPEG_PATH.`);
    const format = fmt ? `the ${fmt.split(",")[0]} format` : "its format";
    // A file this run wrote and reads back, as a clean's or a fit's
    // voice.wav: no sound in another format helps, where the message sent
    // the user to give the sound in a format it opens, such as WAV, the one
    // it had just refused (v12 fourth round, items 1, 10 and 16 of the v12
    // third rechecks). Marked as such (`readBack`), so a clean and a fit,
    // which read their voice.wav back only for what check of it reads, give
    // that as not measured and finish (see voice-check's roomReadOf).
    if (WRITTEN.has(path.resolve(file))) return Object.assign(new Error(`Cannot read ${name}, a file this run wrote and reads back to measure it: the ${tool} this run uses will not open ${format}, as its whitelist of formats leaves it out (${quote}). That is how that ${tool} is set up, not a fault of the file: ${tool === "ffprobe" ? "a clean and a fit read back the WAV they write, so give voiceoverfit an ffprobe that opens WAV with FFPROBE_PATH" : "a clean and a fit read back the WAV they write, and for a video the MP4, so give voiceoverfit an ffmpeg that opens both with FFMPEG_PATH"}.`), { readBack: true, tool });
    // No example of a format it opens, as one could be the format refused.
    // The file in another format, which a video given with --video is as
    // much as a take, where it said to give the sound so, which no fit over
    // that video takes (v12 fifth round, item 10 of the v12 fourth
    // rechecks). A clean or a fit with a video writes an MP4 and reads it
    // back through that ffmpeg, so for them another format of the video is
    // no way out where the ffmpeg will not open MP4, and the message says
    // what they need, where it sent such a video to another format alone,
    // and the run then stopped on its own clean.mp4 or mix.mp4 once the work
    // was done (v12 sixth round, item 11 of the v12 fifth rechecks).
    if (fmt || (from && from.pipeIn === false)) return new As(`Cannot read ${name}: the ${tool} this run uses will not open ${format}, as its whitelist of formats leaves it out (${quote}). That is how that ${tool} is set up, not a fault of the file: give the file in another format, one it opens, or give voiceoverfit an ${tool} that opens this one with ${variable}${tool === "ffmpeg" ? "; a clean or a fit with a video also needs one that opens MP4, which they write and read back" : ""}.`);
    // What ffmpeg printed, with no call to say whether it read the file or
    // a pipe, naming no demuxer: either, and the message holds both ways.
    return new As(`Cannot read ${name}: the ffmpeg this run uses will not open its format, or the format voiceoverfit hands the sound on in between two ffmpegs, as its whitelist of formats leaves it out (${quote}), and it does not say which. That is how that ffmpeg is set up, not a fault of the file: give voiceoverfit an ffmpeg that opens both with FFMPEG_PATH.`);
  }
  // An ffmpeg or ffprobe kept to some decoders (-codec_whitelist), as a
  // hosted service's guard keeps its own, refuses a stream of any other with
  // "Codec (x) not on whitelist", the decoder's name, and then, from ffmpeg,
  // "Error while opening decoder: Invalid argument": its setting, never a
  // fault of the file (kit-lessons 2.9), where the run called the file
  // unknown or damaged by that last line, or quoted the guard's whole list.
  const codec = /Codec \(([\w-]{1,40})\) not on whitelist/.exec(said);
  if (codec) {
    const tool = from && from.tool === "ffprobe" ? "ffprobe" : "ffmpeg";
    return new As(`Cannot read ${name}: the ${tool} this run uses will not decode its ${codec[1]} stream, as its whitelist of codecs leaves ${codec[1]} out ("Codec (${codec[1]}) not on whitelist"). That is how that ${tool} is set up, not a fault of the file: give the file with another codec, one it decodes, or give voiceoverfit an ${tool} that decodes ${codec[1]} with ${tool === "ffprobe" ? "FFPROBE_PATH" : "FFMPEG_PATH"}.`);
  }
  // A file the run holds is there, and on Linux the program is handed it as
  // the run has it open (see media's inputName): one that finds nothing there
  // was not handed it, as by a script that starts the program and passes no
  // open file on, where the run said that no such file was there.
  if (/No such file|does not exist/i.test(said) && media.THROUGH && media.isHeld(file)) {
    const tool = from && from.tool === "ffprobe" ? "ffprobe" : "ffmpeg";
    return new As(`Cannot read ${name}: the ${tool} this run uses did not get the file voiceoverfit holds open and hands to it, as when a script that starts ${tool} passes no open file on. Set ${tool === "ffprobe" ? "FFPROBE_PATH" : "FFMPEG_PATH"} to ${tool} itself.`);
  }
  if (/No such file|does not exist/i.test(said)) return new As(`Cannot read ${file}: no such file`);
  if (/Permission denied/i.test(said)) return new As(`Cannot read ${file}: permission denied`);
  if (/Invalid data found|could not find codec|Invalid argument|moov atom not found|End of file/i.test(said)) return new As(`Cannot read ${name}: ffmpeg does not know this format, or the file is damaged`);
  if (/matches no streams|does not contain any stream|Output file .*does not contain/i.test(said)) return new ArgumentError(`${name} has no sound`);
  return null;
}

// How far ffprobe and ffmpeg read a file to learn its streams: 100 s of
// it, or 100 MB, where their own defaults are 5 s (7 s in an MPEG-TS) and
// 5 MB. A picture that starts later than that after its sound, as one can
// in an MPEG-TS or a Matroska file, was not found: the picture was taken to
// start with the sound, in an MPEG-TS with no size and 90000 frames a
// second, so VOICE.md said the voice started at its first frame, clean.mp4
// and mix.mp4 kept the picture only as long as the sound ran, and ffmpeg
// 4.4 held its first frame still at 90000 frames a second until it
// started, 21 minutes for a picture 8 s late (v12 eighth round, item 0 of
// the v12 seventh rechecks). A file whose streams are all known at its
// start is read no further; one with no header, as an MPEG-TS, is read as
// far as these allow, at most 100 MB. It is also how far ffprobe reads to
// time a sound's packets: an MPEG-TS packs several AAC frames into one
// packet with one time, and where ffprobe has not learned the sound's rate
// by then it gives the frames after the first no time, so a sound that
// starts 8 s after its picture, or 2 s after one at 30 Mb/s, was read as a
// sound full of gaps, its room and hum not measured and a fit of it as the
// voice refused, where every call but probe()'s and the mux's read it with
// the defaults (D31 of the v13 decisions, items 0, 5 and 10 of the v12
// eighth rechecks). So every call that opens a file takes it before its
// -i (see INPUT), ffprobe's every call too, a read of a stretch that seeks
// among them, which goes by the picture the window learned (see
// soundFrom); a pipe of the run's own, whose first bytes give its stream
// whole (Matroska or WAV), and raw floats, whose rate and channels the call
// gives, have none to learn.
const ANALYZE = ["-analyzeduration", "100000000", "-probesize", "100000000"];
// How a file is opened: the bytes of ID3v2 tags passed by where its format
// is not read behind them as it is, then its format as its first bytes told
// it (see media's toldOf), so ffmpeg reads it with that demuxer alone and no
// name or list in it opens another file.
const OPENED = (file) => {
  const { format, skip } = media.toldOf(file);
  return [...(skip ? ["-skip_initial_bytes", String(skip)] : []), "-f", format];
};
// A file as one input of ffmpeg's, after the input options a call gives
// (`before`, as -t or -itsoffset): as it is opened (see OPENED), then the
// window (see ANALYZE).
const INPUT = (file, before = []) => [...before, ...OPENED(file), ...ANALYZE, "-i", media.inputName(file)];
// The same before ffprobe's one input, which it takes as a bare argument.
const PROBED = (file) => [...OPENED(file), ...ANALYZE];

// The sound that some tracks of a file make, `its` as probe() gives them in
// `several`: the one as it is, or more as one, in two channels at RATE.
function tracksSound(its) {
  const [{ place, sampleRate, channels, layout }] = its;
  const made = its.length > 1 ? { sampleRate: RATE, channels: 2, layout: "stereo", several: its } : { sampleRate, channels, layout };
  return { place, codec: [...new Set(its.map(({ codec }) => codec))].join(", "), ...made };
}

// Of a video whose sound is several tracks heard as one, only those at `places`
// from now on: what probe() gives as its `audio` then. Every read of it is on
// its timeline.
function hearOnly(file, info, places) {
  const at = path.resolve(file);
  const its = info.audio.several.filter(({ place }) => places.includes(place));
  const offset = Math.min(...its.map(({ from }) => from));
  const end = Math.max(...its.map(({ to }) => to));
  HEARD.set(at, its.length > 1 ? { ...HEARD.get(at), several: its, end } : alone(its[0]));
  return { ...tracksSound(its), duration: end - offset, offset };
}

// What a file holds: its length, the sound that is heard of it (its `place`
// among the sound tracks, or `several` as one) and its first picture stream (with the frame rate and any rotation). The times are on
// the file's own timeline, where 0 is the earliest start of any stream: a
// video's sound can start after its picture, and stop before it ends.
// `how` says how the file is opened to be told (see media's tell): a link
// is followed where the user gave the path, and not for a file a folder
// holds or a document names. Its `tracks` are the sound tracks to hear,
// counted from 0, in place of those a player plays, and `unheard` says that
// no sound is read here, so of several none is measured.
async function probe(file, how = {}) {
  // Every file probed is one the command line named, or one a folder or a
  // document it names holds: one that is not there is a wrong argument, and
  // so is a folder, a named pipe, a socket or a device, refused before
  // ffprobe opens it, which would wait on a pipe with nothing writing to it
  // for good, with no bound of this run's own (kit-lessons 3.2; v9 round: a
  // voice given as a named pipe, or one named 03.wav in a folder of line
  // files, held the run until it was stopped). It is told by its first
  // bytes, read without holding the main thread, and every call that opens
  // it names that format (see INPUT).
  await media.tellFile(file, how);
  // ffprobe takes its input as a bare argument, and a name that starts with
  // a dash as one of its options (-report writes a log file): it is given
  // the whole path, which never does.
  const at = path.resolve(file);
  let said;
  try {
    // The side data is asked for whole: ffprobe 4.4 knows no section
    // stream_side_data, and a list asked for by one field (rotation) comes
    // back empty from ffprobe 8.
    ({ stdout: said } = await ffprobeCall(["-v", "error", ...PROBED(at), "-show_entries", "format=duration,format_name,start_time:format_tags=comment:stream=index,codec_type,codec_name,sample_fmt,sample_rate,channels,channel_layout,duration,start_time,width,height,r_frame_rate,avg_frame_rate,time_base,nb_frames,has_b_frames,sample_aspect_ratio,pix_fmt,field_order,color_range,color_space,color_transfer,color_primaries:stream_tags=DURATION:stream_side_data_list:stream_disposition=attached_pic:chapter=id", "-of", "json", media.inputName(at)], {
      missing: `voiceoverfit needs ffprobe, which comes with ffmpeg. ${HOW} Set FFPROBE_PATH when it sits somewhere else.`,
    }));
  } catch (err) {
    // ffprobe's own failure is judged on its own lines (see readError);
    // one that is no line of its, as when it could not be started, or a
    // refusal, stands as it is, told by what made it, never by its words,
    // where a damaged file whose name held "needs ffprobe" was taken for a
    // missing ffprobe, ffprobe's line given with exit 1 (v12 second round,
    // items 0, 5, 11 and 18 of the v12 first rechecks).
    if (err.refused || typeof err.said !== "string") throw err;
    throw readError(file, err, { given: true }) || new Error(`Cannot read ${path.basename(file)}: ${err.message}`);
  }
  let raw;
  try {
    raw = JSON.parse(said.toString("utf8") || "{}");
  } catch (err) {
    throw new Error(`Cannot read ${path.basename(file)}: ${err.message}`);
  }
  let streams = raw.streams || [];
  const format = raw.format || {};
  // Every read takes the sound tracks a player plays together, as an MP4 or a
  // MOV says of them, or those asked for. How many subtitle streams there are
  // is said where a run leaves them out.
  const sounds = streams.filter((s) => s.codec_type === "audio").map((s) => ({ ...s, codec: s.codec_name || "", samples: s.sample_fmt && s.sample_fmt !== "unknown" ? s.sample_fmt : null, channels: Number(s.channels) || 0 }));
  if (sounds.length > 1) for (const one of sounds) if (unsure(one)) one.undecoded = await undecodedIn(at, one.index);
  const wanted = how.tracks || null;
  if (wanted) refuseTracks(path.basename(file), wanted, sounds);
  const says = sounds.length > 1 && /(^|,)mov(,|$)/.test(format.format_name || "") ? indexSays(statedSound, at) : null;
  let heard = wanted || heardOf(sounds, says);
  let audio = sounds[heard[0]];
  const subtitles = streams.filter((s) => s.codec_type === "subtitle").length;
  // An MP4 written under the picture keeps its chapters (ffmpeg copies
  // them), which hold only while the sound keeps the file's timeline.
  const chapters = (raw.chapters || []).length;
  // A cover picture in an MP3 or M4A is not a video.
  const video = streams.find((s) => s.codec_type === "video" && !(s.disposition && s.disposition.attached_pic));
  // Two whole numbers as ffprobe writes a rate (30000/1001) and the shape of
  // a pixel (64:45), null where it knows none (0/0, 0:1).
  const pair = (r) => {
    const [a, b] = String(r || "").split(/[/:]/).map(Number);
    return a > 0 && b > 0 ? [a, b] : null;
  };
  const ratio = (r) => {
    const [a, b] = pair(r) || [0, 1];
    return a / b;
  };
  const rotation = video && Array.isArray(video.side_data_list) ? Number((video.side_data_list.find((d) => d.rotation !== undefined) || {}).rotation) || 0 : 0;
  let duration = Number(format.duration) || Number(audio && audio.duration) || Number(video && video.duration) || 0;
  const zero = Number(format.start_time) || 0;
  const offset = (s) => (s && Number.isFinite(Number(s.start_time)) ? Math.max(0, Number(s.start_time) - zero) : 0);
  // Where the picture starts, for every read of this file that seeks (see
  // soundFrom), and where the sound does, for every such read off any
  // timeline.
  if (video) PICTURE_AT.set(at, offset(video));
  else PICTURE_AT.delete(at);
  const soundIs = () => {
    if (audio) SOUND_AT.set(at, Math.min(...heard.map((n) => offset(sounds[n]))));
    else SOUND_AT.delete(at);
    if ((video && /(^|,)(flv|mpegts)(,|$)/.test(format.format_name || "")) || (audio && SOUND_AT.get(at) > 0 && /(^|,)mpegts(,|$)/.test(format.format_name || ""))) NO_SEEK.add(at);
    else NO_SEEK.delete(at);
    if (audio && /^wma/.test(audio.codec_name || "")) WMA_SOUND.add(at);
    else WMA_SOUND.delete(at);
    HEARD.set(at, { place: heard[0] || 0 });
  };
  // Where a video's sound starts: its first decoded frame, which is where
  // a decode's first sample is once any priming the file marks is skipped,
  // as ffmpeg sees it on the file's timeline when it decodes the sound.
  // ffmpeg is asked, with no % in any argument, which the hosted worker's
  // guard refuses (ffprobe's -read_intervals %+#1 has one).
  const soundsAt = new Map(heard.map((n) => [n, offset(sounds[n])]));
  const empty = [];
  if (video || heard.length > 1) {
    for (const n of heard) {
      const first = video ? await firstSound(at, null, zero, n) : null;
      if (first !== null) soundsAt.set(n, first);
      // A sound track that holds nothing, as a recorder that no sound came to
      // leaves one, is no sound: a fit over such a video was refused.
      else if (!(await packetsUpTo(at, sounds[n].index, 1))) empty.push(n);
    }
  }
  if (empty.length) {
    const others = heard.length === empty.length ? sounds.map((s, n) => n).filter((n) => !empty.includes(n)) : [];
    heard = heard.filter((n) => !empty.includes(n));
    audio = sounds[heard[0]];
    let packets = 0;
    for (const n of others) if (!packets) packets = await packetsUpTo(at, sounds[n].index, 1);
    if (!audio && !packets) streams = streams.filter((s) => s.codec_type !== "audio");
  }
  // One in which nothing is heard is left out where another one is heard, so
  // the file is read as one with that other track alone: how loud each is tells
  // it, and which of them holds the voice, for the notes. A meter that fails
  // says nothing of its track.
  const read = sounds.flatMap((s, n) => (readable(s) ? [n] : []));
  const numbers = (list) => list.map((n) => n + 1);
  const tracks =
    streams.some((s) => s.codec_type === "audio") && sounds.length > 1 && (wanted || read.length > 1)
      ? { of: read.length, heard: heard.map((n) => ({ track: n + 1, channels: sounds[n].channels })), levels: null, empty: numbers(empty), others: numbers(read.filter((n) => !heard.includes(n) && !empty.includes(n))), asked: Boolean(wanted) }
      : null;
  // Those of a left and a right track that go to both sides, as one holds next to nothing.
  const onBoth = new Set();
  if (heard.length > 1 && !how.unheard) {
    const levels = [];
    const laid = heard.map((n) => ({ channels: sounds[n].channels, layout: sounds[n].channel_layout || "" }));
    for (const [i, n] of heard.entries()) {
      const names = placed(laid[i]);
      const { integrated } = await loudness(at, { filter: `${names && `${names},`}${onTwoSides({ ...laid[i], own: ownSide(laid[i], laid) })},${TO_METER}`, only: [n] }).catch(() => ({ integrated: NaN }));
      levels.push(integrated === -Infinity ? null : integrated);
    }
    if (!levels.some(Number.isNaN)) tracks.levels = levels;
    for (const one of lopsided(laid, levels)) onBoth.add(heard[laid.indexOf(one)]);
    const loud = heard.filter((n, i) => levels[i] !== null);
    heard = loud.length ? loud : heard.slice(0, 1);
    audio = sounds[heard[0]];
  }
  soundIs();
  const soundAt = audio ? Math.min(...heard.map((n) => soundsAt.get(n))) : 0;
  // A stream's own length. Matroska and WebM keep it in a DURATION tag, not
  // in the stream: without it a short picture with a long sound would be
  // taken for as long as the sound. Where the stream starts after the
  // file's start, that tag states no length the kit can tell: ffmpeg writes
  // there where the stream ends on the file's timeline, mkvmerge how long
  // it runs, which agree only for a stream that starts with the file. Such
  // a stream ends with its last packet (see below), where a 6 s picture
  // from 4.02 s over 17.54 s of sound was taken to run to 14.04 s, clean.mp4
  // carrying the sound past its last frame and a fit laying a line there,
  // where the same video in MP4 refused that cue (D32 of the v13 decisions,
  // item 6 of the v13 first rechecks).
  const own = (s) => {
    if (!s) return null;
    if (Number(s.duration) > 0) return Number(s.duration);
    if (offset(s) > 0) return null;
    const m = /^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(String((s.tags && (s.tags.DURATION || s.tags.duration)) || "").trim());
    return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
  };
  // A stream that states no length of its own ends with its last packet,
  // and the picture's frames are counted on the way: a file written as it
  // records (a browser's WebM screen recording, say) states no length at
  // all, and an MPEG-TS, an MPEG-PS or an FLV none for each stream, where
  // ffprobe gives a stream that stops before the file's last packets none,
  // so a 10 s picture over 60 s of sound was taken to run as long as the
  // file, clean.mp4 and VOICE.md giving its end at the file's, and a fit
  // laid lines past it where the same video in MP4 refused that cue (D32
  // of the v13 decisions, item 1 of the v12 eighth rechecks). A file that
  // states no length at all is as long as its longest stream.
  const ends = {};
  for (const [key, s] of [["video", video], ...heard.map((n) => [n, sounds[n]])]) {
    // Several sound tracks are read as far as the last of them runs, which an
    // MP4 or a MOV states. The length ffprobe gives a track of an MPEG-TS can
    // stop a fifth of a second before its last packet, and one a Matroska
    // states runs from its clock's 0, also where all of it starts later.
    const loose = key !== "video" && heard.length > 1 && !/(^|,)mov(,|$)/.test(format.format_name || "");
    if (s && (!own(s) || loose)) ends[key] = await packetEnd(at, s.index, zero, key === "video");
  }
  if (!(Number(format.duration) > 0)) duration = Math.max(duration, ...Object.values(ends).map((e) => e.end || 0));
  const fromPackets = (key, s) => (ends[key] && ends[key].end !== null ? Math.max(0, ends[key].end - offset(s)) : null);
  // How many frames the picture has: as the file states it, else as its
  // packets were counted, else (Matroska and WebM state none) counted now,
  // up to two, which tells a picture of one frame from a video.
  const image = /(^|,)(image2|\w+_pipe)(,|$)/.test(format.format_name || "");
  let frames = video ? Number(video.nb_frames) || (ends.video ? ends.video.count : 0) : 0;
  if (video && !frames && !image) frames = await packetsUpTo(at, video.index, 2);
  // A recording of the screen with no sound, as a browser makes it, holds a
  // frame where the screen changed and says of none how long it stands: the
  // last one can have stood until the recording was over, which a web app then
  // writes into the file as its length, counted from the clock's 0. Such a
  // picture runs to there (`stands`, where its last frame starts), where a
  // line laid on that last screen was refused as past the video's end. Not in
  // a file that breaks off or whose bytes go wrong, as a download that stopped
  // early, whose picture ends with what is there, nor by a header that states
  // hours more. And not in one ffmpeg wrote with no DURATION of its picture
  // (see own()), as it does into a pipe, where what makes a clip on a server may
  // have it write: it leaves the length of the film it read in there, however
  // short a part of it the clip is. Who wrote it the file says of itself, as a
  // tag that names ffmpeg can come from the film it was made of.
  const alone = streams.every((s) => s === video || s.codec_type === "attachment" || (s.disposition && s.disposition.attached_pic));
  const whole = Number(format.duration) - Math.max(0, zero);
  const standsOn = Boolean(alone && ends.video && ends.video.count > 1 && !ends.video.broken && /(^|,)matroska(,|$)/.test(format.format_name || "") && whole > ends.video.end + 0.5 && whole <= ends.video.last + LAST_STANDS) && !/^Lavf/.test(writerOf(at));
  if (standsOn) ends.video.end = whole;
  // An MP4 or a MOV states of its picture how long the frames take to decode,
  // which is less than they are shown for where they stand for uneven times and
  // are stored out of their order, as ffmpeg writes a recording it left the
  // repeated frames out of. A player shows those after that length too, and a
  // line laid on them was cut off as past the video's end. One hours later is a
  // time gone wrong. The length beside a packet is the time until the next one is
  // decoded there: the last picture can be followed by one shown before it, and has
  // seconds beside it that are no time of its own (see tracks' lastStands). `over`,
  // where those go past the picture's end, is how long it is shown.
  const rate = video ? ratio(video.avg_frame_rate) || ratio(video.r_frame_rate) : 0;
  let shownFor = own(video);
  let over = 0;
  if (video && Number(video.duration) > 0 && rate > 0 && /(^|,)mov(,|$)/.test(format.format_name || "")) {
    const stated = offset(video) + shownFor;
    let [last, says, tail, before] = [-Infinity, 0, 0, false];
    const take = (packet) => {
      const starts = packet.at - zero;
      tail = packet.length;
      before = starts < last;
      if (starts > last) [last, says] = [starts, packet.length];
    };
    // A list that cannot be read leaves the length as it is stated.
    const hidden = await eachPacket(at, video.index, take, Math.max(0, zero + stated - 1)).catch(() => false);
    if (last > stated - 0.0005 && last <= stated + LAST_STANDS) {
      const ends = last + (lastStands({ at: zero + last, own: says, tail, before: before && !hidden }, indexSays(statedEnd, at)) || 1 / rate);
      shownFor = ends - offset(video);
      duration = Math.max(duration, ends);
    }
    const end = offset(video) + shownFor;
    if (last < end && last + says > end + 0.05) over = end - last;
  }
  const videoSeconds = shownFor || fromPackets("video", video);
  // Where each track heard is on the file's timeline, and of several the one
  // sound they make: two channels at 48 kHz, from the first of them on to the
  // end of the last.
  const lasting = heard.map((n) => {
    const s = sounds[n];
    return { place: n, index: s.index, codec: s.codec, sampleRate: Number(s.sample_rate) || 0, channels: s.channels, layout: s.channel_layout || "", both: onBoth.has(n), from: soundsAt.get(n), to: offset(s) + (fromPackets(n, s) || own(s) || Math.max(0, duration - offset(s))) };
  });
  const several = heard.length > 1 ? lasting : null;
  // A still picture says nothing of how long the sound is.
  const shows = video && !image && frames > 1 && videoSeconds > 0 ? offset(video) + videoSeconds : null;
  // A file can state less of a track than it holds, as of one whose recorder paused, so
  // the packets after that say where it ends. All of a video's say how its sound is kept
  // beside the picture where it lacks some (tracks' Clock).
  for (const one of several || shows !== null ? lasting : []) {
    const clock = new Clock({ codec: one.codec, rate: one.sampleRate });
    let last = 0;
    const take = (packet) => {
      last = Math.max(last, packet.at - zero + (packet.length > 0 ? packet.length : 0));
      if (shows !== null) clock.take(packet.at, packet.length);
    };
    const all = await eachPacket(at, one.index, take, shows !== null ? 0 : Math.max(0, zero + one.to - 1)).then(() => true, () => false);
    if (several && last > one.to + 0.1) one.to = last;
    one.fill = all ? clock.fill() : null;
  }
  // One whose times jump to long after the picture and the others is read as far as those
  // go.
  const { end: soundTill, late } = several ? soundEnd(lasting.map(({ place, from, to }) => ({ begin: from, end: to, pause: says && says.length === sounds.length ? says[place].pause : null })), shows) : { late: [] };
  for (const n of late) lasting[n].to = lasting[n].till = soundTill;
  if (late.length) tracks.late = { tracks: late.map((n) => lasting[n].place + 1), till: soundTill };
  const audioSeconds = several ? soundTill - soundAt : own(audio) || fromPackets(heard[0], audio);
  if (several) HEARD.set(at, { several, zero, end: soundAt + audioSeconds });
  else if (lasting.length) HEARD.set(at, { place: heard[0], fill: lasting[0].fill });
  const tags = format.tags || {};
  // The size the picture is shown at: without the edges the file hides, as an
  // iPhone's Live Photo does, which ffmpeg cuts off from 7.1 on and its ffprobe
  // names from then on, its pixels made square, and turned by a quarter where it is,
  // within the degree ffmpeg takes for one.
  const shown = (v) => {
    const [across, down] = pair(v.sample_aspect_ratio) || [1, 1];
    const { crop_left: left = 0, crop_right: right = 0, crop_top: top = 0, crop_bottom: bottom = 0 } = (v.side_data_list || []).find((side) => side.side_data_type === "Frame Cropping") || {};
    const size = [Math.round(((Number(v.width) || 0) - left - right) * (across / down)), (Number(v.height) || 0) - top - bottom];
    const [width, height] = Math.abs(Math.abs(rotation) - 90) < 1 ? size.reverse() : size;
    return { width, height };
  };
  return {
    file,
    duration,
    start: zero,
    format: format.format_name || "",
    // What a voiceoverfit run wrote on the file: where it sits (see MARK).
    comment: typeof (tags.comment || tags.COMMENT) === "string" ? tags.comment || tags.COMMENT : "",
    audio: audio
      ? { ...tracksSound(lasting), duration: audioSeconds || duration, offset: soundAt }
      : null,
    // Of a file with more than one sound track ffmpeg reads, how many it has,
    // those heard that hold sound, by their numbers from 1, with their loudness
    // (null for one in which nothing is heard), those that hold nothing, the
    // others, whether the run was asked for them, and those whose times jump,
    // `late`, with how far they are read (see report's tracksNotes).
    tracks,
    subtitles,
    chapters,
    video: video
      ? {
          codec: video.codec_name || "",
          width: Number(video.width) || 0,
          height: Number(video.height) || 0,
          fps: rate,
          baseFps: ratio(video.r_frame_rate),
          frames,
          // A PNG or JPEG, or a picture of one frame (an MP4 or an MKV made
          // of a cover and a recording), is a still and not a video. A
          // video is told by its frames, not its length, which a file
          // written as it records states nowhere.
          still: image || frames === 1,
          rotation,
          // How far ffmpeg turns its lines with the clock, against which that counts.
          clockwise: linesTurned(video.side_data_list, -rotation),
          // Whether the file says how its picture is turned or mirrored (see
          // picture.js cutPicture()).
          placed: (video.side_data_list || []).some((side) => side.rotation !== undefined || side.side_data_type === "Display Matrix"),
          duration: videoSeconds || duration,
          offset: offset(video),
          // Where the picture ends on the file's timeline, and where its last
          // frame starts where nothing but the file's length says how long
          // that one stands.
          end: videoSeconds ? Math.min(duration || Infinity, offset(video) + videoSeconds) : duration,
          stands: standsOn ? ends.video.last : null,
          // Whether nothing in the file says how long that frame stands (see packetEnd).
          open: Boolean(ends.video && ends.video.open),
          // How many frames its decoder holds back where they are stored in another order than
          // they are shown in and nothing says when each is shown, as in an AVI with B-frames,
          // or 0. (ffprobe says one of every MPEG-2 there.)
          untimed: /(?:^|,)avi(?:,|$)/.test(format.format_name || "") ? Number(video.has_b_frames) || 0 : 0,
          over,
          // What a cut of the picture goes by (see picture.js): which stream
          // it is, its two rates as whole numbers, and how its frames are
          // stored and shown.
          index: video.index,
          rFrameRate: pair(video.r_frame_rate),
          avgFrameRate: pair(video.avg_frame_rate),
          timeBase: /^[1-9]\d*\/[1-9]\d*$/.test(video.time_base || "") ? video.time_base.replace("/", ":") : "",
          shown: shown(video),
          fieldOrder: video.field_order || "",
          pixFmt: video.pix_fmt || "",
          colorSpace: video.color_space || "",
          colorPrimaries: video.color_primaries || "",
          colorTransfer: video.color_transfer || "",
          colorRange: video.color_range || "",
        }
      : null,
  };
}

// Whether ffmpeg has no decoder for a sound track that ffprobe leaves open (see
// tracks' unsure). It ends at once where it has none, and at the track's first
// sound else. One it could not be asked of is taken as described.
async function undecodedIn(file, index) {
  try {
    await ffmpeg(["-v", "error", ...INPUT(file), "-map", `0:${index}`, "-frames:a", "1", "-f", "null", "-"]);
    return false;
  } catch (err) {
    return noDecoder(saidOf(err));
  }
}

// A track the run was asked for that the file does not have, or that this
// ffmpeg does not read.
function refuseTracks(name, wanted, sounds) {
  const most = sounds.length;
  const numbers = (list) => inWords(list.map((n) => n + 1));
  const past = wanted.filter((n) => n >= most);
  if (past.length) throw new ArgumentError(`--sound-tracks asks for ${numbers(past)}, and ${name} has ${most > 1 ? `${most} sound tracks` : most ? "one sound track" : "no sound track"}`);
  const unread = wanted.filter((n) => !readable(sounds[n]));
  if (unread.length) throw new ArgumentError(`--sound-tracks asks for ${numbers(unread)}, which this ffmpeg does not read in ${name}`);
}

// What the index of an MP4 or a MOV says of its tracks, as `reader` takes it from
// there (tracks' statedSound and statedEnd), or null, read through the run's own
// hold of the file, where it has one.
function indexSays(reader, file) {
  const held = media.heldHandle(file);
  let fd = null;
  try {
    fd = held ? held.fd : fs.openSync(file, "r");
    return reader(fd);
  } catch {
    // Read by ffprobe a moment ago, and gone or closed to this user since.
    return null;
  } finally {
    if (!held && fd !== null) fs.closeSync(fd);
  }
}

// Where the first decoded frame of a file's sound track (`place`, counted
// from 0) starts on the file's timeline, in seconds, else `fallback`: ffmpeg decodes that one
// frame on the file's own clock, whose start is `zero` (see soundFrom), and
// writes it as framecrc does on its output, the stream's time base on its
// #tb line and the frame's time in those units in its first packet line,
// where no name or tag can stand (D29 of the v12 decisions). ashowinfo
// said it on stderr after the file's name and every tag ffmpeg lists,
// where a title tag "pts_time: 6" on a video whose sound starts with its
// picture had it start 6 s in (v12 round, item 0 of the v11 second
// rechecks). A time ffmpeg does not know (its NOPTS) is none.
async function firstSound(file, fallback, zero = 0, place = 0) {
  try {
    const { stdout } = await ffmpeg(["-v", "error", ...INPUT(file, ["-copyts"]), "-map", `0:a:${place}`, "-frames:a", "1", "-f", "framecrc", "-"]);
    const text = stdout.toString("utf8");
    const tb = /^#tb 0: (\d+)\/(\d+)$/m.exec(text);
    const packet = text.split("\n").find((l) => /^0,/.test(l));
    const pts = packet ? Number(packet.split(",")[2]) : NaN;
    const t = tb && Number(tb[2]) > 0 && Number.isSafeInteger(pts) ? (pts * Number(tb[1])) / Number(tb[2]) - zero : NaN;
    return Number.isFinite(t) ? Math.max(0, t) : fallback;
  } catch {
    // The stream's start time stands.
    return fallback;
  }
}

// The longest a last frame is taken to stand, in seconds, where only the
// file's header says so, as a wrong one can state days.
const LAST_STANDS = 3600;

// Where a stream's last packet ends on the file's timeline (0 is the
// earliest start, `zero` on the file's own clock), and how many packets it
// has: for a stream that states no length of its own (see probe), read
// with the window that times every packet (see ANALYZE). A packet's time is
// its presentation time, else its decoding time: an MPEG-PS gives the
// first to some packets of its picture alone, so its last ones, with none,
// were left out and its picture ended a quarter of a second early. `last` is
// where the last of them starts, and `broken` whether ffprobe's reader of
// Matroska and WebM said anything of the file, as it does of one that stops
// before it is whole or whose bytes go wrong part way, and of no whole one.
// The frames of a `picture` whose last one says nothing of how long it stands, as a
// browser writes them, end a step after that one starts, the middle one of those from
// frame to frame, and where ffprobe makes up a thousandth of a second for it, a tenth of a
// second at most (`open`): ended where it starts, what was made of the video was cut off
// before it.
async function packetEnd(file, index, zero, picture = false) {
  const { stdout, stderr } = await ffprobeCall(["-v", "error", ...PROBED(file), "-select_streams", String(index), "-show_entries", "packet=pts_time,dts_time,duration_time", "-of", "csv=p=0", media.inputName(file)]);
  let end = null;
  let last = null;
  let count = 0;
  const shown = [];
  for (const line of stdout.toString("utf8").split("\n")) {
    // An empty field is no time, as on the line after the last packet,
    // which Number reads as 0: it was counted as one more packet, so a
    // picture of one frame in an FLV or an MPEG-TS, a podcast's cover given
    // once, was taken for a video of two frames, the FLV refused as giving
    // no sound and the MPEG-TS's sound cleaned on its timeline with no
    // pause cut, where 992b98b and a0b6d21 cleaned both as recordings
    // (beside D32 of the v13 decisions and item 6 of the v13 first
    // rechecks).
    const [pts, dts, length] = line.split(",").map((v) => (v.trim() === "" ? NaN : Number(v)));
    const at = Number.isFinite(pts) ? pts : dts;
    if (!Number.isFinite(at)) continue;
    count++;
    end = Math.max(end === null ? -Infinity : end, at - zero + (Number.isFinite(length) ? length : 0));
    last = Math.max(last === null ? -Infinity : last, at - zero);
    shown.push(at - zero);
  }
  // ffprobe gives one of a file that names no rate a thousandth of a second.
  const open = picture && count > 1 && end - last < 0.0015;
  if (open) {
    shown.sort((a, b) => a - b);
    const steps = shown.slice(1).map((time, i) => time - shown[i]).sort((a, b) => a - b);
    const step = steps[steps.length >> 1];
    end = last + (end > last ? Math.min(0.1, step) : step);
  }
  return { end, last, count, open, broken: ownLines(stderr, [media.inputName(file)]).some((l) => /^\[[^\]]*matroska,webm @ [^\]]+\] /.test(l)) };
}

// How many packets a stream of a file has, counted up to `most`: ffprobe
// is stopped once it has given that many, so a long video is not read to
// its end for it.
async function packetsUpTo(file, index, most) {
  let count = 0;
  let carry = "";
  const enough = new Error("enough packets");
  try {
    await ffprobeCall(["-v", "error", ...PROBED(file), "-select_streams", String(index), "-show_entries", "packet=pts_time", "-of", "csv=p=0", media.inputName(file)], {
      onData: (chunk) => {
        const lines = (carry + chunk.toString("utf8")).split("\n");
        carry = lines.pop();
        count += lines.filter((l) => l.trim()).length;
        if (count >= most) throw enough;
      },
    });
  } catch (err) {
    if (err !== enough) throw err;
  }
  if (carry.trim()) count++;
  return Math.min(count, most);
}

// Each packet of a stream of a file, in the file's order, handed to `take`
// as { at, decoded, length, size }: when it is shown, on the file's own clock
// (its presentation time, else its decoding time, as packetEnd has it), when
// it is decoded, how long it lasts, all in seconds and NaN where nothing says
// it, and its bytes. One
// an MP4 has cut off by its list of edits is no part of it and left out: whether
// the file ends with such a one is what comes back. With `from`, a second of that
// clock, those from the key frame before it on.
async function eachPacket(file, index, take, from = 0) {
  let carry = "";
  let hidden = false;
  const read = (line) => {
    const [pts, dts, length, size, flags = ""] = line.split(",");
    // A line that is no packet's, as the empty one ffprobe 4.4 puts after a
    // packet with side data, gives no size.
    if (!/^\d+$/.test(size || "")) return;
    hidden = flags.includes("D");
    if (hidden) return;
    const [shown, decoded, lasts] = [pts, dts, length].map((v) => (v ? Number(v) : NaN));
    take({ at: Number.isFinite(shown) ? shown : decoded, decoded, length: lasts, size: Number(size) });
  };
  await ffprobeCall(["-v", "error", ...PROBED(file), "-select_streams", String(index), ...(from > 0 ? ["-read_intervals", from.toFixed(3)] : []), "-show_entries", "packet=pts_time,dts_time,duration_time,size,flags", "-of", "csv=p=0", media.inputName(file)], {
    onData: (chunk) => {
      const lines = (carry + chunk.toString("utf8")).split("\n");
      carry = lines.pop();
      lines.forEach(read);
    },
  });
  read(carry);
  return hidden;
}

// The options that leave each frame of a picture its own time where all of it is encoded, by
// the clock it is stored with. None where each comes one step after the one before it of the
// rate the file names, as ffmpeg by itself counts them at that one: of a browser's recording,
// which names none, its versions 4.4 and 6.1 made a thousand frames a second.
async function frameClock(file, { video }) {
  const { index, timeBase, rFrameRate } = video;
  const times = [];
  await eachPacket(path.resolve(file), index, ({ at }) => times.push(at));
  const shown = times.filter(Number.isFinite).sort((a, b) => a - b);
  const step = rFrameRate ? rFrameRate[1] / rFrameRate[0] : 0;
  if (!timeBase || shown.every((time, i) => !i || Math.abs(time - shown[i - 1] - step) <= Math.max(0.0011, step / 100))) return [];
  return ["-enc_time_base:v", timeBase, ...(/^n?(?:[0-4]\.|5\.0\b)/.test((await ready()).version) ? ["-vsync", "vfr"] : ["-fps_mode:v", "vfr"])];
}

// What the frames of a picture need to be whole ones, as those of two fields each do, or
// null: by what the file says of them or the first of them show, then by the pictures
// themselves (fields.js). A look that fails tells nothing.
const twoFields = (file, video) =>
  fieldsFound(video, async (how, level) => {
    try {
      const { stdout, stderr } = await ffmpeg(["-loglevel", level, "-nostats", "-noautorotate", ...INPUT(path.resolve(file)), "-map", `0:${video.index}`, ...how]);
      return `${stdout}\n${stderr}`;
    } catch {
      return "";
    }
  });

// The filters that make each frame of a video's picture a whole one, or "" where it is.
const wholeFrames = async (file, { video }) => {
  const interlaced = await twoFields(file, video);
  return interlaced ? madeWhole(video.clockwise, interlaced) : "";
};

// Where a video's file has no sound on its timeline: before its sound
// starts, and in each gap between two of its packets, as when a recording
// dropped a stretch. Read on the timeline those stretches are silence that
// is not the room. Of several tracks heard as one a gap is where none of
// them holds sound.
async function soundGaps(file, info) {
  if (!info.audio || !info.video) return [];
  const { several, offset } = info.audio;
  if (!several) return trackGaps(file, info, { ...info.audio, from: offset });
  const end = offset + info.audio.duration;
  let gaps = [{ from: 0, to: end }];
  for (const track of several) {
    const own = await trackGaps(file, info, track);
    if (end > track.to) own.push({ from: track.to, to: end });
    gaps = gaps.flatMap((a) => own.map((b) => ({ from: Math.max(a.from, b.from), to: Math.min(a.to, b.to) }))).filter((g) => g.to > g.from);
  }
  return gaps.filter((g) => g.to - g.from > 0.005);
}

// The same of one of its tracks, whose sound starts at `from`. An MP4 states a
// packet before a gap as long as till the next one, so how much sound a packet
// holds is told by the others, where they all hold as much (tracks' Clock).
async function trackGaps(file, info, { place = 0, from, codec, sampleRate }) {
  const gaps = [];
  if (from > 0.005) gaps.push({ from: 0, to: from });
  const { stdout } = await ffprobeCall(["-v", "error", ...PROBED(file), "-select_streams", `a:${place}`, "-show_entries", "packet=pts_time,duration_time", "-of", "csv=p=0", media.inputName(path.resolve(file))]);
  const packets = stdout.toString("utf8").split("\n").filter(Boolean).map((line) => line.split(",").map(Number)).filter(([at]) => Number.isFinite(at));
  const clock = new Clock({ codec, rate: sampleRate });
  for (const [at, length] of packets) clock.take(at, length);
  const long = clock.long();
  const least = clock.fill() ?? 0.1;
  let end = null;
  for (const [at, length] of packets) {
    const t = at - (info.start || 0);
    if (end !== null && t - end > least) gaps.push({ from: end, to: t });
    end = Math.max(end === null ? -Infinity : end, t + (long ?? (Number.isFinite(length) ? length : 0)));
  }
  return gaps;
}

// Raw floats from a pipe, handed on in whole frames of `channels` samples:
// a chunk can end part way into a sample.
function floatReader(channels, onFrames) {
  let carry = Buffer.alloc(0);
  const unit = 4 * channels;
  return (chunk) => {
    const data = carry.length ? Buffer.concat([carry, chunk]) : chunk;
    const usable = data.length - (data.length % unit);
    carry = Buffer.from(data.subarray(usable));
    if (!usable) return;
    // Copied, so the floats are aligned whatever the chunk's offset.
    const floats = new Float32Array(usable / 4);
    new Uint8Array(floats.buffer).set(data.subarray(0, usable));
    onFrames(floats);
  };
}

// Decodes the sound of any file ffmpeg reads into interleaved
// floats at `rate`, chunk by chunk. `filter` is an audio filter chain run on
// the way; `seek` and `length` (seconds) read a stretch of it. With
// `timeline` (for a video, the start of its clock as probe gives it) the
// sound is read on the video's timeline (see soundFrom), so its times and
// the seeks agree with the picture's. `until` (seconds) stops the sound
// there, as it comes out: ffmpeg reads no further.
// With `asIs`, the file's own channels as they are, in their order: -ac
// would bring a layout to ffmpeg's own of that many channels, a 3.0 to 2.1,
// its centre mixed into the sides. `only` reads some of the tracks heard as
// one (see heardOnly).
async function decode(file, { channels = 1, rate = RATE, filter = "", seek = null, length = null, until = null, timeline = false, only = null, asIs = false, onChunk }) {
  const rest = (head) => {
    const chain = [head, filter].filter(Boolean).join(",");
    return [...(chain ? ["-af", chain] : []), ...(until !== null ? ["-t", Number(until).toFixed(6)] : []), ...(asIs ? [] : ["-ac", String(channels)]), "-ar", String(rate), "-c:a", "pcm_f32le", "-f", "f32le", "pipe:1"];
  };
  try {
    await readSound(file, { timeline, seek, length, until, only }, rest, { onData: floatReader(channels, onChunk) });
  } catch (err) {
    throw (!err.pipe && readError(file, err)) || err;
  }
}

// How a file of more than two channels is brought to two, as every reading
// of it takes it: by its layout where it has one of those below, as a
// player downmixes it, the centre and the surrounds about 3 dB down into
// both sides and a 5.1's LFE left out; with no layout, as a recorder's poly
// WAV with a plain header has it, or one not below, all of its channels
// averaged into both, since nothing says which holds the voice, and
// ffmpeg's guess of a layout (2.1 for three) would leave one of them out as
// LFE. A downmix never reaches full scale where no channel does: such a
// file often holds one voice on several microphones, and their sum would,
// as ffmpeg's own downmix of a 3.0 layout does in float, and its pan clips
// in the file's own sample format. An average cannot; a layout's downmix
// is turned down by as much as each side's channels at their peaks
// (`peaks`, as the scan reads them, see scan) could add up to past it, and
// with no peaks known each side's gains are scaled to add up to one (pan's
// "<"). "" for one or two channels.
const SIDES = { FL: [1, 0], FR: [0, 1], BOTH: [1, 1], FC: [0.7071, 0.7071], LFE: [0, 0], LFE2: [0, 0], BL: [0.7071, 0], BR: [0, 0.7071], SL: [0.7071, 0], SR: [0, 0.7071], BC: [0.5, 0.5], FLC: [1, 0], FRC: [0, 1], DL: [1, 0], DR: [0, 1], WL: [0.7071, 0], WR: [0, 0.7071], SDL: [0.7071, 0], SDR: [0, 0.7071], TC: [0.5, 0.5], TFL: [0.7071, 0], TFC: [0.5, 0.5], TFR: [0, 0.7071], TBL: [0.7071, 0], TBC: [0.5, 0.5], TBR: [0, 0.7071], TSL: [0.7071, 0], TSR: [0, 0.7071] };
// ffmpeg's layouts of three channels or more, by the names ffprobe gives
// them, with their channels in order.
const LAYOUTS = {
  "2.1": "FL FR LFE",
  "3.0": "FL FR FC",
  "3.0(back)": "FL FR BC",
  "4.0": "FL FR FC BC",
  quad: "FL FR BL BR",
  "quad(side)": "FL FR SL SR",
  "3.1": "FL FR FC LFE",
  "5.0": "FL FR FC BL BR",
  "5.0(side)": "FL FR FC SL SR",
  "4.1": "FL FR FC LFE BC",
  "5.1": "FL FR FC LFE BL BR",
  "5.1(side)": "FL FR FC LFE SL SR",
  "6.0": "FL FR FC BC SL SR",
  "6.0(front)": "FL FR FLC FRC SL SR",
  "3.1.2": "FL FR FC LFE TFL TFR",
  hexagonal: "FL FR FC BL BR BC",
  "6.1": "FL FR FC LFE BC SL SR",
  "6.1(back)": "FL FR FC LFE BL BR BC",
  "6.1(front)": "FL FR LFE FLC FRC SL SR",
  "7.0": "FL FR FC BL BR SL SR",
  "7.0(front)": "FL FR FC FLC FRC SL SR",
  "7.1": "FL FR FC LFE BL BR SL SR",
  "7.1(wide)": "FL FR FC LFE BL BR FLC FRC",
  "7.1(wide-side)": "FL FR FC LFE FLC FRC SL SR",
  "5.1.2": "FL FR FC LFE BL BR TFL TFR",
  "5.1.2(back)": "FL FR FC LFE BL BR TFL TFR",
  octagonal: "FL FR FC BL BR BC SL SR",
  cube: "FL FR BL BR TFL TFR TBL TBR",
  "5.1.4": "FL FR FC LFE BL BR TFL TFR TBL TBR",
  "7.1.2": "FL FR FC LFE BL BR SL SR TFL TFR",
  "7.1.4": "FL FR FC LFE BL BR SL SR TFL TFR TBL TBR",
  "7.2.3": "FL FR FC LFE BL BR SL SR TFL TFR TBC LFE2",
  "9.1.4": "FL FR FC LFE BL BR FLC FRC SL SR TFL TFR TBL TBR",
  "9.1.6": "FL FR FC LFE BL BR FLC FRC SL SR TFL TFR TBL TBR TSL TSR",
  hexadecagonal: "FL FR FC BL BR BC SL SR TFL TFC TFR TBL TBC TBR WL WR",
};
// The channels of a file's layout, by their names, where it says one with as many
// channels as the file has; else null. One ffmpeg has no name for is told channel by
// channel, as a film's six in the order left, middle, right. And of one it cannot
// mix, as the four of a MiniDV tape, each has the name of its place in placed(), one that
// is marked as not in use the bass's, and one that is heard on both sides BOTH.
function layoutNames(audio) {
  if (!audio || !(audio.channels > 2)) return null;
  const [, from, to] = /=map=(\S+):channel_layout=(\S+)$/.exec(placed(audio)) || [];
  const at = from ? from.split("|").map(Number) : [];
  const laid = (n) => (at.indexOf(n) < 0 ? "LFE" : at.indexOf(n) === at.lastIndexOf(n) ? to.split("+")[at.indexOf(n)] : "BOTH");
  const known = LAYOUTS[audio.layout] ? LAYOUTS[audio.layout].split(" ") : channelsOf(audio.layout);
  // A stereo mix of the others beside them, as a film's master has it, would be heard twice.
  const names = from ? Array.from({ length: audio.channels }, (_, n) => laid(n)) : known && known.map((name) => (/^D[LR]$/.test(name) ? "LFE" : name));
  return names && names.length === audio.channels && names.every((name) => SIDES[name]) ? names : null;
}
// Whether a file of more than two channels has them all averaged into two,
// with no layout to say which is which (see toStereo).
const averaged = (audio) => Boolean(audio && audio.channels > 2 && !layoutNames(audio));
function toStereo(audio) {
  if (!audio || !(audio.channels > 2)) return "";
  const names = layoutNames(audio);
  if (names) {
    const peaks = Array.isArray(audio.peaks) && audio.peaks.length === names.length ? audio.peaks : null;
    // How far each side could reach with every channel at its peak.
    const reach = peaks ? Math.max(...[0, 1].map((k) => names.reduce((sum, n, i) => sum + SIDES[n][k] * peaks[i], 0))) : null;
    const scale = reach !== null && reach > 0.98 ? 0.98 / reach : 1;
    const side = (k) => names.map((n, i) => (SIDES[n][k] ? `${Math.round(SIDES[n][k] * scale * 1e6) / 1e6}*c${i}` : null)).filter(Boolean).join("+");
    const how = peaks ? "=" : "<";
    return `pan=stereo|c0${how}${side(0)}|c1${how}${side(1)}`;
  }
  const share = Math.floor(1e6 / audio.channels) / 1e6;
  const all = Array.from({ length: audio.channels }, (_, i) => `${share}*c${i}`).join("+");
  return `pan=stereo|c0=${all}|c1=${all}`;
}

// The whole decoded sound in one array, for short files. With `frames`, it
// is exactly that many frames, filled as it is read and padded with silence,
// and nothing past them is read.
async function decodeAll(file, options = {}) {
  const channels = options.channels || 1;
  if (options.frames !== undefined) {
    const whole = new Float32Array(options.frames * channels);
    let at = 0;
    await decode(file, {
      ...options,
      until: options.frames / (options.rate || RATE),
      onChunk: (floats) => {
        const take = Math.min(floats.length, whole.length - at);
        if (take > 0) whole.set(take < floats.length ? floats.subarray(0, take) : floats, at);
        at += take;
      },
    });
    return whole;
  }
  const parts = [];
  let n = 0;
  await decode(file, {
    ...options,
    onChunk: (floats) => {
      parts.push(floats);
      n += floats.length;
    },
  });
  const out = new Float32Array(n);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

// The summary ffmpeg's ebur128 meter prints, read in its own lines alone:
// the lines indented under the last line where the meter says "Summary:",
// its name before that in colors of ffmpeg's (OWN), with the names of the
// files the call read taken out first (see ownLines). The meter reads the
// run's own raw floats, or a pipe that carries no tag of the file's (see
// soundFrom), so nothing it prints holds a name or a tag (D29 of the v12
// decisions), where the summary was read
// after the last "Integrated loudness:" anywhere, and a second "Summary:"
// anywhere had the file measured again.
const SUMMARY = /^\[Parsed_ebur128_\d+ @ (?:0x)?[0-9a-fA-F]+\] Summary:\s*$/;
function summaryOf(stderr, names = []) {
  let said = String(stderr || "");
  for (const n of [...names].filter((x) => typeof x === "string" && x).sort((a, b) => b.length - a.length)) said = said.split(n).join("").split(n.replace(/[\x00-\x07\x0e-\x1f]/g, "?")).join("");
  const own = COLORED.test(said) ? OWN : /^/;
  const lines = said.split("\n").map((l) => ({ own: own.test(l), text: plain(l).replace(/\r+$/, "") }));
  const at = lines.map((l, i) => (l.own && SUMMARY.test(l.text) ? i : -1)).filter((i) => i >= 0);
  const block = [];
  for (let i = at.length ? at[at.length - 1] + 1 : lines.length; i < lines.length && (!lines[i].text.trim() || /^\s/.test(lines[i].text)); i++) block.push(lines[i].text);
  return block.join("\n");
}

// EBU R128 as ffmpeg's ebur128 meter reads it: integrated loudness (LUFS),
// loudness range (LU), true peak (dBTP) and sample peak (dBFS). `source` is
// raw interleaved floats in memory, a raw file of them (with `raw`, as the
// run's own work files are), or a media file, whatever its name. Mono is
// measured as it sounds from two speakers when `dualMono` is set.
// A media file's sound is read as soundFrom says, on the timeline with
// `timeline` (a video's, the start of its clock), and always through two
// ffmpegs, the first of which hands the sound on with none of the file's
// tags, and the second meters it: that one lists its input, and its lines
// are read for the summary, so no tag can stand in them (D29 of the v12
// decisions). Off the timeline it goes in WAV, with the rate, the channels
// and their layout the first writes (see soundFrom), and with `layout`,
// the layout ffprobe reads in the file, named to the meter where that
// header names none (see readSound), so the meter weighs each channel of
// a file of two as ffmpeg's meter on the file itself does, an LFE left
// out. The second sees one steady sound
// too: the meter is one filter in one graph, which ffmpeg builds anew
// where a file's sound changes its sample rate or channels part way, each
// graph's meter then summing up only its own part, as such a file was
// measured once read alone. A file ffmpeg cannot read, or will not open, is
// said so as every read of a file's sound says it (see readError), where
// the meter's failure gave ffmpeg's own closing words alone.
async function loudness(source, { channels = 1, rate = RATE, dualMono = false, filter: before = "", timeline = false, until = null, only = null, raw: rawFile = false, layout = "" } = {}) {
  const raw = typeof source !== "string" || rawFile;
  // framelog=verbose keeps the meter's line for every frame out of what
  // -v info prints, as quiet does; ffmpeg 4.4 and 5 know only info and
  // verbose.
  const meter = (head) => `${[head, before].filter(Boolean).join(",")}${head || before ? "," : ""}ebur128=peak=true+sample:framelog=verbose${dualMono && (channels === 1 || before) ? ":dualmono=true" : ""}`;
  let stderr;
  if (raw) ({ stderr } = await ffmpeg(["-v", "info", "-nostats", "-f", "f32le", "-ar", String(rate), "-ac", String(channels), "-i", typeof source === "string" ? source : "pipe:0", "-map", "0:a:0", "-af", meter(""), "-f", "null", "-"], { input: typeof source !== "string" ? source : null }));
  else {
    try {
      ({ stderr } = await readSound(source, { timeline, until, only, steady: true, level: ["-v", "info", "-nostats"], layout }, (head) => ["-af", meter(head), "-f", "null", "-"]));
    } catch (err) {
      throw (!err.pipe && readError(source, err)) || err;
    }
  }
  const summary = summaryOf(stderr, raw && typeof source === "string" ? [source] : []);
  const read = (re) => {
    const m = re.exec(summary);
    if (!m) throw new Error("ffmpeg's ebur128 meter printed no measurement");
    return /inf/.test(m[1]) ? -Infinity : Number(m[1]);
  };
  const integrated = read(/I:\s*(-?inf|-?[\d.]+)\s*LUFS/);
  return {
    integrated: integrated <= -70 ? -Infinity : integrated,
    range: read(/LRA:\s*(-?inf|-?[\d.]+)\s*LU/),
    samplePeak: read(/Sample peak:\s*\n\s*Peak:\s*(-?inf|-?[\d.]+)/),
    truePeak: read(/True peak:\s*\n\s*Peak:\s*(-?inf|-?[\d.]+)/),
  };
}

// Writes raw interleaved floats (in memory, from a raw file, or from an
// async generator) as a WAV: 24-bit, at `rate`. Mono goes out as the same
// sound on two channels when `stereo` is set. `comment` goes in the file's
// comment tag, which a copy of the file keeps.
async function writeWav(source, file, { channels = 1, rate = RATE, stereo = false, comment = "" } = {}) {
  const fromFile = typeof source === "string";
  const args = ["-v", "error", "-f", "f32le", "-ar", String(rate), "-ac", String(channels), "-i", fromFile ? source : "pipe:0"];
  if (stereo && channels === 1) args.push("-af", "pan=stereo|c0=c0|c1=c0");
  if (comment) args.push("-metadata", `comment=${comment}`);
  args.push("-c:a", "pcm_s24le", "-rf64", "auto", "-y", file);
  await ffmpeg(args, { input: fromFile ? null : source });
  wrote(file, "wav");
}

module.exports = { RATE, START_MOST, ANALYZE, INPUT, noTurn, frameClock, tracksSound, hearOnly, toStereo, averaged, MARK, markTail, markRead, TIMELINE, HOW, FFMPEG, FFPROBE, ready, ffmpeg, ffmpegStream, ffmpegPath, versionOf, ffprobePath, probe, soundGaps, soundFrom, readSound, soundStream, decode, decodeAll, loudness, writeWav, wrote, floatReader, readError, lastLine, ownLines, summaryOf, namesOf, firstSound, LAST_STANDS, eachPacket, twoFields, wholeFrames };
