"use strict";

// Loaded with node --require before the command line in the tests: the
// run's hidden folder stands on a disk that gives every folder a mode of its
// own, whatever mode mkdir is asked for. One that keeps no modes, as FAT or
// exFAT mounted without "quiet", refuses a change of a folder's mode with
// EPERM too; with CHMOD=taken the change is made, as on a network share whose
// server forces the modes of new folders alone.

const fs = require("node:fs");
const path = require("node:path");

const own = new RegExp(`^\\.voiceoverfit-${process.pid}-[0-9a-f]{6}$`);
const mkdirSync = fs.mkdirSync;
fs.mkdirSync = function (at, options) {
  return mkdirSync.call(this, at, options && typeof options === "object" ? { ...options, mode: undefined } : undefined);
};
if (process.env.CHMOD !== "taken") {
  const refused = (at) => Object.assign(new Error(`EPERM: operation not permitted, chmod '${at}'`), { code: "EPERM" });
  const fchmodSync = fs.fchmodSync;
  fs.fchmodSync = function (fd) {
    let at = "";
    try {
      at = fs.readlinkSync(`/proc/self/fd/${fd}`);
    } catch {
      // No folder this machine names so.
    }
    if (own.test(path.basename(at))) throw refused(at);
    return fchmodSync.apply(this, arguments);
  };
  const chmodSync = fs.chmodSync;
  fs.chmodSync = function (at) {
    if (own.test(path.basename(String(at)))) throw refused(at);
    return chmodSync.apply(this, arguments);
  };
}
