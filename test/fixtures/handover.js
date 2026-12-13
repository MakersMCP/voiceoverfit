"use strict";

// Loaded with node --require before the command line in a test: changes the
// music HANDOVER_TRACK names as the run hands it over to musicfit, as
// another program could. HANDOVER_DO says how: "pipe" or "folder" renames
// the named pipe or the folder HANDOVER_TARGET names over the track as the
// run opens it for its copy; "grow" adds a MiB to the track after each read
// of the copy; "link" puts a link to HANDOVER_TARGET where the copy goes as
// the run first opens that name, whatever it opens it with, so a test sees
// an open that would follow it (TN9 of the second review round).

const fs = require("node:fs");
const path = require("node:path");

const { HANDOVER_DO: how, HANDOVER_TRACK: track, HANDOVER_TARGET: target } = process.env;
let planted = false;
const real = fs.promises.open;
fs.promises.open = async function (file, flags, ...rest) {
  const at = path.resolve(String(file));
  const copying = new Error().stack.includes("handOver");
  if (copying && at === path.resolve(track) && (how === "pipe" || how === "folder")) {
    // A folder takes no file's name by a rename, so the track goes first.
    if (how === "folder") fs.unlinkSync(track);
    fs.renameSync(target, track);
  }
  if (how === "link" && !planted && /[\\/]voiceoverfit-music-[^\\/]+[\\/]music(\.|$)/.test(at)) {
    planted = true;
    fs.symlinkSync(target, at);
  }
  const handle = await real.call(this, file, flags, ...rest);
  if (copying && how === "grow" && at === path.resolve(track)) {
    const read = handle.read.bind(handle);
    handle.read = async (...args) => {
      const r = await read(...args);
      fs.appendFileSync(track, Buffer.alloc(1 << 20));
      return r;
    };
  }
  return handle;
};
