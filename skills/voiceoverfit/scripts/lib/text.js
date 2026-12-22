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

// All that Unicode has for characters no screen shows, as part of a
// pattern's class: its default ignorable ones (the zero width characters,
// the direction marks, embeddings, overrides and isolates, the soft hyphen,
// the Hangul fillers, the byte order mark, the variation selectors and the
// tags among them), the interlinear annotation characters and the format
// controls of Egyptian hieroglyphs.
const UNSHOWN = String.raw`\ufff9-\ufffb\u{13430}-\u{1343f}\p{Default_Ignorable_Code_Point}`;

// The controls that part words and lines, and the two separators, which are
// spaces here, and the other C0 and C1 controls, which are none.
const SPACES = /[\t\v\f\r\u0085\u2028\u2029]+/g;
const CONTROLS = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f]+/g;

// What a language or an emoji needs of the characters no screen shows, each
// where it is needed, as the lookarounds of a pattern: anywhere else one can
// carry bits no screen shows, a sentence of them in a line of letters.
//  - The text and the emoji presentation selector after an emoji, and the
//    emoji one after the digit, # or * of a keycap.
//  - A variation selector after an ideograph, as Japanese names need it, the
//    two of the punctuation of Chinese and Japanese, and Myanmar's. The two
//    of the curly quotes, which few fonts know, go, as English has such a
//    quote in every "don't".
//  - Mongolian's free variation selectors after one of its letters, and its
//    vowel separator between two.
//  - The zero width joiner and non-joiner beside a letter, a mark or a digit
//    of a script that needs them, those written from right to left, those of
//    India and South East Asia and Mongolian: Persian parts a word with one,
//    after a digit or a Latin name too. By the script a character is of
//    (Script), not by those it is used in as well (Script_Extensions):
//    Syriac shares the two dots of an "a" that has them as a character of
//    their own, Mongolian the narrow space of French and the Japanese comma,
//    and 112 joiners behind such ones spelled a sentence. After Latin, Greek
//    or Cyrillic letters, or two at a time, they show nothing.
//  - The joiner between the parts of an emoji.
//  - The grapheme joiner between two points of Hebrew or two vowel signs of
//    Arabic, which keeps them in the order they are written in.
const JOINING = ["Arabic", "Hebrew", "Syriac", "Thaana", "Nko", "Adlam", "Mandaic", "Mongolian", "Phags_Pa", "Devanagari", "Bengali", "Gurmukhi", "Gujarati", "Oriya", "Tamil", "Telugu", "Kannada", "Malayalam", "Sinhala", "Tibetan", "Myanmar", "Khmer", "Balinese", "Javanese", "Chakma", "Meetei_Mayek", "Newa", "Tirhuta", "Hanifi_Rohingya", "Yezidi"].map((script) => `\\p{Script=${script}}`).join("");
const NEEDS_JOINER = `(?![${UNSHOWN}])[${JOINING}]`;
const MONGOLIAN = String.raw`(?=\p{L})\p{Script=Mongolian}`;
const POINT = String.raw`[\u0591-\u05c7\u064b-\u065f\u0670]`;
const MADE_FOR = [
  String.raw`(?<=\p{Extended_Pictographic})[\ufe0e\ufe0f]`,
  String.raw`(?<=[#*0-9])\ufe0f(?=\u20e3)`,
  String.raw`(?<=\p{Ideographic})[\ufe00-\ufe0f\u{e0100}-\u{e01ef}]`,
  String.raw`(?<=[\u3001\u3002\uff01\uff0c\uff0e\uff1a\uff1b\uff1f])[\ufe00\ufe01]`,
  String.raw`(?<=(?=\p{L})\p{Script=Myanmar})\ufe00`,
  String.raw`(?<=${MONGOLIAN})[\u180b-\u180d\u180f]`,
  String.raw`(?<=${MONGOLIAN}[\u180b-\u180d\u180f]?)\u180e(?=${MONGOLIAN})`,
  // After the vowel signs and other marks its letter carries too.
  String.raw`(?<=${NEEDS_JOINER}\p{M}{0,4})[\u200c\u200d]`,
  String.raw`(?<![\u200c\u200d])[\u200c\u200d](?=${NEEDS_JOINER})`,
  String.raw`(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}]\ufe0f?)\u200d(?=\p{Extended_Pictographic})`,
  String.raw`(?<=${POINT})\u034f(?=${POINT})`,
].join("|");
// Each character of `chars`, a pattern's class, that is not where it is
// needed.
const unneeded = (chars) => new RegExp(`(?=[${chars}])(?!${MADE_FOR})[${chars}]`, "gu");

// Text without the characters no screen shows, but for those above and two
// more. Unicode's tags spell ASCII no screen shows, so they go, but for the
// tag sequences of the flags of England, Scotland and Wales. A direction
// mark (U+061C, U+200E, U+200F) stays, one at a time, only with `marks` (see
// marksStay): a caption in Arabic or Hebrew whose line starts with a Latin
// name, or ends in a mark after one, is read in the wrong order without it,
// and players find a line's direction by its first letter. The embeddings,
// overrides and isolates go everywhere. A byte order mark is a space, as
// between two words.
const SELECTORS = String.raw`\u034f\u180b-\u180f\u200c\u200d\ufe00-\ufe0f\u{e0100}-\u{e01ef}`;
const LATER = String.raw`${SELECTORS}\u{e0020}-\u{e007f}`;
const IGNORED = new RegExp(`(?![${LATER}])[${UNSHOWN}]`, "gu");
const IGNORED_BUT_MARKS = new RegExp(String.raw`(?![\u061c\u200e\u200f${LATER}])[${UNSHOWN}]`, "gu");
const UNNEEDED = unneeded(SELECTORS);
function withoutHidden(text, marks) {
  return text
    .replace(/\ufeff/g, " ")
    .replace(/(\u{1f3f4}\u{e0067}\u{e0062}(?:\u{e0065}\u{e006e}\u{e0067}|\u{e0073}\u{e0063}\u{e0074}|\u{e0077}\u{e006c}\u{e0073})\u{e007f})|[\u{e0000}-\u{e007f}]/gu, (all, flag) => flag || "")
    .replace(marks ? IGNORED_BUT_MARKS : IGNORED, "")
    .replace(UNNEEDED, "")
    .replace(/([\u200c\u200d])[\u200c\u200d]+/g, "$1")
    .replace(/([\u061c\u200e\u200f])[\u061c\u200e\u200f]+/g, "$1");
}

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
  const kept = withoutHidden(said.replace(SPACES, " ").replace(CONTROLS, ""), marks === undefined ? marksStay([said]) : marks);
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
