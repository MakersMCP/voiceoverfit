"use strict";

// wave.png without a dependency: a small RGB canvas, a 5x7 pixel font and
// a PNG writer (as musicfit draws its seams.png). The waves are drawn in
// decibels, from -70 dBFS to full scale, so pauses, room tone and noise
// show as well as the words.

const zlib = require("node:zlib");

function rgb(hex) {
  const v = parseInt(hex.replace("#", ""), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

const GLYPHS = `
A .###. #...# #...# ##### #...# #...# #...#
B ####. #...# #...# ####. #...# #...# ####.
C .###. #...# #.... #.... #.... #...# .###.
D ####. #...# #...# #...# #...# #...# ####.
E ##### #.... #.... ####. #.... #.... #####
F ##### #.... #.... ####. #.... #.... #....
G .###. #...# #.... #.### #...# #...# .####
H #...# #...# #...# ##### #...# #...# #...#
I .###. ..#.. ..#.. ..#.. ..#.. ..#.. .###.
J ..### ...#. ...#. ...#. ...#. #..#. .##..
K #...# #..#. #.#.. ##... #.#.. #..#. #...#
L #.... #.... #.... #.... #.... #.... #####
M #...# ##.## #.#.# #.#.# #...# #...# #...#
N #...# #...# ##..# #.#.# #..## #...# #...#
O .###. #...# #...# #...# #...# #...# .###.
P ####. #...# #...# ####. #.... #.... #....
Q .###. #...# #...# #...# #.#.# #..#. .##.#
R ####. #...# #...# ####. #.#.. #..#. #...#
S .#### #.... #.... .###. ....# ....# ####.
T ##### ..#.. ..#.. ..#.. ..#.. ..#.. ..#..
U #...# #...# #...# #...# #...# #...# .###.
V #...# #...# #...# #...# #...# .#.#. ..#..
W #...# #...# #...# #.#.# #.#.# #.#.# .#.#.
X #...# #...# .#.#. ..#.. .#.#. #...# #...#
Y #...# #...# .#.#. ..#.. ..#.. ..#.. ..#..
Z ##### ....# ...#. ..#.. .#... #.... #####
0 .###. #...# #..## #.#.# ##..# #...# .###.
1 ..#.. .##.. ..#.. ..#.. ..#.. ..#.. .###.
2 .###. #...# ....# ...#. ..#.. .#... #####
3 ##### ...#. ..#.. ...#. ....# #...# .###.
4 ...#. ..##. .#.#. #..#. ##### ...#. ...#.
5 ##### #.... ####. ....# ....# #...# .###.
6 ..##. .#... #.... ####. #...# #...# .###.
7 ##### ....# ...#. ..#.. .#... .#... .#...
8 .###. #...# #...# .###. #...# #...# .###.
9 .###. #...# #...# .#### ....# ...#. .##..
. ..... ..... ..... ..... ..... .##.. .##..
: ..... .##.. .##.. ..... .##.. .##.. .....
- ..... ..... ..... ##### ..... ..... .....
+ ..... ..#.. ..#.. ##### ..#.. ..#.. .....
/ ..... ....# ...#. ..#.. .#... #.... .....
( ...#. ..#.. .#... .#... .#... ..#.. ...#.
) .#... ..#.. ...#. ...#. ...#. ..#.. .#...
% ##... ##..# ...#. ..#.. .#... #..## ...##
, ..... ..... ..... ..... .##.. ..#.. .#...
= ..... ..... ##### ..... ##### ..... .....
> .#... ..#.. ...#. ....# ...#. ..#.. .#...
< ...#. ..#.. .#... #.... .#... ..#.. ...#.
' ..#.. ..#.. .#... ..... ..... ..... .....
? .###. #...# ....# ...#. ..#.. ..... ..#..
_ ..... ..... ..... ..... ..... ..... #####
! ..#.. ..#.. ..#.. ..#.. ..#.. ..... ..#..
# .#.#. .#.#. ##### .#.#. ##### .#.#. .#.#.
[ .###. .#... .#... .#... .#... .#... .###.
] .###. ...#. ...#. ...#. ...#. ...#. .###.
`;

const FONT = { " ": Array(7).fill(".....") };
for (const line of GLYPHS.trim().split("\n")) {
  const [ch, ...rows] = line.split(" ");
  FONT[ch] = rows;
}

// Text the font can draw: accents dropped, other letters shown as ?.
function plain(text) {
  return String(text)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^\x20-\x7e]/g, "?");
}

