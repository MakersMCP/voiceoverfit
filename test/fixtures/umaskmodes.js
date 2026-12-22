"use strict";

// Loaded with node --require before the command line in the tests: runs the
// kit under the umask UMASK (in octal), and with MODES_TO writes there, as
// JSON, the mode of the run's hidden folder right as it is made (`made`), those
// of that folder and of its .work as the run makes that one (`work`, `temp`),
// and that of the folder as the run makes the .old in it, before the first file
// goes one by one into the output folder (`old`), so a test reads them at that
// moment, not by watching.

const fs = require("node:fs");
const path = require("node:path");

if (process.env.UMASK) process.umask(parseInt(process.env.UMASK, 8));
const mkdirSync = fs.mkdirSync;
const own = new RegExp(`^\\.voiceoverfit-${process.pid}-[0-9a-f]{6}$`);
const seen = {};
fs.mkdirSync = function (at) {
  const made = mkdirSync.apply(this, arguments);
  const name = path.basename(String(at));
  const modeOf = (folder) => fs.statSync(folder).mode;
  if (own.test(name)) seen.made = modeOf(String(at));
  if (name === ".work" && !("work" in seen)) Object.assign(seen, { work: modeOf(path.dirname(String(at))), temp: modeOf(String(at)) });
  if (name === ".old" && !("old" in seen)) seen.old = modeOf(path.dirname(String(at)));
  if (process.env.MODES_TO) fs.writeFileSync(process.env.MODES_TO, JSON.stringify(seen));
  return made;
};
