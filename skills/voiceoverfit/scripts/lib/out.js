"use strict";

// The output folder. A run writes into a hidden folder (inside the output
// folder when it is there already, next to it when the run makes it) and
// moves its files in only once everything is made, so a run that fails, or
// is stopped, leaves the folder as it was.
//
// In a folder that is there already, a run replaces and removes only what an
// earlier voiceoverfit run wrote there: that run's cues.json, clean.json or
// check.json lists the files it wrote. A name an earlier run wrote goes when
// this run does not write it again. Nothing else is touched: music/ is only
// ever emptied of musicfit's own files, a folder is never deleted with what
// is in it, and nothing is written through a music/ that is a link. Before
// any work, a run is refused when a file it writes is there already and no
// such report lists it (the user's own, or another tool's), when the
// voice.wav an earlier run wrote no longer holds the size and hash that
// run's report keeps of it, changed since by the user, when it would
// write over one of its own inputs, replace another tool's report, write
// through a music/ link, put musicfit's files into a music/ folder that
// holds other files, or mix a check with a fit. The files go in only once
// what they replace has been moved aside, so a file another program holds
// open stops the move before anything is changed.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { ArgumentError } = require("./errors");
const children = require("./children");
const { wholeSumOf } = require("./cues");

const MUSIC = "music";
// What musicfit writes in its folder; its cues.json says "musicfit".
const MUSICFIT = ["fitted.wav", "mix.wav", "cues.json", "seams.png", "FIT.md"];
// Files a system leaves in any folder it shows, which say nothing of whose it is.
const CLUTTER = new Set([".ds_store", "thumbs.db", "desktop.ini"]);
// Each command's report, and the names each command writes.
const REPORTS = { "cues.json": "fit", "clean.json": "clean", "check.json": "check" };
const NAMES = {
  fit: ["voice.wav", "mix.wav", "mix.mp4", "cues.json", "phrases.json", "captions.srt", "captions.vtt", "wave.png", "VOICE.md", MUSIC],
  clean: ["voice.wav", "clean.mp4", "clean.json", "wave.png", "VOICE.md"],
  check: ["CHECK.md", "check.json", "wave.png"],
};
const KNOWN = new Set(Object.values(NAMES).flat());
// Disks on macOS and Windows ignore letter case, as a rule.
const FOLDS = process.platform === "darwin" || process.platform === "win32";
const fold = (name) => (FOLDS ? name.toLowerCase() : name);
const and = (items) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);

function slug(file) {
  const base = path.basename(String(file).replace(/[\\/]+$/, "")).replace(/\.[^.]+$/, "");
  // Letters of any script are kept; what a folder name cannot hold is not.
  const cleaned = base
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return cleaned || "voice";
}

// Where a link that leads nowhere points, or null when `at` is no link.
function linkOf(at) {
  try {
    return fs.lstatSync(at).isSymbolicLink() ? fs.readlinkSync(at) : null;
  } catch {
    return null;
  }
}

// The nearest folder that is there, walking up from `dir`. The root of a
// drive or share that is not there is its own parent, so the walk stops on
// it instead of going round forever. A link on the way to what is not
// there is no folder still to be made: the run could not make it at its
// end, so it is refused now, the --out itself included.
function nearest(dir, { p = path, exists = fs.existsSync, link = linkOf } = {}) {
  const top = p.resolve(dir);
  const named = (folder) => (folder === top ? "it" : p.isAbsolute(String(dir)) ? folder : p.relative(process.cwd(), folder) || folder);
  let at = top;
  while (!exists(at)) {
    const to = link(at);
    if (to !== null) throw new ArgumentError(`Cannot write to ${dir}: ${named(at)} is a link to ${to}, which is not there`);
    const up = p.dirname(at);
    if (up === at) throw new ArgumentError(`Cannot write to ${dir}: ${at} is not there`);
    at = up;
  }
  return at;
}

// Whether the folder can be made and written, checked before any work: the
// nearest folder that is there has to be one, and writable. A wrong --out
// is a wrong argument.
function writable(dir) {
  const at = nearest(dir);
  try {
    if (!fs.statSync(at).isDirectory()) throw Object.assign(new Error(`${at} is a file`), { code: "ENOTDIR" });
    fs.accessSync(at, fs.constants.W_OK);
  } catch (err) {
    const why = { EACCES: "permission denied", EPERM: "permission denied", EROFS: "the disk is read-only", ENOTDIR: "a file is in the way" }[err.code] || err.message;
    throw new ArgumentError(`Cannot write to ${dir}: ${why}`);
  }
  if (fs.existsSync(dir) && !fs.statSync(dir).isDirectory()) throw new ArgumentError(`Cannot write to ${dir}: a file is in the way`);
}

