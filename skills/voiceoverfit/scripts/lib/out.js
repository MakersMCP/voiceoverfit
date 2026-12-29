"use strict";

// The output folder. A run writes into a hidden folder (inside the output
// folder when it is there already, next to it when the run makes it) and
// moves its files in only once everything is made, so a run that fails, or
// is stopped, leaves the folder as it was.
//
// In a folder that is there already, a run replaces and removes only what an
// earlier voiceoverfit run wrote there: that run's cues.json, clean.json or
// check.json lists the files it wrote, and keeps the size and a hash of each
// of them and of itself (`sums`, see writeReport). A name an earlier run
// wrote goes when this run does not write it again. Nothing else is
// touched: music/ is only ever emptied of musicfit's own files, a folder is
// never deleted with what is in it, and nothing is written through a
// music/ that is a link, nor through a link to the folder that can lead
// elsewhere (links.js). Before any work, a run is refused when a file it
// writes is there already and no such report lists it (the user's own, or
// another tool's), when a file an earlier run wrote that this one would
// replace or remove no longer holds the size and hash that run's report
// keeps of it, changed since by the user, when it would write over one of
// its own inputs, replace another tool's report, write through a music/
// link, put musicfit's files into a music/ folder that holds other files,
// or mix a check with a fit. The files go in only once what they replace
// has been moved aside, so a file another program holds open stops the move
// before anything is changed, and so does a file of the earlier run's that
// changed while this one worked, or whose report no longer vouches for it.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { ArgumentError, readRegular } = require("./errors");
const { oneFolder, lookAt, homeOf } = require("./led");
const { throughLink } = require("./links");
const children = require("./children");
const media = require("./media");
const { keptSumOf, heldSum } = require("./cues");
const { toJson } = require("./json");
const { wordsOf, oneLine, shownWhole } = require("./text");
const { cut } = require("./params");

const MUSIC = "music";
// What musicfit writes in its folder; its cues.json says "musicfit".
const MUSICFIT = ["fitted.wav", "mix.wav", "cues.json", "seams.png", "FIT.md"];
// Files a system leaves in any folder it shows, which say nothing of whose it is.
const CLUTTER = new Set([".ds_store", "thumbs.db", "desktop.ini"]);
// Each command's report, and the names each command writes.
const REPORTS = { "cues.json": "fit", "clean.json": "clean", "check.json": "check" };
const NAMES = {
  fit: ["voice.wav", "mix.wav", "mix.mp4", "cues.json", "phrases.json", "captions.srt", "captions.vtt", "wave.png", "VOICE.md", MUSIC],
  clean: ["voice.wav", "clean.mp4", "clean-words.json", "clean.json", "wave.png", "VOICE.md"],
  check: ["CHECK.md", "check.json", "wave.png"],
};
const KNOWN = new Set(Object.values(NAMES).flat());
// Disks on macOS and Windows ignore letter case, as a rule.
const FOLDS = process.platform === "darwin" || process.platform === "win32";
const fold = (name) => (FOLDS ? name.toLowerCase() : name);
const and = (items) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);

// A file's name as a folder name: its letters and digits in any script that
// a screen shows (see text's wordsOf), lower case, the rest as dashes, cut to 60 UTF-16 units, one fewer where
// the cut would fall between the two halves of a character, where it left
// the first half alone and the disk wrote U+FFFD in its place (T16 of the
// round 1 review). With `hash`, a name cut short ends in a short hash of
// the whole name instead, within the same 60, so two files whose names
// part only past the cut never share a folder (kit-lessons 3.15).
function slug(file, { hash = false } = {}) {
  const base = path.basename(String(file).replace(/[\\/]+$/, "")).replace(/\.[^.]+$/, "");
  // Letters of any script are kept; what a folder name cannot hold is not.
  const cleaned = wordsOf(base)
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  const cut = (most) => cleaned.slice(0, cleaned.length > most && /[\ud800-\udbff]/.test(cleaned[most - 1]) ? most - 1 : most).replace(/-+$/, "");
  if (hash && cleaned.length > 60) return `${cut(53)}-${crypto.createHash("sha256").update(base.normalize("NFC")).digest("hex").slice(0, 6)}`;
  return cut(60) || "voice";
}

// Where a link that leads nowhere points, or null when `at` is no link.
function linkOf(at) {
  try {
    return fs.lstatSync(at).isSymbolicLink() ? fs.readlinkSync(at) : null;
  } catch {
    return null;
  }
}

// A folder on the way to `dir` as the refusals name it: "it" for `dir`
// itself, and any other as the user named `dir`.
const named = (dir, folder, p = path) => (folder === p.resolve(dir) ? "it" : p.isAbsolute(String(dir)) ? folder : p.relative(process.cwd(), folder) || folder);

// Why a run writes nothing to `dir` over a link that can lead it elsewhere,
// in the words that follow the folder's name in a refusal, or null (see
// links.js, the same in every kit). `files` are the ones the user gave, as
// they were given: a link that leads out of a folder of theirs is refused as
// one that leads out of the start folder is. A link that leads nowhere is
// nearest()'s to name.
const linked = (dir, files) => throughLink(dir, { kit: "voiceoverfit", files });

// The nearest folder that is there, walking up from `dir`. The root of a
// drive or share that is not there is its own parent, so the walk stops on
// it instead of going round forever. A link on the way to what is not
// there is no folder still to be made: the run could not make it at its
// end, so it is refused now, the --out itself included.
function nearest(dir, { p = path, exists = fs.existsSync, link = linkOf } = {}) {
  let at = p.resolve(dir);
  while (!exists(at)) {
    const to = link(at);
    if (to !== null) throw new ArgumentError(`Cannot write to ${dir}: ${named(dir, at, p)} is a link to ${cut(to)}, which is not there`);
    const up = p.dirname(at);
    if (up === at) throw new ArgumentError(`Cannot write to ${dir}: ${at} is not there`);
    at = up;
  }
  return at;
}

// Whether the folder can be made and written, checked before any work: its
// path, made whole, leaves room for every path a run makes in it (see
// tooLong, and noRoom for what the system itself takes), no link leads to it
// that voiceoverfit does not follow (see linked), the nearest folder
// that is there has to be one, and writable, and its disk has to take the
// name of each folder still to be made in it (see pastDisk). A wrong --out
// is a wrong argument. `files` are the ones the user gave (see linked).
// Returns that nearest folder, held (see holdHome) from before the way to it
// is judged, and looked at again after.
function writable(dir, files = []) {
  const long = tooLong(dir);
  if (long) throw new ArgumentError(long);
  const at = nearest(dir);
  const home = holdHome(at);
  const wrong = linked(dir, files) || movedFrom(dir, files) || turned(dir, home);
  if (wrong) throw new ArgumentError(`Cannot write to ${dir}: ${wrong}`);
  const past = pastDisk(dir, { makes: true });
  if (past) throw new ArgumentError(`Cannot write to ${cut(dir)}: it ${past}`);
  if (noRoom(dir, OUT_ROOM)) throw new ArgumentError(`The folder this run would write in, ${cut(path.resolve(dir))}, is ${bytesOf(path.resolve(dir))} bytes as a whole path, and a run writes files in it, and beside it, whose paths are up to ${OUT_ROOM} bytes longer, past what the system takes: give --out a folder with a shorter path`);
  try {
    if (!fs.statSync(at).isDirectory()) throw Object.assign(new Error(`${at} is a file`), { code: "ENOTDIR" });
    fs.accessSync(at, fs.constants.W_OK);
  } catch (err) {
    const why = { EACCES: "permission denied", EPERM: "permission denied", EROFS: "the disk is read-only", ENOTDIR: "a file is in the way" }[err.code] || err.message;
    throw new ArgumentError(`Cannot write to ${dir}: ${why}`);
  }
  if (fs.existsSync(path.resolve(dir)) && !fs.statSync(path.resolve(dir)).isDirectory()) throw new ArgumentError(`Cannot write to ${dir}: a file is in the way`);
  return home;
}

// What is at a path itself, a link not followed; undefined when nothing is.
const lstat = (at, options = {}) => fs.lstatSync(at, { ...options, throwIfNoEntry: false });

