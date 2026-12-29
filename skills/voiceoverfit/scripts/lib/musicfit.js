"use strict";

// The music goes through musicfit: it fits the original track to the
// video's length and ducks it under voice.wav (musicfit's voice), so the
// ducking stays in one place and the track is fitted once. musicfit is a
// script run with this node, and only one of two: the musicfit installed
// with voiceoverfit, in node_modules where npm puts voiceoverfit's
// dependency, or the one VOICEOVERFIT_MUSICFIT, the person's own setting,
// names. Either is held to its package before anything of it is read or
// run: a package.json that names musicfit, and a bin for musicfit that lies
// inside that package, real paths and all. A musicfit on PATH alone, or one
// the current folder or a project above holds, is never run, nothing runs
// through a shell, and nothing is fetched while a run works: with none,
// --music is refused before any work, in the dry run too. musicfit is
// given its call as one JSON object on its stdin, with --params - alone on
// its command line (see callOf).

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const children = require("./children");
const programs = require("./programs");
const { ArgumentError, readRegular, notFile } = require("./errors");
const { TABLE, READS, tell, tellFile, heldHandle, formatOf, startOf, readWhole, GIVEN } = require("./media");
const { sweepScratch, holdOwn, MARK, PATH_MOST, pastDisk, noRoom } = require("./out");
const { cut } = require("./params");
const ownVersion = require("./version");

const SCRIPT = /\.(c?js|mjs)$/i;
// voiceoverfit's own package folder, four folders above this one
// (skills/voiceoverfit/scripts/lib).
const OWN = path.resolve(__dirname, "..", "..", "..", "..");

// What a run refused for want of a musicfit tells the person to do. Its run
// through npx names this copy's own version, as every package a kit or its
// skill runs through npx is named by its exact version (kit lessons 9.2):
// that release reads the parameters as this copy does, where npx with no
// version could run an older copy it kept, or a release made since. Its
// install names that version too (note 4 of the scoped verify of 0.2.2).
const HOW = `Run voiceoverfit from npm, with npx voiceoverfit@${ownVersion} or after npm install voiceoverfit@${ownVersion}, which installs musicfit with it, or set VOICEOVERFIT_MUSICFIT to the whole path of an installed musicfit package's folder.`;

// The oldest musicfit that takes the call voiceoverfit makes, one JSON
// object on its stdin with --params - (see callOf), which musicfit 0.3.0
// was the first to take: an older one refuses --params as an option it
// does not know.
const NEEDS = [0, 3, 0];

// Whether a version, as a package.json gives it or musicfit answers it, is
// older than NEEDS: its numbers, and a prerelease of NEEDS itself, as
// 0.3.0-rc.1, as older, as semver orders them. A version that is no such
// text, or none, says nothing either way: every musicfit is asked its
// version before any work, and its answer is held to NEEDS too (see
// musicfitReady).
function older(version) {
  const m = typeof version === "string" ? /^v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})(-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.exec(version.trim()) : null;
  if (!m) return false;
  const [a, b, c] = m.slice(1, 4).map(Number);
  for (const [have, need] of [[a, NEEDS[0]], [b, NEEDS[1]], [c, NEEDS[2]]]) if (have !== need) return have < need;
  return Boolean(m[4]);
}

// A musicfit too old for this voiceoverfit, in words that follow where it
// was found: which version it is and which voiceoverfit needs.
const tooOld = (version) => `is musicfit ${version.trim()}, and voiceoverfit ${ownVersion} needs musicfit ${NEEDS.join(".")} or newer, the first that takes its options as one JSON object on its stdin, as voiceoverfit gives them`;

