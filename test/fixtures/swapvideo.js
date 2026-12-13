"use strict";

// Loaded with node --require before the command line in the tests: at the
// first ffprobe or ffmpeg the run starts whose arguments hold SWAP_WHEN (any
// work but asking its version or its help, where none is set), renames
// SWAP_FROM over SWAP_TO, as another user who can write a shared folder
// might while the run works, so a test sees whether the run still reads the
// file it told and hashed. SWAP_WHEN 0:v:0 swaps it right before the call
// that puts the video's picture into mix.mp4, after every look by its name.

const fs = require("node:fs");
const path = require("node:path");
const cp = require("node:child_process");

const spawn = cp.spawn;
let swapped = false;
cp.spawn = function (program, args) {
  const when = process.env.SWAP_WHEN;
  if (!swapped && /^ff(mpeg|probe)$/.test(path.basename(String(program))) && Array.isArray(args) && !args.includes("-version") && !args.includes("-h") && (!when || args.includes(when))) {
    swapped = true;
    fs.renameSync(process.env.SWAP_FROM, process.env.SWAP_TO);
  }
  return spawn.apply(this, arguments);
};