// Which file a path is, whatever way it is reached: through a link, or in
// other letters on a disk that ignores letter case. null when it is not there.
// On Windows it is looked at by its real path: Node 22.12 to 22.16, 24.0 and
// 24.1 give a file's disk there by a link to it, and none by its own name.
function identity(file) {
  try {
    const s = fs.statSync(process.platform === "win32" ? realOf(file) : file, { bigint: true });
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
    const json = JSON.parse(readRegular(file));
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
// `family` list (see listed): what earlier runs of that family wrote there,
// each with the report that lists it.
function listedIn(target, family) {
  const names = new Map();
  for (const [file, of] of Object.entries(REPORTS)) {
    const r = readJson(path.join(target, file));
    // One that keeps no size and hash of them vouches for none (see keptBy).
    if (!r || !r.voiceoverfit || r.kind !== of || familyOf(of) !== family || !keepsSums(r)) continue;
    for (const n of listed(of, r)) if (!names.has(n)) names.set(n, file);
  }
  return names;
}

// A sum as a run keeps one (see cues' keptSumOf): the size, a colon and 32
// hex digits.
const isSum = (s) => typeof s === "string" && /^\d+:[0-9a-f]{32}$/.test(s);

// A report's text as its sum is made, and that sum, of the text without
// the sum itself, which it keeps as `sums[<its name>]`: read and written
// again, a report gives the text it was hashed as whatever its line ends and
// its escapes (it is written with json's toJson), so an edit of its values,
// and not of how it is laid out, changes it.
const reportText = (r) => JSON.stringify(r, null, 2) + "\n";
function sealOf(r, name) {
  const copy = JSON.parse(JSON.stringify(r));
  if (copy.sums && typeof copy.sums === "object") delete copy.sums[name];
  const text = reportText(copy);
  return `${Buffer.byteLength(text)}:${crypto.createHash("sha256").update(text).digest("hex").slice(0, 32)}`;
}

// What an earlier voiceoverfit report keeps of the files its run wrote: a
// Map of each name it lists (see listed), musicfit's files in music/ by
// music/<name>, to the size and hash it keeps of that file (`sums`, see
// writeReport), and of itself. A report that keeps none (see keepsSums) is
// refused before any work (see claim): nothing tells its run's files from
// a file the user put or edited there since, where such a report was taken
// at its word and a captions.srt of the user's own under one of its names
// was replaced with no word of it.
const keepsSums = (r) => Boolean(r.sums && typeof r.sums === "object" && !Array.isArray(r.sums));
function keptBy(kind, r, file) {
  const kept = new Map();
  if (!keepsSums(r)) return kept;
  const sums = r.sums;
  for (const name of listed(kind, r)) {
    if (name === MUSIC) {
      for (const entry of MUSICFIT) if (Object.hasOwn(sums, `${MUSIC}/${entry}`) && isSum(sums[`${MUSIC}/${entry}`])) kept.set(`${MUSIC}/${entry}`, sums[`${MUSIC}/${entry}`]);
    } else if (Object.hasOwn(sums, name) && isSum(sums[name])) kept.set(name, sums[name]);
  }
  if (Object.hasOwn(sums, file) && isSum(sums[file])) kept.set(file, sums[file]);
  return kept;
}

// The files in `target` that an earlier voiceoverfit run of the family
// `family` wrote and that no longer hold what its report keeps of them (see
// keptBy), trimmed or edited in place, or another file saved over one, by
// name in the folder, in the order a run writes them; empty where none has
// changed. Only those this run replaces or removes count: the names it
// writes (`names`) and the earlier run's that it does not write again, a
// folder under one of those names, which no run moves, aside, and of
// music/, musicfit's files there where this run fills it or empties it. A
// file that is no regular file where the run wrote one has changed too. An
// input the run has read whole (`readIds`, as an earlier fit's cues.json
// given as --cues is) is the run's to replace. `seen`, where given, keeps
// what each file it found unchanged was, for a look just before the move
// (see stage's finish).
async function changedIn(target, family, { names, music = false, readIds = new Set(), seen = null }) {
  const changed = [];
  const look = async (name, sum) => {
    const at = path.join(target, ...name.split("/"));
    const there = lstat(at);
    if (!there || (there.isDirectory() && !there.isSymbolicLink())) return;
    if (readIds.has(identity(at))) return;
    if (!there.isFile() || !(await heldSum(at, sum))) changed.push(name);
    else if (seen) seen.set(name, keepFound(at));
  };
  for (const [file, of] of Object.entries(REPORTS)) {
    if (familyOf(of) !== family) continue;
    const at = path.join(target, file);
    if (!lstat(at)) continue;
    const r = readJson(at);
    if (!r || !r.voiceoverfit || r.kind !== of) continue;
    const kept = keptBy(of, r, file);
    // A file the report lists but keeps no size and hash of cannot be told
    // from one the user put there: it is not the run's to replace either.
    // A report that keeps none of them is refused before any work.
    if (keepsSums(r)) {
      for (const name of listed(of, r)) {
        if (name === MUSIC) {
          const folder = lstat(path.join(target, MUSIC));
          if (folder && folder.isDirectory() && !folder.isSymbolicLink()) for (const entry of musicfitEntries(path.join(target, MUSIC))) if (!MUSICFIT.some((n) => kept.has(`${MUSIC}/${n}`) && sameName(path.join(target, MUSIC), entry, n))) changed.push(`${MUSIC}/${entry}`);
          continue;
        }
        const there = lstat(path.join(target, name));
        if (there && !(there.isDirectory() && !there.isSymbolicLink()) && !kept.has(name) && !readIds.has(identity(path.join(target, name)))) changed.push(name);
      }
      if (!kept.has(file) && !readIds.has(identity(at))) changed.push(file);
    }
    for (const [name, sum] of kept) {
      if (name === file) {
        // The report itself, held to its own sum, unless it is an input
        // read whole.
        if (readIds.has(identity(at))) continue;
        if (!lstat(at).isFile() || sealOf(r, file) !== sum) changed.push(file);
        else if (seen) seen.set(file, keepFound(at));
        continue;
      }
      if (name.startsWith(`${MUSIC}/`)) {
        const folder = lstat(path.join(target, MUSIC));
        if (!(music || listed(of, r).includes(MUSIC)) || !folder || !folder.isDirectory() || folder.isSymbolicLink()) continue;
        if (!musicfitEntries(path.join(target, MUSIC)).some((e) => sameName(path.join(target, MUSIC), e, name.slice(MUSIC.length + 1)))) continue;
      }
      await look(name, sum);
    }
  }
  const order = [...names, ...NAMES.fit, ...NAMES.clean, ...NAMES.check];
  const rank = (n) => (order.includes(n.split("/")[0]) ? order.indexOf(n.split("/")[0]) : order.length);
  return [...new Set(changed)].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1));
}

// What tells a file from one that came in its place or was written since,
// as the hash a run keeps is keyed (see cues' wholeSumOf).
function statKey(at) {
  const s = lstat(at);
  return s ? `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}` : null;
}

// The same with the file held open until it is asked again (see asFound) or let
// go. FAT and exFAT, as a memory card has, keep no number of a file and its
// times by the hundredth or by two seconds: Linux gives it another number, and
// the times the disk has, once it has let it go from its memory, which it does
// with none that is open. Without it a run into an earlier run's folder there
// could end, its work done, with "cues.json changed since voiceoverfit wrote
// it" of a file nobody had touched. Windows has numbers of its own, and moves no
// file that is open. One that cannot be opened has its numbers as they are.
function keepFound(at) {
  let fd = null;
  try {
    if (process.platform !== "win32") fd = fs.openSync(at, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW);
  } catch {
    // Told by its numbers all the same.
  }
  return { key: statKey(at), fd };
}
function dropFound(found) {
  if (found.fd !== null) fs.closeSync(found.fd);
  found.fd = null;
}
// Let go before it is moved, as some network disks move no file held open.
function asFound(at, found) {
  const same = statKey(at) === found.key;
  dropFound(found);
  return same;
}

// Writes a run's report, cues.json, clean.json or check.json, into its work
// folder once every other file the run writes is there: with the size and
// a hash of each of them (`sums`, see cues' keptSumOf), musicfit's files in
// music/ as music/<name>, read without holding the main thread, and of the
// report itself, of its text without that one (see sealOf). A later run
// into the folder replaces or removes them only while they hold what it
// keeps (see changedIn), as each is the user's once written, and a check
// reads a track by its report only while the track holds it (see
// voice-check's changedSince), where a report kept a hash of voice.wav
// alone and a mix.mp4 trimmed in place, or a captions.srt corrected by
// hand, was replaced with no word of it.
async function writeReport(work, report, result, names) {
  const sums = {};
  for (const name of names) {
    if (name === report) continue;
    if (name === MUSIC) {
      const folder = path.join(work, MUSIC);
      const s = lstat(folder);
      if (!s || !s.isDirectory()) continue;
      const entries = musicfitEntries(folder);
      for (const entry of MUSICFIT.filter((n) => entries.includes(n))) {
        const sum = await keptSumOf(path.join(folder, entry));
        if (sum) sums[`${MUSIC}/${entry}`] = sum;
      }
      continue;
    }
    const sum = await keptSumOf(path.join(work, name));
    if (sum) sums[name] = sum;
  }
  result.sums = sums;
  result.sums[report] = sealOf(result, report);
  fs.writeFileSync(path.join(work, report), `${toJson(result, 2)}\n`);
}

