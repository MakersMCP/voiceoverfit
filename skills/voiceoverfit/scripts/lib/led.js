"use strict";

// Where a name the user gave led as the run opened the file at it, for the
// words on a name that is a link out of its own folder (see report's
// linkNotes). Such a link is followed, as the user chose the name, and the
// run says so: one that someone else left in a folder can lead to a file its
// owner meant to keep to themselves, whose words went into the captions with
// no word of it (kit-lessons 3.2). It is kept from that open: asked of the
// name once the run had made its plan, a link put at a file's name since, or
// turned, or taken away for a file, gave the name of another file than the
// one read, or no word, and so did a file saved anew.

const fs = require("node:fs");
const path = require("node:path");

const RAW = { encoding: "buffer" };
const SEP = Buffer.from(path.sep);
// What Linux puts after the path of a file whose name is gone.
const GONE = Buffer.from(" (deleted)");

// Whether two looks at a file, both of bigints, are of one file: by its disk
// and its number there, which NTFS gives past what a double holds, so two
// files whose numbers lie close read as one, and, on a disk that numbers no
// file, by its size and its times too. A look by the name can give no disk (0),
// as params.js's oneFile() says: there the number tells alone.
const oneDisk = (a, b) => a.dev === b.dev || !a.dev || !b.dev;
const oneFile = (a, b) => oneDisk(a, b) && a.ino === b.ino && (a.ino !== 0n || (a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.birthtimeNs === b.birthtimeNs));
// The same of a folder, whose size and times change with what is put in it.
const oneFolder = (a, b) => oneDisk(a, b) && a.ino === b.ino && (a.ino !== 0n || a.birthtimeNs === b.birthtimeNs);

// A look at what a name leads to, of bigints: null where nothing is there, and
// undefined where the system gives no look.
function lookAt(at) {
  try {
    return fs.statSync(at, { bigint: true, throwIfNoEntry: false }) || null;
  } catch (err) {
    return err.code === "EACCES" || err.code === "EPERM" ? undefined : null;
  }
}

// The path of the file open as `fd`, opened by the name `file`, as the disk
// has it, byte for byte: read as text, a name that is no UTF-8 is no name
// there, or another folder's. On Linux the system gives it for the
// descriptor; elsewhere it is asked of the name at once, and is that file's
// only while that is the file opened. Null where the system gives none, as
// for one longer than it takes.
function placeOf(file, fd) {
  try {
    if (process.platform !== "linux") {
      const at = fs.realpathSync.native(file, RAW);
      return oneFile(fs.statSync(at, { bigint: true }), fs.fstatSync(fd, { bigint: true })) ? at : null;
    }
    const at = fs.readlinkSync(`/proc/self/fd/${fd}`, RAW);
    const name = at.subarray(0, Math.max(0, at.length - GONE.length));
    return at.subarray(name.length).equals(GONE) && !fs.existsSync(at) ? name : at;
  } catch {
    return null;
  }
}

const isLink = (full) => {
  try {
    return fs.lstatSync(full).isSymbolicLink();
  } catch {
    return false;
  }
};
// The folder a path of the disk's own lies in.
const above = (at) => at.subarray(0, Math.max(1, at.lastIndexOf(SEP)));

// Whether `place` lies in the folder `folder`, or below it, two paths of the
// disk's own with no link on them, by what their names lead to. On a disk that
// ignores letter case Linux says where an open file is with each name as it was
// first looked up, whatever this run was given: a take given as Audio/take.wav
// was said to be a link where a program had opened audio/ before.
function under(place, folder) {
  const [its, own] = [place, folder].map((at) => at.toString("latin1").split(path.sep).filter(Boolean));
  const look = (names, n) => fs.lstatSync(Buffer.from(path.sep + names.slice(0, n).join(path.sep), "latin1"), { bigint: true, throwIfNoEntry: false });
  return process.platform === "linux" && its.length >= own.length && own.every((name, i) => {
    if (name === its[i]) return true;
    const [a, b] = [own, its].map((names) => look(names, i + 1));
    return Boolean(a && b) && !a.isSymbolicLink() && oneFolder(a, b);
  });
}

// { name }, the name of the file or the folder at `place`, where that is not
// in the folder the name `full` is in, nor below it, as a link of that name
// led there; { name: null } for a link whose place is not known; else null.
function away(full, place) {
  try {
    const from = place && fs.realpathSync.native(path.dirname(full), RAW);
    if (from) {
      const folder = from.subarray(-SEP.length).equals(SEP) ? from : Buffer.concat([from, SEP]);
      return place.equals(from) || place.subarray(0, folder.length).equals(folder) || under(place, from) ? null : { name: path.basename(place.toString()) };
    }
  } catch {
    // The folder's own path is past what the system gives.
  }
  return isLink(full) ? { name: null } : null;
}

// By whole path: what away() said as the file, or a folder's first line
// file, was opened; and the place of each such folder.
const LED = new Map();
const PLACES = new Map();
// By whole path too: the look at the folder a file, or a folder of line files,
// was in as it was opened (see out's movedFrom).
const HOMES = new Map();
const homeOf = (file) => HOMES.get(path.resolve(String(file))) || null;
// Keeps it for the file opened by the name `file` as `fd`, one of the line
// files of `folder` where given. False where that folder's line files lie in
// two folders, as when a link of its name turned between two opens.
function keepLed(file, fd, folder = null) {
  const place = placeOf(file, fd);
  for (const name of folder ? [file, folder] : [file]) HOMES.set(path.resolve(name), lookAt(path.dirname(path.resolve(name))));
  LED.set(path.resolve(file), away(path.resolve(file), place));
  if (!folder) return true;
  const full = path.resolve(folder);
  const lies = place && above(place);
  if (!PLACES.has(full)) {
    LED.set(full, away(full, lies));
    PLACES.set(full, lies);
  }
  const first = PLACES.get(full);
  return !first || !lies || first.equals(lies);
}
// Where the name `file` led: as it was opened, else, for a file the run has
// not opened, as a dry run with another of its files missing has not, as it
// leads now.
function ledTo(file) {
  const full = path.resolve(String(file));
  if (LED.has(full)) return LED.get(full);
  let place = null;
  try {
    place = fs.realpathSync.native(full, RAW);
  } catch (err) {
    // Nothing there: nothing to say of it.
    if (err.code === "ENOENT") return null;
  }
  return away(full, place);
}
// As a run ends, another in the same process starts anew.
function forgetLed() {
  LED.clear();
  PLACES.clear();
  HOMES.clear();
}

module.exports = { oneFile, oneFolder, lookAt, keepLed, homeOf, ledTo, forgetLed };
