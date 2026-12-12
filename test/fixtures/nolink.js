"use strict";

// Loaded with --require before the kit: fs.linkSync fails as it does across
// disks (EXDEV), and with NOLINK=all fs.symlinkSync fails too, as it does on
// Windows without the right to make links (EPERM).

const fs = require("node:fs");

const fail = (code) => () => {
  throw Object.assign(new Error(`${code}: made to fail here`), { code });
};
fs.linkSync = fail("EXDEV");
if (process.env.NOLINK === "all") fs.symlinkSync = fail("EPERM");
