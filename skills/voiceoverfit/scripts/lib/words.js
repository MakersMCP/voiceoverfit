"use strict";

// Word times from a speech-to-text model, in whatever shape it wrote them:
// OpenAI's verbose_json, whisper.cpp, WhisperX, ElevenLabs, Deepgram,
// AssemblyAI (milliseconds), NeMo and Parakeet, or any JSON that holds a
// list of words with a start and an end. An SRT or VTT file gives lines,
// whose times are spread over their words by length: those word times are
// estimates, real only at a caption's edges.

const fs = require("node:fs");
const path = require("node:path");
const { ArgumentError, refuseLarge, readRegular, noFile } = require("./errors");
const { whereItBreaks } = require("./json");
const { wordsOf } = require("./text");

const TEXT_KEYS = ["punctuated_word", "word", "text", "token"];
const START_KEYS = ["start", "start_time", "startTime", "start_ms", "from", "begin"];
const END_KEYS = ["end", "end_time", "endTime", "end_ms", "to", "stop"];

// Fillers a model that keeps them writes, in English. In other languages
// some of them are words (um and er in German and Portuguese, er in Danish
// and Norwegian), so they are cut only from a take in English.
const FILLERS = new Set(["um", "umm", "uhm", "uh", "uhh", "erm", "er", "hmm", "hm", "mm", "mmm"]);
// Common English words that are not words in the languages close to it, to
// tell an English take when the words file names no language.
const ENGLISH = new Set(["the", "and", "of", "you", "that", "this", "it", "with", "are", "have", "be", "they", "what", "your", "can", "just", "not", "but", "if", "there", "here", "about", "our", "how", "when", "would", "could", "should", "which", "their", "from", "been", "has", "does", "then", "don't", "it's", "i'm", "that's", "let's", "we're", "you're"]);

// The space, or the \u2581 of a sentence piece, that a model which times pieces
// of words puts before the piece that begins a word, and the marks such a
// model's list holds beside them, which are no words: whisper.cpp's [_BEG_]
// and [_TT_150], and <|endoftext|>.
const LED = /^[\s\u2581]/;
const MARKS = /^(?:\[_[^\]]*\]|<\|.*\|>)$/;
// The languages written without a space between two words, by the codes and
// the names a model gives them, and their letters.
const UNSPACED = /^(?:zh|zho|chi|cmn|yue|ja|jpn|th|tha|lo|lao|km|khm|my|mya|bur|chinese|mandarin|cantonese|japanese|thai|khmer|myanmar|burmese)(?:[-_].*)?$/i;
const UNSPACED_LETTER = /(?=\p{L})[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Thai}\p{scx=Lao}\p{scx=Khmer}\p{scx=Myanmar}]/u;

// The first of `keys` that `o` has a value for, or null: a name, not a pair
// that would be thrown away again for each of 140,000 words.
const keyOf = (o, keys) => {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) return k;
  return null;
};

function asWord(o) {
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  const tk = keyOf(o, TEXT_KEYS);
  let sk = keyOf(o, START_KEYS);
  const ek = keyOf(o, END_KEYS);
  const text = tk === null ? undefined : o[tk];
  let start = sk === null ? undefined : o[sk];
  let end = ek === null ? undefined : o[ek];
  // whisper.cpp: { offsets: { from, to } } in ms.
  if ((start === undefined || end === undefined) && o.offsets && typeof o.offsets === "object") {
    start = o.offsets.from;
    end = o.offsets.to;
    sk = "offsets";
  }
  if (typeof text !== "string" || start === undefined || end === undefined) return null;
  start = Number(start);
  end = Number(end);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  if (o.type === "spacing") return null;
  // The word as readWords gives it, marked when its key says milliseconds,
  // and when it is an event (ElevenLabs' laughter), which is no word.
  const w = { text: text.trim().replace(/^\u2581+\s*/, ""), start, end };
  if (sk === "start_ms" || sk === "offsets") w.ms = true;
  if (o.type === "audio_event") w.event = true;
  return w;
}

