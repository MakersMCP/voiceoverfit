"use strict";

// Loaded with node --require before the command line in the tests: the
// tempo step's sound comes out 60 ms longer than its factor makes it, as
// atempo's does over a long take, so a take that fits once it is faster is
// a little over the length asked, all of it silence after the last word.

const path = require("node:path");
const lib = path.join(__dirname, "..", "..", "skills", "voiceoverfit", "scripts", "lib");
const edit = require(path.join(lib, "edit"));
const { Sink } = require(path.join(lib, "raw"));

const real = edit.tempo;
edit.tempo = async (raw, factor, options = {}) => {
  const out = await real(raw, factor, options);
  const sink = new Sink({ file: options.file ? `${options.file}.long` : null, channels: out.channels });
  for await (const chunk of out.chunks()) sink.write(chunk);
  sink.write(new Float32Array(Math.round(0.06 * 48000) * out.channels));
  return sink.close();
};
