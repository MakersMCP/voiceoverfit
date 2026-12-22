"use strict";

// A wrong argument found only once the files are read or the folder is
// looked at, such as --length next to a video or an --out folder that holds
// another tool's report. The command line exits with 2 for it, as it does
// for a wrong argument found before any work.

const fs = require("node:fs");
const path = require("node:path");
const { keepLed } = require("./led");

class ArgumentError extends Error {
  constructor(message) {
    super(message);
    this.name = "ArgumentError";
    this.exitCode = 2;
  }
}

// A file read whole as text (the cues, a words file, a script) that is far
// larger than any of its kind, `most` bytes, is refused before it is read:
// a video given there by mistake would be held in memory twice over first,
// and one past 512 MB would end the run with V8's own words. `what` says
// what the flag takes, and `kind` names a file of that kind.
function refuseLarge(file, { most, kind, what }) {
  let size = 0;
  try {
    size = fs.statSync(file).size;
  } catch {
    // Not there, or a folder: the read says so.
    return;
  }
  // Near the bound in KB, rounded up, so a file one byte past it reads as
  // past it and never as the bound itself; far past it in MB.
  const kb = (n) => Math.ceil(n / 1024);
  const mb = (n) => Math.round(n / 1048576);
  const said = size < 2 * most ? `${kb(size)} KB, more than the ${kb(most)} KB` : `${mb(size)} MB, more than the ${mb(most)} MB`;
  if (size > most) throw new ArgumentError(`${path.basename(file)} is ${said} ${kind} may hold; ${what}`);
}

// What a file is that is no regular file, in words: a named pipe, a
// socket or a device. null for a regular file or a folder.
function notFile(stat) {
  if (stat.isFile() || stat.isDirectory()) return null;
  return stat.isFIFO() ? "a named pipe" : stat.isSocket() ? "a socket" : stat.isCharacterDevice() || stat.isBlockDevice() ? "a device" : "no regular file";
}

// A file a run reads whole by its name, the user's (the cues, a script, a
// words file), a report's beside a track or in a folder, or a setting's,
// read as text only as a regular file of `most` bytes at the most: opened
// without waiting, as a named pipe with nothing writing to it would have
// it wait, known for what it is, and read no further than its size, so a
// named pipe, a socket or a device is refused before any read (kit-lessons
// 3.2), where a --cues, --script or --words file, a cues.json beside a
// checked track or a check.json in its folder that was a named pipe held
// the run, Ctrl-C and SIGTERM unheard, until it was killed (v9 round).
// Throws with `code` ENOENT or another the system gave, EISDIR for a
// folder, ENOTREG for no regular file (`kind` says what it is) and EFBIG
// for one over `most`.
// It is looked at before it is opened, as a socket cannot be opened at all
// and its open gave the system's ENXIO, which the run gave as a failure
// with exit 1 (v10 round); what the open meets is looked at again. With
// `given`, one the user gave by its name: where that name led is kept for the
// notes (see led.js), and not from a later look at a file of that name as a
// report beside a take.
function readRegular(file, { most = 64 * 1048576, given = false } = {}) {
  const was = notFile(fs.statSync(file));
  if (was) throw Object.assign(new Error(`it is ${was}, not a file`), { code: "ENOTREG", kind: was });
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
  try {
    const stat = fs.fstatSync(fd);
    if (stat.isDirectory()) throw Object.assign(new Error("it is a folder"), { code: "EISDIR" });
    const kind = notFile(stat);
    if (kind) throw Object.assign(new Error(`it is ${kind}, not a file`), { code: "ENOTREG", kind });
    if (stat.size > most) throw Object.assign(new Error(`it is ${Math.round(stat.size / 1048576)} MB`), { code: "EFBIG" });
    if (given) keepLed(file, fd);
    const buf = Buffer.alloc(stat.size);
    let got = 0;
    while (got < buf.length) {
      const n = fs.readSync(fd, buf, got, buf.length - got, got);
      if (!n) break;
      got += n;
    }
    return buf.subarray(0, got).toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

// Whether `err`, the system's own for a file given by its name, says that no
// file is there: none by that name, a file where a folder would be, or a
// link that leads to a name longer than its disk takes (a name of the user's
// own that long is refused before, see out's pastDisk).
const noFile = (err) => ["ENOENT", "ENOTDIR", "ENAMETOOLONG"].includes(err.code);

// A report beside a track or in a folder, as JSON, or null where there is
// none to read as a regular file (see readRegular).
function readReport(file) {
  try {
    return JSON.parse(readRegular(file));
  } catch {
    return null;
  }
}

module.exports = { ArgumentError, refuseLarge, readRegular, readReport, notFile, noFile };
