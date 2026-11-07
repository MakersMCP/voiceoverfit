#!/usr/bin/env node
"use strict";

// Stands in for npx in the tests: runs fake-musicfit.js as a child of its
// own, as npm exec runs a package's command under a shell, passes its
// output on and exits as it does. A signal to this process alone does not
// reach that child.

const path = require("node:path");
const { spawn } = require("node:child_process");

const child = spawn(process.execPath, [path.join(__dirname, "fake-musicfit.js"), ...process.argv.slice(2)], { stdio: "inherit" });
child.on("exit", (code) => process.exit(code === null ? 1 : code));
