"use strict";

// Loaded with node --require before the command line in the tests: says at
// exit how much memory the process held at most, in kilobytes.

process.on("exit", () => process.stderr.write(`maxrss ${process.resourceUsage().maxRSS}\n`));
