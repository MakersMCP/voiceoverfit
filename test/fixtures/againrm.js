"use strict";

// Loaded with node --require before the command line in the tests: as the
// run starts to remove its work folder, which it does as it stops, it gets
// the signal AGAIN_SIGNAL names once more, then takes 100 ms over the
// removal, as a supervisor that passes its group's signal on to the kit
// sends a second one while the first is being handled. With no listener
// left for that signal the process ends there, its work folder left behind.

const fs = require("node:fs");
const path = require("node:path");

let sent = false;
for (const method of ["rmSync", "rmdirSync"]) {
  const real = fs[method];
  fs[method] = function (at) {
    if (!sent && process.env.AGAIN_SIGNAL && path.basename(String(at)).startsWith(".voiceoverfit-")) {
      sent = true;
      process.kill(process.pid, process.env.AGAIN_SIGNAL);
      const until = Date.now() + 100;
      while (Date.now() < until);
    }
    return real.apply(this, arguments);
  };
}