// What is at a path itself, a link not followed; undefined when nothing is.
const lstat = (at) => fs.lstatSync(at, { throwIfNoEntry: false });

// Which file a path is, whatever way it is reached: through a link, or in
// other letters on a disk that ignores letter case. null when it is not there.
function identity(file) {
  try {
    const s = fs.statSync(file, { bigint: true });
    // A disk that keeps no file numbers gives 0; its real path stands in.
    if (s.ino === 0n) return `path:${fold(fs.realpathSync.native(file))}`;
    return `${s.dev}:${s.ino}`;
  } catch {
    return null;
  }
}

// Whether `file` is inside `folder`, whatever way either is reached.
function isInside(file, folder) {
  const id = identity(folder);
  if (!id) return false;
  let at;
  try {
    at = path.dirname(fs.realpathSync.native(file));
  } catch {
    return false;
  }
  for (;;) {
    if (identity(at) === id) return true;
    const up = path.dirname(at);
    if (up === at) return false;
    at = up;
  }
}

function readJson(file) {
  try {
    const json = JSON.parse(fs.readFileSync(file, "utf8"));
    return json && typeof json === "object" && !Array.isArray(json) ? json : null;
  } catch {
    return null;
  }
}

// The names an earlier voiceoverfit report says its run wrote. Only names a
// voiceoverfit command writes count, so a report edited by hand cannot make
// a run remove anything else.
function listed(kind, r) {
  let names;
  if (Array.isArray(r.files)) names = r.files;
  else if (r.files && typeof r.files === "object") names = Object.values(r.files);
  else if (kind === "fit") names = ["voice.wav", "cues.json", "wave.png", "VOICE.md", ...(r.mix ? ["mix.wav"] : []), ...(r.video ? ["mix.mp4"] : []), ...(r.captions ? ["captions.srt", "captions.vtt", "phrases.json"] : []), ...(r.music ? [MUSIC] : [])];
  else if (kind === "clean") names = ["voice.wav", "clean.json", "wave.png", "VOICE.md", ...(r.video ? ["clean.mp4"] : [])];
  else names = NAMES.check;
  return names.filter((n) => typeof n === "string" && KNOWN.has(n));
}

const WHO = { fit: "a fit", clean: "voiceoverfit clean", check: "voiceoverfit check" };

// Whose files a folder holds: a check's, or a fit's and clean's, which
// replace each other.
const familyOf = (kind) => (kind === "check" ? "check" : "voice");

// The names the voiceoverfit reports in `target` of a run of the family
// `family` list (see listed): what earlier runs of that family wrote there.
function listedIn(target, family) {
  const names = new Set();
  for (const [file, of] of Object.entries(REPORTS)) {
    const r = readJson(path.join(target, file));
    if (!r || !r.voiceoverfit || r.kind !== of || familyOf(of) !== family) continue;
    for (const n of listed(of, r)) names.add(n);
  }
  return names;
}

// The report in `target` of a run of the family `family` whose voice.wav
// there no longer holds the size and hash that report keeps of the
// voice.wav its run wrote (a fit's source.job.outputSum, a clean's
// job.outputSum, see cues' wholeSumOf), or null: it changed since, trimmed
// or edited in place, or another recording saved over it. A report of
// before it kept that hash, and a voice.wav that is gone, say nothing.
function changedVoice(target, family) {
  const at = path.join(target, "voice.wav");
  for (const [file, of] of Object.entries(REPORTS)) {
    if (familyOf(of) !== family) continue;
    const r = readJson(path.join(target, file));
    if (!r || !r.voiceoverfit || r.kind !== of || r.file !== "voice.wav") continue;
    const job = of === "fit" ? (r.source && typeof r.source === "object" ? r.source.job : null) : r.job;
    const sum = job && typeof job === "object" && typeof job.outputSum === "string" ? job.outputSum : null;
    if (sum !== null && lstat(at) && wholeSumOf(at, sum) !== sum) return file;
  }
  return null;
}

