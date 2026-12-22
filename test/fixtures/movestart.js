"use strict";

// Loaded with node --require before the command line in the tests: moves the
// folder MOVE_FROM to MOVE_TO and puts a link to MOVE_LINK at its name, once,
// as the run starts its first ffprobe or ffmpeg on a file (MOVE_AT=program) or
// as it makes the .work of its hidden folder (MOVE_AT=folder).

const fs = require("node:fs");
const path = require("node:path");
const cp = require("node:child_process");

const { MOVE_FROM: from, MOVE_TO: to, MOVE_LINK: link, MOVE_AT: at } = process.env;
let done = false;
const move = () => {
  if (done) return;
  done = true;
  fs.renameSync(from, to);
  fs.symlinkSync(link, from);
};
const { spawn } = cp;
cp.spawn = function (program, args) {
  if (at === "program" && /^ff(mpeg|probe)$/.test(path.basename(String(program))) && Array.isArray(args) && args.some((a) => /^\/proc\/self\/fd\/|\.wav$/.test(String(a)))) move();
  return spawn.apply(this, arguments);
};
const { mkdirSync } = fs;
fs.mkdirSync = function (name) {
  if (at === "folder" && path.basename(String(name)) === ".work") move();
  return mkdirSync.apply(this, arguments);
};
