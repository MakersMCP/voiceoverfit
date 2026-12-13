"use strict";

// Loaded with node --require before the command line in the tests: the
// run's hidden folder stands on a file system that keeps no modes, as FAT
// or exFAT mounted without "quiet", which refuses a change of a folder's
// mode with EPERM.

const fs = require("node:fs");
const path = require("node:path");

const own = new RegExp(`^\\.voiceoverfit-${process.pid}-[0-9a-f]{6}$`);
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
