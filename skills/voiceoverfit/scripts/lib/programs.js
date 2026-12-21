"use strict";

// The programs a run starts, ffmpeg and ffprobe: where each one is, and
// whether it starts and answers as itself, asked before any work. Of one
// that does not, a run says only what is certain: what is at its path, as
// a folder or a file this user may not run, else what the system said
// when it could not start it, or the first line the program printed and
// how it ended. That line is the program's own, and says in its words what
// is at fault: nothing here guesses which file of a chain it is.

const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { getSystemErrorMap } = require("node:util");
const { track, lookEnv, programEnv, DEFAULT_PATH } = require("./children");
const { programPath, placesOf, folders: pathFolders, isBare } = require("./program");

const WINDOWS = process.platform === "win32";

const exe = (name) => (WINDOWS ? `${name}.exe` : name);

// A name with no folder in it, which is looked up on PATH (program.js).
const bare = (value) => isBare(value);

// The system's words for an error, as "permission denied", else its code.
const worded = (err) => (getSystemErrorMap().get(err.errno) || [])[1] || err.code || String(err.message || err);

// How long a program may take to answer, in milliseconds: on a machine
// short of memory, with its swap full, ffmpeg 4.4 took more than 30
// seconds to say its version.
const LIMIT = 120_000;

// Whether a folder is there and this user may enter it, as a program run
// in it needs.
function enterable(folder) {
  try {
    fs.accessSync(folder, fs.constants.X_OK);
    return fs.statSync(folder).isDirectory();
  } catch {
    return false;
  }
}

// Every program a run starts by a name is looked for in PATH's absolute
// folders only, and started by the whole path found (program.js): never in
// the folder a program starts in, which Windows looks in first and which an
// empty entry of PATH, "." or any other relative entry stands for, as that
// folder can hold files downloaded from anywhere. Until 0.2.4 a relative
// entry was taken from the folder the run started in, so a program put
// there ran, and ps and taskkill were started by their bare names (see
// children.js). With no PATH at all, the system's default path is looked in
// (children.js lookEnv).

// The folders of PATH a name is looked for in, in order: its absolute ones.
const folders = () => pathFolders({ env: lookEnv() });

// The environment a kit this run starts is given, as musicfit: the one every
// program a run starts is given (children.js programEnv), PATH's absolute
// folders alone on its PATH, so a program the kit looks up by its name is
// never one in the folder it starts in, and `more` beside it.
const handedEnv = (more = {}) => ({ ...programEnv(), ...more });

// What keeps a relative path in a setting that names a program, as
// FFMPEG_PATH, from being one: the folder it is read from would be the one
// the program starts in (program.js programPath).
const RELATIVE = "a path from no folder in particular, as the folder a program starts in would read it: give its whole path, or a name on PATH";

// The file a path goes through as if it were a folder, as notes.txt in
// notes.txt/ffmpeg, or "".
function fileOnTheWay(file) {
  const parts = file.split(path.sep);
  for (let i = 2; i < parts.length; i++) {
    const part = parts.slice(0, i).join(path.sep);
    try {
      if (!fs.statSync(part).isDirectory()) return part;
    } catch {
      return "";
    }
  }
  return "";
}

// What keeps the system from running the file at a path, as far as can be
// told for certain before it runs: null when nothing does, else the words
// for it, and in `on` what the system does with such a file as it looks
// for a program on PATH. It "passes" over a folder, a link to nothing and
// a file this user may not run, to look in the next folder, and these are
// named when no program comes after them; it passes over nothing there
// and a folder this user may not enter "quietly", as these may hold no
// such program at all; and it "stops" at a path it cannot follow, as a
// loop of links.
function barred(file) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (err) {
    if (err.code === "ENOENT" || err.code === "ENOTDIR") {
      let link = false;
      try {
        link = fs.lstatSync(file).isSymbolicLink();
      } catch {
        // Nothing there at all.
      }
      if (link) return { on: "passes", words: "is a link to a file that is not there" };
      const through = err.code === "ENOTDIR" ? fileOnTheWay(file) : "";
      return { on: "quietly", words: through ? `where there is none, as ${through} is a file, not a folder` : "where there is none" };
    }
    if (err.code === "EACCES" || err.code === "EPERM") return { on: "quietly", words: "may not be run: permission denied" };
    if (err.code === "ELOOP") return { on: "stops", words: "goes through a loop of links" };
    return { on: "stops", words: `cannot be looked at: ${worded(err)}` };
  }
  if (stat.isDirectory()) return { on: "passes", words: "is a folder" };
  if (WINDOWS) return null;
  try {
    fs.accessSync(file, fs.constants.X_OK);
  } catch {
    return { on: "passes", words: (stat.mode & 0o111) === 0 ? "is not executable" : "may not be run: permission denied" };
  }
  return null;
}

