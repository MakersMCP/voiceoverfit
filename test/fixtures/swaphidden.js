"use strict";

// Loaded with node --require before the command line in the tests: as the
// run starts musicfit on the track, with --params -, not to ask its
// version, or with SWAP_WHEN as it starts the first ffmpeg whose arguments
// hold that, renames the run's hidden folder in SWAP_HOME to .moved-away
// and renames SWAP_PLANT onto its name, as another user who may change
// SWAP_HOME, a shared folder with no sticky bit, could while the run works:
// a folder of their own, or one of the person's that they may not open.
// Writes the hidden folder's name to SWAP_MARK.

const fs = require("node:fs");
const path = require("node:path");
const cp = require("node:child_process");

const spawn = cp.spawn;
let done = false;
const when = process.env.SWAP_WHEN;
const now = (program, args) => (when ? /^ffmpeg$/.test(path.basename(String(program))) && args.includes(when) : args.some((a) => /musicfit\.js$/.test(String(a))) && args.includes("--params"));
cp.spawn = function (program, args) {
  if (!done && Array.isArray(args) && now(program, args)) {
    done = true;
    const home = process.env.SWAP_HOME;
    const own = new RegExp(`^\\.voiceoverfit-${process.pid}-[0-9a-f]{6}$`);
    const at = path.join(home, fs.readdirSync(home).find((name) => own.test(name)));
    fs.renameSync(at, path.join(home, ".moved-away"));
    fs.renameSync(process.env.SWAP_PLANT, at);
    fs.writeFileSync(process.env.SWAP_MARK, at);
  }
  return spawn.apply(this, arguments);
};
