"use strict";

// Loaded with node --require before the command line in the tests: as the
// REWRITE_AT-th ffprobe or ffmpeg of the run that reads REWRITE_TO starts, by
// its name or through a descriptor it inherits, writes the bytes of
// REWRITE_FROM into that very file, as `cp` and a tool that renders to the same
// name do. With REWRITE_AT=last, as the run writes its report, once it has read
// all of its files. With no REWRITE_FROM, changes the file's rights and gives
// it a second name instead, which changes no byte. REWRITE_MARK is written once
// it is done.

const fs = require("node:fs");
const path = require("node:path");
const cp = require("node:child_process");

const { writeFileSync } = fs;
const { REWRITE_TO: to, REWRITE_FROM: from, REWRITE_AT: at, REWRITE_MARK: mark } = process.env;
let done = false;
const change = () => {
  if (done) return;
  done = true;
  if (from) {
    const bytes = fs.readFileSync(from);
    const fd = fs.openSync(to, "r+");
    fs.writeSync(fd, bytes, 0, bytes.length, 0);
    fs.ftruncateSync(fd, bytes.length);
    fs.closeSync(fd);
  } else {
    fs.chmodSync(to, 0o600);
    fs.linkSync(to, `${to}.second`);
  }
  writeFileSync(mark, "done");
};
const real = fs.realpathSync(to);
const reads = (args, stdio) =>
  args.some((a) => {
    const m = /^\/proc\/self\/fd\/(\d+)$/.exec(String(a));
    try {
      return m ? fs.readlinkSync(`/proc/self/fd/${stdio[Number(m[1])]}`) === real : path.resolve(String(a)) === path.resolve(to);
    } catch {
      return false;
    }
  });
let n = 0;
const { spawn } = cp;
cp.spawn = function (program, args, options) {
  if (at !== "last" && /^ff(mpeg|probe)$/.test(path.basename(String(program))) && Array.isArray(args) && reads(args, (options && options.stdio) || []) && ++n === Number(at)) change();
  return spawn.apply(this, arguments);
};
fs.writeFileSync = function (name) {
  if (at === "last" && ["cues.json", "clean.json", "check.json"].includes(path.basename(String(name)))) change();
  return writeFileSync.apply(this, arguments);
};
