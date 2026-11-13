"use strict";

// Speech-like test sound made in JavaScript, with known answers: where the
// words and pauses are, how loud the room is, the hum. Syllables are a
// glottal pulse train through two formant filters, with some hissed esses;
// nothing here is a real voice, but the cleaning, the splitting and the
// placing see it the way they see one.

const fs = require("node:fs");

const TAU = 2 * Math.PI;

function random(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

function resonator(freq, q, rate) {
  const w = (TAU * freq) / rate;
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha;
  const b0 = alpha / a0;
  const b2 = -alpha / a0;
  const a1 = (-2 * Math.cos(w)) / a0;
  const a2 = (1 - alpha) / a0;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  return (x) => {
    const y = b0 * x + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    return y;
  };
}

// Speech in each of the spans [from, to] (seconds): syllables of 0.12 to
// 0.25 s, words of one to three of them with 40 ms between, some ending in
// a hissed s. Returns mono floats peaking near `peak`.
function voice(seconds, spans, { rate = 48000, seed = 7, peak = 0.5, pitch = 120, esses = 0.25 } = {}) {
  const rnd = random(seed);
  const out = new Float32Array(Math.round(seconds * rate));
  const vowels = [
    [730, 1090],
    [270, 2290],
    [530, 1840],
    [570, 840],
    [440, 1020],
  ];
  for (const [from, to] of spans) {
    let t = from;
    while (t < to - 0.08) {
      const syllables = 1 + Math.floor(rnd() * 3);
      for (let k = 0; k < syllables && t < to - 0.08; k++) {
        const length = Math.min(to - t, 0.12 + rnd() * 0.13);
        const [f1, f2] = vowels[Math.floor(rnd() * vowels.length)];
        const r1 = resonator(f1, 6, rate);
        const r2 = resonator(f2, 8, rate);
        const a = Math.round(t * rate);
        const n = Math.round(length * rate);
        let phase = 0;
        const level = 0.6 + rnd() * 0.4;
        for (let i = 0; i < n && a + i < out.length; i++) {
          const u = i / n;
          const f0 = pitch * (1 + 0.08 * Math.sin(TAU * 1.3 * (t + i / rate)) - 0.05 * u);
          phase = (phase + f0 / rate) % 1;
          // A sawtooth glottal wave, its edge softened.
          const source = 2 * phase - 1 - (phase > 0.97 ? (phase - 0.97) * 66 : 0);
          const env = Math.sin(Math.PI * Math.min(1, u * 1.15)) ** 0.6;
          out[a + i] += (r1(source) * 1.0 + r2(source) * 0.6 + source * 0.08) * env * level;
        }
        t += length;
      }
      // An s at the end of some words.
      if (rnd() < esses && t < to - 0.1) {
        const n = Math.round(0.09 * rate);
        const a = Math.round(t * rate);
        const hiss = resonator(6500, 2, rate);
        for (let i = 0; i < n && a + i < out.length; i++) out[a + i] += hiss(rnd() * 2 - 1) * esses * 0.6 * Math.sin((Math.PI * i) / n);
        t += 0.09;
      }
      t += 0.04 + rnd() * 0.03;
    }
  }
  let top = 0;
  for (const v of out) top = Math.max(top, Math.abs(v));
  if (top > 0) for (let i = 0; i < out.length; i++) out[i] *= peak / top;
  return out;
}

// Room noise (white, a little low-passed), mains hum and DC, added in.
function addNoise(x, { level = 0.003, seed = 3, rate = 48000 } = {}) {
  const rnd = random(seed);
  let y = 0;
  for (let i = 0; i < x.length; i++) {
    y = 0.7 * y + 0.3 * (rnd() * 2 - 1);
    x[i] += y * level * 2.5;
  }
  void rate;
  return x;
}

// Pink noise (as much in every octave), as a fan or a room's air gives,
// added in: white noise through Paul Kellet's filter.
function addPink(x, { level = 0.003, seed = 5 } = {}) {
  const rnd = random(seed);
  let [b0, b1, b2, b3, b4, b5, b6] = [0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < x.length; i++) {
    const w = rnd() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.016898;
    x[i] += (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * level;
    b6 = w * 0.115926;
  }
  return x;
}

function addHum(x, { base = 50, level = 0.01, lines = [1, 2, 3, 5], rate = 48000, from = 0, to = Infinity } = {}) {
  for (let i = Math.max(0, Math.round(from * rate)); i < Math.min(x.length, to * rate); i++) {
    const t = i / rate;
    let v = 0;
    for (const k of lines) v += Math.sin(TAU * base * k * t + k) / k;
    x[i] += v * level;
  }
  return x;
}

// A hum from `from` to `to` seconds alone, as a fridge or a charger brings
// one in part way.
const humPart = (x, { from = 0, to = Infinity, ...o } = {}) => addHum(x, { ...o, from, to });

// Brown noise, low-passed twice at 50 Hz: a rumble, as a building or a
// handled microphone gives, at `level` dBFS (its RMS).
function brown(seconds, { level = -36, seed = 7, rate = 48000 } = {}) {
  const rnd = random(seed);
  const out = new Float32Array(Math.round(seconds * rate));
  let b = 0;
  for (let i = 0; i < out.length; i++) {
    b = 0.998 * b + (rnd() * 2 - 1) * 0.0632;
    out[i] = b;
  }
  for (let pass = 0; pass < 2; pass++) {
    const w = (TAU * 50) / rate;
    const alpha = Math.sin(w) / (2 * Math.SQRT1_2);
    const a0 = 1 + alpha;
    const [b0, b1, b2, a1, a2] = [(1 - Math.cos(w)) / 2 / a0, (1 - Math.cos(w)) / a0, (1 - Math.cos(w)) / 2 / a0, (-2 * Math.cos(w)) / a0, (1 - alpha) / a0];
    let [x1, x2, y1, y2] = [0, 0, 0, 0];
    for (let i = 0; i < out.length; i++) {
      const y = b0 * out[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = out[i];
      y2 = y1;
      y1 = y;
      out[i] = y;
    }
  }
  let e = 0;
  for (const v of out) e += v * v;
  const gain = 10 ** (level / 20) / Math.sqrt(e / Math.max(1, out.length) + 1e-30);
  for (let i = 0; i < out.length; i++) out[i] *= gain;
  return out;
}

// Zeros before and after a sound, `lead` and `trail` seconds of them.
function pad(x, lead, trail, { rate = 48000 } = {}) {
  const a = Math.round(lead * rate);
  const out = new Float32Array(a + x.length + Math.round(trail * rate));
  out.set(x, a);
  return out;
}

// A steady tone with lines, as a drone or a pad under a voice has: `hz`
// and its multiples `lines`, at `level` (dBFS, the RMS of the whole), from
// the start until `until` seconds, then fading to silence over half a
// second.
function drone(seconds, { hz = 146.5, lines = [1, 2, 3, 4, 6], level = -30, until = Infinity, rate = 48000 } = {}) {
  const out = new Float32Array(Math.round(seconds * rate));
  const gain = (10 ** (level / 20) * Math.SQRT2) / Math.sqrt(lines.reduce((s, k) => s + 1 / (k * k), 0));
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    const fade = t <= until ? 1 : Math.max(0, 1 - (t - until) / 0.5);
    if (!fade) continue;
    let v = 0;
    for (const k of lines) v += Math.sin(TAU * hz * k * t + k) / k;
    out[i] = v * gain * fade;
  }
  return out;
}

// A line of text to speech, as a model makes it: speech with no room under
// it, from `from` + `fade` to `to` - `fade` (seconds), and digital silence
// before `from` and after `to`. Between those, a model's floor sounds
// (white noise at `floor` dBFS), faded in and out over `fade` seconds; each
// word decays into it over some 40 ms, and dips to it for one 10 ms frame
// in the gap after it, as a model's line dips toward silence between its
// sounds.
function ttsLine(seconds, from, to, { seed = 21, floor = -85, fade = 0.2, rate = 48000 } = {}) {
  const x = voice(seconds, [[from + fade, to - fade]], { seed, rate });
  const rnd = random(seed + 1);
  const a = Math.round(from * rate);
  const b = Math.round(to * rate);
  const hop = Math.round(0.01 * rate);
  const dip = new Uint8Array(x.length);
  for (let i = a, start = -1; i <= b; i++) {
    const quiet = i < b && x[i] === 0;
    if (quiet && start < 0) start = i;
    if (!quiet && start >= 0) {
      if (i - start > 0.03 * rate) {
        const at = Math.floor((start + i) / 2 / hop) * hop;
        for (let k = at; k < at + hop; k++) dip[k] = 1;
      }
      start = -1;
    }
  }
  const noise = 10 ** (floor / 20) * Math.sqrt(3);
  const decay = Math.exp(-1 / (0.04 * rate));
  let tail = 0;
  for (let i = a; i < b; i++) {
    tail = Math.max(Math.abs(x[i]), tail * decay);
    x[i] += (rnd() * 2 - 1) * (noise + (dip[i] ? 0 : tail * 0.063));
  }
  const f = Math.round(fade * rate);
  for (let i = 0; i < f; i++) {
    x[a + i] *= i / f;
    x[b - 1 - i] *= i / f;
  }
  return x;
}

// A plain WAV: 16-bit PCM, or 32-bit float.
function wav(file, channels, { rate = 48000, float = false } = {}) {
  const n = channels[0].length;
  const c = channels.length;
  const bytes = float ? 4 : 2;
  const buf = Buffer.alloc(44 + n * c * bytes);
  buf.write("RIFF", 0, "latin1");
  buf.writeUInt32LE(36 + n * c * bytes, 4);
  buf.write("WAVEfmt ", 8, "latin1");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(float ? 3 : 1, 20);
  buf.writeUInt16LE(c, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * c * bytes, 28);
  buf.writeUInt16LE(c * bytes, 32);
  buf.writeUInt16LE(bytes * 8, 34);
  buf.write("data", 36, "latin1");
  buf.writeUInt32LE(n * c * bytes, 40);
  let at = 44;
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < c; k++) {
      const v = channels[k][i];
      if (float) buf.writeFloatLE(v, at);
      else buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), at);
      at += bytes;
    }
  }
  fs.writeFileSync(file, buf);
}

// Clicks of a mouse or keys added to `x` at each time in `at` (seconds): a
// short burst of a high tone, `ms` long, its peak at `peak`, shaped so it
// starts at once and dies away, as a click does.
function clicks(x, at, { peak = 0.5, ms = 15, hz = 3000, rate = 48000 } = {}) {
  const n = Math.round((ms / 1000) * rate);
  for (const t of at) {
    const a = Math.round(t * rate);
    for (let i = 0; i < n && a + i < x.length; i++) x[a + i] += peak * Math.sin((2 * Math.PI * hz * i) / rate) * Math.exp((-5 * i) / n);
  }
  return x;
}

module.exports = { voice, addNoise, addPink, addHum, humPart, brown, pad, drone, ttsLine, wav, random, clicks };