// Files an earlier run wrote that changed since, as a refusal names them,
// through the folder as it was given: "<dir>/captions.srt and <dir>/mix.mp4
// changed since voiceoverfit wrote them. Move them elsewhere first, or give
// the run another folder with --out." Where that run's report is one of
// them, moved alone it leaves that run's other files with no report to
// list them, and the next run was refused for every one of them: the way
// out moves them all, or takes another folder.
function changedSaid(dir, changed) {
  const one = changed.length === 1;
  const said = `${and(changed.map((n) => path.join(dir, ...n.split("/"))))} changed since voiceoverfit wrote ${one ? "it" : "them"}.`;
  if (changed.some((n) => Object.hasOwn(REPORTS, n))) return `${said} Give the run another folder with --out, or move that run's files elsewhere first, with ${one ? "it" : "them"}.`;
  return `${said} Move ${one ? "it" : "them"} elsewhere first, or give the run another folder with --out.`;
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
// Asynchronous, as it hashes the files an earlier run wrote there without
// holding the main thread (see changedIn).
async function claim(dir, { kind, music = false, inputs = [], writes = null, read = [] }) {
  const files = inputs.filter(Boolean).map(String);
  const home = writable(dir, files);
  claimed.add(String(dir));
  const names = (writes || NAMES[kind]).filter((n) => NAMES[kind].includes(n) && (n !== MUSIC || music));
  const target = path.resolve(dir);
  const readIds = new Set(read.filter(Boolean).map(identity).filter(Boolean));
  // `by` keeps which report listed each earlier name, which the move-in
  // names where that report no longer vouches for it (see stage's finish).
  // `home` is the folder the run writes in, held, or the nearest one to it that
  // is there (see writable).
  const plan = { kind, names, music, dir, target, files, home, earlier: new Set(), by: new Map(), readIds };
  if (home.at !== target) return plan;
  const held = reach(home, target);
  const where = (name) => path.join(dir, name);
  const family = familyOf(kind);
  for (const [file, of] of Object.entries(REPORTS)) {
    const at = path.join(held, file);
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
    // A report that keeps no size and hash of the files it lists vouches
    // for none of them (see keptBy), where a run took one at its word and
    // replaced the user's own captions.srt under one of its names. The way
    // out moves the report with them, as changedSaid's does: moved without
    // it, they left the report there and the run refused again.
    if (!keepsSums(r)) throw new ArgumentError(`${where(file)} lists the files of a voiceoverfit run but keeps no size and hash of them, so this run cannot tell whether they are as that run wrote them. Give the run another folder with --out, or move that run's files elsewhere first, with it.`);
    for (const n of listed(of, r)) {
      plan.earlier.add(n);
      if (!plan.by.has(n)) plan.by.set(n, file);
    }
  }
  // A music/ that is a link points outside this folder: nothing is written
  // through it, and a run without music leaves it as it is.
  const musicAt = path.join(held, MUSIC);
  const musicStat = lstat(musicAt);
  if (musicStat && musicStat.isSymbolicLink()) {
    if (music) throw new ArgumentError(`${where(MUSIC)} is a link to ${cut(fs.readlinkSync(musicAt))}, and this run puts musicfit's fit of the track in music/. voiceoverfit does not write through a link: give the run another folder with --out.`);
    plan.earlier.delete(MUSIC);
  }
  // A name this run writes as a file must not be a folder there, and music
  // must be a folder.
  for (const name of names) {
    const at = path.join(held, name);
    if (!fs.existsSync(at)) continue;
    const isDir = fs.statSync(at).isDirectory();
    if (name === MUSIC ? !isDir : isDir) throw new ArgumentError(`${where(name)} is a ${isDir ? "folder" : "file"}, and this run writes its ${name === MUSIC ? "music folder" : name} there. Move it, or give the run another folder with --out.`);
  }
  const musicThere = Boolean(musicStat) && !musicStat.isSymbolicLink() && musicStat.isDirectory();
  if (music && musicThere) {
    const why = musicOwner(musicAt);
    if (why) throw new ArgumentError(`${where(MUSIC)} is not musicfit's: ${why}. voiceoverfit puts musicfit's fit of the track there. Move those files, or give the run another folder with --out.`);
  }
  // No input may be a file this run writes or removes, by any path: moved
  // elsewhere first, it is no longer in the way, where a copy left it there.
  const touched = [...new Set([...names, ...plan.earlier])].filter((n) => n !== MUSIC);
  const musicTouched = musicThere && (music || plan.earlier.has(MUSIC));
  for (const input of inputs.filter(Boolean)) {
    const id = identity(input);
    if (!id) continue;
    for (const name of readIds.has(id) ? [] : touched) {
      if (identity(path.join(held, name)) === id) throw new ArgumentError(`${input} is a file this run writes in ${dir} (${name}). Move it elsewhere first, or pick another folder with --out.`);
    }
    if (musicTouched && isInside(input, musicAt)) throw new ArgumentError(`${input} is in ${where(MUSIC)}, which this run ${music ? "fills with musicfit's fit of the track" : "empties of an earlier run's music"}. Move it elsewhere first, or pick another folder with --out.`);
  }
  // A file an earlier run wrote there, which this run would replace or
  // remove, that no longer holds what that run wrote, as its report keeps
  // it, has changed since: the user's now, not this run's to replace, where
  // a run replaced a mix.mp4 trimmed in place, or captions.srt corrected by
  // hand, with no word of it. Its report itself counts too.
  const changed = await changedIn(held, family, { names, music, readIds });
  if (changed.length) throw new ArgumentError(changedSaid(dir, changed));
  // A file under a name this run writes that no earlier voiceoverfit run
  // wrote is the user's, or another tool's: it is not replaced.
  const theirs = names.filter((n) => n !== MUSIC && !plan.earlier.has(n) && lstat(path.join(held, n)));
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
// folder, no character that acts on a terminal or that no screen shows (see
// text's shownWhole), neither . nor .., which name a folder (S10 of the round
// 2 review), and a length a disk takes. A report may come from anyone, with a
// shared or downloaded project, and its names go to the terminal and into
// sentences, where one spelled a sentence no screen shows, as escapes in the
// JSON.
function plainName(name) {
  return typeof name === "string" && name.length > 0 && name.length <= 255 && name !== "." && name !== ".." && !/[\/\\]/.test(name) && shownWhole(name) ? name : null;
}

// What a run found in its folder (see finish), with the earlier run of
// another job it replaced there, if any (see earlierRun).
function replacedBy(folder, replaces) {
  if (!replaces) return folder;
  return { ...folder, ...(replaces.fit ? { replacedFitOf: replaces.fit } : {}), ...(replaces.clean ? { replacedCleanOf: replaces.clean } : {}) };
}

// Windows can refuse to move or remove a file or a folder for a moment while a
// virus scanner or a sync client reads what was just written, so a step is tried
// again there, as the sibling kits do, for up to two seconds, which all the steps
// given to one of these share. Synchronous, like the steps it is part of.
const patient = () => {
  let waited = 0;
  return (step) => {
    for (;;) {
      try {
        return step();
      } catch (err) {
        if (process.platform !== "win32" || !["EPERM", "EACCES", "EBUSY", "ENOTEMPTY"].includes(err.code) || waited >= 2000) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
        waited += 50;
      }
    }
  };
};
const rename = (from, to) => patient()(() => fs.renameSync(from, to));

// Where the run reaches a folder it holds through its descriptor, as
// /proc/self/fd/<n>: on Linux. Elsewhere it reaches the folder by its name,
// looked at against what it holds before each step (see stage).
const THROUGH = process.platform === "linux";
const { O_RDONLY, O_DIRECTORY = 0, O_NOFOLLOW = 0 } = fs.constants;
// The user the run runs as, or null where the system has no such id: asked
// as a folder is judged, not as this file is loaded, as makersmcp and
// MakersMCP-Api load it with voiceoverfit.js to judge a call, a load that
// reads nothing of the machine.
// Every look at a folder held is one of bigints, as those at files are (see led.js).
const WHOLE = { bigint: true };
const userId = () => (typeof process.getuid === "function" ? process.getuid() : null);

// A folder opened as a descriptor without following a link, and what it is
// by that descriptor: { fd, st, uid, mode, folder }. Windows opens no
// folder so: there `fd` is null, and what it is comes by its name.
function openFolder(at) {
  let fd = null;
  try {
    fd = fs.openSync(at, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  } catch (err) {
    if (process.platform !== "win32") throw err;
  }
  const st = fd === null ? fs.lstatSync(at, { bigint: true }) : fs.fstatSync(fd, { bigint: true });
  return { fd, st, uid: Number(st.uid), mode: Number(st.mode), folder: st.isDirectory() && !st.isSymbolicLink() };
}

// How the run reaches a folder it holds, named `at`: through its descriptor
// where it can, else by its name.
const reach = (held, at) => (THROUGH && held.fd !== null ? `/proc/self/fd/${held.fd}` : at);

// Whether a name is, as it is looked at, the folder held.
function isHeldFolder(at, held) {
  const st = lstat(at, { bigint: true });
  return Boolean(st) && st.isDirectory() && !st.isSymbolicLink() && oneFolder(st, held.st);
}

// The folder a run writes in, or makes its folder in, held from the look that
// judges the way to it (see writable) to the run's end, as { at, fd, st, place }:
// its name, its descriptor, the look at it and its path on the disk then. A
// name can lead elsewhere at every look: where the start folder was renamed
// while a run worked and a link put at its name, the run wrote behind that link
// and replaced an earlier run's files there, with exit 0, and where a link
// changed places with the out folder again and again, part of a run's files
// went by it. On Linux all the run makes, moves and removes there goes through
// the descriptor, as with its hidden folder (see stage), and its name is held
// against it first (see turned); elsewhere the name is looked at so alone. By
// its name also where the system opens no folder, as Windows, or this user may
// write in it and not read it. `planned` has the ones no run writes in yet,
// which a dry run lets go of as it ends (see letPlansGo).
const planned = new Set();
function holdHome(at) {
  let fd = null;
  try {
    if (process.platform !== "win32") fd = fs.openSync(at, O_RDONLY | O_DIRECTORY);
  } catch {
    // Reached by its name.
  }
  const st = fd === null ? lookAt(at) : fs.fstatSync(fd, WHOLE);
  if (!st) throw Object.assign(new Error(`${at} is not there any more`), { code: "ENOENT" });
  if (fd !== null) media.holdFolder(fd, at);
  const home = { at, fd, st, place: placeOf(at) };
  planned.add(home);
  return home;
}
function letPlansGo() {
  for (const home of planned) letHomeGo(home);
  planned.clear();
}
// The folder of the name `name` in one held so, held too; null where none is
// there, or a link.
function holdIn(home, name) {
  const by = path.join(reach(home, home.at), name);
  const st = lstat(by, WHOLE);
  if (!st || !st.isDirectory()) return null;
  let fd = null;
  try {
    if (process.platform !== "win32") fd = fs.openSync(by, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  } catch (err) {
    if (err.code !== "EACCES" && err.code !== "EPERM") return null;
  }
  const at = path.join(home.at, name);
  if (fd !== null) media.holdFolder(fd, at);
  return { at, fd, st: fd === null ? st : fs.fstatSync(fd, WHOLE), place: placeOf(at) };
}
function letHomeGo(home) {
  if (home.fd === null) return;
  media.letFolderGo(home.fd);
  try {
    fs.closeSync(home.fd);
  } catch {
    // Closed already.
  }
  home.fd = null;
}

// A folder the run has just made for itself in one other users may change, as
// musicfit's in a temp folder without the sticky bit, `what` in words, held
// from here on as the hidden folder is (see staged). With its steps by the
// name, another user's link or another folder of the person's put under that
// name was written in and handed to musicfit, and the run's removal took the
// voice.wav and the music files in it. `at(name)` is how the run reaches a
// name in it: through the descriptor on Linux, elsewhere by its own name,
// looked at first. `still()` stops the run where that name is no longer the
// folder held: asked before and after the one step that goes by it anywhere, a
// program working there. `remove()` takes the folder itself, where it is empty
// and its name still its own, and lets it go.
function holdOwn(folder, what) {
  const other = () => new Error(`Another folder came in the place of ${folder} as it was made, so the run did not use it`);
  let held;
  try {
    held = openFolder(folder);
  } catch {
    throw other();
  }
  const by = reach(held, folder);
  const own = userId();
  try {
    if (!held.folder || (own !== null && held.uid !== own)) throw other();
    if (fs.readdirSync(by).length) throw new Error(`Files were put in ${folder} as it was made, so the run did not use it`);
  } catch (err) {
    letHomeGo(held);
    throw err;
  }
  if (held.fd !== null) media.holdFolder(held.fd, folder);
  const still = () => {
    if (!isHeldFolder(folder, held)) throw new ArgumentError(`The run stopped: ${folder}, ${what}, was moved, or another folder came in its place, while the run worked`);
  };
  return {
    by,
    still,
    at(...names) {
      if (by === folder) still();
      return path.join(by, ...names);
    },
    remove() {
      const name = by === folder ? folder : `${by}/../${path.basename(folder)}`;
      try {
        if (isHeldFolder(name, held)) fs.rmdirSync(name);
      } catch {
        // Kept by what else is in it.
      }
      letHomeGo(held);
    },
  };
}
const placeOf = (at) => {
  try {
    return fs.realpathSync.native(at);
  } catch {
    return null;
  }
};

// Whether the name `at` leads to the folder that `was` is a look at. A disk
// that gives a folder another number at every look, as some reached over a
// network do, has its path there, `place`, compared, where one is given.
function leadsTo(at, was, place = null) {
  const now = lookAt(at);
  if (now === undefined || (now && oneFolder(now, was))) return true;
  const again = now && lookAt(at);
  return Boolean(again) && !oneFolder(now, again) && (place === null || place === placeOf(at));
}
// Why the name of a folder held leads to it no longer, in words of a refusal
// of `dir`, or null while it does.
function turned(dir, home) {
  if (leadsTo(home.at, home.st, home.place)) return null;
  const name = named(dir, home.at);
  if (!lookAt(home.at)) return `${name} was moved or removed while the run worked`;
  return `another folder came in ${name === "it" ? "its place" : `the place of ${name}`} while the run worked`;
}
// The same of a folder `dir` is named by that the run knew before it judged the
// way there: the one it was started in, or one a file it has opened was in
// then. With a link put at the name of such a folder, what the link led to was
// taken for that folder, and nothing by it led out of there.
function movedFrom(dir, files) {
  let start = null;
  try {
    start = process.cwd();
  } catch {
    // Gone: links.js has said so of a name from there.
  }
  const whole = path.resolve(start || "", dir);
  const known = start === null ? [] : [[start, lookAt("."), "the folder voiceoverfit runs in"]];
  for (const file of files) if (start !== null || path.isAbsolute(file)) known.push([path.dirname(path.resolve(start || "", file)), homeOf(file), `the folder ${file} is in`]);
  const by = ([folder]) => whole === folder || whole.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep);
  const gone = known.find((one) => one[1] && by(one) && !leadsTo(one[0], one[1]));
  return gone ? `${gone[2]} was moved or removed, or another came in its place, while the run worked` : null;
}

// Everything inside a folder the run reaches at `dir`, removed entry by
// entry, never through a link (kit-lessons 3.3): a folder in it is opened
// without following a link and emptied through its own descriptor, then
// removed by its name in the folder it is in, and anything else is
// unlinked, a link as the link itself. Whether all of it went: a file held
// open on Windows for longer than `wait` waits (see patient) stays, and the
// rest goes. `keep`, a name in it, is left.
function clearInside(dir, keep = null, wait = patient()) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  let all = true;
  for (const e of entries) {
    if (e.name === keep) continue;
    const at = path.join(dir, e.name);
    try {
      if (!e.isDirectory()) {
        wait(() => fs.unlinkSync(at));
        continue;
      }
      let sub;
      try {
        sub = openFolder(at);
      } catch (err) {
        // A link or a file in a folder's place is unlinked as it is.
        if (err.code !== "ELOOP" && err.code !== "ENOTDIR") throw err;
        fs.unlinkSync(at);
        continue;
      }
      let went = false;
      try {
        went = clearInside(reach(sub, at), null, wait);
      } finally {
        if (sub.fd !== null) fs.closeSync(sub.fd);
      }
      if (went) wait(() => fs.rmdirSync(at));
      else all = false;
    } catch {
      all = false;
    }
  }
  return all;
}

// A folder of the run's removed: what is in it, through the descriptor it
// is held by, and then the folder itself by its name, only while that name
// is still the folder held, and only once empty, so another folder put
// under its name is never emptied or removed. A recursive removal by the
// name removed whatever stood there, as a private folder of the person's
// that another user renamed onto it while the run worked (S14 of the third
// review round). Where the folder is reached by its name, nothing is
// removed once the name is another folder's. On Linux that name is asked
// for in the folder it is in now, as the out folder can be moved while the
// run works and takes it along: an empty one stayed there, with the run
// saying the folder is as it was. Whether it went.
// The run's mark goes last of all, and comes back where the folder stays,
// so a later run's sweep still knows it for a run's (see removeStale).
function removeHeld(at, held) {
  const through = THROUGH && held.fd !== null;
  if (!through && !isHeldFolder(at, held)) return false;
  const inside = through ? `/proc/self/fd/${held.fd}` : at;
  const name = through ? `${inside}/../${path.basename(at)}` : at;
  const wait = patient();
  if (!clearInside(inside, MARK, wait)) return false;
  try {
    wait(() => fs.unlinkSync(path.join(inside, MARK)));
  } catch {
    // None there.
  }
  if (isHeldFolder(name, held)) {
    try {
      wait(() => fs.rmdirSync(name));
      return true;
    } catch {
      // Held open (on Windows): left for a later run to sweep.
    }
  } else return false;
  try {
    fs.writeFileSync(path.join(inside, MARK), `voiceoverfit ${process.pid}\n`, { flag: "wx" });
  } catch {
    // It stays all the same.
  }
  return false;
}

// Why the files could not go in, and where the folder stands.
function moveError(err, plan, kept) {
  const after = kept ? `Some of the files it held could not be put back; they are in ${kept}, which no later run removes.` : `${plan.dir} is as it was${["EBUSY", "EPERM", "EACCES"].includes(err.code) ? "; close the file and run again" : ""}.`;
  // A file of an earlier run's that changed while this run worked (see
  // changedIn): said as the refusal before any work says it, and refused
  // as it is (exit 2), the folder as it was, where a check that exited 1
  // for it was read as a check that ran and failed, with the user's own
  // CHECK.md taken for its report.
  if (err.changed) return new ArgumentError(`Could not move the new files into ${plan.dir}: ${changedSaid(plan.dir, err.changed)} ${after}`);
  // The report that listed an earlier run's files no longer vouches for
  // them: edited into something else, replaced or taken away while this
  // run worked. Refused so too, naming that report, where the run moved
  // aside and replaced every file it had listed, the user's edits with
  // them, or removed them in the remove branch, with exit 0 (D13). Its way
  // out is another folder: where the user's own JSON was saved over the
  // report, moving that run's files elsewhere left it there, and the next
  // run was refused for it.
  if (err.gone) return new ArgumentError(`Could not move the new files into ${plan.dir}: ${path.join(plan.dir, err.gone)} is no longer the voiceoverfit report it was when this run began. Give the run another folder with --out. ${after}`);
  const name = err.file ? path.join(plan.dir, err.file) : plan.dir;
  const held = ["EBUSY", "EPERM", "EACCES"].includes(err.code);
  const why = held ? `${name} is held open by another program, or may not be changed (${err.code})` : `${name}: ${media.inWords(err.message)}`;
  // A link put at the folder's name, or on its way, while the run worked
  // (see linked), refused as before any work.
  if (err.link) return new ArgumentError(`Could not move the new files into ${plan.dir}: ${err.link}. ${after}`);
  // Another folder there, or none: the run held the one it was to write in
  // (see holdHome), and none of its files went in either.
  if (err.turned) return new ArgumentError(`Could not move the new files into ${plan.dir}: ${err.turned}. None of them went in.`);
  // A file of the user's that came under a name the run writes is refused
  // so too: the folder no longer suits the run.
  if (err.came) return new ArgumentError(`Could not move the new files into ${plan.dir}: ${why}. ${after}`);
  return Object.assign(new Error(`Could not move the new files into ${plan.dir}: ${why}. ${after}`), { code: err.code });
}

// A work folder that holds what could not be put back is kept: renamed to
// voiceoverfit-kept-<pid>-<hex>, which shows and which no sweep takes for a
// work folder a killed run left, with a note in it that says so even when
// the rename fails (a file held open on Windows stops it). It is given back
// the mode mkdir gave it (`mode`), so whoever may open the folder it is in
// may open it.
const KEPT = "voiceoverfit-kept.txt";
// The mark a run writes in its hidden folder once it is the run's own.
const MARK = ".voiceoverfit";
// Another folder under the name of the run's hidden folder, found by a look
// before a step that uses the name: the run stops, and the output folder is
// as it was (S14 of the third review round).
const hiddenGone = (plan, work) => new ArgumentError(`The run stopped: another folder came in the place of the run's hidden folder ${work} while it worked. ${plan.dir} is as it was.`);
const KEPT_NAME = /^voiceoverfit-kept-\d+-[0-9a-f]{6}$/;

// ─── how long a path may be ────────────────────────────────────────────────
// Linux takes no path of 4096 bytes, as PATH_MAX counts its end. How long a
// name in one may be is for its disk to say: ext4 takes 255 bytes and NTFS,
// on Linux too, 255 letters as UTF-16 counts them, so a folder named with 99
// Japanese letters, 297 bytes, is one on a Windows disk and can be none on
// ext4. build() refuses a name of more than 255 such letters by a value's
// form alone (longName), and the disk is asked about any other before any
// work (pastDisk).
const PATH_MOST = 4095;
const NAME_MOST = 255;
const bytesOf = (text) => Buffer.byteLength(String(text));
// The most a run adds to its folder's path by the names it makes there, by
// their names on any system: its hidden work folder, named after the run's
// process, whose number takes 10 digits at most (Windows), or the folder
// that becomes, kept beside it where a run cannot put back what it moved
// aside, and in either the longest name it holds: what the run writes
// (NAMES), musicfit's files in music/ (MUSICFIT), each as an earlier run's
// is moved aside into .old, the longest the run's own temporary files take
// in .work (voice-clean.js's trimmed.f32), the mark and the kept note. So a
// folder of OUT_MOST bytes leaves every file a run writes or keeps a path
// the system takes, and one past it is refused before any work, where its
// files came out of reach, or the run failed at its end with the system's
// ENAMETOOLONG once its work was done.
const PID_DIGITS = 10;
const WORK_NAME_MOST = Math.max(bytesOf(`.voiceoverfit-${"9".repeat(PID_DIGITS)}-ffffff`), bytesOf(`voiceoverfit-kept-${"9".repeat(PID_DIGITS)}-ffffff`));
const WRITTEN_NAMES = [...new Set(Object.values(NAMES).flat())].flatMap((n) => (n === MUSIC ? MUSICFIT.map((m) => `${MUSIC}/${m}`) : [n]));
const HELD_MOST = Math.max(...[...WRITTEN_NAMES, ...WRITTEN_NAMES.map((n) => `.old/${n}`), ".work/trimmed.f32", MARK, KEPT].map(bytesOf));
const OUT_ROOM = 1 + WORK_NAME_MOST + 1 + HELD_MOST;
const OUT_MOST = PATH_MOST - OUT_ROOM;

// The names in a path, in order.
const namesIn = (file) => String(file).split(process.platform === "win32" ? /[\\/]/ : "/").filter(Boolean);

// The first name in a path of more than NAME_MOST characters, as UTF-16
// counts them, two for an emoji, or null: neither disk takes one, as a name
// has no more such letters than bytes.
const longName = (file) => namesIn(file).find((name) => name.length > NAME_MOST) || null;

// What the system answers when it is asked for what is at a path: "there",
// or the error's code. A path longer than it takes and a name longer than
// its disk takes are both ENAMETOOLONG, with nothing made.
function askedOf(at) {
  try {
    fs.lstatSync(at);
    return "there";
  } catch (err) {
    return err.code;
  }
}

// The nearest name that is there on the way up from the whole path `file`, a
// link that leads nowhere among them, or the root.
function thereFrom(file) {
  let at = file;
  while (askedOf(at) !== "there" && path.dirname(at) !== at) at = path.dirname(at);
  return at;
}

// Whether the system takes no path as long as `file`, or `room` bytes longer
// for what a run makes in that folder: it is asked for one of that length,
// but of names of one letter, so a long path is never blamed on a name in
// it. Linux takes 4095 bytes and macOS 1023. A path through a link that leads
// nowhere is asked for beside that link, as the system follows the link to a
// name of its own, which can be too long as well: `link/voice.wav` was then
// said to be "50 bytes as a whole path, longer than the system takes". The
// first of those names is one that is not there, as a link of that one
// letter can lead to such a name too.
function noRoom(file, room = 0) {
  const whole = path.resolve(String(file));
  const there = thereFrom(whole);
  const at = fs.existsSync(there) ? there : path.dirname(there);
  const rest = bytesOf(whole) + room - bytesOf(at);
  const letter = [..."abcdefghijklmnopqrstuvwxyz"].find((each) => askedOf(path.join(at, each)) === "ENOENT") || "a";
  return askedOf(`${at}${`${path.sep}${letter}`.repeat(rest >> 1)}${letter.repeat(rest % 2)}`) === "ENAMETOOLONG";
}

// Why the path `file` can be no file's or folder's on the disk it is on or
// would be made on, in words that follow "it", or null: the whole path is
// longer than the system takes, asked first, or a name in it than its disk
// takes. Each name is asked for right under the nearest folder that is
// there, as the system stops at the first that is not. Of a path the run
// makes (`makes`), each name still to be made is, as all of them come on that
// folder's disk; of any other, the first alone, as a folder that is not there
// can be a disk's that is not mounted, which may take a name that this one
// does not: such a file is one that is not there. Without this a voice of
// such a name was said not to be there, and an --out of one was said fine by
// the dry run and failed once the run's work was done.
function pastDisk(file, { makes = false } = {}) {
  const whole = path.resolve(String(file));
  if (noRoom(whole)) return `is ${bytesOf(whole)} bytes as a whole path, longer than the system takes`;
  const at = thereFrom(whole);
  const names = fs.existsSync(at) ? namesIn(whole.slice(at.length)) : [];
  // Windows says of a name it takes none of only that nothing is there, and
  // refused to make the folder once the run's work was done.
  const sign = makes && process.platform === "win32" ? names.map((each) => /[<>:"|?*\x00-\x1f]/.exec(each)).find(Boolean) : null;
  if (sign) return `holds a name with ${sign[0] < " " ? "a control character" : `a ${sign[0]}`} in it, which Windows takes in no name: give the run another folder with --out`;
  const name = (makes ? names : names.slice(0, 1)).find((each) => askedOf(path.join(at, each)) === "ENAMETOOLONG");
  return name === undefined ? null : `holds a name of ${bytesOf(name)} bytes, longer than its disk takes`;
}

// Why a run cannot write in the folder `dir`, its --out or the folder it
// takes without one, or null: its path, made whole from the folder the run
// started in, is past OUT_MOST bytes. build() holds an --out given to the
// same bound as it is given, in words of its own; these come once the folder
// is made whole, before any work, for one given from the folder the run
// started in and for the one a run takes without --out.
function tooLong(dir) {
  const whole = path.resolve(String(dir));
  const n = bytesOf(whole);
  if (n <= OUT_MOST) return null;
  return `The folder this run would write in, ${cut(whole)}, is ${n} bytes as a whole path, and a run writes files in it, and beside it, whose paths are up to ${OUT_ROOM} bytes longer, past the ${PATH_MOST} bytes a path may have: give --out a folder whose whole path is at most ${OUT_MOST} bytes`;
}

function keepAside(home, name, held, stuck, mode) {
  const by = path.join(reach(home, home.at), name);
  const at = reach(held, by);
  const as = name.replace(/^\.voiceoverfit-/, "voiceoverfit-kept-");
  for (const each of [mode, mode & 0o777]) {
    try {
      if (held.fd !== null) fs.fchmodSync(held.fd, each);
      else fs.chmodSync(by, each);
      break;
    } catch {
      // Without its setgid bit, where that may not be given (see staged), or
      // kept as it is.
    }
  }
  try {
    const listed = stuck.map((f) => `  ${f.startsWith(at + path.sep) ? path.relative(at, f) : media.inWords(f)}`).join("\n");
    fs.writeFileSync(path.join(at, KEPT), `A voiceoverfit run could not put back what it had moved aside, and kept it here:\n${listed}\nMove these where they belong, then remove this folder. voiceoverfit leaves it alone.\n`);
  } catch {
    // The folder is kept all the same.
  }
  // Renamed by its name only while that name is still the folder held; else
  // it is kept where it went, which its descriptor says on Linux.
  if (!isHeldFolder(by, held)) {
    try {
      return THROUGH && held.fd !== null ? fs.readlinkSync(at) : path.join(home.at, name);
    } catch {
      return path.join(home.at, name);
    }
  }
  try {
    rename(by, path.join(reach(home, home.at), as));
    return path.join(home.at, as);
  } catch {
    return path.join(home.at, name);
  }
}

const live = new Set();
// The folders a run of this process claimed (see claim), as they were given,
// until its files are in, and those its files went into (see finish).
const claimed = new Set();
const filled = new Set();
let hooked = false;

// Written whole at once, as the process ends next: a pipe a reader reads
// slowly refuses a write when it is full, and writeAll writes on until all
// of it went, giving up once the reader has taken nothing for 10 s
// (lib/params.js), where a write that met the full pipe lost the words. An
// error but EAGAIN, as when nobody reads any more, ends the writing.
function say(fd, text) {
  try {
    require("./params").writeAll(fd, text);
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
      if (json) say(1, toJson({ ok: false, error: message }) + "\n");
      say(2, `voiceoverfit: ${oneLine(message)}\n`);
    }
    process.exit(code);
  };
  // Ctrl-C, what a supervisor sends, a closed terminal, Ctrl-\ and those of a
  // supervisor, a timer or a limit on processor time; Ctrl-Break on Windows.
  const signals = process.platform === "win32" ? ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] : ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT", "SIGUSR2", "SIGALRM", "SIGXCPU"];
  // A listener stays on each signal for the whole run, and a signal that
  // comes again while the stop is under way is passed over: with the first
  // one's listener gone, a second SIGTERM, as a supervisor that passes on
  // its group's signal sends one, found the default action and ended the
  // run in the middle of its stop, its work folder left behind.
  let stopping = false;
  for (const signal of signals)
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      stop(128 + os.constants.signals[signal]);
    });
  // However else the process ends, no work folder is left behind.
  process.on("exit", () => {
    children.stopAll();
    for (const s of [...live]) s.abort();
  });
}

