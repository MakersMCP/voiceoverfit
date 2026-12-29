"use strict";

// Loaded with node --require before the command line in the tests: files
// open as on Windows, which has no O_NOFOLLOW, so an open follows a link.

const fs = require("node:fs");

const open = fs.promises.open;
fs.promises.open = function (file, flags, ...rest) {
  return open.call(this, file, typeof flags === "number" ? flags & ~fs.constants.O_NOFOLLOW : flags, ...rest);
};
