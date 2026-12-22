"use strict";

// Loaded with node --require in the tests: gives each file the kind of
// number NTFS does, its own with, in the top 16 bits, how often that number
// was used (IDS_USED), so numbers that lie close are one as a double; a look
// that asks for bigints gets it whole. With IDS_USED "none" every file's
// number is 0, as a disk that numbers no file gives it.

const fs = require("node:fs");

const used = process.env.IDS_USED;
const as = (st) => {
  if (!st) return st;
  const whole = used === "none" ? 0n : BigInt(st.ino) + (BigInt(used) << 48n);
  st.ino = typeof st.ino === "bigint" ? whole : Number(whole);
  return st;
};
for (const name of ["statSync", "lstatSync", "fstatSync"]) {
  const real = fs[name];
  fs[name] = function (...args) {
    return as(real.apply(this, args));
  };
}
for (const name of ["stat", "lstat"]) {
  const real = fs.promises[name];
  fs.promises[name] = async function (...args) {
    return as(await real.apply(this, args));
  };
}
const open = fs.promises.open;
fs.promises.open = async function (...args) {
  const handle = await open.apply(this, args);
  const stat = handle.stat.bind(handle);
  handle.stat = async (...rest) => as(await stat(...rest));
  return handle;
};
