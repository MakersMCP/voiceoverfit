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

// C0 and C1 controls, but for the line break.
const CONTROLS = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]+/g;

// Text without the characters no screen shows, but for those a language or
// an emoji needs: easyfontkit 0.2.2's rule, with the direction marks kept
// here. A byte order mark is a space, as between two words. Unicode's tags
// spell ASCII no screen shows, so they go, but for the tag sequences of the
// flags of England, Scotland and Wales. A variation selector stays only
// right after a character it is made for: the text and emoji presentation
// selectors after an emoji or a keycap's digit, # or *, the others after an
// ideograph, which keeps one, as Japanese names need it, Mongolian's free
// variation selectors after a Mongolian letter, and its vowel separator
// between two. One after any other character, or a run of them, can carry
// bytes no screen shows, and goes. The zero width joiner and non-joiner
// stay, one at a time, after a letter outside ASCII, a mark such as a
// virama, an emoji or an emoji's skin tone, as Persian, the scripts of
// India and emoji need them. A direction mark (U+061C, U+200E, U+200F)
// stays, one at a time, only in a text that holds a letter of a script
// written from right to left: a caption there whose line starts with a
// Latin name, or ends in a mark after one, is read in the wrong order
// without it, and players find a line's direction by its first letter.
// Every other default ignorable character goes, the embeddings, overrides
// and isolates among them. Each text is cleaned as a whole, so one that
// starts with a joiner or a selector loses it.
const RIGHT_TO_LEFT = /(?=\p{L})[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}]/u;
const LATER = String.raw`\u180b-\u180f\u200c\u200d\ufe00-\ufe0f\u{e0020}-\u{e007f}\u{e0100}-\u{e01ef}`;
const IGNORED = new RegExp(`(?![${LATER}])[${UNSHOWN}]`, "gu");
const IGNORED_BUT_MARKS = new RegExp(String.raw`(?![\u061c\u200e\u200f${LATER}])[${UNSHOWN}]`, "gu");
function withoutHidden(text) {
  return String(text)
    .replace(/\ufeff/g, " ")
    .replace(/(\u{1f3f4}\u{e0067}\u{e0062}(?:\u{e0065}\u{e006e}\u{e0067}|\u{e0073}\u{e0063}\u{e0074}|\u{e0077}\u{e006c}\u{e0073})\u{e007f})|[\u{e0000}-\u{e007f}]/gu, (all, flag) => flag || "")
    .replace(RIGHT_TO_LEFT.test(text) ? IGNORED_BUT_MARKS : IGNORED, "")
    .replace(/(\p{Extended_Pictographic}|[#*0-9])([\ufe0e\ufe0f])|(\p{Ideographic})([\ufe00-\ufe0f\u{e0100}-\u{e01ef}])|[\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu, (all, emoji, presentation, ideograph, variant) => (emoji ? emoji + presentation : ideograph ? ideograph + variant : ""))
    .replace(/((?=\p{L})\p{Script=Mongolian})([\u180b-\u180d\u180f])|((?=\p{L})\p{Script=Mongolian})\u180e(?=(?=\p{L})\p{Script=Mongolian})|[\u180b-\u180f]/gu, (all, letter, variant, before) => (letter ? letter + variant : before ? `${before}\u180e` : ""))
    .replace(/([\u200c\u200d])[\u200c\u200d]+/g, "$1")
    .replace(/(?<=[\u0000-\u007f])[\u200c\u200d]|(?<![\p{L}\p{M}\p{Extended_Pictographic}\p{Emoji_Modifier}])[\u200c\u200d]/gu, "")
    .replace(/([\u061c\u200e\u200f])[\u061c\u200e\u200f]+/g, "$1");
}

// The words a document gave, as a screen shows them: its control characters
// as spaces and the characters no screen shows out, its line breaks kept. A
// text of printable ASCII holds none, as most of the 140,000 words of a
// long words file do not.
function wordsOf(text) {
  const said = String(text);
  return /[^\n -~]/.test(said) ? withoutHidden(said.replace(CONTROLS, " ")) : said;
}

// Text for the terminal and for a report's own sentences: each character
// that acts on a terminal or that no screen shows as ?, so a name sets no
// title, writes to no clipboard and turns nothing around, the line breaks
// of the text's own kept. A variation selector or a joiner right after a
// character it is made for stays, one of them, as withoutHidden keeps it:
// a folder can be named with an emoji or an ideograph that has one, or in
// Persian.
const MADE_FOR = [
  String.raw`(?<=[\p{Extended_Pictographic}#*0-9])[\ufe0e\ufe0f]`,
  String.raw`(?<=\p{Ideographic})[\ufe00-\ufe0f\u{e0100}-\u{e01ef}]`,
  String.raw`(?<=(?=\p{L})\p{Script=Mongolian})(?:[\u180b-\u180d\u180f]|\u180e(?=(?=\p{L})\p{Script=Mongolian}))`,
  String.raw`(?<=(?![\0-\x7f])[\p{L}\p{M}\p{Extended_Pictographic}\p{Emoji_Modifier}])[\u200c\u200d]`,
].join("|");
const UNSEEN = new RegExp(String.raw`(?!${MADE_FOR})[\x00-\x09\x0b-\x1f\x7f-\x9f\u2028\u2029${UNSHOWN}]`, "gu");
const terminal = (text) => String(text).replace(UNSEEN, "?");
// The same on one line, a line break as ? too, so no name a user gave
// starts a line of its own in what the kit prints (kit-lessons 3.18 and
// 3.21).
const oneLine = (text) => terminal(text).replace(/\n/g, "?");

// JSON text with each of those characters JSON.stringify writes as it is,
// all but C0, as its \u escape, as JSON's own rules allow, so every value
// reads back the same.
const RAW_IN_JSON = new RegExp(String.raw`[\x7f-\x9f\u2028\u2029${UNSHOWN}]`, "gu");
const escaped = (json) => json.replace(RAW_IN_JSON, (c) => Array.from({ length: c.length }, (_, i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, "0")}`).join(""));

// Whether a character acts on a terminal or is one no screen shows.
const ACTS = new RegExp(String.raw`[\p{Cc}\p{Cf}\u2028\u2029${UNSHOWN}]`, "u");
const acts = (char) => ACTS.test(char);

module.exports = { wordsOf, terminal, oneLine, escaped, acts };
