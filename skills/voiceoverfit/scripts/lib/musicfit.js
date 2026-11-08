"use strict";

// The music goes through musicfit: it fits the original track to the
// video's length and ducks it under voice.wav (musicfit --voice), so the
// ducking stays in one place and the track is fitted once. The musicfit run
// is the one given (a command, or the path of its scripts/musicfit.js),
// else VOICEOVERFIT_MUSICFIT, else musicfit on PATH, else npx musicfit@latest.
//
// On Windows the musicfit on PATH and npx are .cmd files, which Node starts
// only through a shell, so the script behind each is run with node instead
// when it can be found.

const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const children = require("./children");
const { ArgumentError } = require("./errors");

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

function npx() {
  if (!WINDOWS) return ["npx"];
  // npx is npm's npx-cli.js, next to node.exe in a Windows install.
  const cli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npx-cli.js");
  return fs.existsSync(cli) ? [process.execPath, cli] : ["npx.cmd"];
}

// A program as a command line names it: a path, or a name looked up on PATH,
// on Windows with the endings PATHEXT gives unless it has one of them
// already, as cmd.exe looks one up: a file of the bare name (the shell
// script Node puts next to npx.cmd for Git Bash) is no program there.
function program(name) {
  if (/[\\/]/.test(name)) return fs.existsSync(name) && fs.statSync(name).isFile() ? name : null;
  const pathext = String(process.env.PATHEXT || ".EXE;.CMD;.BAT").split(";").filter(Boolean);
  const ends = WINDOWS ? (pathext.some((e) => name.toLowerCase().endsWith(e.toLowerCase())) ? [""] : pathext) : [""];
  for (const end of ends) {
    const found = onPath(name + end);
    if (found) return found;
  }
  return null;
}

// A program PATH gave on Windows, as Node can start it: Node starts only
// .exe and .com files without a shell, so npm's .cmd for musicfit runs as
// the script behind it, and its npx as npm's npx-cli.js next to it, with
// this node; any other .cmd or .bat runs through cmd.exe (see start), by
// the path that was found, and anything else as it is.
function startable(found) {
  if (!BATCH.test(found)) return [found];
  const script = scriptBehind(found);
  if (script) return [process.execPath, script];
  const cli = path.join(path.dirname(found), "node_modules", "npm", "bin", "npx-cli.js");
  if (/^npx\.cmd$/i.test(path.basename(found)) && fs.existsSync(cli)) return [process.execPath, cli];
  return [found];
}

// The command to run, as [program, ...arguments]. A value that names a
// file is one argument, spaces and all; a .js file runs with this node. A
// value with spaces that names no file is a command, like "node
// /opt/musicfit/scripts/musicfit.js". What is not there is told now,
// before any work, by the name the value came from.
function commands(given = "") {
  const from = given ? "--musicfit" : "VOICEOVERFIT_MUSICFIT";
  const raw = String(given || process.env.VOICEOVERFIT_MUSICFIT || "").trim();
  if (raw) {
    const asFile = fs.existsSync(raw) && fs.statSync(raw).isFile();
    if (SCRIPT.test(raw) && (asFile || !/\s/.test(raw))) {
      if (!asFile) throw new ArgumentError(`${from} ${raw}: no such file`);
      return [[process.execPath, path.resolve(raw)]];
    }
    if (asFile) {
      const script = WINDOWS && BATCH.test(raw) ? scriptBehind(path.resolve(raw)) : null;
      return [script ? [process.execPath, script] : [path.resolve(raw)]];
    }
    if (/[\\/]/.test(raw) && !/\s/.test(raw)) throw new ArgumentError(`${from} ${raw}: no such file`);
    const words = raw.split(/\s+/).filter(Boolean);
    // A script's path in a folder with a space in its name, mistyped, is a
    // file that is not there, not a command whose first word is missing.
    const found = program(words[0]);
    if (!found && SCRIPT.test(raw) && /[\\/]/.test(raw)) throw new ArgumentError(`${from} ${raw}: no such file`);
    if (!found) throw new ArgumentError(`${from} ${raw}: ${/[\\/]/.test(words[0]) ? `${words[0]} is not there` : `${words[0]} is not on PATH`}`);
    return [WINDOWS ? [...startable(found), ...words.slice(1)] : words];
  }
  const installed = onPath(WINDOWS ? "musicfit.cmd" : "musicfit");
  if (installed) {
    const script = WINDOWS ? scriptBehind(installed) : null;
    return [script ? [process.execPath, script] : [installed]];
  }
  return [[...npx(), "-y", "musicfit@latest"]];
}

