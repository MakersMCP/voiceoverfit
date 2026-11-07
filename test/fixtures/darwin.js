"use strict";

// Loaded with node --require in the tests: makes the run take this machine
// for macOS, whose disks ignore letter case as a rule, while the disk under
// the test keeps it.

Object.defineProperty(process, "platform", { value: "darwin" });
