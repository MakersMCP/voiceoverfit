"use strict";

// Loaded with node --require before the command line in a test: holds the
// call voiceoverfit writes on musicfit's stdin until musicfit has closed
// that stdin unread, as the file CLOSED_MARK names tells (test/fixtures/
// closed-stdin-musicfit.js), so the write meets a pipe with no reader
// (EPIPE), and then makes the file WRITTEN_MARK names. 10 s at most.

const fs = require("node:fs");
const cp = require("node:child_process");

const spawn = cp.spawn;
cp.spawn = function (file, args, ...rest) {
  const child = spawn.call(this, file, args, ...rest);
  if (Array.isArray(args) && args.includes("--params") && args.some((a) => /musicfit\.js$/.test(String(a)))) {
    const end = child.stdin.end.bind(child.stdin);
    child.stdin.end = (data) => {
      const until = Date.now() + 10000;
      const wait = setInterval(() => {
        if (!fs.existsSync(process.env.CLOSED_MARK) && Date.now() < until) return;
        clearInterval(wait);
        end(data);
        fs.writeFileSync(process.env.WRITTEN_MARK, "");
      }, 20);
      return child.stdin;
    };
  }
  return child;
};
