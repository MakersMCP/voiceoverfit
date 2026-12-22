"use strict";

// Text from outside: a script's words, a step's note and label, a words
// file, a file's name. A control character can set a terminal's title or
// write to its clipboard, and a character that turns text around or that no
// screen shows can hide words from a person who reads VOICE.md or a caption
// while an assistant reads them (kit-lessons 3.18). The words of a document
// are taken in without them (wordsOf), so every file and line made of them
// holds what a screen shows and nothing else, where a sentence spelled in
// variation selectors in a script went into VOICE.md, the captions,
// phrases.json, cues.json and the JSON as it was. A name the user gave is
// never cleaned, as its file is found by it: it is shown with each of them
// as ? (terminal, oneLine), and JSON has each as its \u escape (escaped).
// Which characters those are, and where a language or an emoji needs one, says
// unseen.js, the same file in every kit.

const { UNSHOWN, unneeded, withoutHidden } = require("./unseen");

// The controls that part words and lines, and the two separators, which are
// spaces here, and the other C0 and C1 controls, which are none.
const SPACES = /[\t\v\f\r\u0085\u2028\u2029]+/g;
const CONTROLS = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f]+/g;

// Text without the characters no screen shows, but for those that are needed
// where they stand (see unseen.js) and, with `marks`, its direction marks
// (U+061C, U+200E, U+200F), one at a time (see marksStay): a caption in Arabic
// or Hebrew whose line starts with a Latin name, or ends in a mark after one,
// is read in the wrong order without it, and players find a line's direction
// by its first letter. The embeddings, overrides and isolates go everywhere.
// With them the text is read in the pieces between them, as none of what
// unseen.js asks of a character's neighbours looks past one.
const cleaned = (text, marks) => (marks ? text.replace(/[^\u061c\u200e\u200f]+/g, (piece) => withoutHidden(piece)).replace(/([\u061c\u200e\u200f])[\u061c\u200e\u200f]+/g, "$1") : withoutHidden(text));

// Whether the direction marks of texts that go out together stay: where the
// texts hold, together, a letter written from right to left for each of the
// marks at least. With one such letter enough, a script in English with one
// word of Hebrew let a sentence of marks through, one or two to a space.
const RIGHT_TO_LEFT = /(?=\p{L})[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}]/gu;
const DIRECTION_MARKS = /[\u061c\u200e\u200f]+/g;
function count(pattern, texts) {
  let n = 0;
  for (const text of texts) for (pattern.lastIndex = 0; pattern.test(text); ) n += 1;
  return n;
}
function marksStay(texts) {
  const marks = count(DIRECTION_MARKS, texts);
  return !marks || count(RIGHT_TO_LEFT, texts) >= marks;
}

// The words a document gave, as a screen shows them: a tab or a line of
// another kind as a space, its other control characters and the characters
// no screen shows out, its line breaks kept. `marks` says whether its
// direction marks stay, for a part of a text that is read as a whole, as a
// line of a script or a caption is: a line with no letter of its own written
// from right to left lost the marks its script needs. Where it is not given,
// the text itself says (see marksStay). Marks with nothing to
// turn show nothing: a line of them alone is an empty one. A text of printable
// ASCII holds none, as most of the 140,000 words of a long words file do not.
function wordsOf(text, { marks } = {}) {
  const said = String(text);
  if (!/[^\n -~]/.test(said)) return said;
  const kept = cleaned(said.replace(SPACES, " ").replace(CONTROLS, ""), marks === undefined ? marksStay([said]) : marks);
  return /[^\s\u061c\u200e\u200f]/.test(kept) ? kept : kept.replace(/[\u061c\u200e\u200f]/g, "");
}
// A part of a text wordsOf has read as a whole, or of one asWhole is to.
const partOf = (text) => wordsOf(text, { marks: true });
// The texts `items` have under `key`, each read by partOf, without their
// direction marks where all of them together say so. For the lines of a
// plan as they go out, at the end of all that takes words out of them:
// Hebrew that stands only where no line shows it, in a comment, a link's
// address, a tag, a page's title or another member of a cues file, let a
// sentence of marks through in a line of English.
function asWhole(items, key) {
  const given = items.filter((item) => typeof item[key] === "string");
  if (marksStay(given.map((item) => item[key]))) return items;
  for (const item of given) item[key] = wordsOf(item[key], { marks: false }).replace(/ {2,}/g, " ").trim();
  return items;
}

// Text for the terminal and for a report's own sentences: each character
// that acts on a terminal or that no screen shows as ?, so a name sets no
// title, writes to no clipboard and turns nothing around, the line breaks
// of the text's own kept. One a language or an emoji needs stays where it is
// needed: a folder can be named with an emoji or an ideograph that has one,
// or in Persian.
const UNSEEN = unneeded(String.raw`\x00-\x09\x0b-\x1f\x7f-\x9f\u2028\u2029${UNSHOWN}`);
const terminal = (text) => String(text).replace(UNSEEN, "?");
// The same on one line, a line break as ? too, so no name a user gave
// starts a line of its own in what the kit prints (kit-lessons 3.18 and
// 3.21).
const oneLine = (text) => terminal(text).replace(/\n/g, "?");
// Whether a screen shows all of a name on one line, so the words a report
// gives with it hold nothing more, but for up to two direction marks at its
// start, as Windows in Arabic and in Hebrew starts the names it gives.
function shownWhole(name) {
  const rest = String(name).replace(/^[\u061c\u200e\u200f]{1,2}/, "");
  return oneLine(rest) === rest;
}

// JSON text with each of those characters JSON.stringify writes as it is,
// all but C0, as its \u escape, as JSON's own rules allow, so every value
// reads back the same.
const RAW_IN_JSON = new RegExp(String.raw`[\x7f-\x9f\u2028\u2029${UNSHOWN}]`, "gu");
const escaped = (json) => json.replace(RAW_IN_JSON, (c) => Array.from({ length: c.length }, (_, i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, "0")}`).join(""));

// Whether a character acts on a terminal or is one no screen shows.
const ACTS = new RegExp(String.raw`[\p{Cc}\p{Cf}\u2028\u2029${UNSHOWN}]`, "u");
const acts = (char) => ACTS.test(char);

module.exports = { wordsOf, partOf, asWhole, terminal, oneLine, shownWhole, escaped, acts };
