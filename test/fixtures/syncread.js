"use strict";

// Loaded with node --require before the command line in the tests: says on
// stderr wherever the run reads a file named in SYNC_READ (names, comma
// separated) with fs.readSync, which holds the main thread, where the hash
// of a track the report beside it keeps is read without holding it first
// (see voice-check's primeSums), so a later look finds it read already.

const fs = require("node:fs");
const path = require("node:path");

const names = new Set(String(process.env.SYNC_READ || "").split(",").filter(Boolean));
const fds = new Map();
const open = fs.openSync;
fs.openSync = function (p) {
  const fd = open.apply(this, arguments);
  if (names.has(path.basename(String(p)))) fds.set(fd, path.basename(String(p)));
  return fd;
};
const close = fs.closeSync;
fs.closeSync = function (fd) {
  fds.delete(fd);
  return close.apply(this, arguments);
};
const read = fs.readSync;
fs.readSync = function (fd) {
  if (fds.has(fd)) process.stderr.write(`read ${fds.get(fd)} on the main thread\n`);
  return read.apply(this, arguments);
};