// What `file` did when run with `args`, given `limit` milliseconds: { code,
// signal, stdout, stderr }, { late: true } when it gave no answer in that
// time and was stopped, or { err } when the system did not start it. What
// it printed is kept up to `cap` bytes. It starts in `cwd` where given, else
// in the run's own folder, with `env`, by default the one every program a
// run starts is given (children.js programEnv).
function ask(file, args, { limit = LIMIT, cap = 1 << 16, cwd = undefined, env = programEnv() } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = track(spawn(file, args, { stdio: ["ignore", "pipe", "pipe"], env, ...(cwd ? { cwd } : {}) }));
    } catch (err) {
      resolve({ err });
      return;
    }
    let timer = null;
    let done = false;
    const end = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(result);
    };
    // A start that fails gives its error before the close.
    child.on("error", (err) => end({ err }));
    // With no file descriptor left Node makes no pipes, and says why a
    // moment later.
    if (!child.stdout || !child.stderr) return;
    const said = { stdout: [], stderr: [] };
    let size = 0;
    for (const name of ["stdout", "stderr"]) {
      child[name].on("data", (chunk) => {
        if (size >= cap) return;
        said[name].push(chunk);
        size += chunk.length;
      });
    }
    // A program that hands its output on to one that goes on running may
    // never close it, so the answer is not waited for past the limit.
    timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Gone already.
      }
      child.stdout.destroy();
      child.stderr.destroy();
      end({ late: true });
    }, limit);
    child.on("close", (code, signal) => end({ code, signal, stdout: Buffer.concat(said.stdout).toString("utf8"), stderr: Buffer.concat(said.stderr).toString("utf8") }));
  });
}

// A line a program printed, in quotes, as it printed it, with its control
// characters written out, as \r or \x1b. A line longer than 200 characters
// keeps its first 120 and its last 80, as its end most often says why.
function quoted(line) {
  const chars = Array.from(String(line)).map((c) => {
    if (c === "\t") return "\\t";
    if (c === "\r") return "\\r";
    if (!/[\p{Cc}\p{Cf}]/u.test(c)) return c;
    const n = c.codePointAt(0);
    return n < 0x100 ? `\\x${n.toString(16).padStart(2, "0")}` : `\\u${n.toString(16).padStart(4, "0")}`;
  });
  const shown = chars.length > 200 ? [...chars.slice(0, 120), "...", ...chars.slice(-80)] : chars;
  return `"${shown.join("")}"`;
}

// The first line with anything in it of what a program printed, or null.
const firstLine = (text) =>
  String(text || "")
    .split(/\r?\n/)
    .find((line) => line.trim()) || null;

// The first line a program printed on its output as it printed it, an
// empty one too, or null where it printed nothing there.
const lineOne = (text) => (String(text || "") ? String(text).split(/\r?\n/)[0] : null);

// What a program asked its version printed on its output before the line
// that answers, where it answered on a later line: a wrapper's own words,
// which would go into every sound or report a run reads through that
// output, or, for a program whose output is read from its first byte
// (`exact`), an empty line too. null where the answer is the first line it
// printed there, or where it gave no answer.
function before(r, answers, exact = false) {
  const lines = String(r.stdout || "").split(/\r?\n/).filter((line) => exact || line.trim());
  const at = lines.findIndex((line) => answers(line));
  return at > 0 ? lines[0] : null;
}

// What a program that ran did, where it did not answer: the first line it
// printed on its error output, where a program says what is wrong, else on
// its output, and how it ended. ffmpeg and ffprobe give their versions on
// their output, so a program that ended well and printed on its error
// output alone is said to.
function happened(r) {
  const line = firstLine(r.stderr);
  if (line && r.code === 0 && !firstLine(r.stdout)) return `it printed ${quoted(line)} on its error output, nothing on its output, and exited with 0`;
  const ended = r.signal ? `was stopped by ${r.signal}` : `exited with ${r.code}`;
  const said = line || firstLine(r.stdout);
  if (said) return `it printed ${quoted(said)} and ${ended}`;
  return r.signal ? `it was stopped by ${r.signal}` : `it printed nothing and exited with ${r.code}`;
}

// The first line of a file that starts with #!, which names the program
// the system starts the file with, or null.
function bangLine(file) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
    const bytes = Buffer.alloc(256);
    const got = bytes.subarray(0, fs.readSync(fd, bytes, 0, bytes.length, 0));
    if (got.indexOf("#!") !== 0) return null;
    const end = got.indexOf(10);
    return got.subarray(0, end < 0 ? got.length : end).toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

