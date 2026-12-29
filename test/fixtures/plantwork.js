"use strict";

// Loaded with node --require before the command line in the tests: puts
// something in the run's hidden folder before the run has looked at it, so a
// test sees the run stop rather than use the folder. With PLANT=file a file,
// right after its mkdir, as another user could on a disk that gives every
// folder a mode of its own; with PLANT=late the same right before the run
// shuts the folder, where such a disk lets it; with PLANT=folder, the folder
// PLANT_FOLDER put under its name, the person's own, as another user who may
// change the folder both stand in could.

const fs = require("node:fs");
const path = require("node:path");

const own = new RegExp(`^\\.voiceoverfit-${process.pid}-[0-9a-f]{6}$`);
let done = false;
const plant = (at) => {
  if (done || !own.test(path.basename(at))) return;
  done = true;
  if (process.env.PLANT === "folder") {
    fs.renameSync(at, `${at}.moved`);
    fs.renameSync(process.env.PLANT_FOLDER, at);
  } else fs.writeFileSync(path.join(at, "planted.txt"), "put in before the run made the folder its own\n");
};
if (process.env.PLANT === "late") {
  // The folder by the name it was made by: the run shuts it through a
  // descriptor, which has a name to look up on Linux alone.
  let made = null;
  const mkdirSync = fs.mkdirSync;
  fs.mkdirSync = function (at) {
    const first = mkdirSync.apply(this, arguments);
    if (own.test(path.basename(String(at)))) made = String(at);
    return first;
  };
  for (const name of ["fchmodSync", "chmodSync"]) {
    const change = fs[name];
    fs[name] = function (at, mode) {
      if (made && (mode & 0o777) === 0o700) plant(made);
      return change.apply(this, arguments);
    };
  }
} else {
  const mkdirSync = fs.mkdirSync;
  fs.mkdirSync = function (at) {
    const made = mkdirSync.apply(this, arguments);
    plant(String(at));
    return made;
  };
}
