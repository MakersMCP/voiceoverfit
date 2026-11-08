"use strict";

// Loudness: measured with ffmpeg's EBU R128 meter, set with one gain, and
// held under the true-peak ceiling by a look-ahead limiter that only works
// when the gain would push a peak over it. The limiter runs on chunks, so a
// two-hour recording goes through it without being held in memory.

const { RATE, loudness } = require("./ffmpeg");
const { Raw, Sink } = require("./raw");

// Peaks between samples, as a 4x oversampled meter sees them: each gap is
// filled at its quarter points with a windowed sinc over 16 neighbours.
const TAPS = 8;
const PHASES = [0.25, 0.5, 0.75].map((frac) => {
  const k = new Float64Array(2 * TAPS);
  for (let j = 0; j < 2 * TAPS; j++) {
    const x = j - (TAPS - 1) - frac;
    const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    const w = 0.5 + 0.5 * Math.cos((Math.PI * x) / (TAPS + 0.5));
    k[j] = sinc * w;
  }
  return k;
});

// A limiter fed chunk by chunk. The gain each sample needs is the lowest
// needed within the next 5 ms, averaged over 5 ms, so it glides down before
// a peak and is low enough on it, then comes back over about 80 ms; no step
// is a jump, so it adds no click. Output lags input by the look-ahead and
// is flushed at the end. Samples sit in ring buffers, so it runs in constant
// memory however long the sound is.
const RING = 1 << 19;
const MASK = RING - 1;
const DQ = 1024;

class Limiter {
  constructor({ ceiling, channels = 1, gain = 1 }) {
    this.c = channels;
    this.ceiling = ceiling;
    this.gain = gain;
    this.A = Math.round(0.005 * RATE);
    this.release = 1 - Math.exp(-1 / (0.08 * RATE));
    this.ring = Array.from({ length: channels }, () => new Float32Array(RING));
    this.needs = new Float32Array(RING);
    this.written = 0;
    this.needAt = 0;
    this.fedAt = 0;
    this.outAt = 0;
    this.dqIdx = new Float64Array(DQ);
    this.dqVal = new Float32Array(DQ);
    this.front = 0;
    this.back = 0;
    this.win = new Float32Array(this.A + 1);
    this.winCount = 0;
    this.winPos = 0;
    this.sum = 0;
    this.g = 1;
    this.lowestGain = 1;
  }

  push(floats) {
    const parts = [];
    const step = (RING >> 2) * this.c;
    for (let at = 0; at < floats.length; at += step) {
      const piece = floats.subarray(at, Math.min(floats.length, at + step));
      const frames = piece.length / this.c;
      for (let i = 0; i < frames; i++) for (let k = 0; k < this.c; k++) this.ring[k][(this.written + i) & MASK] = piece[i * this.c + k] * this.gain;
      this.written += frames;
      parts.push(this.drain(false));
    }
    if (parts.length === 1) return parts[0];
    const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }

  end() {
    return this.drain(true);
  }

  x(k, i) {
    return i < 0 || i >= this.written ? 0 : this.ring[k][i & MASK];
  }

  truePeak(k, i) {
    let peak = Math.abs(this.x(k, i));
    for (const kernel of PHASES) {
      let v = 0;
      for (let j = 0; j < 2 * TAPS; j++) v += kernel[j] * this.x(k, i - (TAPS - 1) + j);
      if (Math.abs(v) > peak) peak = Math.abs(v);
    }
    return peak;
  }

  drain(final) {
    const { c, A, ceiling } = this;
    const needLimit = final ? this.written : this.written - TAPS;
    // Between two samples well under the ceiling no peak can reach it.
    const quiet = 0.6 * ceiling;
    for (; this.needAt < needLimit; this.needAt++) {
      const i = this.needAt;
      let peak = 0;
      for (let k = 0; k < c; k++) {
        const a = Math.abs(this.x(k, i));
        const b = Math.abs(this.x(k, i + 1));
        const p = a > quiet || b > quiet ? this.truePeak(k, i) : a;
        if (p > peak) peak = p;
      }
      this.needs[i & MASK] = peak > ceiling ? ceiling / peak : 1;
    }
    const outLimit = final ? this.written : Math.max(this.outAt, this.needAt - A);
    const out = new Float32Array((outLimit - this.outAt) * c);
    let o = 0;
    for (; this.outAt < outLimit; this.outAt++) {
      const i = this.outAt;
      const hi = Math.min(i + A, this.needAt - 1);
      for (; this.fedAt <= hi; this.fedAt++) {
        const v = this.needs[this.fedAt & MASK];
        while (this.back > this.front && this.dqVal[(this.back - 1) % DQ] >= v) this.back--;
        this.dqIdx[this.back % DQ] = this.fedAt;
        this.dqVal[this.back % DQ] = v;
        this.back++;
      }
      while (this.back > this.front && this.dqIdx[this.front % DQ] < i) this.front++;
      const lowest = this.back > this.front ? this.dqVal[this.front % DQ] : 1;
      // Before the first sample the window holds what the first one needs,
      // so a peak right at the start is held down too.
      if (i === 0) {
        this.win.fill(lowest);
        this.sum = lowest * (A + 1);
        this.winCount = A + 1;
      }
      if (this.winCount === A + 1) this.sum -= this.win[this.winPos];
      else this.winCount++;
      this.win[this.winPos] = lowest;
      this.winPos = (this.winPos + 1) % (A + 1);
      this.sum += lowest;
      const smooth = (this.sum + (A + 1 - this.winCount)) / (A + 1);
      this.g = smooth < this.g ? smooth : this.g + (smooth - this.g) * this.release;
      if (this.g < this.lowestGain) this.lowestGain = this.g;
      for (let k = 0; k < c; k++) out[o++] = this.x(k, i) * this.g;
    }
    return out;
  }
}