// What the system said when it did not start a file the checks found
// nothing wrong with. It says ENOENT of a file that is there when an
// interpreter or a loader the file needs is not, so a script's first
// line, which names its interpreter, is shown with it.
function unstartable(file, err) {
  if (["ENOEXEC", "EFTYPE", "EBADARCH"].includes(err.code)) return "it is not a program this system can run";
  const line = bangLine(file);
  const first = line === null ? "" : `; its first line is ${quoted(line)}`;
  if (err.code === "ENOENT") return `the system could not start it, as an interpreter or a loader it needs is not there${first}`;
  return `the system could not start it: ${worded(err)}${first}`;
}

// The errors that say the system is short of something to start a program
// with, not that the program is wrong: what it is short of, and what to do.
const SHORT = {
  EMFILE: "too many open files. Raise the limit on open files (ulimit -n) and run it again",
  ENFILE: "the system has too many files open. Run it again once fewer are",
  EAGAIN: "the system starts no more processes for now. Run it again once fewer are running",
  ENOMEM: "not enough memory. Free some and run it again",
  E2BIG: "its environment is too large. Run it with fewer or shorter environment variables",
};

// The errors a start fails with that the system passes over, as glibc's
// execvp does, to try the next folder of PATH: a file that is not there or
// may not be run, or one whose interpreter or loader is not there.
const PASSED = new Set(["ENOENT", "EACCES", "ENOTDIR", "ESTALE", "ENODEV", "ETIMEDOUT"]);

// The error for a program the system could not start for want of something
// it is short of, as open files: no fault of the program's.
const short = (name, err) => Object.assign(new Error(`voiceoverfit could not start ${name}: ${SHORT[err.code]}.`), { unusable: true });

// The error for a program a run checked before any work that the system
// did not start during the work, `name` being what messages call it: what
// the system is short of, or its words, never its code alone.
function startFailure(file, err, name = path.basename(file).replace(/\.exe$/i, "")) {
  if (Object.hasOwn(SHORT, err.code)) return short(name, err);
  return Object.assign(new Error(`voiceoverfit could not start ${name}, ${file}, again: ${worded(err)}. Check that it is still there and may be run, and run voiceoverfit again.`), { unusable: true });
}

// A program a run looks for, as ffmpeg.js gives it: { name, variable, args,
// answers, names, first, none, advice }. `name` is what messages call it,
// `variable` the one that names it, `args` what asks its version and
// `answers(line)` whether the first line it printed on its output then
// answers as it does, after it exited with 0. `names` are its names on
// PATH. Where the variable is not set, `first()` gives places looked at
// before PATH, each { file, name, where, next }, of which the first that is
// there is taken. `none` is the message when there is none, and `advice`
// the sentence that ends one about a program the run cannot use:
// `variable` for one the variable names, `next` for ffprobe next to ffmpeg,
// and `found` for the others.

// Where a run found a program, in words that name its place and say what
// happened there.
function placed(place, words) {
  if (place.variable && !bare(place.value)) return `${place.variable} points to ${place.file}, ${words.startsWith("where ") ? words : `which ${words}`}`;
  if (place.variable) return `${place.variable} names ${place.value}, found on PATH at ${place.file}, which ${words}`;
  return `the ${place.name} ${place.where}, ${place.file}, ${words}`;
}

// The error for a program a run cannot use: a refusal before any work,
// exit code 2, as for an argument the run refuses (kit-lessons 7.23), where
// it ended with 1, which makersmcp reads as a run that began its work. One
// the system was short of something to start, or that gave no answer in
// time, may run on another try, and ends with 1.
const REFUSED = { unusable: true, exitCode: 2 };
function unusable(spec, place, words) {
  const advice = place.variable ? spec.advice.variable : place.next ? spec.advice.next : spec.advice.found;
  return Object.assign(new Error(`voiceoverfit needs ${spec.name}, and ${placed(place, words)}. ${advice}`), REFUSED);
}

// Whether what a program did when asked its version answers as `spec`:
// the first line it printed on its output is its answer, and for one whose
// output is read from its first byte (`exact`, ffmpeg's sound), the first
// line as it printed it, an empty one too. A wrapper that prints a line of
// its own there first, before the program it runs, puts that line into
// every sound a run reads from it, as the first samples or the first bytes
// of ffprobe's JSON, which an empty line before it leaves as it is; what it
// prints on its error output is passed over.
const answered = (spec, r) => !r.err && !r.late && r.code === 0 && !r.signal && spec.answers((spec.exact ? lineOne(r.stdout) : firstLine(r.stdout)) || "");