// Whether `entry` in `folder` is the file musicfit writes as `name`: that
// very name, or other letters for it on a disk that ignores letter case,
// where both names reach one file. On a disk that keeps case, Mix.wav next
// to musicfit's mix.wav is a file of its own, and not musicfit's.
function sameName(folder, entry, name) {
  if (entry === name) return true;
  if (entry.toLowerCase() !== name.toLowerCase()) return false;
  const id = identity(path.join(folder, entry));
  return id !== null && id === identity(path.join(folder, name));
}
const musicfits = (folder, entry) => MUSICFIT.some((name) => sameName(folder, entry, name));

// musicfit's own files in a music folder, by name.
function musicfitEntries(folder) {
  return fs.readdirSync(folder).filter((e) => {
    if (!musicfits(folder, e)) return false;
    const s = lstat(path.join(folder, e));
    return Boolean(s) && !s.isDirectory();
  });
}

// A check voiceoverfit wrote in a music/ folder (check-mix/ with its
// check.json, as a check of music/mix.wav given that folder writes it) is
// no file of musicfit's, and stays where it is.
function isCheck(folder, entry) {
  if (!/^check-/i.test(entry)) return false;
  const s = lstat(path.join(folder, entry));
  if (!s || !s.isDirectory()) return false;
  const r = readJson(path.join(folder, entry, "check.json"));
  return Boolean(r && r.voiceoverfit && r.kind === "check");
}

// Why a music/ folder is not musicfit's alone, or null when it is (or is empty).
function musicOwner(folder) {
  const entries = fs.readdirSync(folder).filter((e) => !CLUTTER.has(e.toLowerCase()) && !isCheck(folder, e));
  if (!entries.length) return null;
  const others = entries.filter((e) => !musicfits(folder, e));
  const named = others.length <= 3 ? others : [...others.slice(0, 3), `${others.length - 3} more`];
  if (others.length) return `it holds ${and(named)}, which musicfit does not write`;
  const cues = entries.find((e) => sameName(folder, e, "cues.json"));
  const json = cues ? readJson(path.join(folder, cues)) : null;
  if (!json || !json.musicfit) return "its files were not written by musicfit (it has no cues.json from musicfit)";
  return null;
}

