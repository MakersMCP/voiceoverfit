"use strict";

// Loaded with node --require in the tests: makes the run take this machine
// for Windows, so CHECK.md quotes names as it would there.

Object.defineProperty(process, "platform", { value: "win32" });