// Plain gain, chunk by chunk.
async function* scaled(raw, gain) {
  for await (const chunk of raw.chunks()) {
    const out = new Float32Array(chunk.length);
    for (let i = 0; i < chunk.length; i++) out[i] = chunk[i] * gain;
    yield out;
  }
}

async function* limited(raw, gain, ceilingDb) {
  const limiter = new Limiter({ ceiling: 10 ** (ceilingDb / 20), channels: raw.channels, gain });
  for await (const chunk of raw.chunks()) yield limiter.push(chunk);
  yield limiter.end();
}

async function collect(generator, sink) {
  for await (const chunk of generator) sink.write(chunk);
  return sink.close();
}

// Brings `raw` to `lufs` integrated, true peaks at or under `peak` dBTP.
// Mono is measured as it sounds from two speakers (dual mono), since it is
// written out that way. Returns the new Raw (in memory, or in `file`) and
// the numbers. A target too loud to reach under the peak is left short of
// it rather than clipped.
// The loudness of a sound too short for the meter's integrated loudness
// (under 0.4 s), from the power of its loud part: the 10 ms frames within
// 30 dB of the loudest, heard from two speakers when it is mono, as the
// meter would hear it, and summed over the channels of a stereo one.
// -Infinity when it is silent.
async function powerLoudness(raw) {
  const frame = Math.round(0.01 * RATE) * raw.channels;
  const energies = [];
  let e = 0;
  let n = 0;
  for await (const chunk of raw.chunks()) {
    for (let i = 0; i < chunk.length; i++) {
      e += chunk[i] * chunk[i];
      if (++n === frame) {
        energies.push(e / n);
        e = n = 0;
      }
    }
  }
  if (n) energies.push(e / n);
  const top = energies.reduce((m, v) => Math.max(m, v), 0);
  if (!(top > 0)) return -Infinity;
  const loud = energies.filter((v) => v >= top / 1000);
  const mean = loud.reduce((a, b) => a + b, 0) / loud.length;
  // The meter's K-weighting gives a tone at 1 kHz its own level; speech
  // reads within a dB or two of it.
  return 10 * Math.log10(mean * raw.channels) + (raw.channels === 1 ? 3 : 0);
}

// With `most` (dB) the gain goes no higher than that, and `held` says when
// it stopped the sound short of `lufs`: a fit's mix is never lifted past
// the voice's own loudness to make up for a quiet sound under it.
async function normalize(raw, { lufs, peak = -1, file = null, most = Infinity }) {
  const opts = { channels: raw.channels, dualMono: raw.channels === 1, raw: true };
  const before = await loudness(raw.data ? raw.data : raw.file, opts);
  // Too short to measure: leveled by its power instead, and said so.
  const heard = Number.isFinite(before.integrated) ? before.integrated : await powerLoudness(raw);
  if (!Number.isFinite(heard)) return { raw, before, after: before, gain: 0, limited: false, held: false };
  const estimated = !Number.isFinite(before.integrated) ? { before: heard } : null;
  const done = (result) => (estimated ? { ...result, estimated: { before: heard, after: heard + result.gain } } : result);
  const held = lufs - heard > most;
  const gain = held ? most : lufs - heard;
  // What the gain brings it to.
  const goal = heard + gain;
  const linear = 10 ** (gain / 20);
  const sink = () => new Sink({ file, channels: raw.channels, expected: raw.data ? raw.data.length : 0 });
  if (before.truePeak + gain <= peak) {
    const out = await collect(scaled(raw, linear), sink());
    return done({ raw: out, before, after: await loudness(out.data || out.file, opts), gain, limited: false, held });
  }
  let ceiling = peak - 0.3;
  let extra = 0;
  let out = null;
  let after = null;
  for (let round = 0; round < 5; round++) {
    out = await collect(limited(raw, 10 ** ((gain + extra) / 20), ceiling), sink());
    after = await loudness(out.data || out.file, opts);
    if (after.truePeak > peak) {
      ceiling -= after.truePeak - peak + 0.1;
      continue;
    }
    // Limiting takes a little loudness off; give some back, under the same
    // ceiling, while it still counts.
    const short = goal - (estimated ? await powerLoudness(out) : after.integrated);
    if (short <= 0.1 || extra >= 6) break;
    extra += short;
  }
  return done({ raw: out, before, after, gain: gain + extra, limited: true, held });
}

module.exports = { Limiter, normalize, powerLoudness, scaled, collect };
