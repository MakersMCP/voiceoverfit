"use strict";

// The kit's chunks.js: a program's output read a chunk at a time, without the
// fault of the stream's own iterator on Windows. The test is the same in every
// kit that has that file, as the file is: a change to one is a change to all.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { Readable } = require("node:stream");

const LIB = [["skills", require("../package.json").name, "scripts", "lib"], ["src"]].map((at) => path.join(__dirname, "..", ...at)).find((dir) => fs.existsSync(path.join(dir, "chunks.js")));
const { chunksOf } = require(path.join(LIB, "chunks.js"));

const PIECE = 65536;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A pipe as Node's own is one: what comes is handed over in a callback, and one
// that is told to stop is stopped before that callback is over. `starts` counts
// how often it was started again, `within` how often that was in the callback
// that had stopped it.
function pipe(pieces) {
  const seen = { starts: 0, within: 0, given: 0 };
  let inside = false;
  let stopped = false;
  let going = false;
  let over = false;
  const stream = new Readable({
    highWaterMark: PIECE,
    read() {
      if (stopped) {
        seen.starts++;
        if (inside) seen.within++;
        stopped = false;
      }
      if (!going && !over) come();
    },
  });
  const come = () => {
    going = true;
    setTimeout(() => {
      if (stream.destroyed) return;
      inside = true;
      over = !pieces.length;
      if (over) return void stream.push(null);
      seen.given++;
      if (!stream.push(pieces.shift())) stopped = true;
    }, 0);
    // Runs right after the one before it and all that one left to be done.
    setTimeout(() => {
      inside = false;
      going = false;
      if (!stopped && !over && !stream.destroyed) come();
    }, 0);
  };
  return { stream, seen };
}
const pieces = (n, size = PIECE) => Array.from({ length: n }, (_, i) => Buffer.alloc(size, i + 1));

test("a pipe that was stopped is never started again in the callback that stopped it", async () => {
  for (const ms of [0, 4]) {
    const { stream, seen } = pipe(pieces(12));
    const got = [];
    for await (const chunk of chunksOf(stream)) {
      got.push(chunk);
      if (ms) await wait(ms);
    }
    assert.deepEqual(Buffer.concat(got), Buffer.concat(pieces(12)));
    assert.equal(seen.within, 0, `${seen.within} of ${seen.starts} starts were in that callback`);
    if (ms) assert.ok(seen.starts > 0, "a slow reader never had it stopped");
  }
});

test("what comes is given whole and in order, whatever the size of its pieces", async () => {
  for (const size of [1, 1000, PIECE - 1, PIECE, PIECE + 1, 3 * PIECE]) {
    const got = [];
    for await (const chunk of chunksOf(pipe(pieces(9, size)).stream)) got.push(chunk);
    assert.ok(Buffer.concat(got).equals(Buffer.concat(pieces(9, size))), `pieces of ${size} bytes`);
  }
  for await (const chunk of chunksOf(Readable.from([]))) assert.fail(`${chunk.length} bytes of an empty one`);
});

test("little is read ahead of a reader that takes its time", async () => {
  const { stream, seen } = pipe(pieces(40));
  let taken = 0;
  let most = 0;
  for await (const chunk of chunksOf(stream)) {
    assert.equal(chunk.length, PIECE);
    taken++;
    await wait(5);
    most = Math.max(most, seen.given - taken);
  }
  assert.equal(taken, 40);
  assert.ok(most <= 3, `${most} pieces lay ahead of the reader`);
});

test("a reader that leaves early closes it, and its error or an end it never had is thrown", async () => {
  const left = pipe(pieces(5));
  for await (const chunk of chunksOf(left.stream)) {
    assert.equal(chunk[0], 1);
    break;
  }
  assert.equal(left.stream.destroyed, true);

  const broken = pipe(pieces(5));
  const own = new Error("its own");
  await assert.rejects(async () => {
    for await (const chunk of chunksOf(broken.stream)) if (chunk[0] === 2) broken.stream.destroy(own);
  }, own);

  const closed = pipe(pieces(5));
  await assert.rejects(async () => {
    for await (const chunk of chunksOf(closed.stream)) if (chunk[0] === 2) closed.stream.destroy();
  }, { code: "ERR_STREAM_PREMATURE_CLOSE" });
});

// A real program's output, written as fast as it is read, to a reader that
// takes each piece at once. The fault itself is not met so: with the stream's
// own iterator in place of chunksOf() none of these stood still on GitHub's
// Windows. The tests above hold the rule, with a pipe that says when it is
// started again, and the one below holds that no program is read another way.
test("a program's output is read to its end, time after time", async () => {
  const writes = `const b = Buffer.alloc(${PIECE}, 7); let n = 0; const go = () => { while (n < 200) { n++; if (!process.stdout.write(b)) return void process.stdout.once("drain", go); } }; go();`;
  for (let i = 0; i < 12; i++) {
    const child = spawn(process.execPath, ["-e", writes], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
    let bytes = 0;
    for await (const chunk of chunksOf(child.stdout)) bytes += chunk.length;
    assert.equal(bytes, 200 * PIECE);
  }
});

test("no program's output is read by the stream's own iterator", () => {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(path.join(dir, entry.name));
      else if (/\.js$/.test(entry.name) && entry.name !== "chunks.js") files.push(path.join(dir, entry.name));
    }
  };
  walk(LIB);
  assert.ok(files.length > 5, `${files.length} files`);
  for (const file of files) {
    const code = fs.readFileSync(file, "utf8");
    for (const [line] of code.matchAll(/^.*\b(?:stdout|stderr|stdio\[\d\])\b.*$/gm)) {
      if (/^\s*\/\//.test(line)) continue;
      assert.doesNotMatch(line, /for await \([^)]* of (?!chunksOf\()|yield\* (?!chunksOf\()|\[Symbol\.asyncIterator\]/, path.relative(LIB, file));
    }
  }
});