// Whether a process has ended and only its number is left, as nobody took it
// up: the first process of many a container never does, so a run killed there
// answered for good, and its hidden folder stayed.
function onlyNumber(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "latin1");
    return "ZX".includes(stat[stat.lastIndexOf(")") + 2]);
  } catch {
    return false;
  }
}

// Whether a process of that number runs on this machine.
function running(pid) {
  try {
    process.kill(pid, 0);
    return !onlyNumber(pid);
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
function sweep(folder, name = folder) {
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
      kept.push(path.join(name, e.name));
      continue;
    }
    const m = /^\.voiceoverfit-(\d+)-[0-9a-f]{6}$/.exec(e.name);
    if (!m) continue;
    if (fs.existsSync(path.join(at, KEPT))) {
      kept.push(path.join(name, e.name));
      continue;
    }
    const pid = Number(m[1]);
    if (pid === process.pid || running(pid) || Date.now() - touched(at) < STALE) continue;
    removeStale(at, (each) => (each === MUSIC ? fs.readdirSync(path.join(at, MUSIC)).every((one) => MUSICFIT.includes(one)) : KNOWN.has(each) || /^\.(?:voiceoverfit|made|old|work)$/.test(each)));
  }
  return kept;
}

// The folders of musicfit's own runs of this user's left in the system's
// temp folder, named `prefix`<pid>-<six of mkdtemp's characters> (see
// musicfit's makeScratch), where musicfit or the run was killed outright
// and nothing removed what it held: each removed as a killed run's hidden
// folder is (see removeStale), once its run is gone and nothing in it has
// changed for 15 minutes (kit-lessons 1.47).
function sweepScratch(folder, prefix) {
  let entries = [];
  try {
    entries = fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (!e.isDirectory() || !e.name.startsWith(prefix)) continue;
    const m = /^(\d+)-[A-Za-z0-9]{6}$/.exec(e.name.slice(prefix.length));
    if (!m) continue;
    const pid = Number(m[1]);
    const at = path.join(folder, e.name);
    if (pid === process.pid || running(pid) || Date.now() - touched(at) < STALE) continue;
    removeStale(at, (each) => /^(?:\.voiceoverfit|out|voice\.wav|music\.[^.]+|\.?musicfit-.+)$/.test(each));
  }
}

