"use strict";

// Word times from a speech-to-text model, in whatever shape it wrote them:
// OpenAI's verbose_json, whisper.cpp, WhisperX, ElevenLabs, Deepgram,
// AssemblyAI (milliseconds), NeMo and Parakeet, or any JSON that holds a
// list of words with a start and an end. An SRT or VTT file gives lines,
// whose times are spread over their words by length: those word times are
// estimates, real only at a caption's edges.

const fs = require("node:fs");
const path = require("node:path");
const { ArgumentError, refuseLarge } = require("./errors");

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

const pick = (o, keys) => {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) return [k, o[k]];
  return [null, undefined];
};

function asWord(o) {
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  let [tk, text] = pick(o, TEXT_KEYS);
  let [sk, start] = pick(o, START_KEYS);
  let [, end] = pick(o, END_KEYS);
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
  return { text: text.trim(), start, end, key: tk, startKey: sk, event: o.type === "audio_event" };
}

// How deep in the JSON a list of words is looked for: Deepgram's, the
// deepest a speech-to-text model writes, is at
// results.channels[*].alternatives[*].words, six levels down.
const DEPTH = 12;

// Every list of word-like objects in the JSON, grouped by where it sits
// (segments[*].words is one place), with the most words winning. Nothing
// deeper than DEPTH is walked, so JSON nested deeper still holds no words.
function collect(json) {
  const groups = new Map();
  const walk = (node, at, depth = 0) => {
    if (depth > DEPTH) return;
    if (Array.isArray(node)) {
      const words = node.map(asWord).filter(Boolean);
      if (words.length && words.length >= node.length / 2) {
        const g = groups.get(at) || [];
        // One by one: spread into one call, a list of some 125,000 words
        // or more passes what a call takes.
        for (const w of words) g.push(w);
        groups.set(at, g);
      }
      node.forEach((item) => walk(item, `${at}[*]`, depth + 1));
    } else if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node)) walk(v, `${at}.${k}`, depth + 1);
    }
  };
  walk(json, "$");
  let best = null;
  for (const [at, words] of groups) {
    // A list of sentences has spaces in nearly every entry; a list of words
    // does not. Words win over sentences of the same file.
    const spaced = words.filter((w) => /\s/.test(w.text)).length / words.length;
    const score = words.length * (spaced > 0.5 ? 0.2 : 1);
    if (!best || score > best.score) best = { at, words, score };
  }
  return best;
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
    if (!Array.isArray(node)) for (const k of keys) if (typeof node[k] === "string" && LANGUAGE.test(node[k].trim())) return node[k].trim();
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
// the language it names (or null). `duration` (seconds) tells milliseconds
// from seconds when the keys do not. `fillers` says the file is read for
// clean, to cut fillers at their word times, which only a JSON words file
// has: a refusal then names only that.
function readWords(file, { duration = null, fillers = false } = {}) {
  const takes = fillers ? "a speech-to-text JSON with a start and an end for each word, one that keeps the fillers" : "a speech-to-text JSON with a start and an end for each word, an SRT or a VTT";
  refuseLarge(file, { most: 64 * 1048576, kind: "a words file", what: `--words takes ${takes}` });
  let text;
  try {
    text = fs.readFileSync(file, "utf8").replace(/^﻿/, "");
  } catch (err) {
    const missing = err.code === "ENOENT" || err.code === "EISDIR";
    throw new (missing ? ArgumentError : Error)(`Cannot read ${file}: ${err.code === "ENOENT" ? "no such file" : err.code === "EISDIR" ? "it is a folder" : err.message}`);
  }
  const name = path.basename(file);
  let words;
  let source;
  let language = null;
  if (/^\s*WEBVTT/.test(text) || /-->/.test(text.slice(0, 2000))) {
    words = subtitles(text);
    source = /^\s*WEBVTT/.test(text) ? "vtt" : "srt";
  } else {
    let json;
    try {
      json = JSON.parse(text);
    } catch (err) {
      throw new ArgumentError(`${name} is not JSON, SRT or VTT: ${err.message}`);
    }
    language = languageOf(json);
    const found = collect(json);
    if (!found) throw new ArgumentError(`${name} holds no words with times: ${takes} is needed`);
    words = found.words;
    source = found.at;
    const max = words.reduce((m, w) => Math.max(m, w.end), -Infinity);
    const keyed = words[0].startKey;
    const ms = keyed === "start_ms" || keyed === "offsets" || (duration ? max > duration * 3 && max / 1000 <= duration * 1.5 + 1 : words.every((w) => Number.isInteger(w.start) && Number.isInteger(w.end)) && max > 1000);
    if (ms) for (const w of words) Object.assign(w, { start: w.start / 1000, end: w.end / 1000 });
  }
  words = words
    .filter((w) => w.text && !w.event && w.end >= w.start)
    .map((w) => ({ text: w.text, start: w.start, end: w.end, ...(w.estimated ? { estimated: true } : {}), ...(w.opens ? { opens: true } : {}), ...(w.closes ? { closes: true } : {}) }))
    .sort((a, b) => a.start - b.start);
  if (!words.length) throw new ArgumentError(`${name} holds no words with times`);
  return { words, source, language };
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