// How deep in the JSON a list of words is looked for: Deepgram's, the
// deepest a speech-to-text model writes, is at
// results.channels[*].alternatives[*].words, six levels down.
const DEPTH = 12;

// Every list of word-like objects in the JSON, grouped by where it sits
// (segments[*].words is one place), with the most words winning. Nothing
// deeper than DEPTH is walked, so JSON nested deeper still holds no words.
// Only what holds a list or an object is walked into, so the words of a
// list of 140,000 are read once, not walked one by one as well.
function collect(json, language) {
  const groups = new Map();
  const walk = (node, at, depth = 0) => {
    if (depth > DEPTH) return;
    if (Array.isArray(node)) {
      const words = [];
      // Whether each begins a word, by the space before it or as the first
      // of its list (see wholeWords).
      const begins = [];
      for (const item of node) {
        const w = asWord(item);
        if (!w) continue;
        begins.push({ led: LED.test(item[keyOf(item, TEXT_KEYS)]), first: !words.length });
        words.push(w);
      }
      if (words.length && words.length >= node.length / 2) {
        const g = groups.get(at);
        // One by one: spread into one call, a list of some 125,000 words
        // or more passes what a call takes.
        if (g) {
          for (const w of words) g.words.push(w);
          for (const b of begins) g.begins.push(b);
        } else groups.set(at, { words, begins });
      }
      const inner = `${at}[*]`;
      for (const item of node) if (holds(item)) walk(item, inner, depth + 1);
    } else if (node && typeof node === "object") {
      for (const k of Object.keys(node)) if (node[k] !== null && typeof node[k] === "object") walk(node[k], `${at}.${k}`, depth + 1);
    }
  };
  // Whether a value is a list, or an object that holds a list or an object.
  const holds = (v) => {
    if (Array.isArray(v)) return true;
    if (v === null || typeof v !== "object") return false;
    for (const k in v) if (Object.hasOwn(v, k) && v[k] !== null && typeof v[k] === "object") return true;
    return false;
  };
  walk(json, "$");
  let best = null;
  for (const [at, { words, begins }] of groups) {
    // A list of sentences has spaces in nearly every entry; a list of words
    // does not. Words win over sentences of the same file.
    const spaced = words.filter((w) => /\s/.test(w.text)).length / words.length;
    const score = words.length * (spaced > 0.5 ? 0.2 : 1);
    if (!best || score > best.score) best = { at, words, begins, score };
  }
  return best && { at: best.at, words: wholeWords(best, language) };
}

// Whole words out of a list that times pieces of them, as whisper.cpp's full
// JSON times " trans" and "cription": one in which some entries begin with
// a space and some do not. An entry without one goes on the word before it,
// but for the first of its list, a segment's, unless most lists hold one
// alone, a token to a segment (whisper.cpp -ml 1). In a list where none begins
// with a space, or each does, every entry is a word, and so it is where one
// begins with a stray space: a list shows that it holds pieces by a model's
// marks, by the key it lies under (tokens), or by a space before most of what
// has a letter or a digit. In a language written without spaces an entry
// with one is a foreign word, and what comes after it none of its pieces.
function wholeWords({ at, words, begins }, language) {
  const said = words.map((w) => !MARKS.test(w.text));
  const led = words.reduce((n, w, i) => n + (said[i] && begins[i].led ? 1 : 0), 0);
  const all = said.reduce((n, yes) => n + (yes ? 1 : 0), 0);
  const spoken = words.flatMap((w, i) => (said[i] && /[\p{L}\p{N}]/u.test(w.text) ? [i] : []));
  const most = (is) => spoken.filter(is).length > spoken.length / 2;
  const pieces = all < words.length || /\.tokens(?:\[\*\])*$/.test(at) || most((i) => begins[i].led);
  const unspaced = UNSPACED.test(language || "") || most((i) => UNSPACED_LETTER.test(words[i].text));
  if (!led || led === all || !pieces || unspaced) return all === words.length ? words : words.filter((w, i) => said[i]);
  const lists = [];
  words.forEach((w, i) => {
    if (begins[i].first) lists.push(0);
    if (said[i] && w.text) lists[lists.length - 1]++;
  });
  const apart = lists.filter((n) => n === 1).length > lists.length / 2;
  const out = [];
  // Kept over an entry with no letters of its own, a mark or a space alone:
  // the one after it begins the word.
  let begin = true;
  words.forEach((w, i) => {
    begin = begin || begins[i].led || (begins[i].first && !apart);
    if (!said[i] || !w.text) return;
    const last = out[out.length - 1];
    if (begin || !last) out.push(w);
    else {
      last.text += w.text;
      last.end = Math.max(last.end, w.end);
    }
    begin = false;
  });
  return out;
}