// A hidden folder a killed run left, removed as the run's own are (see
// removeHeld), only where it is certainly a run's (kit-lessons 1.47): a
// folder of this user's, opened without following a link, of mode 0700, as
// a run makes its folder before it writes its mark there (see stage), and
// holding that mark. No other user can give a folder of the person's that
// mode, or write into one that has it, so a folder of the person's that
// another user renamed onto such a name is left whole: the mark alone, a
// plain file, another user who may write into a group's folder of the
// person's wrote there, and that folder was swept with what the person
// alone could change in it (S15 of the fourth review round). Windows gives a
// folder no such owner or mode: there it goes only where `made` knows every
// name in it as one a run makes.
function removeStale(at, made) {
  let held;
  try {
    held = openFolder(at);
  } catch {
    return;
  }
  try {
    const own = userId();
    if (!held.folder || (own !== null && (held.uid !== own || (held.mode & 0o777) !== 0o700))) return;
    const mark = lstat(path.join(reach(held, at), MARK));
    if (!mark || !mark.isFile()) return;
    if (own === null && !fs.readdirSync(at).every(made)) return;
    removeHeld(at, held);
  } catch {
    // Not to be looked into: it stays.
  } finally {
    if (held.fd !== null) fs.closeSync(held.fd);
  }
}

