"use strict";

// Captions from the script and where each line landed: no speech
// recognition. A line is broken into phrases at its punctuation; each
// phrase gets the stretch of speech between the pauses that suit it (the
// same choice the take's split makes), and each caption holds at most two
// lines of 42 characters. Word times inside a phrase are estimated from
// the length of each word, and marked so.

const { weight, choose } = require("./split");

const MAX_LINE = 42;
const MAX_CAPTION = 2 * MAX_LINE;
const HOLD = 0.2; // a caption stays this much after its words
const MIN_SHOW = 0.8; // and up for at least this long, room allowing

const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "word" }) : null;

// How wide a piece of text reads: a CJK character as two.
function width(text) {
  let n = 0;
  for (const ch of text) n += /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}　-〿＀-￯]/u.test(ch) ? 2 : 1;
  return n;
}

// Scripts written without spaces between words, which a segmenter breaks.
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
// Marks that open what follows them: ( [ « “ ¿ ¡ 「 and the like.
const OPENS = /^[\p{Ps}\p{Pi}¿¡]+$/u;
// A piece of marks alone, such as French « and !, set apart by spaces.
const MARKS = /^[\p{P}\p{S}]+$/u;

// The words of a run without spaces, each with the marks that close it, and
// with the marks that open the next one.
function unspaced(token) {
  const out = [];
  let opening = "";
  for (const s of segmenter.segment(token)) {
    if (/^\s+$/.test(s.segment) || (!s.isWordLike && !OPENS.test(s.segment))) {
      if (out.length) out[out.length - 1] += s.segment;
      else opening += s.segment;
    } else if (!s.isWordLike) opening += s.segment;
    else {
      out.push(opening + s.segment);
      opening = "";
    }
  }
  if (opening) {
    if (out.length) out[out.length - 1] += opening;
    else out.push(opening);
  }
  return out;
}

// Pieces of text to break between: words with the space after them, so a
// break falls only at a space, and a URL, a path or name@1.0 stays whole.
// A run in a script written without spaces is broken between the words a
// segmenter finds. Marks set apart by spaces stay with their word: an
// opening one with the word after it, any other with the word before.
function pieces(text) {
  const tokens = [];
  for (const token of text.match(/\s*\S+\s*/g) || []) {
    if (segmenter && UNSPACED.test(token)) tokens.push(...unspaced(token));
    else tokens.push(token);
  }
  const out = [];
  let opening = "";
  for (const token of tokens) {
    const bare = token.trim();
    if (OPENS.test(bare)) opening += token;
    else if (MARKS.test(bare) && out.length && !opening) out[out.length - 1] += token;
    else {
      out.push(opening + token);
      opening = "";
    }
  }
  if (opening) {
    if (out.length) out[out.length - 1] += opening;
    else out.push(opening);
  }
  return out.filter((p) => p.length);
}

