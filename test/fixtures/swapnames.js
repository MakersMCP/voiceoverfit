"use strict";

// Loaded with node --require before the command line in the tests: puts other
// files, links or folders at the names SWAPS gives, a JSON list of
// [from, to], each `from` renamed over its `to`, as another user who can
// write a shared folder might while the run works: as the run starts the
// SWAP_AT-th ffprobe or ffmpeg that does any work but give its version or
// its help, the first where none is set, or, with SWAP_OPEN, right after the
// run first opened a file of that name.

const fs = require("node:fs");
const path = require("node:path");
const cp = require("node:child_process");

let done = false;
const swap = () => {
  if (done) return;
  done = true;
  for (const [from, to] of JSON.parse(process.env.SWAPS)) fs.renameSync(from, to);
};
const opened = (file) => process.env.SWAP_OPEN && path.basename(String(file)) === process.env.SWAP_OPEN;
const open = fs.openSync;
fs.openSync = function (file, ...rest) {
  const fd = open.call(this, file, ...rest);
  if (opened(file)) swap();
  return fd;
};
const later = fs.promises.open;
fs.promises.open = async function (file, ...rest) {
  const handle = await later.call(this, file, ...rest);
  if (opened(file)) swap();
  return handle;
};
const spawn = cp.spawn;
let n = 0;
cp.spawn = function (program, args) {
  if (!process.env.SWAP_OPEN && /^ff(mpeg|probe)$/.test(path.basename(String(program))) && Array.isArray(args) && !args.includes("-version") && !args.includes("-h") && ++n === Number(process.env.SWAP_AT || 1)) swap();
  return spawn.apply(this, arguments);
};