// What a run will do to its folder, worked out before any work: it throws
// when the run has to be refused. kind is fit, clean or check; music is
// whether the run puts musicfit's fit in music/; inputs are the files it
// reads; writes, the names it writes (by default every name of its kind);
// read, the inputs it has read whole already, which it may write over.
function claim(dir, { kind, music = false, inputs = [], writes = null, read = [] }) {
  writable(dir);
  claimed.add(String(dir));
  const names = (writes || NAMES[kind]).filter((n) => NAMES[kind].includes(n) && (n !== MUSIC || music));
  const target = path.resolve(dir);
  const plan = { kind, names, music, dir, target, earlier: new Set() };
  if (!fs.existsSync(target)) return plan;
  const where = (name) => path.join(dir, name);
  const family = familyOf(kind);
  for (const [file, of] of Object.entries(REPORTS)) {
    const at = path.join(target, file);
    if (!fs.existsSync(at)) continue;
    const r = readJson(at);
    if (!r || !r.voiceoverfit || r.kind !== of) {
      if (names.includes(file)) {
        const by = r && r.musicfit ? " (musicfit wrote it)" : "";
        throw new ArgumentError(`${where(file)} is not a voiceoverfit report${by}, and this run writes its own ${file} there. Give the run another folder with --out.`);
      }
      continue;
    }
    if (familyOf(of) !== family) {
      throw new ArgumentError(`${dir} holds the files of ${WHO[of]} (${file}), and ${WHO[kind]} would replace its wave.png with its own. Give ${kind === "check" ? "the check" : "this run"} a folder of its own with --out.`);
    }
    for (const n of listed(of, r)) plan.earlier.add(n);
  }
  // A music/ that is a link points outside this folder: nothing is written
  // through it, and a run without music leaves it as it is.
  const musicAt = path.join(target, MUSIC);
  const musicStat = lstat(musicAt);
  if (musicStat && musicStat.isSymbolicLink()) {
    if (music) throw new ArgumentError(`${where(MUSIC)} is a link to ${fs.readlinkSync(musicAt)}, and this run puts musicfit's fit of the track in music/. voiceoverfit does not write through a link: give the run another folder with --out.`);
    plan.earlier.delete(MUSIC);
  }
  // A name this run writes as a file must not be a folder there, and music
  // must be a folder.
  for (const name of names) {
    const at = path.join(target, name);
    if (!fs.existsSync(at)) continue;
    const isDir = fs.statSync(at).isDirectory();
    if (name === MUSIC ? !isDir : isDir) throw new ArgumentError(`${where(name)} is a ${isDir ? "folder" : "file"}, and this run writes its ${name === MUSIC ? "music folder" : name} there. Move it, or give the run another folder with --out.`);
  }
  const musicThere = Boolean(musicStat) && !musicStat.isSymbolicLink() && musicStat.isDirectory();
  if (music && musicThere) {
    const why = musicOwner(musicAt);
    if (why) throw new ArgumentError(`${where(MUSIC)} is not musicfit's: ${why}. voiceoverfit puts musicfit's fit of the track there. Move those files, or give the run another folder with --out.`);
  }
  // No input may be a file this run writes or removes, by any path.
  const touched = [...new Set([...names, ...plan.earlier])].filter((n) => n !== MUSIC);
  const musicTouched = musicThere && (music || plan.earlier.has(MUSIC));
  const readIds = new Set(read.filter(Boolean).map(identity).filter(Boolean));
  for (const input of inputs.filter(Boolean)) {
    const id = identity(input);
    if (!id) continue;
    for (const name of readIds.has(id) ? [] : touched) {
      if (identity(path.join(target, name)) === id) throw new ArgumentError(`${input} is a file this run writes in ${dir} (${name}). Copy it elsewhere first, or pick another folder with --out.`);
    }
    if (musicTouched && isInside(input, musicAt)) throw new ArgumentError(`${input} is in ${where(MUSIC)}, which this run ${music ? "fills with musicfit's fit of the track" : "empties of an earlier run's music"}. Copy it elsewhere first, or pick another folder with --out.`);
  }
  // A voice.wav an earlier run wrote there that no longer holds what that
  // run wrote, as its report keeps it, has changed since: the user's now,
  // not this run's to replace, where a run replaced a voice.wav trimmed in
  // place with no word of it.
  const changed = plan.earlier.has("voice.wav") ? changedVoice(target, family) : null;
  if (changed) throw new ArgumentError(`${where("voice.wav")} has changed since the voiceoverfit run that wrote it there, as the size and hash its ${changed} keeps tell, and this run would ${names.includes("voice.wav") ? "write over" : "remove"} it. Copy it elsewhere first, or give the run another folder with --out.`);
  // A file under a name this run writes that no earlier voiceoverfit run
  // wrote is the user's, or another tool's: it is not replaced.
  const theirs = names.filter((n) => n !== MUSIC && !plan.earlier.has(n) && lstat(path.join(target, n)));
  if (music && musicThere && !plan.earlier.has(MUSIC) && musicfitEntries(musicAt).length) theirs.push("musicfit's files in music/");
  const one = theirs.length === 1 && !theirs[0].startsWith("musicfit's");
  if (theirs.length) throw new ArgumentError(`${dir} holds ${and(theirs)}, which this run would write over, and no voiceoverfit report there lists ${one ? "it" : "them"}. Move ${one ? "it" : "them"}, or give the run a folder of its own with --out.`);
  return plan;
}

// The folder a run of `kind` (fit or clean) takes without --out: `base`,
// unless that holds the other command's run, a clean's clean.json where a
// fit would write or a fit's cues.json where a clean would, which a run
// given no folder never replaces: then base-2, base-3 and on, the first
// that does not. A take named Clean VO.wav fits into voiceoverfit-clean-vo,
// the folder clean gives vo.wav. A folder given with --out is the run's.
function defaultDir(base, kind) {
  const [report, other] = kind === "fit" ? ["clean.json", "clean"] : ["cues.json", "fit"];
  for (let k = 1; k < 100; k++) {
    const dir = k === 1 ? base : `${base}-${k}`;
    const r = readJson(path.join(dir, report));
    if (!(r && r.voiceoverfit && r.kind === other)) return dir;
  }
  return base;
}

// What a run with this plan (see claim) would remove from its folder as the
// folder is now: the names an earlier voiceoverfit run wrote there that it
// does not write again, as finish() removes them. A folder under a file's
// name stays, and music/ goes only when it is a folder (of musicfit's
// files) and no link.
function removes(plan) {
  const out = [];
  for (const name of plan.earlier) {
    if (plan.names.includes(name)) continue;
    const there = lstat(path.join(plan.target, name));
    const folder = Boolean(there) && there.isDirectory() && !there.isSymbolicLink();
    if (there && (name === MUSIC ? folder : !folder)) out.push(name);
  }
  return out;
}