// Words a period follows without ending the sentence.
const ABBREVIATIONS = new Set(["mr", "mrs", "ms", "dr", "prof", "st", "vs", "e.g", "i.e", "cf"]);
// After . ! ? ; : and an ellipsis a sentence ends only where a space comes
// next (so 2.5, 10:30, acme.example and Node.js stay whole); after the CJK
// marks, which take no space, it ends right there. Closing quotes and
// brackets stay with the sentence they close.
const ENDS = /(?<=[.!?;:\u2026]["'\u201d\u2019\u00bb)\]]*)\s+|(?<=[\u3002\uff01\uff1f\uff1b\uff1a][\u300d\u300f\uff09\u3011\u3009\u300b\u201d\u2019"]*)(?![\u300d\u300f\uff09\u3011\u3009\u300b\u201d\u2019"\u3002\uff01\uff1f\uff1b\uff1a])\s*/gu;

function sentences(text) {
  const out = [];
  let from = 0;
  for (const m of text.matchAll(ENDS)) {
    const piece = text.slice(from, m.index);
    // Mr. Smith, e.g. this, J. R. Tolkien: not the end of a sentence.
    const word = /([\p{L}.]+)\.["'\u201d\u2019\u00bb)\]]*$/u.exec(piece);
    if (word && (ABBREVIATIONS.has(word[1].toLowerCase()) || /^\p{Lu}$/u.test(word[1]))) continue;
    out.push(piece);
    from = m.index + m[0].length;
  }
  out.push(text.slice(from));
  return out.map((p) => p.trim()).filter(Boolean);
}

// Phrases of a line: its sentences, each split again after commas when it
// would not fit one caption.
function phrases(text) {
  const out = [];
  for (const part of sentences(text)) {
    if (width(part) <= MAX_CAPTION) {
      out.push(part);
      continue;
    }
    const clauses = part.split(/(?<=[,\u3001\uff0c])\s*/u).map((s) => s.trim()).filter(Boolean);
    let current = "";
    for (const c of clauses) {
      if (current && width(current) + 1 + width(c) > MAX_CAPTION) {
        out.push(current);
        current = c;
      } else current = current ? `${current}${/[\u3001\uff0c]$/u.test(current) ? "" : " "}${c}` : c;
    }
    if (current) out.push(current);
  }
  return out;
}

// Whether a caption's text goes on at most two lines of MAX_LINE.
const fits = (text) => wrap(text).every((l) => width(l) <= MAX_LINE);

// Text in chunks of about the same width, each on at most two lines of
// MAX_LINE. Only a word wider than a line can make one wider.
function chunks(text) {
  if (width(text) <= MAX_CAPTION && fits(text)) return [text];
  const ps = pieces(text);
  const n = Math.ceil(width(text) / MAX_CAPTION);
  const target = Math.min(MAX_CAPTION, (width(text) / n) * 1.15);
  const out = [];
  let current = "";
  for (const p of ps) {
    const next = current + p;
    if (current.trim() && (width(next.trim()) > target || !fits(next.trim()))) {
      out.push(current);
      current = p;
    } else current = next;
  }
  if (current.trim()) out.push(current);
  // A word too long to share a caption evenly (a URL, say) can leave more
  // captions than the text needs, the last one a word or two: two that fit
  // as one become one.
  for (let i = out.length - 1; i > 0 && out.length > n; i--) {
    const joined = (out[i - 1] + out[i]).trim();
    if (width(joined) <= MAX_CAPTION && fits(joined)) out.splice(i - 1, 2, out[i - 1] + out[i]);
  }
  return out.map((c) => c.trim());
}

// One caption's text on one line, or two of about the same width, each
// within MAX_LINE when the words allow it.
function wrap(text) {
  if (width(text) <= MAX_LINE) return [text];
  const ps = pieces(text);
  let best = null;
  let left = "";
  for (let i = 0; i < ps.length - 1; i++) {
    left += ps[i];
    const right = ps.slice(i + 1).join("");
    const worst = Math.max(width(left.trim()), width(right.trim()));
    // A break after punctuation reads better; a little width is worth it,
    // a line past MAX_LINE is not.
    const score = worst + Math.max(0, worst - MAX_LINE) * 100 - (/[,.;:!?\u3001\u3002]\s*$/u.test(left) ? 4 : 0);
    if (!best || score < best.score) best = { score, lines: [left.trim(), right.trim()] };
  }
  return best ? best.lines : [text];
}

// Times for each phrase inside a placed line: the line's speech split at
// its pauses as the take is split into lines, or by length when it has too
// few pauses.
function timePhrases(line, texts) {
  const { start, end } = line;
  if (texts.length === 1) return [{ from: start, to: end }];
  const pauses = (line.pauses || []).map((p) => ({ from: line.start - line.head + p.from, to: line.start - line.head + p.to })).filter((p) => p.from > start + 0.05 && p.to < end - 0.05);
  const shares = texts.map(weight);
  const total = shares.reduce((s, x) => s + x, 0);
  if (pauses.length >= texts.length - 1) {
    // The speech before each pause (pauses left out), so the speech between
    // two pauses is a difference, as in split.js.
    const P = pauses.length;
    const before = new Float64Array(P);
    let paused = 0;
    for (let j = 0; j < P; j++) {
      before[j] = pauses[j].from - start - paused;
      paused += pauses[j].to - pauses[j].from;
    }
    const speechTotal = Math.max(0.01, end - start - paused);
    const bonus = pauses.map((p) => Math.log(1 + (p.to - p.from) / 0.12));
    const cost = (i, spoken) => 6 * Math.log(Math.max(0.01, spoken) / speechTotal / (shares[i] / total)) ** 2;
    const K = texts.length - 1;
    const chosen = choose(P, K, {
      first: (j) => cost(0, before[j]) - bonus[j],
      between: (k, i, j) => cost(k, before[j] - before[i]) - bonus[j],
      last: (j) => cost(K, speechTotal - before[j]),
    });
    if (chosen) {
      const out = [];
      let a = start;
      for (const j of chosen) {
        out.push({ from: a, to: pauses[j].from });
        a = pauses[j].to;
      }
      out.push({ from: a, to: end });
      return out;
    }
  }
  // By length.
  const out = [];
  let a = start;
  shares.forEach((s, i) => {
    const b = i === shares.length - 1 ? end : a + ((end - start) * s) / total;
    out.push({ from: a, to: b });
    a = b;
  });
  return out;
}

// Estimated word times in a phrase: its time shared by each word's length.
function wordTimes(text, from, to) {
  const words = segmenter ? [...segmenter.segment(text)].filter((s) => s.isWordLike).map((s) => s.segment) : text.split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const w = words.map((x) => weight(x) + 1);
  const total = w.reduce((s, x) => s + x, 0);
  let at = from;
  return words.map((word, i) => {
    const d = ((to - from) * w[i]) / total;
    const item = { text: word, start: Math.round(at * 1000) / 1000, end: Math.round((at + d) * 1000) / 1000 };
    at += d;
    return item;
  });
}

// Every phrase of every placed line, and the captions made from them. No
// caption runs past `end`, the end of the timeline.
function build(placed, { end = Infinity } = {}) {
  const phraseList = [];
  for (const line of placed) {
    if (!line.text) continue;
    const texts = phrases(line.text);
    const times = timePhrases(line, texts);
    texts.forEach((text, i) => phraseList.push({ line: line.n, text, start: times[i].from, end: times[i].to }));
  }
  const captions = [];
  for (const p of phraseList) {
    const parts = chunks(p.text);
    const shares = parts.map(weight);
    const total = shares.reduce((s, x) => s + x, 0);
    let at = p.start;
    parts.forEach((text, i) => {
      const d = ((p.end - p.start) * shares[i]) / total;
      captions.push({ line: p.line, text, lines: wrap(text), start: at, end: at + d });
      at += d;
    });
  }
  // Each caption stays a moment after its words, and long enough to read,
  // without running into the next or past the end. One that would start
  // at the very end is not shown at all; its words were cut off there.
  for (let i = 0; i < captions.length; i++) {
    const c = captions[i];
    const next = i + 1 < captions.length ? captions[i + 1].start - 0.04 : Infinity;
    c.end = Math.min(next, end, Math.max(c.end + HOLD, c.start + MIN_SHOW));
    if (c.end <= c.start) c.end = Math.min(next, end, c.start + 0.3);
  }
  return { phrases: phraseList.filter((p) => p.start < end - 0.05), captions: captions.filter((c) => c.end > c.start + 0.05) };
}

function stamp(t, comma) {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}${comma ? "," : "."}${String(r).padStart(3, "0")}`;
}

// SRT has no escapes and its players read <i> and the like as tags, so a
// tag-like run keeps its text in angle quotes, and an arrow in the text
// cannot pass for a timing line. Players that draw SRT with libass (ffmpeg's
// subtitles filter, mpv) read {...} as an override that hides its words and
// \N or \n as a line break: braces become the curly brackets \u2774 \u2775, and a word
// joiner, which shows as nothing, follows every backslash, as ffmpeg's own
// WebVTT reader does.
function srtText(text) {
  return text
    .replace(/<([^<>]*)>/g, "\u2039$1\u203a")
    .replace(/-->/g, "\u2192")
    .replace(/\{/g, "\u2774")
    .replace(/\}/g, "\u2775")
    .replace(/\\/g, "\\\u2060");
}

// WebVTT reads & and < as markup; escaped, --> is safe too.
function vttText(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function srt(captions) {
  return captions.map((c, i) => `${i + 1}\n${stamp(c.start, true)} --> ${stamp(c.end, true)}\n${c.lines.map(srtText).join("\n")}\n`).join("\n");
}

function vtt(captions) {
  return `WEBVTT\n\n${captions.map((c) => `${stamp(c.start, false)} --> ${stamp(c.end, false)}\n${c.lines.map(vttText).join("\n")}\n`).join("\n")}`;
}

module.exports = { build, srt, vtt, phrases, sentences, chunks, wrap, width, wordTimes, timePhrases, stamp, MAX_LINE };
