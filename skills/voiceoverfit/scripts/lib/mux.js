"use strict";

// The video side: its own sound read out, ducked under the voice, and the
// finished sound put back under the picture, which is copied as it is so
// its frames, frame rate and rotation stay. A picture an MP4 cannot hold is
// encoded to H.264 instead.

const path = require("node:path");
const { RATE, ffmpeg, decodeAll } = require("./ffmpeg");

// The video's own sound as stereo floats at 48 kHz on the video's
// timeline, `seconds` long: silence before a sound that starts after the
// picture, and after one that stops before it ends.
async function videoSound(file, info, seconds) {
  if (!info.audio) return null;
  const x = await decodeAll(file, { channels: 2, timeline: true });
  const n = Math.round(seconds * RATE) * 2;
  if (x.length === n) return x;
  const out = new Float32Array(n);
  out.set(x.subarray(0, Math.min(n, x.length)));
  return out;
}

const sCurve = (u) => 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, u)));

// Lowers interleaved stereo by `depth` dB wherever the voice speaks,
// starting 0.15 s before each span and coming back over 0.5 s after it, as
// musicfit ducks its music.
function duck(stereo, spans, depth) {
  const n = stereo.length / 2;
  const floor = 10 ** (-depth / 20);
  const gain = new Float32Array(n).fill(1);
  const attack = Math.round(0.15 * RATE);
  const release = Math.round(0.5 * RATE);
  for (const { from, to } of spans) {
    const a = Math.round(from * RATE);
    const b = Math.round(to * RATE);
    for (let i = Math.max(0, a - attack); i < Math.min(n, b + release); i++) {
      let g = floor;
      if (i < a) g = 1 - (1 - floor) * sCurve((i - (a - attack)) / attack);
      else if (i >= b) g = floor + (1 - floor) * sCurve((i - b) / release);
      if (g < gain[i]) gain[i] = g;
    }
  }
  for (let i = 0; i < n; i++) {
    stereo[2 * i] *= gain[i];
    stereo[2 * i + 1] *= gain[i];
  }
}

// The voice (mono) over any number of stereo beds, as stereo.
function mixDown(voice, beds) {
  const n = voice.length;
  const out = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    out[2 * i] = voice[i];
    out[2 * i + 1] = voice[i];
  }
  for (const bed of beds) for (let i = 0; i < Math.min(out.length, bed.length); i++) out[i] += bed[i];
  return out;
}

// Puts `wav` under the picture of `video` as AAC in an MP4, exactly
// `seconds` long, the sound padded with silence when it is shorter. The
// sound starts where the video's timeline does. `comment` replaces the
// video's own comment tag, so a mark of an earlier run is not carried over.
// Returns how the picture went in: "copied" or the encoder.
async function mux(video, wav, out, { seconds, comment = "" }) {
  const common = ["-v", "error", "-i", video, "-i", wav, "-map", "0:v:0", "-map", "1:a:0", "-t", seconds.toFixed(3), "-metadata", `comment=${comment}`];
  const sound = ["-af", "apad", "-c:a", "aac", "-b:a", "192k", "-ar", String(RATE), "-ac", "2", "-movflags", "+faststart", "-y", out];
  try {
    await ffmpeg([...common, "-c:v", "copy", ...sound]);
    return "copied";
  } catch (err) {
    // A picture codec an MP4 cannot carry (ProRes, some VP8): encode it.
    for (const encoder of [["libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p"], ["h264_videotoolbox", "-b:v", "8M", "-pix_fmt", "yuv420p"], ["mpeg4", "-q:v", "3"]]) {
      try {
        await ffmpeg([...common, "-c:v", ...encoder, ...sound]);
        return encoder[0];
      } catch {
        // the next encoder
      }
    }
    throw new Error(`Could not put the sound under ${path.basename(video)}: ${err.message}`);
  }
}

module.exports = { videoSound, duck, mixDown, mux };
