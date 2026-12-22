"use strict";

// Loaded with node --require before the command line in the tests: the
// system's temp folder has no room left, so the run's first new file in
// musicfit's own folder there, its copy of the track, meets a full disk.

const fs = require("node:fs");
const path = require("node:path");

// A path by the name of the folder it lies in, where the run gives it by a
// descriptor it holds that folder by.
const named = (file) => String(file).replace(/^\/proc\/self\/fd\/\d+(?=\/)/, (at) => fs.readlinkSync(at));
const open = fs.promises.open;
fs.promises.open = function (file, flags) {
  if (typeof flags === "number" && flags & fs.constants.O_CREAT && /^voiceoverfit-music-/.test(path.basename(path.dirname(named(file))))) {
    return Promise.reject(Object.assign(new Error(`ENOSPC: no space left on device, open '${file}'`), { code: "ENOSPC" }));
  }
  return open.apply(this, arguments);
};
