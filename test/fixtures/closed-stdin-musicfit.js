"use strict";

// Stands in for a musicfit that closes its stdin unread and then refuses
// its call: it closes fd 0 at once, makes the file CLOSED_MARK names, waits
// until the file WRITTEN_MARK names is there, which test/fixtures/
// late-stdin.js makes in the run once voiceoverfit has written its call
// into that closed pipe, or 10 s at most, and then refuses on stderr with
// exit code 2. Asked its version, it gives 0.3.0.

const fs = require("node:fs");

if (process.argv[2] === "--version") {
  process.stdout.write("0.3.0\n");
  process.exit(0);
}
fs.closeSync(0);
fs.writeFileSync(process.env.CLOSED_MARK, "");
const until = Date.now() + 10000;
const wait = setInterval(() => {
  if (!fs.existsSync(process.env.WRITTEN_MARK) && Date.now() < until) return;
  clearInterval(wait);
  process.stderr.write("musicfit: closed its stdin unread\n");
  process.exit(2);
}, 20);