// A path as the disk has it, links followed, also for one that is not
// there yet: the real path of the nearest folder above it that is, and the
// rest as given.
function realOf(p) {
  let at = path.resolve(String(p));
  const rest = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(at), ...rest);
    } catch {
      const up = path.dirname(at);
      if (up === at) return path.resolve(String(p));
      rest.unshift(path.basename(at));
      at = up;
    }
  }
}

// What a run is of, as a hash of where its inputs are and of any cue times
// typed in: two runs of one job give the same, and the paths are not
// written down in its report. Each input is taken by its real path from the
// output folder `dir`, which stays the same when the whole project is moved
// or renamed, or opened from a synced copy under another home folder; only
// an input on another drive than the folder counts by where it is.
function jobOf(parts, dir) {
  const base = realOf(dir);
  const named = parts.map((p) => (typeof p === "string" ? path.relative(base, realOf(p)).split(path.sep).join("/") : p));
  return crypto.createHash("sha256").update(JSON.stringify(named)).digest("hex").slice(0, 16);
}

// The run of another job whose files a run of `kind` (fit or clean)
// replaces in `dir`, in words, or null: { fit: "es take.wav on steps.json" }
// or { clean: "take.wav" }. `job` is what this run is of: for a fit, { voice,
// cues }, for a clean, { input }, each a jobOf, and `names` the names its
// report gives them. A run of the other kind there (a clean where a fit
// writes, or a fit where a clean writes) is always another job's. One of a
// name this run's has, of another file, is named as another of that name;
// a report from before voiceoverfit wrote its job is told by its names. Of
// that report only a plain name (see plainName) is said; another is
// another take, other cues or another recording.
function earlierRun(dir, { kind, job, names }) {
  const differs = (was, key, name) => (was.job && was.job[key] ? was.job[key] !== job[key] : JSON.stringify(name) !== JSON.stringify(names[key]));
  const fit = readJson(path.join(dir, "cues.json"));
  if (fit && fit.voiceoverfit && fit.kind === "fit" && fit.source) {
    const was = fit.source;
    const voice = differs(was, "voice", was.voice);
    const cues = differs(was, "cues", was.cues);
    if (kind === "fit" && !voice && !cues) return null;
    const plainVoice = Array.isArray(was.voice) ? was.voice.length > 0 && was.voice.every((v) => plainName(v) !== null) : plainName(was.voice) !== null;
    const called = !plainVoice ? null : Array.isArray(was.voice) ? (was.voice.length === 1 ? was.voice[0] : `${was.voice.length} line files`) : `${was.voice}/`;
    const twin = (key, name) => kind === "fit" && JSON.stringify(name) === JSON.stringify(names[key]);
    const of = called === null ? "another take" : voice && twin("voice", was.voice) ? `another ${called}` : called;
    const on = was.cues === "--cues" ? (cues && twin("cues", was.cues) ? "other cues given" : "the cues given") : plainName(was.cues) === null ? "other cues" : cues && twin("cues", was.cues) ? `another ${was.cues}` : was.cues;
    return { fit: `${of} on ${on}` };
  }
  const clean = readJson(path.join(dir, "clean.json"));
  if (clean && clean.voiceoverfit && clean.kind === "clean" && typeof clean.input === "string") {
    const other = differs(clean, "input", clean.input);
    if (kind === "clean" && !other) return null;
    if (plainName(clean.input) === null) return { clean: "another recording" };
    return { clean: kind === "clean" && clean.input === names.input ? `another ${clean.input}` : clean.input };
  }
  return null;
}

// A plain name of a file, as a run writes one in its report, else null: no
// folder, no control character, and a length a disk takes. A report may
// come from anyone, with a shared or downloaded project, and its names go
// to the terminal.
function plainName(name) {
  return typeof name === "string" && name.length > 0 && name.length <= 255 && !/[\/\\\p{Cc}\u2028\u2029]/u.test(name) ? name : null;
}

// What a run found in its folder (see finish), with the earlier run of
// another job it replaced there, if any (see earlierRun).
function replacedBy(folder, replaces) {
  if (!replaces) return folder;
  return { ...folder, ...(replaces.fit ? { replacedFitOf: replaces.fit } : {}), ...(replaces.clean ? { replacedCleanOf: replaces.clean } : {}) };
}

