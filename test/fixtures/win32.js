"use strict";

// Loaded with node --require in the tests: makes the run take this machine
// for Windows, so CHECK.md quotes names as it would there. Windows would
// find ffmpeg.exe and ffprobe.exe on PATH; this machine's have no .exe in
// their names, so the run is pointed at them by FFMPEG_PATH and
// FFPROBE_PATH, as found on PATH before the platform is changed.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Windows finds its temp folder by TEMP, which this machine need not set.
if (!process.env.TEMP) process.env.TEMP = os.tmpdir();

for (const [variable, name] of [["FFMPEG_PATH", "ffmpeg"], ["FFPROBE_PATH", "ffprobe"]]) {
  if (process.env[variable]) continue;
  for (const dir of String(process.env.PATH || "").split(path.delimiter)) {
    const file = dir && path.resolve(dir, name);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (!fs.statSync(file).isFile()) continue;
    } catch {
      continue;
    }
    process.env[variable] = file;
    break;
  }
}

Object.defineProperty(process, "platform", { value: "win32" });
