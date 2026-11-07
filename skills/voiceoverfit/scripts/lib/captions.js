"use strict";

// Captions from the script and where each line landed: no speech
// recognition. A line is broken into phrases at its punctuation; each
// phrase gets the stretch of speech between the pauses that suit it (the
// same choice the take's split makes), and each caption holds at most two
// lines of 42 characters. Word times inside a phrase are estimated from
// the length of each word, and marked so.

const { weight } = require("./split");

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

// Pieces of text to break between: words with the space after them, or
// for scripts without spaces, the words a segmenter finds.
function pieces(text) {
  if (!segmenter) return text.split(/(?<=\s)/);
  const out = [];
  for (const s of segmenter.segment(text)) {
    if (!s.isWordLike && out.length && !/^\s/.test(s.segment)) out[out.length - 1] += s.segment;
    else if (/^\s+$/.test(s.segment) && out.length) out[out.length - 1] += s.segment;
    else out.push(s.segment);
  }
  return out.filter((p) => p.length);
}

// Phrases of a line: split after . ! ? ; : and their CJK forms, and after
// commas when the text would not fit one caption.
function phrases(text) {
  const parts = text.split(/(?<=[.!?;:。！？；：…])\s*/u).map((s) => s.trim()).filter(Boolean);
  const out = [];
  for (const part of parts) {
    if (width(part) <= MAX_CAPTION) {
      out.push(part);
      continue;
    }
    const clauses = part.split(/(?<=[,、，])\s*/u).map((s) => s.trim()).filter(Boolean);
    let current = "";
    for (const c of clauses) {
      if (current && width(current) + 1 + width(c) > MAX_CAPTION) {
        out.push(current);
        current = c;
      } else current = current ? `${current}${/[、，]$/u.test(current) ? "" : " "}${c}` : c;
    }
    if (current) out.push(current);
  }
  return out;
}

// Text no wider than MAX_CAPTION in chunks of about the same width.
function chunks(text) {
  if (width(text) <= MAX_CAPTION) return [text];
  const ps = pieces(text);
  const n = Math.ceil(width(text) / MAX_CAPTION);
  const target = width(text) / n;
  const out = [];
  let current = "";
  for (const p of ps) {
    if (current && width(current + p) > target * 1.15 && out.length < n - 1) {
      out.push(current.trim());
      current = p;
    } else current += p;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

// One caption's text on one line, or two of about the same width.
function wrap(text) {
  if (width(text) <= MAX_LINE) return [text];
  const ps = pieces(text);
  let best = null;
  let left = "";
  for (let i = 0; i < ps.length - 1; i++) {
    left += ps[i];
    const right = ps.slice(i + 1).join("");
    const worst = Math.max(width(left.trim()), width(right.trim()));
    // A break after punctuation reads better; a little width is worth it.
    const score = worst - (/[,.;:!?、。]\s*$/u.test(left) ? 4 : 0);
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
    // Dynamic programming over the pauses, as in split.js.
    const spoken = (a, b) => Math.max(0.01, b - a - pauses.filter((p) => p.from >= a && p.to <= b).reduce((s, p) => s + p.to - p.from, 0));
    const speechTotal = spoken(start, end);
    const K = texts.length - 1;
    const P = pauses.length;
    const bonus = pauses.map((p) => Math.log(1 + (p.to - p.from) / 0.12));
    const cost = (i, a, b) => 6 * Math.log(spoken(a, b) / speechTotal / (shares[i] / total)) ** 2;
    const best = Array.from({ length: K }, () => new Float64Array(P).fill(Infinity));
    const from = Array.from({ length: K }, () => new Int32Array(P).fill(-1));
    for (let j = 0; j < P; j++) best[0][j] = cost(0, start, pauses[j].from) - bonus[j];
    for (let k = 1; k < K; k++) {
      for (let j = k; j < P; j++) {
        for (let i = k - 1; i < j; i++) {
          const c = best[k - 1][i] + cost(k, pauses[i].to, pauses[j].from) - bonus[j];
          if (c < best[k][j]) {
            best[k][j] = c;
            from[k][j] = i;
          }
        }
      }
    }
    let last = -1;
    let lowest = Infinity;
    for (let j = K - 1; j < P; j++) {
      const c = best[K - 1][j] + cost(K, pauses[j].to, end);
      if (c < lowest) {
        lowest = c;
        last = j;
      }
    }
    if (last >= 0) {
      const chosen = [last];
      for (let k = K - 1; k > 0; k--) chosen.unshift(from[k][chosen[0]]);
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

// Every phrase of every placed line, and the captions made from them.
function build(placed) {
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
  // without running into the next.
  for (let i = 0; i < captions.length; i++) {
    const c = captions[i];
    const next = i + 1 < captions.length ? captions[i + 1].start - 0.04 : Infinity;
    c.end = Math.min(next, Math.max(c.end + HOLD, c.start + MIN_SHOW));
    if (c.end <= c.start) c.end = Math.min(next, c.start + 0.3);
  }
  return { phrases: phraseList, captions };
}

function stamp(t, comma) {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}${comma ? "," : "."}${String(r).padStart(3, "0")}`;
}

function srt(captions) {
  return captions.map((c, i) => `${i + 1}\n${stamp(c.start, true)} --> ${stamp(c.end, true)}\n${c.lines.join("\n")}\n`).join("\n");
}

function vtt(captions) {
  return `WEBVTT\n\n${captions.map((c) => `${stamp(c.start, false)} --> ${stamp(c.end, false)}\n${c.lines.join("\n")}\n`).join("\n")}`;
}

module.exports = { build, srt, vtt, phrases, chunks, wrap, width, wordTimes, timePhrases, stamp, MAX_LINE };