// The places in turn: what keeps each from running, then what it did when
// asked its version. The first that answers is { found: place, stdout }. A
// place `alone`, the one a variable or a place before PATH gives, is the
// only one, and what is wrong with it is said. Of places on PATH, the
// system's search passes over some (see barred() and PASSED), and the first
// of those is given as `passed`; at any other the search stops, with what
// is wrong there. One that gives no answer in time may be the program on a
// machine short of memory as well as one that is not, so nothing more is
// said of it than that.
async function walk(spec, places, limit, { alone = false } = {}) {
  let passed = null;
  for (const place of places) {
    let seen = barred(place.file);
    if (!seen) {
      const r = await ask(place.file, spec.args, { limit });
      if (r.err && Object.hasOwn(SHORT, r.err.code)) throw short(spec.name, r.err);
      if (r.late) throw Object.assign(new Error(`voiceoverfit could not check ${spec.name}, ${place.file}: it gave no answer in ${limit / 1000} s when asked its version, as on a machine short of memory. Run voiceoverfit again.`), { unusable: true });
      if (answered(spec, r)) return { found: place, stdout: r.stdout };
      // A file taken away or changed since it was looked at is said to be
      // what it is now.
      if (r.err) seen = barred(place.file) || { on: PASSED.has(r.err.code) ? "passes" : "stops", words: `did not run as ${spec.name}: ${unstartable(place.file, r.err)}` };
      else if (r.code === 0 && !r.signal && before(r, spec.answers, spec.exact) !== null) {
        const line = before(r, spec.answers, spec.exact);
        seen = { on: "stops", words: `printed ${line.trim() ? quoted(line) : "an empty line"} on its output before its version: that line would go into everything voiceoverfit reads from it` };
      }
      else seen = { on: "stops", words: `did not run as ${spec.name}: ${happened(r)}` };
    }
    if (alone || seen.on === "stops") throw unusable(spec, place, seen.words);
    if (seen.on === "passes" && !passed) passed = { place, words: seen.words };
  }
  return { passed };
}

// The places a program is looked for on PATH by a name: that name in each of
// PATH's absolute folders, on Windows with the endings of PATHEXT the system
// starts without a shell, .com and .exe. An ffmpeg.cmd or an ffmpeg.bat,
// which Node starts through a shell alone, in a folder before ffmpeg.exe's
// would stop a run whose FFMPEG_PATH is ffmpeg, where 0.2.3 found the .exe.
// A name given with such an ending is looked for as it is, and a run says
// what is wrong with what it finds.
const places = (name) => placesOf(name, { env: lookEnv() }).filter((file) => process.platform !== "win32" || /\.(com|exe)$/i.test(file) || path.win32.basename(file) === name);

// The places a program is looked for on PATH, by each of its names.
function onPathPlaces(spec, value) {
  const names = value ? [value] : spec.names;
  const named = value ? { variable: spec.variable, value } : {};
  return names.flatMap((name) => places(name).map((file) => ({ file, name, where: "on PATH", ...named })));
}

// The program a run uses, found and asked its version before any work, as
// { file, stdout, place }: the whole path its variable gives, as it is, or
// the first program by the name it gives in PATH's absolute folders that
// the system would start, a relative path in it refused; with the variable
// unset, the first of the places before PATH that is there, else the first
// in PATH's absolute folders. It is taken only when it exits with 0 and its
// answer is one `spec` takes; otherwise the run stops before any work, with
// what is wrong with it, what the system said or what it printed (see
// unusable()), and when there is none, with `spec.none`.
async function find(spec, limit = LIMIT) {
  const value = process.env[spec.variable] || "";
  const through = async (places, options) => {
    const { found, stdout, passed } = await walk(spec, places, limit, options);
    return found ? { file: found.file, stdout, place: found } : { passed };
  };
  if (value && !bare(value)) {
    const set = programPath(value, { env: lookEnv() });
    if (set.relative) throw Object.assign(new Error(`voiceoverfit needs ${spec.name}, and ${spec.variable} is ${value}, ${RELATIVE}. ${spec.advice.variable}`), REFUSED);
    return through([{ file: set.file, variable: spec.variable, value }], { alone: true });
  }
  if (!value) {
    const first = (spec.first ? spec.first() : []).find((place) => fs.existsSync(place.file));
    if (first) return through([first], { alone: true });
  }
  const result = await through(onPathPlaces(spec, value));
  if (result.file) return result;
  if (result.passed) throw unusable(spec, result.passed.place, result.passed.words);
  if (value) throw Object.assign(new Error(`voiceoverfit needs ${spec.name}, and ${spec.variable} names ${value}, which is not on PATH. ${spec.advice.variable}`), REFUSED);
  throw Object.assign(new Error(spec.none), REFUSED);
}

module.exports = { REFUSED, exe, places, enterable, quoted, happened, unstartable, find, ask, startFailure, worded, folders, lookEnv, handedEnv, firstLine, LIMIT, DEFAULT_PATH, RELATIVE };
