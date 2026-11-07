"use strict";

// Whether two files hold the same sound: a take extracted from a video, or
// cleaned from it, against the video's own sound. Each is read as its level
// every 20 ms, and the two are compared at shifts of up to ten seconds
// either way; the same sound matches at one shift, other speech or music
// does not.

const { decode } = require("./ffmpeg");
const { percentile } = require("./dsp");

const RATE = 8000;
const FRAME = 160; // 20 ms at 8 kHz
const STEP = FRAME / RATE;

// The level every 20 ms in dB, floored at the quietest tenth, so a room
// cleaned of its noise and the same room as recorded compare alike.
async function envelope(file, { timeline = false } = {}) {
  const levels = [];
  let e = 0;
  let k = 0;
  await decode(file, {
    channels: 1,
    rate: RATE,
    timeline,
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

// The best correlation of a with b shifted by up to `most` seconds, and the
// shift: b[i + lag] goes with a[i].
function match(a, b, { most = 10, least = 5 } = {}) {
  const prefix = (x) => {
    const s = new Float64Array(x.length + 1);
    const q = new Float64Array(x.length + 1);
    for (let i = 0; i < x.length; i++) {
      s[i + 1] = s[i] + x[i];
      q[i + 1] = q[i] + x[i] * x[i];
    }
    return { s, q };
  };
  const pa = prefix(a);
  const pb = prefix(b);
  const L = Math.round(most / STEP);
  const shortest = Math.round(least / STEP);
  let best = { r: 0, lag: 0 };
  for (let lag = -L; lag <= L; lag++) {
    const i0 = Math.max(0, -lag);
    const i1 = Math.min(a.length, b.length - lag);
    const n = i1 - i0;
    if (n < shortest) continue;
    const sa = pa.s[i1] - pa.s[i0];
    const saa = pa.q[i1] - pa.q[i0];
    const sb = pb.s[i1 + lag] - pb.s[i0 + lag];
    const sbb = pb.q[i1 + lag] - pb.q[i0 + lag];
    const va = n * saa - sa * sa;
    const vb = n * sbb - sb * sb;
    if (!(va > 1e-9 && vb > 1e-9)) continue;
    let sab = 0;
    for (let i = i0; i < i1; i++) sab += a[i] * b[i + lag];
    const r = (n * sab - sa * sb) / Math.sqrt(va * vb);
    if (r > best.r) best = { r, lag: lag * STEP };
  }
  return best;
}

module.exports = { envelope, match, STEP };
