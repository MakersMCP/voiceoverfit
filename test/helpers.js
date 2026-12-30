"use strict";

// Fixtures made by test/synth.js and ffmpeg in a temporary folder, one per
// test file, and helpers that read results back with ffmpeg and ffprobe.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const synth = require("./synth");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voiceoverfit-test-"));
process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));

const CLI = path.resolve(__dirname, "../skills/voiceoverfit/scripts/voiceoverfit.js");

// The options that take the word after them, as the kit's table has them.
const VALUED = new Set(["--cues", "--script", "--video", "--music", "--hit", "--length", "--lead", "--gap", "--max-speed", "--duck", "--video-sound", "--sound-tracks", "--words", "--fps", "--lufs", "--skip", "--max-pause", "--cut", "--keep", "--out"]);
// Those that add to the ones of their name before them.
const ADDED = new Set(["--cut", "--keep"]);
const SWITCHES = new Set(["--json", "--dry-run", "--no-clean"]);

// The parameters a command line gives, as the one JSON object --params
// takes: the command (clean or check as its first word, unless --cues makes
// that word a file's name, as the kit reads it), the voice files, each
// option by its flag's name without the dashes, a switch as true, and an
// option with no value as "", which the kit refuses in the same words.
function paramsOf(args) {
  const p = {};
  const voice = [];
  let i = 0;
  const fit = args.some((a) => a === "--cues" || a.startsWith("--cues="));
  if (["clean", "check"].includes(args[0]) && !fit) {
    p.command = args[0];
    i = 1;
  }
  const add = (name, value) => (p[name] = ADDED.has(`--${name}`) && p[name] ? [p[name], value].flat() : value);
  for (; i < args.length; i++) {
    const a = args[i];
    const eq = a.indexOf("=");
    if (a === "--") {
      voice.push(...args.slice(i + 1));
      break;
    } else if (a === "-h" || a === "--help") p.help = true;
    else if (a === "-v" || a === "--version") p.version = true;
    else if (SWITCHES.has(a)) p[a.slice(2)] = true;
    else if (a.startsWith("--") && eq > 0) add(a.slice(2, eq), a.slice(eq + 1));
    else if (VALUED.has(a)) add(a.slice(2), args[++i] === undefined ? "" : args[i]);
    else if (a.startsWith("--")) p[a.slice(2)] = true;
    else voice.push(a);
  }
  if (voice.length) p.voice = voice.length === 1 ? voice[0] : voice;
  return p;
}

// A run of the command line. One whose script is text goes as its
// parameters through --params -, as the command line takes a script as a
// file alone and makersmcp and an assistant give its text so.
function run(args, options = {}) {
  const at = args.findIndex((a, i) => (a === "--script" && /\n/.test(args[i + 1] || "")) || (a.startsWith("--script=") && /\n/.test(a)));
  if (at >= 0) return spawnSync(process.execPath, [CLI, "--params", "-"], { encoding: "utf8", cwd: dir, timeout: 300000, ...options, input: JSON.stringify(paramsOf(args)) });
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir, timeout: 300000, ...options });
}

// The tests' musicfit: the script, and the installed package whose bin runs
// it, which VOICEOVERFIT_MUSICFIT names for a run, as voiceoverfit runs only
// a musicfit package.
const FAKE_MUSICFIT = path.join(__dirname, "fixtures", "fake-musicfit.js");
const FAKE_PACKAGE = path.join(__dirname, "fixtures", "musicfit");
const musicfitEnv = (env = process.env, pkg = FAKE_PACKAGE) => ({ ...env, VOICEOVERFIT_MUSICFIT: pkg });
// What the tests' musicfit was given for a fit whose folder is `out`: the
// command line after its script, `argv`, and the `call` it read on its
// stdin, as it writes them on the second line of the FIT.md it leaves in
// music/.
const musicfitCall = (out) => JSON.parse(fs.readFileSync(path.join(out, "music", "FIT.md"), "utf8").split("\n")[1]);

