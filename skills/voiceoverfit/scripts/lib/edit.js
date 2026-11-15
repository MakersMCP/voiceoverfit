"use strict";

// Edits in time: stretches cut out of a take with a short crossfade at each
// joint, pauses shortened, and the tempo raised with ffmpeg's atempo, which
// keeps the pitch.

const { RATE, ffmpeg, floatReader } = require("./ffmpeg");
const { Raw, Sink } = require("./raw");

const CHUNK = 1 << 17; // frames per output chunk

// Removes `cuts` (sorted, apart, [{ from, to }] in seconds) from `raw`, chunk
// by chunk. Each joint is an equal-power crossfade of `fade` seconds, half
// before the cut and half after it, so the sound on both sides of a cut is
// heard to its edge.
async function* applyCuts(raw, cuts, { fade = 0.02 } = {}) {
  const c = raw.channels;
  const total = raw.frames;
  const h0 = Math.round((fade * RATE) / 2);
  const joints = cuts
    .map((x) => ({ a: Math.max(0, Math.round(x.from * RATE)), b: Math.min(total, Math.round(x.to * RATE)) }))
    .filter((x) => x.b > x.a)
    .sort((x, y) => x.a - y.a);
  let pos = 0;
  const emit = function* (from, to) {
    for (let at = from; at < to; at += CHUNK) yield raw.read(at, Math.min(CHUNK, to - at));
  };
  for (let j = 0; j < joints.length; j++) {
    const { a, b } = joints[j];
    const next = j + 1 < joints.length ? joints[j + 1].a : total;
    // The crossfade fits between this joint's neighbours.
    const h = Math.max(0, Math.min(h0, a - pos, Math.floor((next - b) / 2)));
    yield* emit(pos, a - h);
    if (h > 0) {
      const out = raw.read(a - h, 2 * h);
      const into = raw.read(b - h, 2 * h);
      for (let i = 0; i < 2 * h; i++) {
        const u = (i + 0.5) / (2 * h);
        const go = Math.cos((Math.PI / 2) * u);
        const come = Math.sin((Math.PI / 2) * u);
        for (let k = 0; k < c; k++) out[i * c + k] = out[i * c + k] * go + into[i * c + k] * come;
      }
      yield out;
    }
    pos = b + h;
  }
  yield* emit(pos, total);
}

async function collect(generator, sink) {
  for await (const chunk of generator) sink.write(chunk);
  return sink.close();
}

// Where a time in the take lands once the cuts are made.
function mapper(cuts) {
  const sorted = [...cuts].sort((x, y) => x.from - y.from);
  return (t) => {
    let shift = 0;
    for (const x of sorted) {
      if (t >= x.to) shift += x.to - x.from;
      else if (t > x.from) return x.from - shift;
    }
    return t - shift;
  };
}

// What the cuts leave of the stretch from `from` to `to` (seconds of the
// take), as [[from, to], ...] in the take's time, in order.
function keptOf(from, to, cuts) {
  let pieces = [[from, to]];
  for (const c of cuts) pieces = pieces.flatMap(([a, b]) => (c.to <= a || c.from >= b ? [[a, b]] : [...(c.from > a ? [[a, c.from]] : []), ...(c.to < b ? [[c.to, b]] : [])]));
  return pieces.filter(([a, b]) => b - a > 1e-6).sort((x, y) => x[0] - y[0]);
}

// The stretches `parts` ([[from, to]] in seconds) as one set, those that
// touch or overlap joined, in order.
function unionOf(parts) {
  const sorted = parts.filter(([from, to]) => to > from).map(([from, to]) => [from, to]).sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const [from, to] of sorted) {
    const prev = out[out.length - 1];
    if (prev && from <= prev[1]) prev[1] = Math.max(prev[1], to);
    else out.push([from, to]);
  }
  return out;
}

// Shortens pauses by `need` seconds in all, the longest first and never
// under `floor`: every pause above some level is brought down to it. Each
// keeps half of what is left at either end.
function tighten(pauses, need, { floor = 0.2 } = {}) {
  const lengths = pauses.map((p) => p.to - p.from);
  const spare = lengths.reduce((s, l) => s + Math.max(0, l - floor), 0);
  if (need <= 0 || spare <= 0) return { cuts: [], removed: 0 };
  const take = Math.min(need, spare);
  // The level every longer pause comes down to.
  let lo = floor;
  let hi = lengths.reduce((m, l) => Math.max(m, l), 0);
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    const removed = lengths.reduce((s, l) => s + Math.max(0, l - mid), 0);
    if (removed > take) lo = mid;
    else hi = mid;
  }
  const level = hi;
  const cuts = [];
  let removed = 0;
  pauses.forEach((p, i) => {
    const cut = lengths[i] - level;
    if (cut <= 0.005) return;
    const keep = level / 2;
    cuts.push({ from: p.from + keep, to: p.to - keep, kind: "pause" });
    removed += cut;
  });
  return { cuts, removed, level };
}

// The take played faster by `factor` (1 to 2), pitch kept, through ffmpeg.
async function tempo(raw, factor, { file = null } = {}) {
  const sink = new Sink({ file, channels: raw.channels });
  const args = ["-v", "error", "-f", "f32le", "-ar", String(RATE), "-ac", String(raw.channels), "-i", "pipe:0", "-af", `atempo=${factor.toFixed(5)}`, "-f", "f32le", "-c:a", "pcm_f32le", "pipe:1"];
  await ffmpeg(args, { input: raw.chunks(), onData: floatReader(raw.channels, (f) => sink.write(f)) });
  return sink.close();
}

module.exports = { applyCuts, collect, mapper, keptOf, unionOf, tighten, tempo };
