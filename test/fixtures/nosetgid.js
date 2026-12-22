"use strict";

// Loaded with node --require before the command line in the tests: no mode
// with a setuid or setgid bit can be given. With SETGID=refused a change to
// one ends in EPERM, as in a systemd service with RestrictSUIDSGID=yes; with
// SETGID=dropped the change is made without that bit and nothing is said, as
// Linux does for a user who is not in the folder's group.

const fs = require("node:fs");

const BITS = 0o6000;
const refused = process.env.SETGID === "refused";
for (const name of ["fchmodSync", "chmodSync"]) {
  const real = fs[name];
  fs[name] = function (at, mode) {
    if (!(mode & BITS)) return real.apply(this, arguments);
    if (refused) throw Object.assign(new Error(`EPERM: operation not permitted, ${name.replace("Sync", "")}`), { code: "EPERM" });
    return real.call(this, at, mode & ~BITS);
  };
}
