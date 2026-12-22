"use strict";

// Loaded with node --require before the command line in a test: changes the
// music HANDOVER_TRACK names as the run hands it over to musicfit, as
// another program could. HANDOVER_DO says how: "pipe", "folder" or "track"
// renames the named pipe, the folder or the other track HANDOVER_TARGET
// names over the track as the run makes the folder its copy goes in, after
// every look that told it; "grow" adds a MiB to the track after each read
// of the copy; "link" puts a link to HANDOVER_TARGET where the copy goes as
// the run first opens that name, whatever it opens it with, so a test sees
// an open that would follow it (TN9 of the second review round).

const fs = require("node:fs");
const path = require("node:path");

const { HANDOVER_DO: how, HANDOVER_TRACK: track, HANDOVER_TARGET: target } = process.env;
// A path by the name of the folder it lies in, where the run gives it by a
// descriptor it holds that folder by.
const named = (file) => String(file).replace(/^\/proc\/self\/fd\/\d+(?=\/)/, (at) => fs.readlinkSync(at));
let planted = false;
const mkdtemp = fs.mkdtempSync;
let swapped = false;
fs.mkdtempSync = function (prefix, ...rest) {
  if (!swapped && /voiceoverfit-music-/.test(String(prefix)) && ["pipe", "folder", "track"].includes(how)) {
    swapped = true;
    // A folder takes no file's name by a rename, so the track goes first.
    if (how === "folder") fs.unlinkSync(track);
    fs.renameSync(target, track);
  }
  return mkdtemp.call(this, prefix, ...rest);
};
const real = fs.promises.open;
fs.promises.open = async function (file, flags, ...rest) {
  const at = path.resolve(named(file));
  if (how === "link" && !planted && /[\\/]voiceoverfit-music-[^\\/]+[\\/]music(\.|$)/.test(at)) {
    planted = true;
    fs.symlinkSync(target, at);
  }
  const handle = await real.call(this, file, flags, ...rest);
  if (how === "grow" && at === path.resolve(track)) {
    const read = handle.read.bind(handle);
    handle.read = async (...args) => {
      const copying = new Error().stack.includes("handOver");
      const r = await read(...args);
      if (copying) fs.appendFileSync(track, Buffer.alloc(1 << 20));
      return r;
    };
  }
  return handle;
};