// A musicfit package of the tests' own in `folder`: a package.json that
// names `name`, with `bin` as its musicfit script, and that bin, where it
// is a .js file in the folder, a script that runs `script` (by default the
// stand-in) in its process. voiceoverfit runs it where the name is musicfit
// and the bin lies inside the folder.
function fakePackage(folder, { name = "musicfit", bin = "musicfit.js", script = FAKE_MUSICFIT, version = "0.3.0" } = {}) {
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "package.json"), JSON.stringify({ name, version, bin: { musicfit: bin } }));
  const file = path.resolve(folder, bin);
  if (/\.js$/.test(bin) && !path.relative(folder, file).startsWith("..") && !fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `"use strict";\nrequire(${JSON.stringify(script)});\n`);
  }
  return folder;
}

// voiceoverfit installed as npm installs a package and its dependency, in
// an install tree of its own under the test's folder: <name>/node_modules/
// voiceoverfit, its scripts and package.json, and beside it <name>/
// node_modules/musicfit, a copy of the package folder `musicfit` names, by
// default the musicfit this repository installed. The CLI of that
// copy, which takes that musicfit as installed with it, as the kit runs a
// musicfit installed with it only where it is itself an installed package.
function installTree(name, musicfit = path.join(__dirname, "..", "node_modules", "musicfit")) {
  const modules = path.join(dir, name, "node_modules");
  const kit = path.join(modules, "voiceoverfit");
  fs.cpSync(path.join(__dirname, "..", "skills"), path.join(kit, "skills"), { recursive: true });
  fs.copyFileSync(path.join(__dirname, "..", "package.json"), path.join(kit, "package.json"));
  fs.cpSync(musicfit, path.join(modules, "musicfit"), { recursive: true, dereference: true });
  return path.join(kit, "skills", "voiceoverfit", "scripts", "voiceoverfit.js");
}

// A path as a run a report suggests gives it (see report's fromStart): from
// the folder the run was started in, `at`, the tests' own folder unless
// given, after ./, or after ../ where it leads out of that folder, and . for
// that folder itself.
function fromStart(file, at = dir) {
  const rel = path.relative(at, path.resolve(at, String(file)));
  return !rel ? "." : rel === ".." || rel.startsWith(`..${path.sep}`) ? rel : `.${path.sep}${rel}`;
}

// The parameters of a run a report suggests, a test's whole paths in them
// given as that report gives them, from the folder `at` (see fromStart):
// each member that names a file or a folder, and each voice of a list.
// Cues and a script given as text stay as they are.
function asGiven(object, at = dir) {
  const one = (v) => (typeof v === "string" && path.isAbsolute(v) ? fromStart(v, at) : v);
  const out = { ...object };
  for (const k of ["voice", "cues", "script", "video", "music", "words", "out"]) if (Object.hasOwn(out, k)) out[k] = Array.isArray(out[k]) ? out[k].map(one) : one(out[k]);
  return out;
}

// A run with its parameters as one JSON object on stdin.
function runParams(params, options = {}) {
  return spawnSync(process.execPath, [CLI, "--params", "-"], { encoding: "utf8", cwd: dir, timeout: 300000, ...options, input: typeof params === "string" ? params : JSON.stringify(params) });
}

// AAC by the coder ffmpeg took before 9.1: the one 9.1 takes by itself can code one
// frame for ever where a voice begins after silence, as it does in many a test's film.
function ffmpeg(args) {
  const named = args.flatMap((arg, i) => (arg === "aac" && args[i - 1] === "-c:a" ? [arg, "-aac_coder", "twoloop"] : [arg]));
  const r = spawnSync("ffmpeg", ["-v", "error", "-y", ...named], { encoding: "utf8", timeout: 120000 });
  assert.equal(r.status, 0, r.stderr);
}

// A speech-like take: spans of speech in a silent, noisy or humming room.
function take(name, { seconds = 12, spans = [[0.5, 2.6], [3.3, 5.8], [6.6, 8.1], [9.2, 11.4]], seed = 11, noise = 0, hum = 0, base = 50, rate = 48000, peak = 0.5, stereo = null, float = false, at = dir } = {}) {
  const file = path.join(at, name);
  let x = synth.voice(seconds, spans, { seed, peak, rate });
  if (noise) synth.addNoise(x, { level: noise, rate });
  if (hum) synth.addHum(x, { level: hum, base, rate });
  let channels = [x];
  if (stereo === "left") channels = [x, new Float32Array(x.length)];
  else if (stereo === "inverted") channels = [x, x.map((v) => -v)];
  else if (stereo === "both") channels = [x, x];
  synth.wav(file, channels, { rate, float });
  return file;
}