function canvas(width, height, background) {
  const px = Buffer.alloc(width * height * 3);
  const [r, g, b] = rgb(background);
  for (let i = 0; i < width * height; i++) {
    px[i * 3] = r;
    px[i * 3 + 1] = g;
    px[i * 3 + 2] = b;
  }
  const blend = (x, y, color, alpha) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = (y * width + x) * 3;
    px[i] = Math.round(px[i] * (1 - alpha) + color[0] * alpha);
    px[i + 1] = Math.round(px[i + 1] * (1 - alpha) + color[1] * alpha);
    px[i + 2] = Math.round(px[i + 2] * (1 - alpha) + color[2] * alpha);
  };
  const c = {
    width,
    height,
    px,
    rect(x, y, w, h, color, alpha = 1) {
      const col = rgb(color);
      for (let yy = Math.max(0, Math.round(y)); yy < Math.min(height, Math.round(y + h)); yy++) {
        for (let xx = Math.max(0, Math.round(x)); xx < Math.min(width, Math.round(x + w)); xx++) blend(xx, yy, col, alpha);
      }
    },
    vline(x, y0, y1, color, alpha = 1) {
      c.rect(Math.round(x), y0, 1, y1 - y0, color, alpha);
    },
    hdash(x0, x1, y, color, alpha = 1) {
      for (let x = Math.round(x0); x < x1; x += 8) c.rect(x, Math.round(y), 4, 1, color, alpha);
    },
    text(x, y, string, color, scale = 2) {
      const col = rgb(color);
      let cx = Math.round(x);
      for (const ch of plain(string)) {
        const glyph = FONT[ch] || FONT["?"];
        for (let row = 0; row < 7; row++) {
          for (let k = 0; k < 5; k++) {
            if (glyph[row][k] !== "#") continue;
            for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) blend(cx + k * scale + dx, Math.round(y) + row * scale + dy, col, 1);
          }
        }
        cx += 6 * scale;
      }
      return cx;
    },
    textWidth: (string, scale = 2) => plain(string).length * 6 * scale - scale,
  };
  return c;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function png(c, text = {}) {
  const { width, height, px } = c;
  const stride = width * 3;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 1;
    for (let x = 0; x < stride; x++) {
      const v = px[y * stride + x];
      const left = x >= 3 ? px[y * stride + x - 3] : 0;
      raw[y * (stride + 1) + 1 + x] = (v - left) & 0xff;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const notes = Object.entries(text).map(([k, v]) => chunk("tEXt", Buffer.from(`${k}\0${plain(v)}`, "latin1")));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), ...notes, chunk("IDAT", zlib.deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

const INK = {
  ground: "#111114",
  panel: "#18181d",
  text: "#f4f1ea",
  dim: "#8b8a93",
  grid: "#2b2b33",
  wave: "#d9d5cb",
  cut: "#ff6a3d",
  cue: "#ffffff",
  room: "#4cc9f0",
  fits: "#2ec4b6",
  tightened: "#4cc9f0",
  faster: "#ffbe0b",
  over: "#ff4d6d",
  clip: "#ff4d6d",
  speech: "#7b6cff",
};

const W = 1600;
const PAD = 32;
const INNER = W - PAD * 2;
const STRIP = 150;
const LOW = -70;

// Peaks in dBFS every 10 ms (as the scan keeps them) into columns.
function columns(peaks, seconds, scale) {
  const cols = Math.max(1, Math.round(seconds * scale));
  const out = new Float32Array(cols).fill(-120);
  const per = peaks.length / Math.max(1e-9, seconds) / scale;
  for (let x = 0; x < cols; x++) {
    const a = Math.floor(x * per);
    const b = Math.max(a + 1, Math.floor((x + 1) * per));
    for (let i = a; i < Math.min(b, peaks.length); i++) if (peaks[i] > out[x]) out[x] = peaks[i];
  }
  return out;
}

function strip(c, y) {
  c.rect(PAD, y, INNER, STRIP, INK.panel);
}

// A strip's name, drawn after its wave on a dark box so the wave never
// covers it.
function label(c, y, text) {
  c.rect(PAD + 4, y + 4, c.textWidth(text, 2) + 8, 22, INK.ground, 0.85);
  c.text(PAD + 8, y + 8, text, INK.text, 2);
}

// A wave in dB, mirrored about the strip's middle; color(t) picks each
// column's color by its time.
function wave(c, y, peaks, seconds, scale, color) {
  const mid = y + STRIP / 2;
  const cols = columns(peaks, seconds, scale);
  for (let x = 0; x < cols.length && x < INNER; x++) {
    const v = Math.max(0, (cols[x] - LOW) / -LOW);
    const h = Math.max(1, Math.round(v * (STRIP / 2 - 10)));
    c.rect(PAD + x, mid - h, 1, h * 2, color(x / scale), 0.9);
  }
}

function levelLine(c, y, db, seconds, scale, color, label) {
  if (!Number.isFinite(db) || db < LOW) return;
  const v = (db - LOW) / -LOW;
  const h = Math.round(v * (STRIP / 2 - 10));
  const mid = y + STRIP / 2;
  const x1 = PAD + Math.min(INNER, seconds * scale);
  c.hdash(PAD, x1, mid - h, color, 0.9);
  c.hdash(PAD, x1, mid + h, color, 0.9);
  if (label) c.text(x1 - c.textWidth(label, 1) - 4, mid - h - 10, label, color, 1);
}

function ruler(c, y, seconds, scale) {
  const step = seconds > 600 ? 120 : seconds > 240 ? 30 : seconds > 120 ? 20 : seconds > 50 ? 10 : seconds > 20 ? 5 : 1;
  const minor = step >= 10 ? step / 5 : step >= 5 ? 1 : 0.5;
  for (let t = 0; t <= seconds + 1e-6; t += minor) {
    const x = PAD + t * scale;
    if (x > PAD + INNER) break;
    const major = Math.abs(t / step - Math.round(t / step)) < 1e-6;
    c.vline(x, y, y + (major ? 7 : 3), INK.dim);
    if (major) {
      const label = step >= 60 && t >= 60 ? `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, "0")}` : `${Math.round(t * 10) / 10}`;
      c.text(x - c.textWidth(label, 1) / 2, y + 10, label, INK.dim, 1);
    }
  }
}

function legend(c, y, items, note = "") {
  let x = PAD;
  for (const [color, label] of items) {
    c.rect(x, y + 3, 18, 8, color);
    x = c.text(x + 26, y, label, INK.text, 2) + 30;
  }
  if (note) c.text(x, y, note, INK.dim, 2);
}

// clean: the take before and after, on one scale, with what was cut out.
function cleanWave({ name, before, after, cuts, title, info }) {
  const H = 96 + STRIP + 34 + 30 + STRIP + 34 + 50;
  const c = canvas(W, H, INK.ground);
  c.text(PAD, 24, `VOICEOVERFIT  ${name}  ${title}`.slice(0, 120), INK.text, 3);
  c.text(PAD, 60, info.slice(0, 125), INK.dim, 2);
  const seconds = Math.max(before.seconds, after.seconds, 0.1);
  const scale = INNER / seconds;
  const y1 = 96;
  strip(c, y1);
  const inCut = (t) => cuts.some((x) => t >= x.from && t < x.to);
  wave(c, y1, before.peaks, before.seconds, scale, (t) => (inCut(t) ? INK.cut : INK.wave));
  label(c, y1, "BEFORE");
  // Every cut also as a tick under the strip, since a short one is narrower
  // than a column of a long take.
  for (const x of cuts) c.vline(PAD + x.from * scale, y1 + STRIP - 12, y1 + STRIP, INK.cut);
  levelLine(c, y1, before.room, before.seconds, scale, INK.room, `ROOM ${Number.isFinite(before.room) ? Math.round(before.room) : ""}`);
  ruler(c, y1 + STRIP + 4, seconds, scale);
  const y2 = y1 + STRIP + 34 + 30;
  strip(c, y2);
  wave(c, y2, after.peaks, after.seconds, scale, () => INK.fits);
  label(c, y2, "AFTER");
  levelLine(c, y2, after.room, after.seconds, scale, INK.room, `ROOM ${Number.isFinite(after.room) ? Math.round(after.room) : ""}`);
  for (const t of after.joints || []) c.vline(PAD + t * scale, y2 + STRIP - 12, y2 + STRIP, INK.cut);
  ruler(c, y2 + STRIP + 4, seconds, scale);
  legend(c, H - 34, [[INK.cut, "CUT OUT"], [INK.room, "ROOM TONE"]], "WAVES IN DB FROM -70 TO 0 DBFS, SECONDS UNDER EACH");
  return png(c, { Software: "voiceoverfit", Description: info });
}

// fit: the take as given, then the voice on the video's timeline with each
// cue, each line's slot, and how each line was made to fit.
function fitWave({ name, take, voice, lines, cues, info, split, video = true }) {
  const H = 96 + STRIP + 34 + 40 + STRIP + 34 + 50;
  const c = canvas(W, H, INK.ground);
  c.text(PAD, 24, `VOICEOVERFIT  ${name}`.slice(0, 120), INK.text, 3);
  c.text(PAD, 60, info.slice(0, 125), INK.dim, 2);
  const lineColor = (status) => INK[status] || INK.wave;
  // The take, colored by the line each part became.
  const y1 = 96;
  const ts = INNER / Math.max(0.1, take.seconds);
  strip(c, y1);
  const sourceOf = (t) => lines.find((l) => l.source && t >= l.source.at && t < l.source.at + l.source.to - l.source.from);
  wave(c, y1, take.peaks, take.seconds, ts, (t) => {
    const l = sourceOf(t);
    return l ? lineColor(l.fit) : "#5a5862";
  });
  for (const t of split || []) c.vline(PAD + t * ts, y1, y1 + STRIP, INK.cue, 0.8);
  for (const l of lines) if (l.source) c.text(PAD + l.source.at * ts + 4, y1 + STRIP - 20, `${l.n}`, INK.text, 2);
  label(c, y1, take.label);
  ruler(c, y1 + STRIP + 4, take.seconds, ts);
  // The timeline.
  const y2 = y1 + STRIP + 34 + 40;
  const vs = INNER / Math.max(0.1, voice.seconds);
  strip(c, y2);
  for (const l of lines) c.rect(PAD + l.slot.start * vs, y2 + 30, Math.max(1, (l.slot.end - l.slot.start) * vs), STRIP - 30, lineColor(l.fit), 0.1);
  const lineAt = (t) => lines.find((l) => t >= l.start && t < l.end);
  wave(c, y2, voice.peaks, voice.seconds, vs, (t) => {
    const l = lineAt(t);
    return l ? lineColor(l.fit) : INK.wave;
  });
  cues.forEach((cue, i) => {
    const x = PAD + cue.time * vs;
    c.vline(x, y2 - 8, y2 + STRIP, INK.cue, 0.85);
    const label = `${cue.n !== undefined ? cue.n : i + 1}`;
    c.rect(x + 2, y2 - 24, c.textWidth(label) + 6, 16, INK.ground);
    c.text(x + 5, y2 - 22, label, INK.cue, 2);
  });
  // How far each line runs over, from where it had to end, as far as the
  // timeline goes: a last line cut at the end runs over up to there, and a
  // line that starts after the end is not on it at all.
  for (const l of lines) {
    if (!(l.over > 0) || l.start >= voice.seconds - 0.0005) continue;
    const x0 = PAD + (l.end - l.over) * vs;
    const x1 = PAD + Math.min(l.end, voice.seconds) * vs;
    if (x1 > x0) c.rect(x0, y2 + STRIP - 6, Math.min(PAD + INNER - x0, Math.max(2, x1 - x0)), 6, INK.over);
  }
  label(c, y2, video ? "ON THE VIDEO" : "ON THE TIMELINE");
  ruler(c, y2 + STRIP + 4, voice.seconds, vs);
  legend(c, H - 34, [[INK.fits, "FITS"], [INK.tightened, "PAUSES TIGHTENED"], [INK.faster, "SPED UP"], [INK.over, "DOES NOT FIT"]], "WHITE LINES: CUES");
  return png(c, { Software: "voiceoverfit", Description: info });
}

// check: the track with where it speaks, its longest pause and any clips.
function checkWave({ name, peaks, seconds, spans, longest, clips, room, info }) {
  const H = 96 + STRIP + 34 + 50;
  const c = canvas(W, H, INK.ground);
  c.text(PAD, 24, `VOICEOVERFIT CHECK  ${name}`.slice(0, 120), INK.text, 3);
  c.text(PAD, 60, info.slice(0, 125), INK.dim, 2);
  const y = 96;
  const scale = INNER / Math.max(0.1, seconds);
  strip(c, y);
  if (longest) c.rect(PAD + longest.from * scale, y, Math.max(2, (longest.to - longest.from) * scale), STRIP, INK.faster, 0.18);
  wave(c, y, peaks, seconds, scale, () => INK.wave);
  for (const s of spans) c.rect(PAD + s.from * scale, y + STRIP - 6, Math.max(1, (s.to - s.from) * scale), 6, INK.speech, 0.9);
  for (const k of clips) c.vline(PAD + k.time * scale, y + 26, y + STRIP - 8, INK.clip);
  levelLine(c, y, room, seconds, scale, INK.room, `ROOM ${Number.isFinite(room) ? Math.round(room) : ""}`);
  label(c, y, "TRACK");
  ruler(c, y + STRIP + 4, seconds, scale);
  legend(c, H - 34, [[INK.speech, "SPEECH"], [INK.faster, "LONGEST PAUSE"], [INK.clip, "CLIPPED"], [INK.room, "ROOM TONE"]]);
  return png(c, { Software: "voiceoverfit", Description: info });
}

module.exports = { cleanWave, fitWave, checkWave, plain };
