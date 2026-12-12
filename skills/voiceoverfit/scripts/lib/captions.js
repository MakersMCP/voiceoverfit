"use strict";

// Captions from the script and where each line landed: no speech
// recognition. A line is broken into phrases at its punctuation; each
// phrase gets the stretch of speech between the pauses that suit it (the
// same choice the take's split makes), and each caption holds at most two
// lines of 42 characters, or a word longer than that on a line of its own.
// Word times inside a phrase are estimated from the length of each word,
// and marked so.

const { weight, choose, byWords } = require("./split");

const MAX_LINE = 42;
const MAX_CAPTION = 2 * MAX_LINE;
const HOLD = 0.2; // a caption stays this much after its words
const MIN_SHOW = 0.8; // and up for at least this long, room allowing

const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "word" }) : null;

// How wide a piece of text reads: a CJK character as two. Text with no
// character past U+10FF (Latin, Greek, Cyrillic, Hebrew, Arabic and the
// like) is as wide as it is long.
function width(text) {
  if (!/[^\u0000-\u10ff]/.test(text)) return text.length;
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
    if (segmenter && UNSPACED.test(token)) for (const w of unspaced(token)) tokens.push(w);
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
    // Mr. Smith, e.g. this, J. R. Tolkien: not the end of a sentence. Read
    // in the piece's last 64 characters, which hold any word that is one.
    const word = /([\p{L}.]+)\.["'\u201d\u2019\u00bb)\]]*$/u.exec(piece.slice(-64));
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

// Lines of a caption, from its pieces: one line, or two of about the
// same width, each within MAX_LINE when the words allow it, else with the
// word that is too wide for a line on one of its own. A line is a list of
// pieces; it fits when it is within MAX_LINE or one piece that cannot be
// broken (a long URL or path). `full` and `tail` are the pieces' widths
// with and without the space after them.
const joinTrim = (ps) => ps.join("").trim();
const widths = (ps) => ({ full: ps.map((p) => width(p)), tail: ps.map((p) => width(p.trimEnd())) });

function wrapPieces(ps, { full, tail } = widths(ps)) {
  const m = ps.length;
  let total = tail[m - 1];
  for (let i = 0; i < m - 1; i++) total += full[i];
  if (total <= MAX_LINE || m < 2) return [ps];
  let best = null;
  let left = 0;
  for (let i = 1; i < m; i++) {
    left += full[i - 1];
    const wa = left - full[i - 1] + tail[i - 1];
    const wb = total - left;
    // A break after punctuation reads better; a little width is worth it,
    // a line past MAX_LINE that could have been broken is not.
    const over = (i > 1 && wa > MAX_LINE ? wa - MAX_LINE : 0) + (m - i > 1 && wb > MAX_LINE ? wb - MAX_LINE : 0);
    const score = Math.max(wa, wb) + over * 100 - (/[,.;:!?\u3001\u3002]\s*$/u.test(ps[i - 1]) ? 4 : 0);
    if (!best || score < best.score) best = { score, at: i, over };
  }
  return [ps.slice(0, best.at), ps.slice(best.at)];
}

// Whether pieces make one caption: at most two lines that fit.
function fitsPieces(ps, w = widths(ps)) {
  const lines = wrapPieces(ps, w);
  if (lines.length === 1) return ps.length === 1 || width(joinTrim(ps)) <= MAX_LINE;
  const k = lines[0].length;
  const wa = w.full.slice(0, k - 1).reduce((a, b) => a + b, 0) + w.tail[k - 1];
  const wb = w.full.slice(k, ps.length - 1).reduce((a, b) => a + b, 0) + w.tail[ps.length - 1];
  return (k === 1 || wa <= MAX_LINE) && (ps.length - k === 1 || wb <= MAX_LINE);
}

function wrap(text) {
  return wrapPieces(pieces(text.trim())).map(joinTrim);
}

// Text in as few chunks as it fits in, each on at most two lines, and of
// widths as even as those pieces allow (the least sum of their squares), so
// no chunk is left with a word or two that could have gone with the rest.
function chunks(text) {
  const ps = pieces(text.trim());
  if (!ps.length || fitsPieces(ps)) return [text.trim()];
  const m = ps.length;
  const { full, tail } = widths(ps);
  const count = new Array(m + 1).fill(Infinity);
  const cost = new Array(m + 1).fill(Infinity);
  const from = new Array(m + 1).fill(-1);
  count[0] = 0;
  cost[0] = 0;
  for (let j = 1; j <= m; j++) {
    let w = tail[j - 1];
    for (let i = j - 1; i >= 0; i--) {
      if (i < j - 1) w += full[i];
      // A longer stretch only gets wider; one piece always fits alone.
      if (j - i > 1 && w > MAX_CAPTION) break;
      if (!Number.isFinite(count[i]) || !fitsPieces(ps.slice(i, j), { full: full.slice(i, j), tail: tail.slice(i, j) })) continue;
      const c = count[i] + 1;
      const k = cost[i] + w * w;
      if (c < count[j] || (c === count[j] && k < cost[j])) {
        count[j] = c;
        cost[j] = k;
        from[j] = i;
      }
    }
  }
  const out = [];
  for (let j = m; j > 0; j = from[j]) out.unshift(joinTrim(ps.slice(from[j], j)));
  return out;
}

// Times for each phrase inside a placed line: from the words' own times
// when the take was split by a words file (`line.heard`, on the timeline),
// else the line's speech split at its pauses as the take is split into
// lines, or by length when it has too few pauses, or when the pauses would
// give a phrase under a third of its share of the time by its letters, or
// over three times it: a sentence that ends at a dip too slight to be a
// pause, with a longer one later on, parts there and not at that one.
function timePhrases(line, texts) {
  // A line that runs on after its last word that stands out, as a line file
  // over a steady sound that stays does to keep softer words there (see
  // place), is timed to that word.
  const { start } = line;
  const end = Number.isFinite(line.wordsEnd) && line.wordsEnd > start ? Math.min(line.end, line.wordsEnd) : line.end;
  if (texts.length === 1) return [{ from: start, to: end }];
  if (line.heard && line.heard.length) {
    const m = byWords(line.heard, texts);
    if (m) {
      const out = m.ranges.map((r, i) => ({ from: i === 0 ? start : Math.max(start, line.heard[r.first].start), to: i === m.ranges.length - 1 ? end : Math.min(end, line.heard[r.last].end) }));
      if (out.every((p, i) => p.to > p.from && (i === 0 || p.from >= out[i - 1].to - 1e-6))) return out;
    }
  }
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
    // Each phrase's speech against its share of the letters: a third of it
    // at least, and three times it at most, a short phrase's share counted
    // as 0.3 s at least, since a word drawn out takes that however few its
    // letters.
    const fair = (cuts) => {
      const spoken = cuts.map((j, k) => before[j] - (k ? before[cuts[k - 1]] : 0)).concat(speechTotal - before[cuts[cuts.length - 1]]);
      return spoken.every((x, i) => {
        const share = (speechTotal * shares[i]) / total;
        return x >= share / 3 && x <= 3 * Math.max(0.3, share);
      });
    };
    if (chosen && fair(chosen)) {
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
// The words are the pieces the captions break between, with their marks,
// so a URL, a path or name@1.0 is one word and the words give the phrase
// back; only a run without spaces (Chinese, Japanese, Thai) is split by
// the segmenter.
function wordTimes(text, from, to) {
  const words = pieces(text).map((p) => p.trim()).filter(Boolean);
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

// A phrase as the captions and phrases.json show it: without the C0 and C1
// control characters, the zero width space, the word joiner, the invisible
// operators and U+FEFF, the embeddings, overrides and isolates that turn
// text around, and Unicode's tags but those of the flags of England,
// Scotland and Wales, as kit-lessons 3.18 asks of text an input gave, where
// a script's escapes and bidi controls went into captions.srt and
// captions.vtt as they were and a terminal showing the file took its title
// from them (V24 and V25 of the injection audit). The joiners and the
// direction marks stay, as VOICE.md keeps them in the words (see report's
// words): they shape Persian words and emoji and turn no text around. A
// line and a paragraph separator read as a space. None of these counts in
// a phrase's weight, which is its letters and digits, so no phrase is
// timed otherwise.
const LEFT_OUT = /(\u{1f3f4}\u{e0067}\u{e0062}(?:\u{e0065}\u{e006e}\u{e0067}|\u{e0073}\u{e0063}\u{e0074}|\u{e0077}\u{e006c}\u{e0073})\u{e007f})|[\p{Cc}\u200b\u2060-\u2064\ufeff\u202a-\u202e\u2066-\u2069\u{e0000}-\u{e007f}]/gu;
const shown = (text) =>
  String(text)
    .replace(/[\u2028\u2029]/g, " ")
    .replace(LEFT_OUT, (m, flag) => flag || "")
    .replace(/\s+/g, " ")
    .trim();

// Every phrase of every placed line, and the captions made from them. No
// caption runs past `end`, the end of the timeline. A phrase is timed as
// the line has it and shown without what shown leaves out; one with
// nothing left to show is left out.
function build(placed, { end = Infinity } = {}) {
  const phraseList = [];
  for (const line of placed) {
    if (!line.text) continue;
    const texts = phrases(line.text);
    const times = timePhrases(line, texts);
    texts.forEach((text, i) => {
      const said = shown(text);
      if (said) phraseList.push({ line: line.n, text: said, start: times[i].from, end: times[i].to });
    });
  }
  const captions = [];
  phraseList.forEach((p, k) => {
    const parts = chunks(p.text);
    const shares = parts.map(weight);
    const total = shares.reduce((s, x) => s + x, 0);
    let at = p.start;
    parts.forEach((text, i) => {
      const d = ((p.end - p.start) * shares[i]) / total;
      captions.push({ line: p.line, phrase: k, text, lines: wrap(text), start: at, end: at + d });
      at += d;
    });
  });
  // Each caption stays a moment after its words, and long enough to read,
  // without running into the next or past the end. One that would start
  // at the very end is not shown at all; its words were cut off there.
  for (let i = 0; i < captions.length; i++) {
    const c = captions[i];
    const next = i + 1 < captions.length ? captions[i + 1].start - 0.04 : Infinity;
    c.end = Math.min(next, end, Math.max(c.end + HOLD, c.start + MIN_SHOW));
    if (c.end <= c.start) c.end = Math.min(next, end, c.start + 0.3);
  }
  // A caption of a few quick words before a long one of the same phrase
  // (the words before a long URL, say) stays up long enough to read, and
  // the long one comes that much later.
  for (let i = 0; i + 1 < captions.length; i++) {
    const c = captions[i];
    const n = captions[i + 1];
    if (c.phrase !== n.phrase) continue;
    const take = Math.min(MIN_SHOW - (c.end - c.start), n.end - n.start - MIN_SHOW);
    if (take > 0.01) {
      c.end += take;
      n.start += take;
    }
  }
  return { phrases: phraseList.filter((p) => p.start < end - 0.05), captions: captions.filter((c) => c.end > c.start + 0.05).map(({ phrase, ...c }) => c) };
}

function stamp(t, comma) {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}${comma ? "," : "."}${String(r).padStart(3, "0")}`;
}

// SRT has no escapes and its players read <i> and the like as tags, so
// every < and > stands as an angle quote, \u2039 and \u203a, each one alone,
// and an arrow in the text cannot pass for a timing line. Where only a
// whole tag on one line was quoted so, a tag the wrap broke across the
// caption's two lines kept both its halves, and ffmpeg's SRT reader made an
// override of them that drew the caption at size 99 (V24 of the injection
// audit); one at a time, no wrap can split a quote. Players that draw SRT
// with libass (ffmpeg's subtitles filter, mpv) read {...} as an override
// that hides its words and \N or \n as a line break: braces become the
// curly brackets \u2774 \u2775, and a word joiner, which shows as nothing,
// follows every backslash, as ffmpeg's own WebVTT reader does.
function srtText(text) {
  return text
    .replace(/-->/g, "\u2192")
    .replace(/</g, "\u2039")
    .replace(/>/g, "\u203a")
    .replace(/\{/g, "\u2774")
    .replace(/\}/g, "\u2775")
    .replace(/\\/g, "\\\u2060");
}

// WebVTT reads & and < as markup; escaped, --> is safe too. A word joiner
// follows every backslash, as in SRT: ffmpeg 4.4's WebVTT reader hands a
// backslash on to libass as it is, which drew a line of \N twenty times as
// twenty line breaks, the caption far up the picture (V25 of the injection
// audit), where 8.0.1 and 9.0.2 put the joiner there themselves.
function vttText(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\\/g, "\\\u2060");
}

function srt(captions) {
  return captions.map((c, i) => `${i + 1}\n${stamp(c.start, true)} --> ${stamp(c.end, true)}\n${c.lines.map(srtText).join("\n")}\n`).join("\n");
}

function vtt(captions) {
  return `WEBVTT\n\n${captions.map((c) => `${stamp(c.start, false)} --> ${stamp(c.end, false)}\n${c.lines.map(vttText).join("\n")}\n`).join("\n")}`;
}

module.exports = { build, srt, vtt, phrases, sentences, chunks, wrap, width, wordTimes, timePhrases, stamp, MAX_LINE };
