"use strict";

// The output of a program this process started, a chunk at a time, for
// `for await`: the next is read once the reader asks for it, as with the
// stream's own iterator.
//
// That iterator stands still for good on Windows now and then. Where 64 KB
// came at once it stops the pipe and starts it again within the callback that
// handed them over, and libuv 1.49 to 1.51 then waits in it for bytes that a
// read made before it is to get (libuv's issue 4738, mended in 1.52). They are
// in Node 22.12 to 22.24 and in 24.0 to 24.15, and the whole process waits
// with them, its timers too. So a pipe that was stopped is started again here
// from a turn of its own, which no such callback is part of.
//
// This file is the same in every kit that has it.

const { finished } = require("node:stream");

async function* chunksOf(stream) {
  const held = [];
  // undefined while it goes on, null at its end.
  let error;
  let wake = () => {};
  finished(stream, { writable: false }, (err) => {
    error = err || null;
    wake();
  });
  const take = (chunk) => {
    held.push(chunk);
    stream.pause();
    wake();
  };
  stream.on("data", take);
  try {
    for (;;) {
      if (held.length) yield held.shift();
      else if (error) throw error;
      else if (error === null) return;
      else {
        await new Promise((resolve) => {
          wake = resolve;
          if (stream.isPaused()) setImmediate(() => stream.resume());
        });
      }
    }
  } finally {
    // Whoever leaves early lets the program go, which waits for nobody then.
    stream.off("data", take);
    stream.destroy();
  }
}

module.exports = { chunksOf };