const clock = (text) => {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})$/.exec(text.trim());
  if (!m) return NaN;
  return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, "0")) / 1000;
};

// SRT and VTT: each cue's time spread over its words by their length. The
// first word of a cue starts at the cue's start and the last ends at its
// end (edge), which are real times; the rest are estimated.
function subtitles(text) {
  const words = [];
  const blocks = text.replace(/\r/g, "").split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split("\n").filter((l) => l.trim());
    const timing = lines.findIndex((l) => l.includes("-->"));
    if (timing < 0) continue;
    const [a, b] = lines[timing].split("-->").map((s) => s.trim().split(/\s+/)[0]);
    const start = clock(a);
    const end = clock(b);
    if (!(end > start)) continue;
    const said = lines
      .slice(timing + 1)
      .join(" ")
      .replace(/<[^<>]+>/g, "")
      .split(/\s+/)
      .filter(Boolean);
    const total = said.reduce((s, w) => s + w.length + 1, 0);
    let at = start;
    said.forEach((w, i) => {
      const d = ((end - start) * (w.length + 1)) / total;
      words.push({ text: w, start: at, end: at + d, estimated: true, ...(i === 0 ? { opens: true } : {}), ...(i === said.length - 1 ? { closes: true } : {}) });
      at += d;
    });
  }
  return words;
}

// A language as a words file names one: a code or a name, on one line, of
// letters, digits, - and _ (en, en-US, english, spa, pt_BR).
const LANGUAGE = /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,34}$/u;

// The language a speech-to-text JSON names: OpenAI's and WhisperX's
// language, AssemblyAI's and ElevenLabs' language_code, Deepgram's
// detected_language, and the like, near the top of the file. What does not
// read as a language is taken for none, so the words tell English apart.
function languageOf(json) {
  const keys = ["language", "language_code", "languageCode", "detected_language", "lang"];
  const walk = (node, depth) => {
    if (!node || typeof node !== "object" || depth > 4) return null;
    if (!Array.isArray(node)) {
      for (const k of keys) {
        const named = typeof node[k] === "string" ? wordsOf(node[k]).trim() : "";
        if (LANGUAGE.test(named)) return named;
      }
    }
    for (const v of Array.isArray(node) ? node.slice(0, 3) : Object.values(node)) {
      const found = walk(v, depth + 1);
      if (found) return found;
    }
    return null;
  };
  return walk(json, 0);
}

// Whether the take is in English: as the words file says, else as its words read.
function isEnglish({ words, language }) {
  if (language) return /^(en|eng|english)(?:[-_].*)?$/i.test(language);
  const said = words.map((w) => bare(w.text)).filter((t) => t && !FILLERS.has(t));
  const known = said.filter((t) => ENGLISH.has(t)).length;
  return said.length > 0 && known >= 1 && known / said.length >= 0.1;
}

