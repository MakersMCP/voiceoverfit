"use strict";

// HDR turned into ordinary color. Phones film in HDR by themselves, an iPhone
// as HLG and others as PQ, and the picture of a cut video is encoded as
// BT.709 in 8 bits, so such a picture goes through a table of colors on its
// way: ffmpeg's lut3d, which needs no library, where zscale does and scale
// has no such options before ffmpeg 8. It is reframekit's table.
//
// The colors are the ones macOS shows of such a video on an ordinary screen,
// measured with macOS 26.7 on a chart of 144 known patches. What these formulas
// give is on average within half a step (CIEDE2000) of them, very bright strong
// colors from PQ apart, which a Mac draws a little paler:
// - HLG as ITU-R BT.2390 gives it to a screen of 100 cd/m2, with a gamma of
//   0.846, here of the light halfway between a color's luminance and its
//   brightest channel. Its brightest white is the file's white.
// - PQ as it is up to 0.43 of the light of a white of 203 cd/m2, the one of
//   BT.2408, and what is brighter bent, so that it stays under the file's white
//   however bright it is.
// A channel that is still outside of BT.709's colors is cut off.
//
// They are those colors as sRGB, which is how most players show a BT.709 file.
// Apple's own draw every BT.709 file a little lighter in its middle tones, these
// too: a gray of 109 as 122 (macOS 26.7).

// The light a stored value stands for: HLG's of the scene, with 1 as its
// brightest, PQ's of the screen, with 1 as white (BT.2100).
const LIGHT = {
  hlg: (v) => (v <= 0.5 ? (v * v) / 3 : (Math.exp((v - 0.55991073) / 0.17883277) + 0.28466892) / 12),
  pq: (v) => {
    const p = v ** (1 / 78.84375);
    return (10000 / 203) * (Math.max(0, p - 0.8359375) / (18.8515625 - 18.6875 * p)) ** (1 / 0.1593017578125);
  },
};
// What a color's light is multiplied by, from its luminance and its
// brightest channel.
const GAIN = {
  hlg: (luma, top) => ((luma + top) / 2) ** (0.846 - 1),
  pq: (luma) => (luma <= 0.43 ? 1 : (0.43 + 0.57 * (1 - Math.exp((0.43 - luma) / 0.57))) / luma),
};
// BT.2020's red, green and blue light in BT.709's.
const TO_709 = [
  [1.660491, -0.587641, -0.07285],
  [-0.12455, 1.1329, -0.008349],
  [-0.018151, -0.100579, 1.11873],
];

// The light of a color as the file shows it, 1 being its white, from its
// light as the video has it.
function shownLight(kind, r, g, b) {
  const luma = 0.2627 * r + 0.678 * g + 0.0593 * b;
  if (!(luma > 0)) return [0, 0, 0];
  const k = GAIN[kind](luma, Math.max(r, g, b));
  return TO_709.map((m) => k * (m[0] * r + m[1] * g + m[2] * b));
}

// The table lut3d reads (.cube): the light each of POINTS values of red, green
// and blue comes to with each other, red the fastest. It goes on past black and
// white, as colors between two of its points come out wrong when one of them
// was cut. And it holds light, not what a file stores of it, as the curve from
// one to the other is steep near black: the red of a strong cyan, between a
// point under black and one above it, came out as 5 of 255 in place of 46.
// ffmpeg's scale gives and takes 16 bits with full light at WHITE, 255 times
// 256, where lut3d's is 65535.
const POINTS = 49;
const WHITE = 65280 / 65535;
function tableOf(kind) {
  const at = Array.from({ length: POINTS }, (_, i) => LIGHT[kind](i / (POINTS - 1) / WHITE));
  const rows = [`LUT_3D_SIZE ${POINTS}`];
  for (const b of at) for (const g of at) for (const r of at) rows.push(shownLight(kind, r, g, b).map((v) => (WHITE * v).toFixed(6)).join(" "));
  return `${rows.join("\n")}\n`;
}

// Light as a file stores it (sRGB), for ffmpeg, of a value of 16 bits with
// full light at 65280.
const STORED = "'if(lte(val,204),12.92*val,65280*(1.055*pow(min(val/65280,1),1/2.4)-0.055))+0.5'";

// The filters that turn an HDR picture, "hlg" or "pq", into ordinary color,
// between a scale that reads it as it is stored and one that stores it as
// BT.709. The table is a file of the folder ffmpeg runs in, `tableName(kind)`
// there, which the caller writes: ffmpeg opens it by that bare name.
const tableName = (kind) => `${kind}.cube`;
const toPlain = (kind) => `format=gbrp16le,lut3d=file=${tableName(kind)}:interp=tetrahedral,lutrgb=r=${STORED}:g=${STORED}:b=${STORED}`;

module.exports = { toPlain, tableOf, tableName };
