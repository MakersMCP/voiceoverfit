"use strict";

// Whether each frame of a video holds two fields, every other line of it taken a moment after
// the rest, as camcorders and TV channels record, and what makes a whole picture of each. A
// player shows a file that holds whole pictures as they are, so each edge that moves would
// show the lines of both. The file is the same in every kit that has it.

// What ffprobe's `fieldOrder` says of it, or null where it names none: of DV, MPEG-4 and
// DNxHD, of an H.264 each field of which is a picture of its own, and in version 4.4 of any
// H.264 in an MP4 or a MOV. There the first frame tells: with FIRST ffmpeg writes a line that
// begins with "0," where it has two.
const WHOLE = /^(?:vp8|vp9|av1|hevc|gif|apng|png|webp)$/;
const fieldsNamed = ({ codec, fieldOrder }) => (fieldOrder && fieldOrder !== "unknown" ? /^(?:tt|bb|tb|bt)$/.test(fieldOrder) : WHOLE.test(codec) ? false : null);
const FIRST = ["-vf", "trim=end_frame=1,select='not(eq(interlace_type,PROGRESSIVE))'", "-f", "framecrc", "-"];
const firstHasTwo = (said) => /^0,/m.test(said);

// Many a file says so whose frames are whole all the same, as a camcorder that films 25
// pictures a second writes them for a TV of 50 fields: made whole once more, they would lose
// every other line where anything moves. So with LOOK ffmpeg counts by the picture itself, at
// -loglevel info and over the first minute, which field comes first in how many frames. In a
// film of fields that is the same one nearly always, and in one of whole pictures none, or
// either as often. Where nothing moves, it is as the file says.
const LOOK = ["-vf", "idet", "-frames:v", "1500", "-f", "null", "-"];
function framesWhole(said) {
  const [, ...counts] = [...said.matchAll(/Multi frame detection: *TFF: *(\d+) *BFF: *(\d+) *Progressive: *(\d+)/g)].pop() || [];
  const [upper = 0, lower = 0, whole = 0] = counts.map(Number);
  const [most, least] = [Math.max(upper, lower), Math.min(upper, lower)];
  return upper + lower + whole > 0 && !(most >= 4 * least && most >= (most + least + whole) / 10);
}

// The filters that make each frame a whole picture. They come before the frames of a steady
// rate, as a frame beside a copy of itself passes for a still one, whose two fields go
// together. ffmpeg has turned the picture by then, `clockwise` by so many degrees, where its
// file states that, and the lines of its fields lie as columns or the other way up. So it is
// turned back for them, and again after. `scaled` gives the filters that bring it to its size
// in between, field by field, and is told whether it then lies on its side.
const EACH = "bwdif=mode=send_frame:parity=auto:deint=interlaced";
const TURNED = { 90: ["transpose=cclock,", ",transpose=clock"], 180: ["hflip,vflip,", ",hflip,vflip"], 270: ["transpose=clock,", ",transpose=cclock"] };
function madeWhole(clockwise = 0, scaled = () => "") {
  const turn = ((Math.round(clockwise) % 360) + 360) % 360;
  const [back = "", again = ""] = TURNED[turn] || [];
  return `${back}${scaled(turn === 90 || turn === 270)}${EACH}${again}`;
}

module.exports = { fieldsNamed, FIRST, firstHasTwo, LOOK, framesWhole, madeWhole };
