"use strict";

// Whether a take is a video's own sound: taken out of the video, or cleaned
// from it, its pauses cut or not. Each is read as its level every 20 ms.
// The take is cut into its stretches of speech, at every pause of a tenth
// of a second or more, which is where clean cuts a pause; each stretch is
// looked for in the video's sound, at any shift from ten seconds before it
// to ten seconds past what the video's sound has over the take. The same
// sound matches stretch after stretch, at shifts that only grow as pauses
// were cut; other speech or music does not.

const { decode } = require("./ffmpeg");
const { percentile } = require("./dsp");

const RATE = 8000;
const FRAME = 160; // 20 ms at 8 kHz
const STEP = FRAME / RATE;

// The level every 20 ms in dB, floored at the quietest tenth, so a room
// cleaned of its noise and the same room as recorded compare alike. `until`
// (seconds) stops reading there.
async function envelope(file, { timeline = false, until = null } = {}) {
  const levels = [];
  let e = 0;
  let k = 0;
  await decode(file, {
    channels: 1,
    rate: RATE,
    timeline,
    until,
    onChunk: (x) => {
      for (let i = 0; i < x.length; i++) {
        e += x[i] * x[i];
        if (++k === FRAME) {
          levels.push(10 * Math.log10(e / FRAME + 1e-12));
          e = k = 0;
        }
      }
    },
  });
  const out = Float64Array.from(levels);
  if (!out.length) return out;
  const floor = percentile(out, 0.1);
  for (let i = 0; i < out.length; i++) if (out[i] < floor) out[i] = floor;
  return out;
}

// The stretches of speech in an envelope, as [from, to) frames, split at
// every pause of 0.1 s or more and kept when 0.6 s or longer, with 0.06 s
// of the pause on either side, where the voice comes in and goes: a frame
// speaks above the louder of 8 dB over the room and 30 dB under the voice,
// as in scan.js.
function stretches(a) {
  const room = percentile(a, 0.05);
  const loud = [];
  for (const v of a) if (v > room + 10) loud.push(v);
  const voice = loud.length >= 5 ? percentile(loud, 0.9) : room;
  const threshold = Math.max(room + 8, voice - 30);
  const gap = Math.round(0.1 / STEP);
  const shortest = Math.round(0.6 / STEP);
  const out = [];
  let start = -1;
  let quiet = 0;
  for (let i = 0; i <= a.length; i++) {
    const on = i < a.length && a[i] > threshold;
    if (on) {
      if (start < 0) start = i;
      quiet = 0;
    } else if (start >= 0 && (++quiet >= gap || i === a.length)) {
      const end = i - quiet + 1;
      const edge = Math.round(0.06 / STEP);
      if (end - start >= shortest) out.push({ from: Math.max(0, start - edge), to: Math.min(a.length, end + edge) });
      start = -1;
      quiet = 0;
    }
  }
  return out;
}

// The best correlation of a[from, to) with b at any shift from `lo` to
// `hi` frames, and that shift: b[i + lag] goes with a[i].
function best(a, from, to, b, lo, hi, s, q) {
  const n = to - from;
  let sa = 0;
  let saa = 0;
  for (let i = from; i < to; i++) {
    sa += a[i];
    saa += a[i] * a[i];
  }
  const va = n * saa - sa * sa;
  let found = { r: -1, lag: 0 };
  if (!(va > 1e-9)) return found;
  for (let lag = Math.max(lo, -from); lag <= Math.min(hi, b.length - to); lag++) {
    const j = from + lag;
    const sb = s[j + n] - s[j];
    const vb = n * (q[j + n] - q[j]) - sb * sb;
    if (!(vb > 1e-9)) continue;
    let sab = 0;
    for (let i = 0; i < n; i++) sab += a[from + i] * b[j + i];
    const r = (n * sab - sa * sb) / Math.sqrt(va * vb);
    if (r > found.r) found = { r, lag };
  }
  return found;
}

// How much of the take's speech is found in the video's sound, in order:
// the share of the stretches' length (0 to 1) in the longest run of
// stretches that each match at 0.8 or more, at shifts that never go back
// by more than 0.1 s. Up to `most` stretches, spread over the take, are
// looked for, so a long take is quick.
function match(a, b, { least = 0.8, most = 240, before = 10, after = 10 } = {}) {
  const all = stretches(a);
  const every = Math.max(1, Math.ceil(all.length / most));
  const picked = all.filter((_, i) => i % every === 0);
  if (!picked.length || !b.length) return { share: 0, stretches: 0, matched: 0 };
  const s = new Float64Array(b.length + 1);
  const q = new Float64Array(b.length + 1);
  for (let i = 0; i < b.length; i++) {
    s[i + 1] = s[i] + b[i];
    q[i + 1] = q[i] + b[i] * b[i];
  }
  const lo = -Math.round(before / STEP);
  const hi = Math.max(0, b.length - a.length) + Math.round(after / STEP);
  const found = picked.map((w) => ({ ...w, ...best(a, w.from, w.to, b, lo, hi, s, q) }));
  const hits = found.filter((w) => w.r >= least);
  const back = Math.round(0.1 / STEP);
  const chain = hits.map((w) => w.to - w.from);
  for (let i = 0; i < hits.length; i++) {
    for (let j = 0; j < i; j++) if (hits[i].lag >= hits[j].lag - back) chain[i] = Math.max(chain[i], chain[j] + hits[i].to - hits[i].from);
  }
  const total = found.reduce((sum, w) => sum + w.to - w.from, 0);
  return { share: chain.length ? Math.max(...chain) / total : 0, stretches: found.length, matched: hits.length };
}

module.exports = { envelope, match, stretches, STEP };