// Windows can refuse a rename for a moment while a virus scanner or a sync
// client reads a file or a folder that was just written, so it is tried
// again for up to two seconds there, as the sibling kits do. Synchronous,
// like the moves it is part of.
function rename(from, to) {
  for (let waited = 0; ; waited += 50) {
    try {
      return fs.renameSync(from, to);
    } catch (err) {
      if (process.platform !== "win32" || !["EPERM", "EACCES", "EBUSY"].includes(err.code) || waited >= 2000) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

function remove(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // A file still held open (on Windows) keeps it; the error that stopped
    // the run is the one to report.
  }
}

// Why the files could not go in, and where the folder stands.
function moveError(err, plan, kept) {
  const name = err.file ? path.join(plan.dir, err.file) : plan.dir;
  const held = ["EBUSY", "EPERM", "EACCES"].includes(err.code);
  const why = held ? `${name} is held open by another program, or may not be changed (${err.code})` : `${name}: ${err.message}`;
  const after = kept ? `Some of the files it held could not be put back; they are in ${kept}, which no later run removes.` : `${plan.dir} is as it was${held ? "; close the file and run again" : ""}.`;
  return Object.assign(new Error(`Could not move the new files into ${plan.dir}: ${why}. ${after}`), { code: err.code });
}

// A work folder that holds what could not be put back is kept: renamed to
// voiceoverfit-kept-<pid>-<hex>, which shows and which no sweep takes for a
// work folder a killed run left, with a note in it that says so even when
// the rename fails (a file held open on Windows stops it).
const KEPT = "voiceoverfit-kept.txt";
const KEPT_NAME = /^voiceoverfit-kept-\d+-[0-9a-f]{6}$/;
function keepAside(work, stuck) {
  const to = path.join(path.dirname(work), path.basename(work).replace(/^\.voiceoverfit-/, "voiceoverfit-kept-"));
  try {
    const listed = stuck.map((f) => `  ${path.relative(work, f)}`).join("\n");
    fs.writeFileSync(path.join(work, KEPT), `A voiceoverfit run could not put back what it had moved aside, and kept it here:\n${listed}\nMove these where they belong, then remove this folder. voiceoverfit leaves it alone.\n`);
  } catch {
    // The folder is kept all the same.
  }
  try {
    rename(work, to);
    return to;
  } catch {
    return work;
  }
}

const live = new Set();
// The folders a run of this process claimed (see claim), as they were given,
// until its files are in, and those its files went into (see finish).
const claimed = new Set();
const filled = new Set();
let hooked = false;

// Written at once, as the process ends next: a pipe can be asynchronous.
function say(fd, text) {
  try {
    fs.writeSync(fd, text);
  } catch {
    // Nobody is reading.
  }
}

// The run's stop on a signal: its programs and its work folder go with it,
// and it says that its folder is as it was, on stderr, and with `json` as
// the JSON line a failed run prints, as musicfit does. Put in place as a
// run starts, before any program is, so a run stopped while it reads stops
// its ffmpeg too.
function hook({ json = false } = {}) {
  if (hooked) return;
  hooked = true;
  const stop = (code) => {
    children.stopAll();
    // The folder of the run being made, else of the run planned. Once its
    // files are in, the stop leaves them there and says so.
    const dirs = [...new Set(live.size ? [...live].map((s) => s.named) : claimed)];
    for (const s of [...live]) s.abort();
    const said = dirs.length ? dirs.map((d) => `stopped, so ${d} is as it was`) : filled.size ? [...filled].map((d) => `stopped, with the run's files in ${d}`) : ["stopped"];
    for (const message of said) {
      if (json) say(1, JSON.stringify({ ok: false, error: message }) + "\n");
      say(2, `voiceoverfit: ${require("./report").terminal(message)}\n`);
    }
    process.exit(code);
  };
  const signals = [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]];
  if (process.platform === "win32") signals.push(["SIGBREAK", 149]);
  // A listener stays on each signal for the whole run, and a signal that
  // comes again while the stop is under way is passed over: with the first
  // one's listener gone, a second SIGTERM, as a supervisor that passes on
  // its group's signal sends one, found the default action and ended the
  // run in the middle of its stop, its work folder left behind.
  let stopping = false;
  for (const [signal, code] of signals)
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      stop(code);
    });
  // However else the process ends, no work folder is left behind.
  process.on("exit", () => {
    children.stopAll();
    for (const s of [...live]) s.abort();
  });
}

