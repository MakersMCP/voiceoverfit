"use strict";

// Loaded with node --require before the command line in the tests: as the
// run begins to move its files in, another program writes into the output
// folder. With CAME_FROM and CAME_INTO, that is another voiceoverfit run
// ending there first: the files of the finished run in CAME_FROM are put
// into CAME_INTO as the run removes its .work folder. With CAME_EDIT, the
// user edits the file of that name in the output folder as the run makes
// the work folder's .old, a thousand bytes added to its end. Else a file of
// the user's own, under the name CAME_NAME (wave.png unless set), goes into
// the output folder as the run makes the work folder's .old (music/mix.wav
// makes music/ too). With CAME_EDIT_AT=work, the edit comes as the run
// makes its .work folder instead, while it works, before it looks at the
// output folder again to move its files in. With it, CAME_MOVE moves the
// file of that name out of the output folder to CAME_MOVE_TO, and
// CAME_WRITE writes CAME_TEXT over the file of that name, each before
// CAME_EDIT's edit, which may then be left out.

const fs = require("node:fs");
const path = require("node:path");

let done = false;
if (process.env.CAME_FROM) {
  const real = fs.rmSync;
  fs.rmSync = function (at) {
    if (!done && path.basename(String(at)) === ".work") {
      done = true;
      fs.cpSync(process.env.CAME_FROM, process.env.CAME_INTO, { recursive: true });
    }
    return real.apply(this, arguments);
  };
} else if (process.env.CAME_EDIT || process.env.CAME_MOVE || process.env.CAME_WRITE) {
  const real = fs.mkdirSync;
  const when = process.env.CAME_EDIT_AT === "work" ? ".work" : ".old";
  fs.mkdirSync = function (at) {
    if (!done && path.basename(String(at)) === when) {
      done = true;
      const target = path.dirname(path.dirname(String(at)));
      if (process.env.CAME_MOVE) fs.renameSync(path.join(target, process.env.CAME_MOVE), process.env.CAME_MOVE_TO);
      if (process.env.CAME_WRITE) fs.writeFileSync(path.join(target, process.env.CAME_WRITE), process.env.CAME_TEXT || "");
      if (process.env.CAME_EDIT) fs.appendFileSync(path.join(target, process.env.CAME_EDIT), Buffer.alloc(1000));
    }
    return real.apply(this, arguments);
  };
} else {
  const real = fs.mkdirSync;
  fs.mkdirSync = function (at) {
    if (!done && path.basename(String(at)) === ".old") {
      done = true;
      const target = path.dirname(path.dirname(String(at)));
      const file = path.join(target, process.env.CAME_NAME || "wave.png");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "the user's own file");
    }
    return real.apply(this, arguments);
  };
}
