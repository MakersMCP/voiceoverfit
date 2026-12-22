"use strict";

// Loaded with node --require before the command line in the tests: as the
// process ends, writes to HELD_TO which of the files HELD_PATHS names (a
// JSON list) the run still holds by a descriptor (see media's tellFile
// `hold`), and which of the folders it names (see out's holdHome), as the
// system says on Linux.

const fs = require("node:fs");
const path = require("node:path");

const media = require(path.resolve(__dirname, "../../skills/voiceoverfit/scripts/lib/media"));
// The descriptor that reads the list is gone once it is read.
const links = () =>
  (process.platform === "linux" ? fs.readdirSync("/proc/self/fd") : []).flatMap((fd) => {
    try {
      return [fs.readlinkSync(`/proc/self/fd/${fd}`)];
    } catch {
      return [];
    }
  });
process.on("exit", () => {
  const held = links();
  fs.writeFileSync(process.env.HELD_TO, JSON.stringify(JSON.parse(process.env.HELD_PATHS).filter((f) => media.isHeld(f) || held.includes(f))));
});