// Whether a process of that number runs on this machine.
function running(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

// The newest time anything in a folder was changed, two levels down.
function touched(folder) {
  let newest = 0;
  const look = (at, depth) => {
    let s;
    try {
      s = fs.lstatSync(at);
    } catch {
      return;
    }
    newest = Math.max(newest, s.mtimeMs);
    if (depth > 0 && s.isDirectory()) {
      let entries = [];
      try {
        entries = fs.readdirSync(at);
      } catch {
        return;
      }
      for (const e of entries) look(path.join(at, e), depth - 1);
    }
  };
  look(folder, 2);
  return newest;
}

// A run killed outright (SIGKILL, or a machine out of memory) cannot take
// its hidden work folder with it. The next run in that place removes those
// whose run is no longer there and that nothing has changed for 15
// minutes, so a run of another machine or container on a shared folder,
// whose process this one cannot see, keeps its folder while it works.
// A folder a run kept on purpose, with what it could not put back, is left
// alone and returned, for the summary to name.
const STALE = 15 * 60 * 1000;
function sweep(folder) {
  const kept = [];
  let entries = [];
  try {
    entries = fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    return kept;
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const at = path.join(folder, e.name);
    if (KEPT_NAME.test(e.name)) {
      kept.push(at);
      continue;
    }
    const m = /^\.voiceoverfit-(\d+)-[0-9a-f]{6}$/.exec(e.name);
    if (!m) continue;
    if (fs.existsSync(path.join(at, KEPT))) {
      kept.push(at);
      continue;
    }
    const pid = Number(m[1]);
    if (pid === process.pid || running(pid) || Date.now() - touched(at) < STALE) continue;
    remove(at);
  }
  return kept;
}

// stage(plan): a hidden folder to write in, then finish() to move the
// files into the output folder, or abort() to leave no trace. finish()
// returns what was in the folder before and was removed: the earlier run's
// files this run does not write again, and given `whose` ({ kind, job,
// names }, as earlierRun takes them) the earlier run of another job it
// replaced, as the folder holds it in that moment. A file that turned up
// under one of its names while it worked and no voiceoverfit report lists,
// which claim would have refused had it been there before, is no earlier
// run's: finish() stops there and leaves the folder as it was, as a file
// held open does.
function stage(plan) {
  const { target } = plan;
  const parent = path.dirname(target);
  const top = nearest(parent);
  const made = [];
  for (let at = parent; at !== top; at = path.dirname(at)) made.unshift(at);
  fs.mkdirSync(parent, { recursive: true });
  const kept = [...sweep(parent), ...(fs.existsSync(target) ? sweep(target) : [])];
  const also = kept.length ? { kept } : {};
  const home = fs.existsSync(target) ? target : parent;
  const work = path.join(home, `.voiceoverfit-${process.pid}-${crypto.randomBytes(3).toString("hex")}`);
  fs.mkdirSync(work);
  const temp = path.join(work, ".work");
  fs.mkdirSync(temp);
  // The files are in: a stop from here on leaves them.
  const filledIn = () => {
    live.delete(state);
    claimed.delete(String(plan.dir));
    filled.add(String(plan.dir));
  };
  const state = {
    dir: target,
    // The folder as it was given, which a stop names.
    named: plan.dir,
    work,
    temp,
    keep: false,
    file: (name) => path.join(work, name),
    tempFile: (name) => path.join(temp, name),
    finish(whose = null) {
      // Removed with retries, and left when a file in it is still held (on
      // Windows): the next run in this place sweeps it.
      remove(temp);
      // A folder the run makes is the work folder renamed, unless what it
      // could not remove would go along: then the files go in one by one.
      let madeHere = false;
      if (!fs.existsSync(target)) {
        if (!fs.existsSync(temp)) {
          rename(work, target);
          filledIn();
          return { removed: [], ...also };
        }
        fs.mkdirSync(target);
        madeHere = true;
      }
      // What the new files replace, and what an earlier run wrote that this
      // one does not, is moved aside first; then the new files go in. Any
      // move that fails puts back what was moved.
      const old = path.join(work, ".old");
      fs.mkdirSync(old);
      const done = [];
      const move = (from, to, file) => {
        try {
          rename(from, to);
        } catch (err) {
          throw Object.assign(err, { file });
        }
        done.push([from, to]);
      };
      const removed = [];
      let emptied = null;
      // What earlier runs wrote there: what claim found, and what a run that
      // ended there while this one worked lists, whose files this run's
      // replace, as when the two run one after the other.
      const earlier = new Set([...plan.earlier, ...(madeHere ? [] : listedIn(target, familyOf(plan.kind)))]);
      const replaces = whose && !madeHere ? earlierRun(target, whose) : null;
      // What came under a name this run writes while it worked and no
      // voiceoverfit report lists is the user's or another tool's, not this
      // run's to replace.
      const came = (file, what = "a file") => Object.assign(new Error(`${what} came there while the run worked`), { file });
      try {
        // A voice.wav that changed while the run worked, so that it no
        // longer holds what the run that wrote it left, as that run's report
        // there now keeps it, is the user's: the folder stays as it was.
        if (earlier.has("voice.wav") && changedVoice(target, familyOf(plan.kind))) throw Object.assign(new Error("it changed while the run worked, and no longer holds what the voiceoverfit run that wrote it left"), { file: "voice.wav" });
        const coming = [];
        for (const name of [...new Set([...plan.names, ...earlier])]) {
          const from = path.join(work, name);
          const to = path.join(target, name);
          const ours = earlier.has(name);
          const fresh = fs.existsSync(from);
          const there = lstat(to);
          if (name === MUSIC) {
            // Never through a link, which points outside the folder.
            if (there && there.isSymbolicLink()) {
              if (fresh) throw Object.assign(new Error("it is a link, and voiceoverfit does not write through one"), { file: MUSIC });
              continue;
            }
            const into = Boolean(there) && there.isDirectory();
            if (fresh && there && !into) throw came(MUSIC);
            if (into && (fresh || ours)) {
              const entries = musicfitEntries(to);
              if (fresh && !ours && entries.length) throw came(MUSIC, "musicfit's files");
              const aside = path.join(old, MUSIC);
              fs.mkdirSync(aside);
              for (const entry of entries) move(path.join(to, entry), path.join(aside, entry), path.join(MUSIC, entry));
              if (!fresh) {
                removed.push(MUSIC);
                emptied = to;
              }
            }
            if (fresh) coming.push({ from, to, file: MUSIC, into });
            continue;
          }
          if (there && fresh && !ours) throw came(name);
          // A folder under a file's name is not this run's to move.
          if (there && (fresh || ours) && !(there.isDirectory() && !there.isSymbolicLink())) {
            move(to, path.join(old, name), name);
            if (!fresh) removed.push(name);
          }
          if (fresh) coming.push({ from, to, file: name, into: false });
        }
        for (const c of coming) {
          if (c.into) for (const entry of fs.readdirSync(c.from)) move(path.join(c.from, entry), path.join(c.to, entry), path.join(MUSIC, entry));
          else move(c.from, c.to, c.file);
        }
      } catch (err) {
        const stuck = [];
        for (const [from, to] of done.reverse()) {
          try {
            rename(to, from);
          } catch {
            stuck.push(to);
          }
        }
        // What could not be put back is kept, with the work folder.
        let keptAt = null;
        if (stuck.length) {
          state.keep = true;
          keptAt = keepAside(work, stuck);
        }
        if (madeHere) {
          try {
            fs.rmdirSync(target);
          } catch {
            // Something is in it: it stays.
          }
        }
        throw moveError(err, plan, keptAt);
      }
      if (emptied) {
        try {
          fs.rmdirSync(emptied);
        } catch {
          // Files of the user's own stay in it, and so does the folder.
        }
      }
      // The earlier files moved aside go with the work folder. Every new
      // file is in by now, so a file in it still held open (on Windows)
      // leaves the folder behind, for the next run here to sweep, rather
      // than fail a run that has done its work.
      remove(work);
      filledIn();
      return replacedBy({ removed, ...also }, replaces);
    },
    abort() {
      live.delete(state);
      if (state.keep) return;
      remove(work);
      // Folders made for this run alone go too, when nothing else is in them.
      for (const folder of [...made].reverse()) {
        try {
          fs.rmdirSync(folder);
        } catch {
          break;
        }
      }
    },
  };
  live.add(state);
  hook();
  return state;
}

module.exports = { slug, nearest, writable, identity, isInside, claim, defaultDir, removes, stage, hook, sweep, jobOf, earlierRun, plainName, replacedBy, rename, NAMES, MUSIC, MUSICFIT };