const HOW = "Install musicfit (npm install -g musicfit), or point VOICEOVERFIT_MUSICFIT (or --musicfit) at its scripts/musicfit.js.";

function describe(cmd) {
  return cmd.map((p) => (p === process.execPath ? "node" : p)).join(" ");
}

// A .cmd file runs only through cmd.exe, which takes one line: each
// argument is quoted for it, and Node puts the line in the quotes cmd.exe
// /s takes off.
const quoted = (arg) => `"${String(arg).replace(/"/g, '""')}"`;

// musicfit runs in the process group the run is in: a supervisor that
// stops the group (makersmcp's, a terminal's Ctrl-C) stops it too, and one
// that keeps only the groups of the jobs still running (the hosted worker's
// sweep) leaves it alone. A run that is stopped stops it, and what npx
// started under it, by their process numbers (see children.js).
function start(cmd, args) {
  if (WINDOWS && BATCH.test(cmd[0])) {
    const line = [cmd[0], ...cmd.slice(1), ...args].map(quoted).join(" ");
    return spawn(line, { shell: true, stdio: ["ignore", "pipe", "pipe"] });
  }
  return spawn(cmd[0], [...cmd.slice(1), ...args], { stdio: ["ignore", "pipe", "pipe"] });
}

// The name of the signal a process ended by: given, or as a shell gives
// it in an exit code of 128 and its number (npx running a musicfit that
// was killed exits with 137).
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

// The script a musicfit command runs, when it can be told: the .js file it
// names, or the one its program is a link to (npm's link to musicfit.js).
function scriptOf(cmd) {
  const named = cmd.find((part, i) => i > 0 && SCRIPT.test(part) && fs.existsSync(part));
  if (named) return named;
  try {
    const real = fs.realpathSync(cmd[0]);
    return SCRIPT.test(real) ? real : null;
  } catch {
    return null;
  }
}

// Whether the musicfit a command runs asks the meter for framelog=quiet, as
// musicfit 0.1.2 and older do: by the lib/audio.js next to its script, else
// by the version it gives, which npx gives only once it has fetched it, and
// which `fetch` lets it. { needs: true, false, or null when it cannot be
// told; version }.
function needsQuiet(cmd, { fetch = true } = {}) {
  const script = scriptOf(cmd);
  if (script) {
    try {
      return { needs: /framelog=quiet/.test(fs.readFileSync(path.join(path.dirname(script), "lib", "audio.js"), "utf8")), version: null };
    } catch {
      // Not musicfit's own folder: its version says.
    }
  }
  const npx = cmd.some((part) => /^musicfit@/.test(part));
  if (npx && !fetch) return { needs: null, version: null };
  const { spawnSync } = require("node:child_process");
  const args = [...cmd.slice(1), "--version"];
  let said = "";
  try {
    const r = WINDOWS && BATCH.test(cmd[0]) ? spawnSync([cmd[0], ...args].map(quoted).join(" "), { shell: true, encoding: "utf8", timeout: npx ? 300000 : 30000 }) : spawnSync(cmd[0], args, { encoding: "utf8", timeout: npx ? 300000 : 30000 });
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
// or newer runs any musicfit. Returns what can be told only once npx has
// fetched musicfit, which a dry run (`fetch` off) leaves for later, or null.
async function musicfitRuns(given = "", { fetch = true } = {}) {
  if (await meterTakesQuiet()) return null;
  const [cmd] = commands(given);
  const { needs, version } = needsQuiet(cmd, { fetch });
  if (needs === false) return null;
  if (needs === null) return fetch ? null : `whether the musicfit that ${describe(cmd)} fetches runs on this ffmpeg, which has no framelog=quiet, once it is fetched`;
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
    if (err.musicfit && !(await meterTakesQuiet()) && needsQuiet(commands(options.command)[0], { fetch: false }).needs !== false) err.message += `. musicfit 0.1.2 and older ${QUIET}, so with them --music needs ffmpeg 6 or newer.`;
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
      const npm = /^npm (?:error|ERR!) .+/m.exec(said);
      if (npm) return reject(new Error(`musicfit could not be fetched (${npm[0].trim()}). ${HOW}`));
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
  return { dir, cues, command: describe(cmd) };
}

module.exports = { runMusicfit, musicfitRuns, commands, describe, scriptBehind };
