#!/usr/bin/env node
"use strict";

// Stands in for a musicfit that runs a program of its own, as musicfit runs
// ffmpeg: runs fake-musicfit.js as its child, passes its output on and
// exits as it does. A signal to this process alone does not reach that
// child.

const path = require("node:path");
const { spawn } = require("node:child_process");

const child = spawn(process.execPath, [path.join(__dirname, "fake-musicfit.js"), ...process.argv.slice(2)], { stdio: "inherit" });
child.on("exit", (code) => process.exit(code === null ? 1 : code));