// Reads a words file into [{ text, start, end }] in seconds, in order, with
// the language it names (or null), and `unit`, how its times were read:
// "ms" or "s". A key that says so (start_ms, whisper.cpp's offsets) is in
// milliseconds. Times that are all whole numbers, as AssemblyAI writes
// them under plain start and end keys, are told by the words' own lengths:
// a spoken word lasts a twentieth of a second to two seconds, which is 50
// to 2000 in milliseconds and 0 to 2 in whole seconds, so times whose
// middle word lasts 20 or more are milliseconds, whatever the length of
// the take they come with (a session it was cut from, or a recording left
// running after the last word). A time with a fraction is in seconds.
// `fillers` says the file is read for clean, to cut fillers at their word
// times, which only a JSON words file has: a refusal then names only that.
function readWords(file, { fillers = false } = {}) {
  const takes = fillers ? "a speech-to-text JSON with a start and an end for each word, one that keeps the fillers" : "a speech-to-text JSON with a start and an end for each word, an SRT or a VTT";
  refuseLarge(file, { most: 64 * 1048576, kind: "a words file", what: `--words takes ${takes}` });
  let text;
  try {
    text = readRegular(file, { most: 64 * 1048576, given: true }).replace(/^﻿/, "");
  } catch (err) {
    const missing = noFile(err) || err.code === "EISDIR" || err.code === "ENOTREG";
    throw new (missing ? ArgumentError : Error)(`Cannot read ${file}: ${noFile(err) ? "no such file" : err.code === "EISDIR" ? "it is a folder" : err.message}`);
  }
  const name = path.basename(file);
  let words;
  let source;
  let language = null;
  let unit = "s";
  if (/^\s*WEBVTT/.test(text) || /-->/.test(text.slice(0, 2000))) {
    words = subtitles(text);
    source = /^\s*WEBVTT/.test(text) ? "vtt" : "srt";
  } else {
    let json;
    // Where it breaks as JSON, and none of what it holds (see json's
    // whereItBreaks), where JSON.parse's words quoted its first bytes.
    try {
      json = JSON.parse(text);
    } catch {
      throw new ArgumentError(`${name} is not JSON, SRT or VTT (read as JSON, ${whereItBreaks(text)})`);
    }
    language = languageOf(json);
    const found = collect(json, language);
    if (!found || !found.words.length) throw new ArgumentError(`${name} holds no words with times: ${takes} is needed`);
    words = found.words;
    source = found.at;
    const keyed = words[0].ms === true;
    const whole = words.every((w) => Number.isInteger(w.start) && Number.isInteger(w.end));
    // The middle word's length, in the file's own unit.
    const lasts = whole && !keyed ? Float64Array.from(words, (w) => w.end - w.start).sort() : null;
    const ms = keyed || (whole && lasts[Math.floor((lasts.length - 1) / 2)] >= 20);
    if (ms) {
      unit = "ms";
      for (const w of words) {
        w.start /= 1000;
        w.end /= 1000;
      }
    }
    if (keyed) words = words.map(({ ms: _, ...w }) => w);
  }
  // The words themselves, each as a screen shows it (see text's wordsOf):
  // a copy of each of 140,000 would hold them twice.
  for (const w of words) w.text = wordsOf(w.text).trim();
  words = words.filter((w) => w.text && !w.event && w.end >= w.start).sort((a, b) => a.start - b.start);
  if (!words.length) throw new ArgumentError(`${name} holds no words with times`);
  return { words, source, language, unit };
}

const bare = (text) =>
  String(text)
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}']+/gu, "");

// A filler as it is known, one of FILLERS: what the words file has for it
// may hold marks and line breaks around those letters.
const fillerOf = (text) => bare(text).replace(/'/g, "");

const isFiller = (w) => FILLERS.has(fillerOf(w.text));

module.exports = { readWords, isFiller, fillerOf, isEnglish, bare, FILLERS };
