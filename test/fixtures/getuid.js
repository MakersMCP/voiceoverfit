"use strict";

// Loaded with node --require before the command line in the tests: the run
// takes itself for another user, number GETUID (4242 unless set), so a
// folder it makes is no folder of the user it takes itself for. With GETUID
// "none" the system has no such numbers, as Windows has none.

process.getuid = process.env.GETUID === "none" ? undefined : () => Number(process.env.GETUID || 4242);
