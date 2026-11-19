"use strict";

// The music goes through musicfit: it fits the original track to the
// video's length and ducks it under voice.wav (musicfit --voice), so the
// ducking stays in one place and the track is fitted once. musicfit is a
// script, run with this node: the one --musicfit names, else
// VOICEOVERFIT_MUSICFIT, as the path of its scripts/musicfit.js or of an
// installed musicfit that leads to it; else the musicfit installed with
// voiceoverfit, its one dependency; else a musicfit on PATH. Nothing runs
// through a shell, nothing is split on spaces, and nothing is fetched while
// a run works: with none of them, --music is refused before any work.

const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const children = require("./children");
const programs = require("./programs");
const { ArgumentError, readRegular, notFile } = require("./errors");

const WINDOWS = process.platform === "win32";
const SCRIPT = /\.(c?js|mjs)$/i;
const BATCH = /\.(cmd|bat)$/i;

function onPath(name) {
  for (const dir of String(process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    const file = path.join(dir, name);
    try {
      if (!WINDOWS) fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch {
      // Not here.
    }
  }
  return null;
}

// npm puts a package's .cmd next to its node_modules folder.
function scriptBehind(cmd) {
  const script = path.join(path.dirname(cmd), "node_modules", "musicfit", "skills", "musicfit", "scripts", "musicfit.js");
  return fs.existsSync(script) ? script : null;
}

// The script a file given for musicfit leads to: itself when it is a
// JavaScript file, the file it links to (npm's link to musicfit.js), or, on
// Windows, the script behind npm's musicfit.cmd. Null for anything else, a
// program of another kind or a shell script, which is not run.
function scriptAt(file) {
  const full = path.resolve(file);
  if (SCRIPT.test(full)) return full;
  let real = null;
  try {
    real = fs.realpathSync(full);
  } catch {
    return null;
  }
  if (SCRIPT.test(real)) return real;
  return WINDOWS && BATCH.test(full) ? scriptBehind(full) : null;
}

// The script of the musicfit package in `folder`: the one its package.json
// names as musicfit's, where it is a JavaScript file that is there. Null
// for a folder that holds no such package.
function packageScript(folder) {
  let meta = null;
  try {
    meta = JSON.parse(readRegular(path.join(folder, "package.json")));
  } catch {
    return null;
  }
  const bin = meta && (typeof meta.bin === "string" && meta.name === "musicfit" ? meta.bin : meta.bin && typeof meta.bin === "object" ? meta.bin.musicfit : null);
  const script = typeof bin === "string" ? path.join(folder, bin) : null;
  return script && SCRIPT.test(script) && fs.existsSync(script) ? script : null;
}

// The musicfit installed with voiceoverfit, found as Node finds a package
// from here: in voiceoverfit's own node_modules, or in the one npm put it in
// beside voiceoverfit. Its script is the one its package.json names.
function installed() {
  for (const dir of require.resolve.paths("musicfit") || []) {
    const script = packageScript(path.join(dir, "musicfit"));
    if (script) return script;
  }
  return null;
}

// The command to run, as [program, ...arguments]: this node and musicfit's
// script. A value that names no file, or a file that leads to no script, is
// told now, before any work, by the name the value came from.
function commands(given = "") {
  const from = given ? "--musicfit" : "VOICEOVERFIT_MUSICFIT";
  const raw = String(given || process.env.VOICEOVERFIT_MUSICFIT || "").trim();
  if (raw) {
    let stat = null;
    try {
      stat = fs.statSync(raw);
    } catch {
      stat = null;
    }
    const takes = "takes the path of musicfit's scripts/musicfit.js, or of an installed musicfit that leads to it";
    // An installed musicfit's package folder: the script its package.json names.
    if (stat && stat.isDirectory()) {
      const script = packageScript(path.resolve(raw));
      if (script) return [[process.execPath, script]];
      throw new ArgumentError(`${from} ${raw} is a folder that holds no musicfit package; give the path of its skills/musicfit/scripts/musicfit.js`);
    }
    const file = Boolean(stat && stat.isFile());
    // What is there and is no file, a named pipe say, is named as what it
    // is, as every other file a run reads by its name is, where it was
    // called no such file (v10 round).
    if (stat && !file) throw new ArgumentError(`${from} ${raw} is ${notFile(stat)}, not a file`);
    if (!file) throw new ArgumentError(`${from} ${raw}: no such file${/\s/.test(raw) && !fs.existsSync(raw) ? `; it ${takes}, not a command` : ""}`);
    const script = scriptAt(raw);
    if (!script) throw new ArgumentError(`${from} ${raw}: no script of musicfit's; it ${takes}`);
    return [[process.execPath, script]];
  }
  const own = installed();
  if (own) return [[process.execPath, own]];
  const found = onPath(WINDOWS ? "musicfit.cmd" : "musicfit");
  const script = found ? scriptAt(found) : null;
  if (script) return [[process.execPath, script]];
  throw new ArgumentError(`--music runs musicfit, and none is installed${found ? `: ${found} on PATH leads to no script of musicfit's` : ""}. ${HOW}`);
}

const HOW = "Install musicfit (npm install -g musicfit), or give --musicfit (or VOICEOVERFIT_MUSICFIT) the path of its scripts/musicfit.js.";

// Where the musicfit a run uses came from, in words a report can carry to
// whoever reads it, with no path of this machine's in them.
function whence(given = "") {
  if (given) return "given with --musicfit";
  if (String(process.env.VOICEOVERFIT_MUSICFIT || "").trim()) return "given with VOICEOVERFIT_MUSICFIT";
  return installed() ? "installed with voiceoverfit" : "found on PATH";
}

function describe(cmd) {
  return cmd.map((p) => (p === process.execPath ? "node" : p)).join(" ");
}

// musicfit runs in the process group the run is in: a supervisor that
// stops the group (makersmcp's, a terminal's Ctrl-C) stops it too, and one
// that keeps only the groups of the jobs still running (the hosted worker's
// sweep) leaves it alone. A run that is stopped stops it, and what it
// started under it, by their process numbers (see children.js).
function start(cmd, args) {
  return spawn(cmd[0], [...cmd.slice(1), ...args], { stdio: ["ignore", "pipe", "pipe"] });
}

// The name of the signal a process ended by: given, or as a shell gives
// it in an exit code of 128 and its number (a program whose own child was
// killed may exit with 137).
function signalOf(code, signal) {
  if (signal) return signal;
  if (!(code > 128 && code < 160)) return null;
  const name = Object.entries(require("node:os").constants.signals).find(([, n]) => n === code - 128);
  return name ? name[0] : null;
}

// Whether the ffmpeg in use has framelog=quiet for its loudness meter,
// which musicfit 0.1.2 and older ask for: FFmpeg added it in 6.0, so 4.4
// (Ubuntu 22.04's) and 5 (Debian 12's) have none. A newer musicfit asks for
// framelog=verbose, which they have.
const quiet = new Map();
async function meterTakesQuiet() {
  const { ffmpeg, ffmpegPath } = require("./ffmpeg");
  const program = ffmpegPath();
  if (!quiet.has(program)) {
    try {
      const { stdout } = await ffmpeg(["-h", "filter=ebur128"]);
      quiet.set(program, /^\s*quiet\s/m.test(stdout.toString("utf8")));
    } catch {
      return true;
    }
  }
  return quiet.get(program);
}

const QUIET = "asks ffmpeg's loudness meter for framelog=quiet, which FFmpeg added in 6.0 (4.4 and 5 have none)";

// Whether the musicfit a command runs asks the meter for framelog=quiet, as
// musicfit 0.1.2 and older do: by the lib/audio.js next to its script, else
// by the version it gives. { needs: true, false, or null when it cannot be
// told; version }.
function needsQuiet(cmd) {
  const script = cmd[1];
  try {
    return { needs: /framelog=quiet/.test(fs.readFileSync(path.join(path.dirname(script), "lib", "audio.js"), "utf8")), version: null };
  } catch {
    // Not musicfit's own folder: its version says.
  }
  const { spawnSync } = require("node:child_process");
  let said = "";
  try {
    const r = spawnSync(cmd[0], [...cmd.slice(1), "--version"], { encoding: "utf8", timeout: 30000 });
    said = r.status === 0 ? String(r.stdout || "") : "";
  } catch {
    said = "";
  }
  const m = /^\s*v?(\d+)\.(\d+)\.(\d+)/m.exec(said);
  if (!m) return { needs: null, version: null };
  const [a, b, c] = m.slice(1).map(Number);
  return { needs: a === 0 && (b === 0 || (b === 1 && c <= 2)), version: `${a}.${b}.${c}` };
}

// Refused before any work when the musicfit that would run asks the ffmpeg
// in use for what it does not have. The ffmpeg is asked first: one of 6.0
// or newer runs any musicfit.
async function musicfitRuns(given = "") {
  if (await meterTakesQuiet()) return;
  const [cmd] = commands(given);
  const { needs, version } = needsQuiet(cmd);
  if (needs !== true) return;
  const { ffmpegPath, versionOf } = require("./ffmpeg");
  const ff = versionOf(ffmpegPath());
  throw new ArgumentError(`--music runs musicfit${version ? ` ${version}` : ""} (${describe(cmd)}), and that musicfit ${QUIET}: this ffmpeg${ff ? ` (${ff})` : ""} has none. Give --music with ffmpeg 6 or newer (FFMPEG_PATH picks it) or a musicfit newer than 0.1.2 (--musicfit picks it), or leave it out and put the music under the video afterwards.`);
}

// Runs musicfit on the track with the voice; resolves the folder it wrote.
// A musicfit that fails on an ffmpeg with no framelog=quiet, and that was
// not found to need none, may have failed on that, and is said to.
async function runMusicfit(track, options) {
  try {
    return await fitMusic(track, options);
  } catch (err) {
    if (err.musicfit && !(await meterTakesQuiet()) && needsQuiet(commands(options.command)[0]).needs !== false) err.message += `. musicfit 0.1.2 and older ${QUIET}, so with them --music needs ffmpeg 6 or newer.`;
    throw err;
  }
}

async function fitMusic(track, { voice, length, lufs, fps, duck, hit, dir, command, log = () => {} }) {
  const [cmd] = commands(command);
  // musicfit takes a frame rate of 1 to 240, which it counts its own frame
  // numbers at, as a fit does (any other is left to musicfit's default), and
  // fits a track to 1 second or more: a timeline under a second gets a
  // second of music, which the mix cuts to the timeline.
  const args = [path.resolve(track), "--length", Math.max(1, length).toFixed(3), "--voice", voice, "--lufs", String(lufs), ...(fps >= 1 && fps <= 240 ? ["--fps", String(fps)] : []), "--duck", String(duck), "--out", dir];
  if (hit !== undefined && hit !== null) args.push("--hit", hit.toFixed(3));
  log(`Fitting the music with ${describe(cmd)}`);
  await new Promise((resolve, reject) => {
    let child;
    try {
      child = children.track(start(cmd, args), { tree: true });
    } catch (err) {
      reject(new Error(`musicfit could not be started (${err.message}). ${HOW}`));
      return;
    }
    let said = "";
    // musicfit's progress lines are passed on as they come, whole. A line
    // that starts "musicfit:" is its error, the last thing it says that
    // matters: what comes after it (its usage) is not passed on.
    let partial = "";
    let done = false;
    const pass = (line) => {
      const text = line.trim();
      if (!text || done) return;
      if (/^musicfit:/.test(text)) done = true;
      log(`  musicfit: ${text.replace(/^musicfit:\s*/, "")}`);
    };
    child.stdout.on("data", (d) => (said = (said + d).slice(-4000)));
    child.stderr.on("data", (d) => {
      said = (said + d).slice(-4000);
      const lines = (partial + d).split("\n");
      partial = lines.pop();
      lines.forEach(pass);
    });
    child.stderr.on("end", () => pass(partial));
    child.on("error", (err) => reject(new Error(`musicfit could not be started (${err.code === "ENOENT" ? `${cmd[0]} was not found` : err.message}). ${HOW}`)));
    child.on("close", (code, signal) => {
      if (code === 0 && fs.existsSync(path.join(dir, "mix.wav"))) return resolve();
      // Stopped from outside: its last progress line is not why.
      const stopped = signalOf(code, signal);
      if (stopped) return reject(new Error(`musicfit was stopped (${stopped}) before it had fitted the music`));
      const why = said.trim().split("\n").filter(Boolean).filter((l) => /musicfit:/.test(l)).pop() || said.trim().split("\n").filter(Boolean).pop() || `exit ${code}`;
      reject(Object.assign(new Error(`musicfit failed: ${why.replace(/^musicfit:\s*/, "").replace(/[.!\s]+$/, "")}`), { musicfit: true }));
    });
  });
  let cues = null;
  try {
    cues = JSON.parse(fs.readFileSync(path.join(dir, "cues.json"), "utf8"));
  } catch {
    // An older musicfit; the files are what matter.
  }
  // Its version as its own cues.json gives it, and where it came from: the
  // command, with its path, is for the run's log alone.
  return { dir, cues, version: cues && typeof cues.musicfit === "string" ? cues.musicfit : null, from: whence(command) };
}

// The musicfit --music runs, asked its version with this node before any
// work, as ffmpeg is (see programs): one that does not answer with a
// version, exiting with 0, stops the run with where it was found and the
// first line it printed and how it ended, or what the system said. One
// that gives no answer in time may be musicfit on a machine short of
// memory as well as a script that is not, so nothing more is said of it.
async function musicfitReady(given = "", limit = programs.LIMIT) {
  const [cmd] = commands(given);
  const script = cmd[1];
  const from = given ? "--musicfit" : String(process.env.VOICEOVERFIT_MUSICFIT || "").trim() ? "VOICEOVERFIT_MUSICFIT" : null;
  const where = from ? `${from} points to ${script}, which` : `the musicfit ${script === installed() ? "installed with voiceoverfit" : "on PATH"}, ${script},`;
  const r = await programs.ask(cmd[0], [...cmd.slice(1), "--version"], { limit });
  if (r.err) throw programs.startFailure(cmd[0], r.err, "node");
  if (r.late) throw Object.assign(new Error(`voiceoverfit could not check musicfit, ${script}: it gave no answer in ${limit / 1000} s when asked its version, as on a machine short of memory. Run voiceoverfit again.`), { unusable: true });
  // Its version is the first line it prints on its output.
  if (r.code === 0 && !r.signal && /^\s*v?\d+\.\d+\.\d+/.test(programs.firstLine(r.stdout) || "")) return;
  throw Object.assign(new Error(`voiceoverfit needs musicfit for --music, and ${where} did not run as musicfit: ${programs.happened(r)}. ${HOW}`), programs.REFUSED);
}

module.exports = { runMusicfit, musicfitRuns, musicfitReady, commands, describe, whence, scriptBehind };
