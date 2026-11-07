"use strict";

// Sound between steps: raw interleaved 32-bit floats, in memory for short
// takes or in a file in the run's work folder for long ones, always read
// back in chunks.

const fs = require("node:fs");

const CHUNK = 1 << 18; // floats per read

class Raw {
  // { data } in memory, or { file } on disk; channels per frame.
  constructor({ data = null, file = null, channels = 1 }) {
    this.data = data;
    this.file = file;
    this.channels = channels;
  }

  get frames() {
    if (this.data) return this.data.length / this.channels;
    return fs.statSync(this.file).size / 4 / this.channels;
  }

  async *chunks(size = CHUNK) {
    const step = size - (size % this.channels);
    if (this.data) {
      for (let at = 0; at < this.data.length; at += step) yield this.data.subarray(at, Math.min(this.data.length, at + step));
      return;
    }
    const fd = fs.openSync(this.file, "r");
    try {
      const buf = Buffer.alloc(step * 4);
      let pos = 0;
      for (;;) {
        const got = fs.readSync(fd, buf, 0, buf.length, pos);
        if (got <= 0) break;
        pos += got;
        const floats = new Float32Array(got / 4);
        new Uint8Array(floats.buffer).set(buf.subarray(0, got));
        yield floats;
      }
    } finally {
      fs.closeSync(fd);
    }
  }

  // `count` frames from frame `from`, as interleaved floats; past the end
  // reads as silence.
  read(from, count) {
    const c = this.channels;
    const out = new Float32Array(Math.max(0, count) * c);
    const total = this.frames;
    const a = Math.max(0, from);
    const b = Math.min(total, from + count);
    if (b <= a) return out;
    if (this.data) out.set(this.data.subarray(a * c, b * c), (a - from) * c);
    else {
      const fd = fs.openSync(this.file, "r");
      try {
        const buf = Buffer.alloc((b - a) * c * 4);
        fs.readSync(fd, buf, 0, buf.length, a * c * 4);
        new Uint8Array(out.buffer, (a - from) * c * 4, buf.length).set(buf);
      } finally {
        fs.closeSync(fd);
      }
    }
    return out;
  }

  // The whole sound as one array, read from a file straight into it.
  async all() {
    if (this.data) return this.data;
    const out = new Float32Array(fs.statSync(this.file).size / 4);
    const bytes = new Uint8Array(out.buffer);
    const fd = fs.openSync(this.file, "r");
    try {
      for (let at = 0; at < bytes.length; ) {
        const got = fs.readSync(fd, bytes, at, Math.min(1 << 24, bytes.length - at), at);
        if (got <= 0) break;
        at += got;
      }
    } finally {
      fs.closeSync(fd);
    }
    return out;
  }
}

// Collects chunks into memory, or appends them to a file. Given how many
// floats are coming, it fills one array instead of joining copies at the end.
class Sink {
  constructor({ file = null, channels = 1, expected = 0 }) {
    this.file = file;
    this.channels = channels;
    this.parts = [];
    this.count = 0;
    this.fd = file ? fs.openSync(file, "w") : null;
    this.whole = !file && expected > 0 ? new Float32Array(expected) : null;
  }

  write(floats) {
    if (!floats.length) return;
    if (this.fd !== null) fs.writeSync(this.fd, Buffer.from(floats.buffer, floats.byteOffset, floats.byteLength));
    else if (this.whole && this.count + floats.length <= this.whole.length) this.whole.set(floats, this.count);
    else {
      if (this.whole) {
        this.parts.push(this.whole.subarray(0, this.count));
        this.whole = null;
      }
      this.parts.push(Float32Array.from(floats));
    }
    this.count += floats.length;
  }

  // The sound written, as a Raw.
  close() {
    if (this.fd !== null) {
      fs.closeSync(this.fd);
      this.fd = null;
      return new Raw({ file: this.file, channels: this.channels });
    }
    if (this.whole) {
      const data = this.count === this.whole.length ? this.whole : this.whole.subarray(0, this.count);
      this.whole = null;
      return new Raw({ data, channels: this.channels });
    }
    const data = new Float32Array(this.count);
    let at = 0;
    for (const p of this.parts) {
      data.set(p, at);
      at += p.length;
    }
    this.parts = [];
    return new Raw({ data, channels: this.channels });
  }
}

module.exports = { Raw, Sink, CHUNK };
