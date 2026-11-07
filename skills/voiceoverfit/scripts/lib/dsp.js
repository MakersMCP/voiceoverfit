"use strict";

// Small signal tools in plain JavaScript: biquad filters that keep their
// state across chunks, an FFT, and the statistics the analysis uses.

const TAU = 2 * Math.PI;

// A second-order section (RBJ cookbook). Its state survives between calls,
// so a stream can be fed to it chunk by chunk.
function biquad(kind, freq, q, rate) {
  const w = (TAU * freq) / rate;
  const cos = Math.cos(w);
  const alpha = Math.sin(w) / (2 * q);
  let b0;
  let b1;
  let b2;
  if (kind === "highpass") {
    b0 = (1 + cos) / 2;
    b1 = -(1 + cos);
    b2 = (1 + cos) / 2;
  } else if (kind === "lowpass") {
    b0 = (1 - cos) / 2;
    b1 = 1 - cos;
    b2 = (1 - cos) / 2;
  } else if (kind === "bandpass") {
    b0 = alpha;
    b1 = 0;
    b2 = -alpha;
  } else throw new Error(`unknown filter ${kind}`);
  const a0 = 1 + alpha;
  const a1 = -2 * cos;
  const a2 = 1 - alpha;
  const [nb0, nb1, nb2, na1, na2] = [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  return (x) => {
    const y = nb0 * x + nb1 * x1 + nb2 * x2 - na1 * y1 - na2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    return y;
  };
}

// In-place radix-2 FFT of re/im (length a power of two).
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = -TAU / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k++) {
        const wr = Math.cos(step * k);
        const wi = Math.sin(step * k);
        const a = start + k;
        const b = a + half;
        const tr = re[b] * wr - im[b] * wi;
        const ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
}

// The average power spectrum of the given stretches of mono samples
// (Welch: Hann windows of `size` with half overlap). Returns power per bin,
// scaled so a full-scale sine reads about 0 dB at its peak.
function powerSpectrum(pieces, size) {
  const window = new Float64Array(size);
  let wsum = 0;
  for (let i = 0; i < size; i++) {
    window[i] = 0.5 - 0.5 * Math.cos((TAU * i) / (size - 1));
    wsum += window[i];
  }
  const power = new Float64Array(size / 2 + 1);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  let count = 0;
  for (const x of pieces) {
    for (let start = 0; start + size <= x.length; start += size / 2) {
      for (let i = 0; i < size; i++) {
        re[i] = x[start + i] * window[i];
        im[i] = 0;
      }
      fft(re, im);
      for (let k = 0; k <= size / 2; k++) power[k] += re[k] * re[k] + im[k] * im[k];
      count++;
    }
  }
  if (!count) return null;
  const scale = 4 / (wsum * wsum * count);
  for (let k = 0; k < power.length; k++) power[k] *= scale;
  return power;
}

const db = (power) => 10 * Math.log10(power + 1e-20);

// The value below which `share` (0 to 1) of the values fall.
function percentile(values, share) {
  if (!values.length) return NaN;
  const sorted = Float64Array.from(values).sort();
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(share * (sorted.length - 1))))];
}

function median(values) {
  return percentile(values, 0.5);
}

module.exports = { biquad, fft, powerSpectrum, db, percentile, median };