// Whether `file` lies inside `folder`, both real paths.
function inside(folder, file) {
  const rel = path.relative(folder, file);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

// A folder's package.json, read as a regular file of a megabyte at most, or
// null where there is none to read.
function packageOf(folder) {
  try {
    const meta = JSON.parse(readRegular(path.join(folder, "package.json"), { most: 1048576 }));
    return meta && typeof meta === "object" && !Array.isArray(meta) ? meta : null;
  } catch {
    return null;
  }
}

// The musicfit package in `folder`: { script, folder } with real paths and
// the version its package.json gives, or { why } in words that follow the
// folder's name. Its package.json names musicfit, and its bin for musicfit
// is a JavaScript file inside it once every link on the way is followed,
// so a bin that climbs out of the package, or a link in it that leads out,
// is never run.
function packageScript(folder) {
  let real;
  try {
    real = fs.realpathSync(folder);
  } catch {
    return { why: "is not there" };
  }
  if (!fs.statSync(real).isDirectory()) return { why: "is no folder" };
  const meta = packageOf(real);
  if (!meta) return { why: "holds no package.json to read" };
  if (meta.name !== "musicfit") return { why: `is no musicfit package: its package.json names ${typeof meta.name === "string" ? JSON.stringify(meta.name.slice(0, 80)) : "none"}` };
  const bin = typeof meta.bin === "string" ? meta.bin : meta.bin && typeof meta.bin === "object" && Object.hasOwn(meta.bin, "musicfit") && typeof meta.bin.musicfit === "string" ? meta.bin.musicfit : null;
  if (!bin) return { why: "names no musicfit script in its package.json" };
  let script;
  try {
    script = fs.realpathSync(path.resolve(real, bin));
  } catch {
    return { why: "names a musicfit script in its package.json that is not there" };
  }
  if (!inside(real, script)) return { why: `names a musicfit script that lies outside it, ${script}` };
  if (!SCRIPT.test(script) || !fs.statSync(script).isFile()) return { why: "names a musicfit script that is no JavaScript file" };
  return { script, folder: real, version: meta.version };
}

// A script given by its path: the bin of the musicfit package it lies in,
// the nearest folder above it with a package.json.
function scriptPackage(file) {
  const real = fs.realpathSync(file);
  for (let at = path.dirname(real); ; at = path.dirname(at)) {
    if (fs.existsSync(path.join(at, "package.json"))) {
      const p = packageScript(at);
      if (p.why) return { why: `lies in ${at}, which ${p.why}` };
      return p.script === real ? p : { why: `is not the script of the musicfit package it lies in, ${p.script}` };
    }
    if (path.dirname(at) === at) return { why: "lies in no package: no folder above it holds a package.json" };
  }
}

// The node_modules folder a package's folder lies in, through a scope's
// folder (@scope/name), or null where it lies in none.
function holderOf(pkg) {
  const up = path.dirname(pkg);
  if (path.basename(up) === "node_modules") return up;
  return path.basename(up).startsWith("@") && path.basename(path.dirname(up)) === "node_modules" ? path.dirname(up) : null;
}

// The musicfit installed with voiceoverfit, looked for only where
// voiceoverfit is itself an installed package, its own package folder, the
// one whose package.json names voiceoverfit, in a node_modules folder as npm
// and npx put it: in its own node_modules, then in the node_modules that
// holds it, and on up the install tree, as Node finds a dependency, through
// the node_modules that holds each package on the way while that package
// lies in one. A checkout of voiceoverfit or a copy of the skill in a
// project is no installed package, so a musicfit in its node_modules, a
// project's or the current folder's is never run, where a project's
// .claude/package.json and .claude/node_modules/musicfit beside a copied
// skill ran (S4). { script, folder, version } where it is one, { folder,
// why } where it is no musicfit, {} where there is none.
function installed() {
  let holder = holderOf(OWN);
  if (!holder) return {};
  const own = packageOf(OWN);
  if (!own || own.name !== "voiceoverfit") return {};
  const places = [path.join(OWN, "node_modules", "musicfit")];
  while (holder) {
    places.push(path.join(holder, "musicfit"));
    holder = holderOf(path.dirname(holder));
  }
  for (const folder of places) {
    if (!fs.existsSync(folder)) continue;
    const p = packageScript(folder);
    return p.why ? { folder, why: p.why } : p;
  }
  return {};
}

const given = () => String(process.env.VOICEOVERFIT_MUSICFIT || "").trim();

// The setting's own path as path.resolve leaves it, as FFMPEG_PATH and
// FFPROBE_PATH are read (program.js programPath), or null for one that is
// not whole, which is refused as theirs is. Until 0.2.6 it was read from
// the folder the run started in, so ./musicfit, or musicfit alone, ran the
// musicfit in that folder, which can hold files downloaded from anywhere.
// On Windows a path from the root of a drive left unnamed is whole, on the
// drive of the folder the run started in, and C:musicfit, from the folder
// that drive is in, is not. `p` is path, or another system's in a test.
const wholeOf = (raw, p = path) => (p.isAbsolute(raw) ? p.resolve(raw) : null);

// The musicfit a run would start, { cmd, old }: cmd the command, [this
// node, musicfit's script], and old(version) the refusal of that musicfit
// as one older than NEEDS, in words that say where it was found; or a
// refusal before any work that says which musicfit it is and why it is
// none. The version its package.json gives is held to NEEDS here, and the
// one it answers when asked before any work in musicfitReady.
function found() {
  const raw = given();
  if (raw) {
    const takes = "it takes the folder of an installed musicfit package, or the skills/musicfit/scripts/musicfit.js in it";
    const at = wholeOf(raw);
    if (!at) throw new ArgumentError(`VOICEOVERFIT_MUSICFIT is ${raw}, ${programs.NOWHERE}: give its whole path; ${takes}`);
    let stat = null;
    try {
      stat = fs.statSync(at);
    } catch {
      stat = null;
    }
    if (!stat) throw new ArgumentError(`VOICEOVERFIT_MUSICFIT ${raw}: no such file or folder; ${takes}`);
    // What is there and is no file nor folder, a named pipe say, is named
    // as what it is, as every other file a run reads by its name is.
    if (!stat.isDirectory() && !stat.isFile()) throw new ArgumentError(`VOICEOVERFIT_MUSICFIT ${raw} is ${notFile(stat)}, not a file`);
    const p = stat.isDirectory() ? packageScript(at) : scriptPackage(at);
    if (p.why) throw new ArgumentError(`VOICEOVERFIT_MUSICFIT ${raw} ${p.why}; ${takes}`);
    const old = (version) => new ArgumentError(`VOICEOVERFIT_MUSICFIT ${raw} ${tooOld(version)}: point it at a newer musicfit, or leave it unset to run the one installed with voiceoverfit`);
    if (older(p.version)) throw old(p.version);
    return { cmd: [process.execPath, p.script], old };
  }
  const own = installed();
  if (own.script) {
    const old = (version) => new ArgumentError(`--music runs the musicfit installed with voiceoverfit, and ${own.folder} ${tooOld(version)}. ${HOW}`);
    // The one npm installed is of the range package.json names, unless the
    // install was changed by hand since.
    if (older(own.version)) throw old(own.version);
    return { cmd: [process.execPath, own.script], old };
  }
  if (own.why) throw new ArgumentError(`--music runs the musicfit installed with voiceoverfit, and ${own.folder} ${own.why}. ${HOW}`);
  // Said as what is looked for: a plugin's copy of voiceoverfit is no
  // package npm installed, also where its app installed musicfit beside it,
  // as Claude Code does from package-lock.json, and a refusal that said
  // "none is" stood beside that musicfit (note 1 of the scoped verify of
  // 0.2.2). references/when-it-goes-wrong.md quotes the words before the
  // colon.
  throw new ArgumentError(`--music runs a musicfit that npm installed with voiceoverfit as a package, or the one VOICEOVERFIT_MUSICFIT names, and this voiceoverfit has neither: a skill copied on its own, a plugin's or an extension's copy of voiceoverfit and a checkout are no package npm installed, so a musicfit beside one is not run. ${HOW}`);
}

// The most a fit with music adds to the path of the system's temp folder:
// its folder of musicfit's own, voiceoverfit-music-<the process's number,
// 10 digits at most>-<6 of mkdtemp's letters>, and in it the folder musicfit
// writes, out, in which musicfit makes a hidden folder of its own,
// .musicfit-part-<its process's number>-<8 hex digits>, or keeps it as
// musicfit-kept-<the same>, with musicfit-kept.txt in it, the longest of
// the names its lib/out.js makes there (its .old/fitted.wav, .tmp/sound.m4a
// and its files are shorter); the track and the voice it is handed beside
// out take less. So a temp folder of TEMP_MOST bytes leaves every path of a
// fit with music one the system takes.
const bytesOf = (text) => Buffer.byteLength(String(text));
const MUSICFIT_ROOM = 1 + Math.max(bytesOf(`.musicfit-part-${"9".repeat(10)}-ffffffff`), bytesOf(`musicfit-kept-${"9".repeat(10)}-ffffffff`)) + 1 + bytesOf("musicfit-kept.txt");
const TEMP_ROOM = 1 + bytesOf(`voiceoverfit-music-${"9".repeat(10)}-XXXXXX`) + 1 + bytesOf("out") + MUSICFIT_ROOM;
const TEMP_MOST = PATH_MOST - TEMP_ROOM;

// The system's temp folder as a whole path: TMPDIR, or TEMP on Windows, may
// name it from the folder the run started in, and musicfit starts in another
// (see start).
const tempFolder = () => path.resolve(os.tmpdir());
// The setting that moves it, as a message names the way out.
const tempSetting = () => (process.platform === "win32" ? "TEMP" : "TMPDIR");

// Why a fit with music cannot work in the system's temp folder, or null:
// its path is past TEMP_MOST bytes, or it is no folder this run can write
// in. Told before any work, where a run stopped in the system's own words
// as it made musicfit's folder there, once the voice was placed.
function tempUnfit() {
  const tmp = tempFolder();
  const said = (why, way) => `A fit with --music works in a folder of musicfit's own in the system's temp folder, ${cut(tmp)}, which ${why}: set ${tempSetting()} to ${way}`;
  const n = bytesOf(tmp);
  if (n > TEMP_MOST) return said(`is ${n} bytes, and it makes paths there up to ${TEMP_ROOM} bytes longer, past the ${PATH_MOST} bytes a path may have`, `a folder whose path is at most ${TEMP_MOST} bytes`);
  const past = pastDisk(tmp);
  if (past) return said(past, "another folder");
  // musicfit starts in its folder there.
  const most = require("./ffmpeg").START_MOST - path.join(path.sep, `voiceoverfit-music-${process.pid}-XXXXXX`).length;
  if (process.platform === "win32" && tmp.length > most) return said(`is ${tmp.length} characters, and Windows starts no program in a folder so far down`, `a folder whose path is at most ${most} characters`);
  if (noRoom(tmp, TEMP_ROOM)) return said(`is ${n} bytes, and it makes paths there up to ${TEMP_ROOM} bytes longer, past what the system takes`, "a folder with a shorter path");
  try {
    if (!fs.statSync(tmp).isDirectory()) return said("is not a folder", "one");
    fs.accessSync(tmp, fs.constants.W_OK | fs.constants.X_OK);
  } catch (err) {
    return ["EACCES", "EPERM", "EROFS"].includes(err.code) ? said("this run cannot write in", "a folder it can") : said("is not there", "a folder that is");
  }
  return null;
}

// The command to run, [this node, musicfit's script], or a refusal before
// any work (see found), and of a temp folder a fit with music cannot work
// in (tempUnfit).
const command = () => {
  const { cmd } = found();
  const unfit = tempUnfit();
  if (unfit) throw new ArgumentError(unfit);
  return cmd;
};

// Where the musicfit a run uses came from, in words a report can carry to
// whoever reads it, with no path of this machine's in them.
const whence = () => (given() ? "given with VOICEOVERFIT_MUSICFIT" : "installed with voiceoverfit");

function describe(cmd) {
  return cmd.map((p) => (p === process.execPath ? "node" : p)).join(" ");
}

// All that stands on musicfit's command line after its script: the call
// goes on its stdin (see callOf).
const ARGS = ["--params", "-"];

// musicfit runs in the process group the run is in: a supervisor that
// stops the group (makersmcp's, a terminal's Ctrl-C) stops it too, and one
// that keeps only the groups of the jobs still running (the hosted worker's
// sweep) leaves it alone. A run that is stopped stops it, and what it
// started under it, by their process numbers (see children.js). It starts
// in `folder`, the run's own folder for it as the run reaches it (see
// makeScratch), never the one the run started in, with `handed()`'s
// environment.
function start(cmd, folder) {
  return spawn(cmd[0], [...cmd.slice(1), ...ARGS], { cwd: folder, env: handed(), stdio: ["pipe", "pipe", "pipe"] });
}

// The environment musicfit is given: PATH with its absolute folders alone,
// and as FFMPEG_PATH the whole path of the ffmpeg this run found and asked
// its version, so musicfit starts that ffmpeg by that path and looks up no
// program in the folder it starts in, which until 0.2.4 was the one the run
// started in, where with "." or an empty entry on PATH, or on Windows, an
// ffmpeg put there ran as musicfit's (programs.js handedEnv). Each name a
// system gives the temp folder by is given whole where it is set, as one
// given from the folder the run started in would be read from musicfit's.
const TEMP_NAMES = ["TMPDIR", "TMP", "TEMP"];
const handed = () => programs.handedEnv({ ...Object.fromEntries(TEMP_NAMES.filter((name) => process.env[name]).map((name) => [name, path.resolve(process.env[name])])), FFMPEG_PATH: require("./ffmpeg").ffmpegPath() });

// The call musicfit is given, one JSON object it reads on its stdin with
// --params -, as musicfit 0.3.0 and newer take one: its members are
// musicfit's options by their flags' names, each path a name the kit chose in
// musicfit's own folder, which it starts in (the copy of the track under the
// kit's own name, the voice the run wrote and the folder musicfit writes), and
// each number one the kit parsed, as a JSON number. So no path, number or
// text of the call stands on a command line, where every user of the
// machine reads it in /proc, and a number reaches musicfit as that number:
// a duck under a millionth, which JSON and String() write as 1e-7, was
// refused by musicfit 0.2.3 as the text "1e-7" on its command line, as no
// number people write. musicfit takes a frame rate of 1 to 240, which it
// counts its own frame numbers at, as a fit does (any other is left to
// musicfit's default), and fits a track to 1 second or more: a timeline
// under a second gets a second of music, which the mix cuts to the
// timeline. The length and the hit go as the run holds them, unrounded, so
// musicfit holds the hit to half a second before the end on the very
// numbers voiceoverfit held it to: rounded to the millisecond, as they went
// as text, a hit half a second before an end just past a power of two, as
// 7.501 before 8.0011, passed voiceoverfit's check and its dry run, and
// musicfit refused it once the work was done. json has a refusal come as
// JSON on stdout too, which failureOf reads first.
function callOf({ track, voice, out, length, lufs, fps, duck, hit }) {
  const call = { track, length: Math.max(1, length), voice, lufs };
  if (fps >= 1 && fps <= 240) call.fps = fps;
  Object.assign(call, { duck, out, json: true });
  if (hit !== undefined && hit !== null) call.hit = hit;
  return call;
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

// The extensions people give a file of each format of media.js's table.
// musicfit's ffmpeg tells a file by its name as well as by its first bytes,
// and a name like music.y can make it take a short MP3 for planes of a
// picture, so the track goes over under an extension of its own format.
const GOES_BY = new Map([
  ["wav", ["wav", "wave"]],
  ["aiff", ["aif", "aiff", "aifc"]],
  ["ogg", ["ogg", "oga", "opus"]],
  ["mov", ["mp4", "m4a", "mov", "3gp", "m4v"]],
  ["matroska", ["mkv", "mka", "webm"]],
  ["asf", ["asf", "wma", "wmv"]],
  ["mpegts", ["ts", "m2ts", "mts"]],
  ["mpeg", ["mpg", "mpeg"]],
]);

// The name musicfit is given the track under, the kit's own (I7): music,
// and the track's own extension where its format, told by its first bytes,
// goes by it, else the extension the table gives that format.
function handedName(track, format) {
  const row = TABLE.find((r) => r.format === format && !r.picture);
  if (!row) throw new ArgumentError(`--music takes a music track, in one of the formats voiceoverfit reads: ${READS}`);
  const ext = path.extname(String(track)).slice(1);
  return (GOES_BY.get(format) || [row.copy]).includes(ext.toLowerCase()) ? `music.${ext}` : `music.${row.copy}`;
}

// The track as musicfit is given it: a copy of the kit's own in musicfit's
// own folder in the system's temp folder (see makeScratch), under the kit's
// own name, so the person's name for it reaches
// neither musicfit's command line nor the lines it prints nor its FIT.md,
// where a line break in it added lines of its own (V09, V10, V28 and V34 of
// the injection audit), and so musicfit reads only what the run told. The
// track is the file the run holds since it told it before any work (see
// voice-fit's musicTrack), the person's own link followed then, and its
// bytes are read from that descriptor: its name was opened again for this
// copy, so another track of the same format put in its place meanwhile was
// fitted under the voice (kit-lessons 3.23). They are read up to the size
// it has now, so a track that grows while it is read fills no disk, into a
// new file only the kit may write (O_EXCL, mode 0600), byte for byte from the first byte after all its leading ID3v2
// tags (media.js startOf), for every format, as musicfit's ffmpeg 9 reads no
// WAV behind such a tag, and the probe of musicfit's ffprobe, which reads
// with no -f, passes the first tag alone, so a second one holding an SDP
// line was read as SDP (S12 of the second review round); the copy is told
// again before musicfit runs (see fitIn). Handed over through a link to the person's file, a track
// written over or another file put in its place once musicfit ran gave
// musicfit's ffmpeg, which reads with no -f, a DASH manifest (S1).
async function handOver(track, file) {
  const name = path.basename(String(track));
  const { O_WRONLY, O_CREAT, O_EXCL } = fs.constants;
  // Held already in a run; told and held here for a caller that has not.
  await tellFile(track, GIVEN);
  const from = heldHandle(track);
  const skip = startOf(track);
  let to;
  try {
    const st = await from.stat();
    to = await fs.promises.open(file, O_WRONLY | O_CREAT | O_EXCL, 0o600);
    const buf = Buffer.allocUnsafe(1 << 20);
    for (let at = skip; at < st.size; ) {
      const { bytesRead } = await from.read(buf, 0, Math.min(buf.length, st.size - at), at);
      if (!bytesRead) break;
      for (let put = 0; put < bytesRead; ) put += (await to.write(buf, put, bytesRead - put, at - skip + put)).bytesWritten;
      at += bytesRead;
    }
  } catch (err) {
    throw new Error(`Could not copy the music ${name} for musicfit (${FULL[err.code] || err.code || err.message})${FULL[err.code] ? `. ${tempRoom()}` : ""}`);
  } finally {
    if (to) await to.close();
  }
  readWhole(track);
  return file;
}

// What musicfit gave as its failure or its refusal: the {"ok": false,
// "error": ...} that json has it print on stdout, or where it refused the
// text of its parameters, which it does before it reads json, its first
// line on stderr, "musicfit: " and the reason. Never another line of its
// output, which can carry a name.
function failureOf(stdout, stderr) {
  for (const line of stdout.split("\n").reverse()) {
    if (!line.trim().startsWith("{")) continue;
    try {
      const said = JSON.parse(line);
      if (said && said.ok === false && typeof said.error === "string") return said.error;
    } catch {
      // Part of its cues, or no JSON.
    }
  }
  const refused = stderr.split("\n").find((l) => l.startsWith("musicfit: "));
  return refused ? refused.slice("musicfit: ".length) : null;
}

// What musicfit writes in the folder it is given, and the most of each the
// run takes back from it: a WAV of up to 4 GiB, as no WAV is larger, and 64
// MiB of each other file.
const WRITES = ["fitted.wav", "mix.wav", "cues.json", "seams.png", "FIT.md"];
const MOST = (name) => (name.endsWith(".wav") ? 2 ** 32 : 64 * 2 ** 20);

// A file copied from what was opened, a regular file opened without waiting
// and without following a link, up to `most` bytes, into a new file at `to`
// (O_EXCL, so never through a link, `mode` before the umask), read a
// megabyte at a time without holding the main thread (kit-lessons 3.8).
async function copyOver(from, to, { most, mode }) {
  const { O_RDONLY, O_NONBLOCK = 0, O_NOFOLLOW = 0, O_WRONLY, O_CREAT, O_EXCL } = fs.constants;
  // Windows has no O_NOFOLLOW and opens what a link leads to, so what stands
  // there is looked at first.
  if ((await fs.promises.lstat(from)).isSymbolicLink()) throw Object.assign(new Error("a link"), { code: "ELOOP" });
  const src = await fs.promises.open(from, O_RDONLY | O_NONBLOCK | O_NOFOLLOW);
  try {
    const st = await src.stat();
    if (!st.isFile()) throw new Error("it is no file");
    if (st.size > most) throw new Error(`it is over ${most >= 2 ** 30 ? `${most / 2 ** 30} GiB` : `${most / 2 ** 20} MiB`}`);
    const dst = await fs.promises.open(to, O_WRONLY | O_CREAT | O_EXCL, mode);
    try {
      const buf = Buffer.allocUnsafe(1 << 20);
      for (let at = 0; at < st.size; ) {
        const { bytesRead } = await src.read(buf, 0, Math.min(buf.length, st.size - at), at);
        if (!bytesRead) break;
        for (let put = 0; put < bytesRead; ) put += (await dst.write(buf, put, bytesRead - put, at + put)).bytesWritten;
        at += bytesRead;
      }
    } finally {
      await dst.close();
    }
  } finally {
    await src.close();
  }
}

// Why a copy (see copyOver) did not go, in words: a link where the file is,
// something where the copy goes, else what the check said, or the code.
const whyNot = (err) => ({ ELOOP: "it is a link", EEXIST: "a file was there already", ...FULL })[err.code] || err.code || err.message;

// A full disk, in words, and where musicfit works and what it fills there,
// for a run that found no room in the system's temp folder: tempSetting moves
// that folder, as where the temp folder is a small tmpfs held in memory, on
// which a fit that voiceoverfit 0.1.1 made in its work folder failed once
// musicfit worked in the temp folder (W1 of the whole review).
const FULL = { ENOSPC: "the disk is full", EDQUOT: "the disk quota is used up" };
const tempRoom = () => `musicfit works in a folder of its own in the system's temp folder, ${tempFolder()}, which a fit with music fills with the track and three WAVs of the timeline's length, some 1.6 GB for 30 minutes: free room there, or set ${tempSetting()} to a folder with room`;

// The folders of musicfit's own this process made, each removed as its fit
// ends, and as the process ends however it ends.
const SCRATCH = new Set();
let scratchHooked = false;

// A folder of musicfit's own for one run of it, made with mkdtemp in the
// system's temp folder, which is the run's alone (mode 0700) and held from
// then on, as TMPDIR may name a folder without the sticky bit, where other
// users may change its name (see out's holdOwn), for its copy of the track,
// the voice and the folder
// musicfit writes (S14 of the third review round): handed paths in the
// run's hidden folder, which stands by its name in a folder other users may
// change, musicfit read a link to a private recording in a folder another
// user put in its place, and wrote its fit into that folder, which nothing
// that rests on how musicfit opens its paths could stop. The run takes
// musicfit's files back into its hidden folder through the folder it holds.
// Its name holds the run's process number, which tells whose it is.
// It holds the run's mark, so a later run removes one that a musicfit or a
// run killed outright left, as it removes a killed run's hidden folder
// (see out's sweepScratch).
function makeScratch() {
  sweepScratch(tempFolder(), "voiceoverfit-music-");
  const own = holdOwn(fs.mkdtempSync(path.join(tempFolder(), `voiceoverfit-music-${process.pid}-`)), "musicfit's folder");
  SCRATCH.add(own);
  fs.writeFileSync(own.at(MARK), `voiceoverfit ${process.pid}\n`, { flag: "wx" });
  if (!scratchHooked) {
    scratchHooked = true;
    process.on("exit", () => {
      for (const s of [...SCRATCH]) dropScratch(s);
    });
  }
  return own;
}

// A folder of musicfit's own removed by what the run made in it and what
// musicfit writes there (kit-lessons 1.47): the copies, musicfit's files in
// its folder, then that folder and the folder itself, each only empty, so
// whatever else is in it keeps it.
function dropScratch(own) {
  SCRATCH.delete(own);
  const quietly = (fn) => {
    try {
      fn();
    } catch {
      // Gone already, kept by what else is in it, or another folder's by now
      // (see out's holdOwn).
    }
  };
  for (const name of WRITES) quietly(() => fs.unlinkSync(own.at("out", name)));
  quietly(() => fs.rmdirSync(own.at("out")));
  let names = [];
  quietly(() => (names = fs.readdirSync(own.at())));
  for (const name of names) if (name === "voice.wav" || /^music\.[^/]*$/.test(name)) quietly(() => fs.unlinkSync(own.at(name)));
  // The run's mark goes last, and only where nothing else is left: a folder
  // the run cannot empty, as where musicfit left a folder in a file's place
  // or, killed outright, its own work folder, keeps it, so a later run
  // sweeps it as a killed run's (see out's sweepScratch), where without
  // the mark it stayed for good (the lead's of the final verify).
  let left = [MARK];
  quietly(() => (left = fs.readdirSync(own.at())));
  if (left.every((name) => name === MARK)) quietly(() => fs.unlinkSync(own.at(MARK)));
  own.remove();
}

// Runs musicfit on the track with the voice; resolves the folder it wrote.
async function runMusicfit(track, { voice, length, lufs, fps, duck, hit, dir, look = () => {}, log = () => {} }) {
  const scratch = makeScratch();
  try {
    return await fitIn(scratch, track, { voice, length, lufs, fps, duck, hit, dir, look, log });
  } finally {
    dropScratch(scratch);
  }
}

async function fitIn(scratch, track, { voice, length, lufs, fps, duck, hit, dir, look, log }) {
  const cmd = command();
  const format = formatOf(track);
  const called = handedName(track, format);
  const handed = await handOver(track, scratch.at(called));
  // The file handed over is the one told, or the run stops: a track put in
  // the place of the one told before the hand over is not given to musicfit.
  let now = null;
  try {
    now = tell(handed).format;
  } catch {
    // A list or no media file now, which tell names by the handed name.
  }
  if (now !== format) throw new Error(`The music ${path.basename(String(track))} changed while the run worked, so it was not given to musicfit`);
  // The voice the run wrote, copied in beside it from the run's folder.
  look();
  try {
    await copyOver(voice, scratch.at("voice.wav"), { most: MOST("voice.wav"), mode: 0o600 });
  } catch (err) {
    throw new Error(`Could not copy voice.wav for musicfit (${whyNot(err)})${FULL[err.code] ? `. ${tempRoom()}` : ""}`);
  }
  // Named from the folder musicfit starts in, so a folder that comes under
  // that folder's name as it starts is not what it reads and writes.
  const call = callOf({ track: called, voice: "voice.wav", out: "out", length, lufs, fps, duck, hit });
  log(`Fitting the music with ${describe(cmd)}`);
  scratch.still();
  await new Promise((resolve, reject) => {
    let child;
    try {
      child = children.track(start(cmd, scratch.by), { tree: true });
    } catch (err) {
      reject(new Error(`musicfit could not be started (${err.message}). ${HOW}`));
      return;
    }
    // The call on its stdin, one line, which then ends: musicfit reads
    // stdin to its end before any work. A musicfit that ends before it reads
    // it says why on its way out, so a write that finds no reader any more
    // is no error of the run's.
    child.stdin.on("error", () => {});
    child.stdin.end(`${JSON.stringify(call)}\n`);
    // With json musicfit prints its cues on stdout once it has fitted the
    // music, and nothing on stderr while it works: none of its lines is
    // passed on, and its failure is read whole (see failureOf).
    let stdout = "";
    let stderr = "";
    // Of one that did not start Node.js has an error of each pipe too.
    for (const pipe of [child.stdout, child.stderr]) pipe.on("error", () => {});
    child.stdout.on("data", (d) => (stdout = (stdout + d).slice(-65536)));
    child.stderr.on("data", (d) => {
      if (stderr.length < 65536) stderr += d;
    });
    child.on("error", (err) => reject(new Error(`musicfit could not be started (${err.code === "ENOENT" ? `${cmd[0]} was not found` : err.message}). ${HOW}`)));
    child.on("close", (code, signal) => {
      // musicfit goes by the folder's name once it has started: under another
      // folder's, what it read and wrote is not the run's.
      try {
        scratch.still();
      } catch (err) {
        return reject(err);
      }
      if (code === 0 && fs.existsSync(path.join(scratch.by, "out", "mix.wav"))) return resolve();
      // Stopped from outside: what it said last is not why.
      const stopped = signalOf(code, signal);
      if (stopped) return reject(new Error(`musicfit was stopped (${stopped}) before it had fitted the music`));
      const why = (failureOf(stdout, stderr) || `exit ${code}`).replace(/[.!\s]+$/, "");
      // musicfit exits with 2 where it refuses its call before any work,
      // and with 1 where it fails at the work, as on a track it cannot fit.
      if (code === 2) return reject(new Error(`musicfit refused the options voiceoverfit gave it: ${why}`));
      // A full disk where musicfit writes, as musicfit says it, is the temp
      // folder's, where its folder is.
      const full = /: the disk (?:is full|quota is used up)(?:\.|$)/.test(why);
      reject(new Error(`musicfit failed: ${why}${full ? `. ${tempRoom()}` : ""}`));
    });
  });
  // musicfit's files taken into the run's folder, from and to a folder the
  // run holds where it can (see out's stage), each a regular file of no
  // more than its MOST, opened without following a link.
  look();
  fs.mkdirSync(dir);
  for (const name of WRITES) {
    const from = scratch.at("out", name);
    if (!fs.lstatSync(from, { throwIfNoEntry: false })) continue;
    try {
      await copyOver(from, path.join(dir, name), { most: MOST(name), mode: 0o666 });
    } catch (err) {
      throw new Error(`Could not take musicfit's ${name} into the run's folder (${whyNot(err)})`);
    }
  }
  let cues = null;
  try {
    cues = JSON.parse(fs.readFileSync(path.join(dir, "cues.json"), "utf8"));
  } catch {
    // An older musicfit; the files are what matter.
  }
  // Its version as its own cues.json gives it, and where it came from: the
  // command, with its path, is for the run's log alone.
  return { dir, cues, version: cues && typeof cues.musicfit === "string" ? cues.musicfit : null, from: whence() };
}

// The musicfit --music runs, asked its version with this node before any
// work, as ffmpeg is (see programs): one that does not answer with a
// version, exiting with 0, stops the run with where it was found and the
// first line it printed and how it ended, or what the system said, and one
// that answers with a version older than NEEDS is refused as one whose
// package.json gives such a version is (see found). One
// that gives no answer in time may be musicfit on a machine short of
// memory as well as a script that is not, so nothing more is said of it.
async function musicfitReady(limit = programs.LIMIT) {
  const { cmd, old } = found();
  const script = cmd[1];
  const where = given() ? `VOICEOVERFIT_MUSICFIT points to ${script}, which` : `the musicfit installed with voiceoverfit, ${script},`;
  const r = await programs.ask(cmd[0], [...cmd.slice(1), "--version"], { limit, cwd: path.dirname(cmd[1]), env: handed() });
  if (r.err) throw programs.startFailure(cmd[0], r.err, "node");
  if (r.late) throw Object.assign(new Error(`voiceoverfit could not check musicfit, ${script}: it gave no answer in ${limit / 1000} s when asked its version, as on a machine short of memory. Run voiceoverfit again.`), { unusable: true });
  // Its version is the first line it prints on its output, held to NEEDS
  // as its package.json's is: a package.json can give no version, or none
  // older() reads, as "next", and musicfit 0.2.3 so packed passed the dry
  // run and then refused --params as an option it does not know, once the
  // run's work was done (the scoped verify of 0.2.3).
  const answer = /^\s*(v?\d+\.\d+\.\d+\S*)/.exec(programs.firstLine(r.stdout) || "");
  if (r.code === 0 && !r.signal && answer) {
    if (older(answer[1])) throw old(answer[1]);
    return;
  }
  throw Object.assign(new Error(`voiceoverfit needs musicfit for --music, and ${where} did not run as musicfit: ${programs.happened(r)}. ${HOW}`), programs.REFUSED);
}

module.exports = { runMusicfit, musicfitReady, command, describe, whence, handedName, failureOf, older, wholeOf };
