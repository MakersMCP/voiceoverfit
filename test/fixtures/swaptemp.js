"use strict";

// Loaded with node --require before the command line in the tests: gives the
// folder a fit with music makes for musicfit in the system's temp folder
// another name, <its name>-moved, and puts SWAPTEMP_TO under its own, as
// another user can where that temp folder has no sticky bit: a link to it
// (SWAPTEMP_KIND "link") or that folder itself ("folder"). SWAPTEMP_AT says
// when: "made" as the folder was made, "copy" and "voice" as the run opens
// its copy of the track and of the voice, "voiced" as the second is closed,
// "start" as it starts musicfit,
// "end" as musicfit ended, and "drop" as the run removes the first of
// musicfit's files there. SWAPTEMP_MARK names a file that says where it was.

const fs = require("node:fs");
const path = require("node:path");
const children = require("node:child_process");

const { SWAPTEMP_AT: when, SWAPTEMP_KIND: kind, SWAPTEMP_TO: to, SWAPTEMP_MARK: mark } = process.env;
let folder = null;
const put = (now) => {
  if (now !== when || !folder || fs.existsSync(mark)) return;
  fs.writeFileSync(mark, folder);
  fs.renameSync(folder, `${folder}-moved`);
  if (kind === "link") fs.symlinkSync(to, folder);
  else fs.renameSync(to, folder);
};
// A path by the name of the folder it lies in, whether the run gives that
// name or a descriptor it holds the folder by.
const named = (file) => String(file).replace(/^\/proc\/self\/fd\/\d+/, (at) => fs.readlinkSync(at));

const mkdtempSync = fs.mkdtempSync;
fs.mkdtempSync = function () {
  const at = mkdtempSync.apply(this, arguments);
  if (/^voiceoverfit-music-/.test(path.basename(at))) {
    folder = at;
    put("made");
  }
  return at;
};
const open = fs.promises.open;
fs.promises.open = async function (file, flags) {
  const copy = folder && typeof flags === "number" && flags & fs.constants.O_EXCL && path.dirname(named(file)) === folder;
  const voice = copy && path.basename(file) === "voice.wav";
  if (copy && /^music\./.test(path.basename(file))) put("copy");
  if (voice) put("voice");
  const handle = await open.apply(this, arguments);
  if (voice) {
    const close = handle.close.bind(handle);
    handle.close = async () => {
      await close();
      put("voiced");
    };
  }
  return handle;
};
const spawn = children.spawn;
children.spawn = function (command, args) {
  if (!folder || !Array.isArray(args) || !args.includes("--params")) return spawn.apply(this, arguments);
  put("start");
  const child = spawn.apply(this, arguments);
  child.prependOnceListener("close", () => put("end"));
  return child;
};
const unlinkSync = fs.unlinkSync;
fs.unlinkSync = function (file) {
  if (folder && path.dirname(named(file)) === path.join(folder, "out")) put("drop");
  return unlinkSync.apply(this, arguments);
};