// The side data is asked for whole, which ffprobe 4.4 and 8 both take.
function probe(file) {
  const r = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_type,codec_name,sample_rate,channels,r_frame_rate,avg_frame_rate,width,height,duration:stream_side_data_list", "-of", "json", file], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const json = JSON.parse(r.stdout);
  const audio = json.streams.find((s) => s.codec_type === "audio");
  const video = json.streams.find((s) => s.codec_type === "video");
  return { duration: Number(json.format.duration), audio, video, rotation: video && video.side_data_list ? Number((video.side_data_list.find((d) => d.rotation !== undefined) || {}).rotation) : 0 };
}

// The first of several ways to say one thing that this ffmpeg takes: an
// option ffmpeg 8 has and 4.4 has not, or the other way round.
function ffmpegOneOf(...ways) {
  let last = null;
  for (const args of ways) {
    last = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { encoding: "utf8", timeout: 120000 });
    if (last.status === 0) return;
  }
  assert.equal(last.status, 0, last.stderr);
}

// Integrated loudness and true peak as ffmpeg's meter reads the file.
// framelog=verbose keeps the meter's frame lines out, in 4.4 as in 8.
function loud(file) {
  const r = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-i", file, "-af", "ebur128=peak=true:framelog=verbose", "-f", "null", "-"], { encoding: "utf8" });
  const s = r.stderr.slice(r.stderr.lastIndexOf("Integrated loudness:"));
  return { integrated: Number(/I:\s*(-?[\d.]+)/.exec(s)[1]), truePeak: Number(/Peak:\s*(-?[\d.]+|-inf)/.exec(s)[1]) };
}

// The integrated loudness of a stretch of a file, in seconds.
function loudOver(file, from, to) {
  const r = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-ss", String(from), "-t", String(to - from), "-i", file, "-af", "ebur128=framelog=verbose", "-f", "null", "-"], { encoding: "utf8" });
  const s = r.stderr.slice(r.stderr.lastIndexOf("Integrated loudness:"));
  return Number(/I:\s*(-?[\d.]+)/.exec(s)[1]);
}

// The first sound stream as mono floats at 48 kHz.
function decode(file) {
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "f32le", "pipe:1"], { maxBuffer: 1 << 30 });
  assert.equal(r.status, 0, String(r.stderr));
  return new Float32Array(r.stdout.buffer, r.stdout.byteOffset, r.stdout.length / 4);
}

// RMS in dBFS of a stretch, in seconds.
function rms(x, from, to) {
  const a = Math.round(from * 48000);
  const b = Math.min(x.length, Math.round(to * 48000));
  let e = 0;
  for (let i = a; i < b; i++) e += x[i] * x[i];
  return 10 * Math.log10(e / Math.max(1, b - a) + 1e-30);
}

function parseSrt(text) {
  const t = (s) => {
    const m = /(\d+):(\d+):(\d+)[,.](\d+)/.exec(s);
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
  };
  return text
    .trim()
    .split(/\n\n+/)
    .filter((b) => b.includes("-->"))
    .map((b) => {
      const lines = b.split("\n");
      const k = lines.findIndex((l) => l.includes("-->"));
      const [a, z] = lines[k].split("-->");
      return { start: t(a), end: t(z), text: lines.slice(k + 1).join("\n") };
    });
}

