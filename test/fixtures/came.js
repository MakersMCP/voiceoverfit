"use strict";

// Loaded with node --require before the command line in the tests: as the
// run begins to move its files in (when it makes the work folder's .old),
// another program writes a file of its own into the output folder under a
// name the run writes, CAME_NAME (wave.png unless set), as a user can save
// a file there while a long run works.

const fs = require("node:fs");
const path = require("node:path");

const real = fs.mkdirSync;
let done = false;
fs.mkdirSync = function (at) {
  if (!done && path.basename(String(at)) === ".old") {
    done = true;
    const target = path.dirname(path.dirname(String(at)));
    fs.writeFileSync(path.join(target, process.env.CAME_NAME || "wave.png"), "the user's own file");
  }
  return real.apply(this, arguments);
};
