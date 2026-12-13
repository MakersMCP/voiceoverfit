"use strict";

// Loaded with node --require before the command line in the tests: counts
// the SHA-256 digests the run takes over exactly HASH_SIZE bytes, as of a
// file hashed whole, and writes the count to HASH_TO as the process ends.

const fs = require("node:fs");
const crypto = require("node:crypto");

const createHash = crypto.createHash;
let count = 0;
crypto.createHash = function (algorithm) {
  const hash = createHash.apply(this, arguments);
  if (String(algorithm).toLowerCase() !== "sha256") return hash;
  let bytes = 0;
  const update = hash.update.bind(hash);
  hash.update = (data, encoding) => {
    bytes += typeof data === "string" ? Buffer.byteLength(data, encoding) : data.length;
    return update(data, encoding);
  };
  const digest = hash.digest.bind(hash);
  hash.digest = (encoding) => {
    if (bytes === Number(process.env.HASH_SIZE)) count++;
    return digest(encoding);
  };
  return hash;
};
process.on("exit", () => fs.writeFileSync(process.env.HASH_TO, String(count)));