function read(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

// A PNG's text chunks, such as the Description a wave.png carries: the
// line its header shows.
function pngText(file) {
  const buf = fs.readFileSync(file);
  const out = {};
  for (let at = 8; at + 8 <= buf.length; ) {
    const length = buf.readUInt32BE(at);
    const type = buf.toString("latin1", at + 4, at + 8);
    if (type === "tEXt") {
      const data = buf.toString("latin1", at + 8, at + 8 + length);
      const nul = data.indexOf("\0");
      out[data.slice(0, nul)] = data.slice(nul + 1);
    }
    at += 12 + length;
  }
  return out;
}

// Text as a regular expression that matches it as it is.
const literal = (text) => new RegExp(String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

// A command as a POSIX shell takes it apart into words: what single quotes
// hold as it is, what double quotes hold with the backslash taken off
// before " $ ` \ and a line break, and a backslash elsewhere keeping the
// character after it.
function words(command) {
  const out = [];
  let word = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (/\s/.test(ch)) {
      if (word !== null) out.push(word);
      word = null;
      continue;
    }
    word = word === null ? "" : word;
    if (ch === "'") {
      const end = command.indexOf("'", i + 1);
      word += command.slice(i + 1, end);
      i = end;
    } else if (ch === '"') {
      for (i++; command[i] !== '"'; i++) {
        if (command[i] === "\\" && /["$`\\\n]/.test(command[i + 1])) i++;
        word += command[i];
      }
    } else if (ch === "\\") word += command[++i];
    else word += ch;
  }
  if (word !== null) out.push(word);
  return out;
}

// A folder of its own for a test whose paths have to hold none of the
// characters a stand-in reads in them: the hosted worker's guard refuses %
// in an argument, and a shell standing in for cmd.exe reads $, a backtick,
// a quote and a backslash. The test folder when its path holds none, else
// a new one in the nearest folder above it whose path holds none (a
// TMPDIR like /tmp/o'brien $x is the folder with them).
function plainDir(name) {
  const odd = /[%$`"'!\\]/;
  for (let at = dir; ; at = path.dirname(at)) {
    if (!odd.test(at)) {
      try {
        const made = at === dir ? path.join(dir, name) : fs.mkdtempSync(path.join(at, `voiceoverfit-${name}-`));
        fs.mkdirSync(made, { recursive: true });
        if (at !== dir) process.on("exit", () => fs.rmSync(made, { recursive: true, force: true }));
        return made;
      } catch {
        // Not writable: further up.
      }
    }
    if (path.dirname(at) === at) return path.join(dir, name);
  }
}

// A PNG's pixels, as the kit writes them (8-bit RGB): { width, height,
// at(x, y) } with at giving [r, g, b]. Every row's filter is undone.
function pngPixels(file) {
  const zlib = require("node:zlib");
  const buf = fs.readFileSync(file);
  let width = 0;
  let height = 0;
  const data = [];
  for (let at = 8; at + 8 <= buf.length; ) {
    const length = buf.readUInt32BE(at);
    const type = buf.toString("latin1", at + 4, at + 8);
    if (type === "IHDR") {
      width = buf.readUInt32BE(at + 8);
      height = buf.readUInt32BE(at + 12);
      assert.equal(buf[at + 16], 8);
      assert.equal(buf[at + 17], 2);
    }
    if (type === "IDAT") data.push(buf.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = zlib.inflateSync(Buffer.concat(data));
  const stride = width * 3;
  const px = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + 1 + x];
      const a = x >= 3 ? px[y * stride + x - 3] : 0;
      const b = y > 0 ? px[(y - 1) * stride + x] : 0;
      const c = x >= 3 && y > 0 ? px[(y - 1) * stride + x - 3] : 0;
      const p = a + b - c;
      const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      px[y * stride + x] = (v + [0, a, b, (a + b) >> 1, paeth][filter]) & 0xff;
    }
  }
  return { width, height, at: (x, y) => [px[y * stride + x * 3], px[y * stride + x * 3 + 1], px[y * stride + x * 3 + 2]] };
}

// A voiceoverfit report a test writes by hand, as a run writes its own:
// with the size and a hash of each file of its folder it lists or names
// (`sums`), and of itself, as JSON text to write as `name` in `at`. One
// that keeps none vouches for no file: check and clean read the track
// beside it as a take, and a run into its folder is refused (v7 round 2).
function vouched(at, name, report) {
  const { wholeSumOf } = require("../skills/voiceoverfit/scripts/lib/cues");
  const { sealOf } = require("../skills/voiceoverfit/scripts/lib/out");
  const named = [...(Array.isArray(report.files) ? report.files : []), report.file, report.mix, report.video && typeof report.video === "object" ? report.video.file : report.video];
  const sums = {};
  for (const n of named) {
    if (typeof n !== "string" || n === name || Object.hasOwn(sums, n)) continue;
    const sum = wholeSumOf(path.join(at, n));
    if (sum) sums[n] = sum;
  }
  const r = { ...report, sums };
  r.sums[name] = sealOf(r, name);
  return JSON.stringify(r, null, 2) + "\n";
}

// The tests' musicfit runs a run started that still run, by the process
// numbers they note in `file` as FAKE_MUSICFIT_PIDS names it, as ps gives
// them: [{ pid, pgid }]. musicfit's command line names nothing of the run's,
// as it takes its call on its stdin, so its own note tells it.
function fakeMusicfits(file) {
  let pids = [];
  try {
    pids = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map(Number);
  } catch {
    return [];
  }
  const found = [];
  for (const pid of pids) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(spawnSync("ps", ["-ww", "-o", "pid=,pgid=,stat=,args=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim());
    if (m && !m[3].startsWith("Z") && /musicfit/.test(m[4])) found.push({ pid: Number(m[1]), pgid: Number(m[2]) });
  }
  return found;
}

// launch-film's check of a finished video as VOICE.md and CHECK.md give it
// (see report's launchCheck): its own parameters, the film by its path from
// the folder the run was started in, `at`, the tests' own unless given.
const launchCheck = (film, more = {}, at = dir) => {
  const { params, LAUNCH_FILM } = require("../skills/voiceoverfit/scripts/lib/report");
  return `write ${params({ command: "check", film: fromStart(film, at), ...more })} to a new file and run \`npx -y ${LAUNCH_FILM} --params-once <that file>\` from the folder this run was started in`;
};

// A link `name` in the folder `project` that leads to `to` by folders in each
// other whose whole path is longer than the system takes, as an archive can
// bring: the system follows it, by the few letters of each link's target.
// Made by the folders' descriptors, so on Linux alone. With `inside`, `to`
// itself, copied, lies in the deepest of them. Gives back what removes the
// folders again, from the deepest up, as rm cannot name them.
function deepLink(project, name, to, { inside = false } = {}) {
  const each = "d".repeat(200);
  const at = (fd) => `/proc/self/fd/${fd}`;
  const held = [fs.openSync(project, "r")];
  for (let i = 0; i < 24; i++) {
    fs.mkdirSync(path.join(at(held[i]), each), { recursive: true });
    held.push(fs.openSync(path.join(at(held[i]), each), "r"));
  }
  const down = Array(12).fill(each).join("/");
  fs.symlinkSync(`${down}/${name}`, path.join(project, name));
  fs.symlinkSync(`${down}/${name}`, path.join(at(held[12]), name));
  if (inside) fs.cpSync(to, path.join(at(held[24]), name), { recursive: true });
  else fs.symlinkSync(to, path.join(at(held[24]), name));
  return () => {
    for (const fd of [held[24], held[12]]) fs.rmSync(path.join(at(fd), name), { recursive: true, force: true });
    for (let i = 23; i >= 0; i--) {
      try {
        fs.rmdirSync(path.join(at(held[i]), each));
      } catch (err) {
        // Another such link's.
        if (err.code !== "ENOTEMPTY") throw err;
      }
    }
    for (const fd of held) fs.closeSync(fd);
  };
}

// The skill as an assistant has it: SKILL.md, which it reads whole before
// its first run, and the files under references/ that SKILL.md sends it to,
// each by its path from the skill's folder.
const SKILL = path.join(__dirname, "..", "skills", "voiceoverfit");
const skillFiles = () => ["SKILL.md", ...fs.readdirSync(path.join(SKILL, "references")).sort().map((name) => `references/${name}`)];
// The text of all of them, for a test that asks what the skill says
// somewhere. A test of what an assistant knows before its first run, as how
// a run is called, reads SKILL.md alone.
const skillText = () => skillFiles().map((file) => fs.readFileSync(path.join(SKILL, file), "utf8")).join("\n");

module.exports = { deepLink, dir, CLI, run, runParams, paramsOf, fromStart, asGiven, launchCheck, FAKE_MUSICFIT, FAKE_PACKAGE, musicfitEnv, musicfitCall, fakeMusicfits, fakePackage, installTree, ffmpeg, ffmpegOneOf, take, probe, loud, loudOver, decode, rms, parseSrt, read, pngText, pngPixels, literal, words, plainDir, vouched, SKILL, skillFiles, skillText };