// stage(plan): a hidden folder to write in, report() to write the run's
// report there last, then finish() to move the files into the output
// folder, or abort() to leave no trace. finish(), asynchronous, returns
// what was in the folder before and was removed: the earlier run's files
// this run does not write again, and given `whose` ({ kind, job, names },
// as earlierRun takes them) the earlier run of another job it replaced, as
// the folder holds it in that moment. A file that turned up under one of
// its names while it worked and no voiceoverfit report lists, which claim
// would have refused had it been there before, is no earlier run's, and a
// file of an earlier run's that changed meanwhile is the user's, and so is
// one whose report was edited into something else, replaced or taken away
// meanwhile: finish() stops there and leaves the folder as it was, as a
// file held open does.
function stage(plan) {
  const made = [];
  try {
    return staged(plan, made);
  } catch (err) {
    // Nothing of the run's is in them yet.
    removeMade(made);
    throw err;
  }
}
// The folders a run made for its out folder go with it, when nothing else is in
// them, each while its name still is the folder the run made: with one above it
// moved away and a link put there, an empty folder behind that link went.
function removeMade(made) {
  for (const folder of [...made].reverse()) {
    if (!isHeldFolder(folder.at, folder)) break;
    try {
      fs.rmdirSync(folder.at);
    } catch {
      break;
    }
  }
}
function staged(plan, made) {
  const { target } = plan;
  // A link put at the folder's name, or on its way, since claim looked, or
  // another folder: the run would write, sweep and remove files wherever that
  // leads.
  const wrong = linked(plan.dir, plan.files) || turned(plan.dir, plan.home);
  if (wrong) throw new ArgumentError(`Cannot write to ${plan.dir}: ${wrong}`);
  // The folder the hidden one goes in: the out folder where it is there, else
  // the one it is to be made in, come to name by name from the one claim
  // holds, each opened in the one held above it, and made there where it is
  // not there yet, so nothing put at such a name leads the run elsewhere.
  let { home } = plan;
  planned.delete(home);
  const names = path.relative(home.at, target).split(path.sep).filter(Boolean);
  for (const [i, each] of names.entries()) {
    const by = path.join(reach(home, home.at), each);
    const last = i === names.length - 1;
    if (last && !lstat(by)) break;
    let fresh = false;
    if (!last) {
      try {
        fs.mkdirSync(by);
        fresh = true;
      } catch (err) {
        if (err.code !== "EEXIST") throw err;
      }
    }
    const next = holdIn(home, each);
    if (!next) throw new ArgumentError(`Cannot write to ${plan.dir}: something else came in the place of ${named(plan.dir, path.join(home.at, each))} while the run worked`);
    letHomeGo(home);
    home = next;
    if (fresh) made.push(home);
  }
  const kept = [...(home.at === target ? sweep(path.dirname(target)) : []), ...sweep(reach(home, home.at), home.at)];
  const also = kept.length ? { kept } : {};
  const name = `.voiceoverfit-${process.pid}-${crypto.randomBytes(3).toString("hex")}`;
  // The hidden folder as a message names it, and as the run reaches that name.
  const work = path.join(home.at, name);
  const by = path.join(reach(home, home.at), name);
  // The run's own while it works, as its .work is: made with mode 0700,
  // whatever the umask and the folder give, where in a setgid folder of a
  // shared group with umask 0002 both came out group writable, and a member
  // of that group renamed a DASH manifest over musicfit's copy of the track,
  // which musicfit then read, a private recording with it (S11 of the round 2
  // review). mkdir gives it that mode, not a change of mode after it, which
  // takes the setgid bit of such a folder off: the files made in it were the
  // user's own group's then, and out of reach of the folder's under umask
  // 0007, and where nobody may give that bit back, as in a systemd service
  // with RestrictSUIDSGID=yes, the output folder stayed shut to all but the
  // user the run ran as. Another folder put in its place meanwhile is no
  // folder of the run's, and a name in it is no name of the run's: either
  // stops the run.
  fs.mkdirSync(by, { mode: 0o700 });
  // Held from here on by a descriptor, opened without following a link, a
  // folder of this user's (S14 of the third review round): its name stands
  // in a folder other users may change, and another user moved it away
  // while the run worked and put a folder of their own under the name,
  // which the run then wrote into, handed to musicfit with a link to a
  // private recording in it, and renamed into place; or put a private
  // folder of the person's under it, which the run's cleanup removed whole.
  // On Linux every read, write, rename and removal of the run's inside it
  // goes through that descriptor, /proc/self/fd/<n>, and so does every
  // ffprobe and ffmpeg the run starts, given it at that number (see media's
  // passed); elsewhere the name is looked at against it before each step
  // (see look). It is renamed or removed by its name only while that name
  // is still the folder held (see finish and removeHeld).
  let held;
  try {
    held = openFolder(by);
  } catch {
    throw new Error(`Another folder came in the place of ${work} as it was made, so the run did not use it`);
  }
  const at = reach(held, by);
  // The descriptors let go once the run is done with the folder: nothing
  // reaches it through `at` after that.
  let into = null;
  // An earlier run's files as finish() last looked at them, by name.
  const found = new Map();
  const letGo = () => {
    for (const one of [held, home, into]) if (one) letHomeGo(one);
    for (const one of found.values()) dropFound(one);
  };
  const own = userId();
  if (!held.folder || (own !== null && held.uid !== own)) {
    letGo();
    throw new Error(`Another folder came in the place of ${work} as it was made, so the run did not use it`);
  }
  if (held.fd !== null) media.holdFolder(held.fd, work);
  // A file system that keeps no modes, as FAT or exFAT mounted without
  // "quiet", refuses the change with EPERM, where the run stopped with it:
  // there the folder is as private as that file system makes it, and a
  // killed run's folder is not swept, not being of mode 0700, as README's
  // Limits says (D's suspicion of the fifth review round). The folder is
  // the user's own by then (see above), so EPERM says nothing else.
  const setMode = (mode) => {
    try {
      if (held.fd !== null) fs.fchmodSync(held.fd, mode);
      else fs.chmodSync(by, mode);
    } catch (err) {
      if (!["EPERM", "EOPNOTSUPP", "ENOTSUP"].includes(err.code)) throw err;
    }
  };
  // Any name in it stops the run, and the folder is left as it is, its mode
  // with it: a folder that came in its place may be the person's own, which
  // no removal of the run's may touch.
  const empty = () => {
    if (!fs.readdirSync(at).length) return;
    letGo();
    throw new Error(`Files were put in ${work} as it was made, so the run did not use it`);
  };
  empty();
  // Open to others all the same, as a disk that gives every folder a mode of
  // its own makes it, or as an empty folder of the person's put in its place
  // is: shut as far as that disk lets it be, the bits beside the rights kept.
  const shut = (held.mode & 0o7000) | 0o700;
  if (held.mode & 0o077) {
    setMode(shut);
    empty();
  }
  // The mark that tells a later run's sweep this is a run's folder (see
  // removeStale), written once the folder is the run's own.
  fs.writeFileSync(path.join(at, MARK), `voiceoverfit ${process.pid}\n`, { flag: "wx" });
  // The mode mkdir gives a folder there under its umask and its default ACL
  // (kit-lessons 3.11), as one made in the hidden folder shows it, which has
  // that ACL and the setgid bit from the folder it stands in: the one the
  // output folder is to have.
  const asMade = (() => {
    const one = path.join(at, ".made");
    fs.mkdirSync(one);
    const mode = fs.lstatSync(one).mode & 0o7777;
    fs.rmdirSync(one);
    return mode;
  })();
  // Gives the hidden folder that mode, as it is to become the output folder,
  // and says whether it has it. A service that may give no setgid bit is
  // answered EPERM, and for a user who is not in the folder's group the
  // system leaves that bit out and says nothing: there it is shut again.
  const opened = () => {
    setMode(asMade);
    const st = held.fd !== null ? fs.fstatSync(held.fd) : fs.lstatSync(by);
    if ((st.mode & 0o7777) === asMade) return true;
    setMode(shut);
    return false;
  };
  const temp = path.join(at, ".work");
  fs.mkdirSync(temp, { mode: 0o700 });
  // Off Linux the name is looked at against the folder held before each
  // step that reaches the folder by it: another folder there stops the run.
  const look = () => {
    if (THROUGH && held.fd !== null) return;
    if (!isHeldFolder(by, held)) throw hiddenGone(plan, work);
  };
  const gone = (dir) => {
    try {
      patient()(() => fs.rmdirSync(dir));
      return true;
    } catch {
      return false;
    }
  };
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
    // How the run reaches its folder, and the folder's name.
    work: at,
    hidden: work,
    temp,
    keep: false,
    look,
    file: (name) => {
      look();
      return path.join(at, name);
    },
    tempFile: (name) => {
      look();
      return path.join(temp, name);
    },
    // The run's report, written last of its files (see writeReport).
    report: (name, result, names) => {
      look();
      return writeReport(at, name, result, names);
    },
    async finish(whose = null) {
      // Every read of the user's files is done by now.
      media.unchanged();
      look();
      // Emptied through the folder held, and left where a file in it is
      // still held open (on Windows): the next run in this place sweeps it.
      const tempGone = clearInside(temp) && gone(temp);
      // And one put there while the run worked, looked for again once the
      // files there have been read, right before the first is moved.
      // So is the folder at the name held against the one the run writes in.
      const follows = () => {
        const to = linked(plan.dir, plan.files);
        if (to) throw moveError(Object.assign(new Error("link"), { link: to }), plan, null);
        const other = turned(plan.dir, home);
        if (other) throw moveError(Object.assign(new Error("turned"), { turned: other }), plan, null);
      };
      follows();
      // A folder the run makes is the work folder renamed, unless what it
      // could not remove would go along, or it cannot be given the mode mkdir
      // gives a folder there (see opened): then mkdir makes the folder, and
      // the files go in one by one.
      // Once it has that mode its mark goes, and its name is looked at
      // against the folder held right before the rename, so another folder
      // under the name is never put in place (S14).
      let madeHere = false;
      const as = path.join(reach(home, home.at), path.basename(target));
      if (home.at === target) into = home;
      else {
        if (!lstat(as)) {
          if (tempGone && opened()) {
            fs.rmSync(path.join(at, MARK), { force: true });
            if (!isHeldFolder(by, held)) {
              setMode(shut);
              throw hiddenGone(plan, work);
            }
            rename(by, as);
            filledIn();
            letGo();
            return { removed: [], ...also };
          }
          fs.mkdirSync(as);
          madeHere = true;
        }
        into = holdIn(home, path.basename(target));
        if (!into) throw moveError(Object.assign(new Error("turned"), { turned: "something else came in its place while the run worked" }), plan, null);
      }
      // The out folder as the run reaches it, by the folder it holds.
      const there = reach(into, target);
      // A file an earlier run wrote that changed while this one worked, so
      // that it no longer holds what that run wrote, as the report there now
      // keeps it, the remove branch included, is the user's: the folder
      // stays as it was. Looked at as claim looks before any work, without
      // holding the main thread, and each file the look found as written is
      // held to what it was then as it is moved aside.
      if (!madeHere) {
        const changed = await changedIn(there, familyOf(plan.kind), { names: plan.names, music: plan.music, readIds: plan.readIds, seen: found });
        // The link first: what is read through one put there meanwhile
        // is no file of the earlier run's, changed or not.
        follows();
        if (changed.length) throw moveError(Object.assign(new Error("changed"), { changed }), plan, null);
      }
      // What the new files replace, and what an earlier run wrote that this
      // one does not, is moved aside first; then the new files go in. Any
      // move that fails puts back what was moved.
      const old = path.join(at, ".old");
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
      // What earlier runs wrote there: what claim found, and what a run that
      // ended there while this one worked lists, whose files this run's
      // replace, as when the two run one after the other; each by the report
      // that lists it, claim's first.
      const meanwhile = madeHere ? new Map() : listedIn(there, familyOf(plan.kind));
      const earlier = new Set([...plan.earlier, ...meanwhile.keys()]);
      const listedBy = new Map([...meanwhile, ...plan.by]);
      // An earlier run's file, as the look above found it: moved aside or
      // removed only while the report there now vouches for it and it is
      // as that look found it. One the look did not vouch for, as its
      // report was edited into something else, replaced or taken away
      // meanwhile, is the user's now, unless it is an input the run read
      // whole: where it was moved aside all the same, the user's edits
      // with it, and the run ended with exit 0 (D13).
      const still = (name, at) => {
        if (found.has(name)) {
          if (!asFound(at, found.get(name))) throw Object.assign(new Error("changed"), { changed: [name] });
          return;
        }
        if (plan.readIds.has(identity(at))) return;
        throw Object.assign(new Error("gone"), { gone: listedBy.get(name.split("/")[0]) });
      };
      const removed = [];
      let emptied = null;
      const replaces = whose && !madeHere ? earlierRun(there, whose) : null;
      // What came under a name this run writes while it worked and no
      // voiceoverfit report lists is the user's or another tool's, not this
      // run's to replace.
      const came = (file, what = "a file") => Object.assign(new Error(`${what} came there while the run worked`), { file, came: true });
      try {
        const coming = [];
        for (const name of [...new Set([...plan.names, ...earlier])]) {
          const from = path.join(at, name);
          const to = path.join(there, name);
          const ours = earlier.has(name);
          const fresh = fs.existsSync(from);
          const now = lstat(to);
          if (name === MUSIC) {
            // Never through a link, which points outside the folder.
            if (now && now.isSymbolicLink()) {
              if (fresh) throw Object.assign(new Error("it is a link, and voiceoverfit does not write through one"), { file: MUSIC });
              continue;
            }
            const folder = Boolean(now) && now.isDirectory();
            if (fresh && now && !folder) throw came(MUSIC);
            if (folder && (fresh || ours)) {
              const entries = musicfitEntries(to);
              if (fresh && !ours && entries.length) throw came(MUSIC, "musicfit's files");
              const aside = path.join(old, MUSIC);
              fs.mkdirSync(aside);
              for (const entry of entries) {
                still(`${MUSIC}/${entry}`, path.join(to, entry));
                move(path.join(to, entry), path.join(aside, entry), path.join(MUSIC, entry));
              }
              if (!fresh) {
                removed.push(MUSIC);
                emptied = to;
              }
            }
            if (fresh) coming.push({ from, to, file: MUSIC, into: folder });
            continue;
          }
          if (now && fresh && !ours) throw came(name);
          // A folder under a file's name is not this run's to move.
          if (now && (fresh || ours) && !(now.isDirectory() && !now.isSymbolicLink())) {
            still(name, to);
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
          keptAt = keepAside(home, name, held, stuck, asMade);
        }
        if (madeHere) {
          try {
            fs.rmdirSync(as);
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
      removeHeld(work, held);
      filledIn();
      letGo();
      return replacedBy({ removed, ...also }, replaces);
    },
    abort() {
      live.delete(state);
      if (state.keep) {
        letGo();
        return;
      }
      removeHeld(work, held);
      letGo();
      removeMade(made);
    },
  };
  live.add(state);
  hook();
  return state;
}

module.exports = { slug, nearest, writable, identity, isInside, claim, letPlansGo, defaultDir, removes, stage, hook, sweep, sweepScratch, holdOwn, MARK, jobOf, realOf, earlierRun, plainName, replacedBy, rename, sealOf, changedIn, NAMES, MUSIC, MUSICFIT, PATH_MOST, NAME_MOST, OUT_ROOM, OUT_MOST, longName, pastDisk, noRoom };
