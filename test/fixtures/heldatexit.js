"use strict";

// Loaded with node --require before the command line in the tests: as the
// process ends, writes to HELD_TO which of the files HELD_PATHS names (a
// JSON list) the run still holds by a descriptor (see media's tellFile
// `hold`).

const fs = require("node:fs");
const path = require("node:path");

const media = require(path.resolve(__dirname, "../../skills/voiceoverfit/scripts/lib/media"));
process.on("exit", () => fs.writeFileSync(process.env.HELD_TO, JSON.stringify(JSON.parse(process.env.HELD_PATHS).filter((f) => media.isHeld(f)))));
