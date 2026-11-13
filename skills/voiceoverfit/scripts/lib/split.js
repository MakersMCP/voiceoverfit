"use strict";

// One take into lines. Between the lines of a script a reader pauses, so
// the take is cut at its pauses: the longer a pause, the likelier it ends
// a line, and with the script's words each line should take about its share
// of the time (its share of the letters). Dynamic programming picks the
// pauses that suit both. With word times from a speech-to-text model the
// script is matched to the words instead, and the take is cut between the
// last word of one line and the first of the next.

const { speech } = require("./scan");
const { bare } = require("./words");

// How much text a line holds, as a reader takes time over it: letters and
// digits, with a CJK character counting as two.
function weight(text) {
  if (!text) return 1;
  let n = 0;
  for (const ch of text) {
    if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(ch)) n += 2;
    else if (/[\p{L}\p{N}]/u.test(ch)) n += 1;
  }
  return Math.max(1, n);
}

// The pauses of a take that can end a line: quiet stretches of at least
// 60 ms inside the speech. `absent` marks where a video's file has no sound,
// and `silent` digital silence in a take that has a room (see silenceIn).
// With `held`, over a loud steady sound a pause is where that sound holds
// (see speech): a reader's soft words at the end of a sentence, a few dB
// over it, are no pause, so they neither lengthen the pause after them nor
// pass for a pause between lines; with `wasNear`, also where the noise
// reduction took such a sound down. A stretch of speech `drop` takes for no
// word ({ from, to } in seconds) is pause too. `cleaned` says a noise
// reduction ran on the take (see speech's SWING). With `steps`, over a room
// that changes level part way, a pause is read against the room there (see
// scan's roomSteps).
function candidates(levels, absent = null, silent = null, held = false, wasNear = false, drop = null, rise = undefined, cleaned = true, brief = null, steps = false) {
  const sp = speech(levels, { minPause: 0.06, absent, silent, held, wasNear, rise, cleaned, brief, steps });
  const spans = drop ? sp.spans.filter((x) => !drop(x)) : sp.spans;
  if (spans.length === sp.spans.length || !spans.length) return { sp, pauses: sp.pauses };
  const pauses = spans.slice(1).map((x, i) => ({ from: spans[i].to, to: x.from }));
  return { sp: { ...sp, spans, pauses }, pauses };
}

// Picks K of P pauses, in order, to cut at, by dynamic programming. first(j)
// is the cost of the part that ends at pause j, between(k, i, j) that of
// part k from pause i to pause j, and last(j) that of the part after pause
// j. A part holds at most `window` pauses, which keeps a long take with many
// lines quick; when no choice fits in that, the window doubles until one
// does, so a long line is never what stops a split. Returns the pauses
// chosen, or null when there are fewer than K.
function choose(P, K, { first, between, last }) {
  if (K < 1 || P < K) return null;
  // Every choice is tried when that is quick.
  let window = K * P * P <= 4e7 ? P : Math.min(P, Math.max(80, Math.ceil((4 * P) / (K + 1))));
  for (;;) {
    const best = Array.from({ length: K }, () => new Float64Array(P).fill(Infinity));
    const from = Array.from({ length: K }, () => new Int32Array(P).fill(-1));
    for (let j = 0; j < Math.min(P, window); j++) best[0][j] = first(j);
    for (let k = 1; k < K; k++) {
      for (let j = k; j < P; j++) {
        for (let i = Math.max(k - 1, j - window); i < j; i++) {
          if (!Number.isFinite(best[k - 1][i])) continue;
          const cost = best[k - 1][i] + between(k, i, j);
          if (cost < best[k][j]) {
            best[k][j] = cost;
            from[k][j] = i;
          }
        }
      }
    }
    let lastCut = -1;
    let lowest = Infinity;
    for (let j = Math.max(K - 1, P - window); j < P; j++) {
      const cost = best[K - 1][j] + last(j);
      if (cost < lowest) {
        lowest = cost;
        lastCut = j;
      }
    }
    if (lastCut >= 0) {
      const chosen = [lastCut];
      for (let k = K - 1; k > 0; k--) chosen.unshift(from[k][chosen[0]]);
      return chosen;
    }
    if (window >= P) return null;
    window = Math.min(P, window * 2);
  }
}

// Picks count - 1 pauses. Returns { cuts: [pause], parts: [{ from, to }] }
// where parts are the stretches of speech each line gets.
function byPauses(levels, count, texts = null, { absent = null, silent = null, held = false, wasNear = false, drop = null, rise = undefined, cleaned = true, brief = null, steps = false } = {}) {
  const { sp, pauses } = candidates(levels, absent, silent, held, wasNear, drop, rise, cleaned, brief, steps);
  if (!sp.spans.length) throw new Error("the take holds no speech");
  const start = sp.spans[0].from;
  const end = sp.spans[sp.spans.length - 1].to;
  if (count === 1) return { cuts: [], parts: [{ from: start, to: end }], pauses };
  if (pauses.length < count - 1) return null;
  const shares = texts ? texts.map(weight) : null;
  const totalShare = shares ? shares.reduce((s, x) => s + x, 0) : 1;
  const speechTotal = sp.spans.reduce((s, x) => s + (x.to - x.from), 0);
  // Speech heard before each pause: the spans before it, pauses left out.
  // Pause j follows span j, so the speech between the end of pause i and
  // the start of pause j is before[j] - before[i].
  const P = pauses.length;
  const before = new Float64Array(P + 1);
  for (let j = 0; j < P; j++) before[j] = (j ? before[j - 1] : 0) + (sp.spans[j].to - sp.spans[j].from);
  before[P] = speechTotal;
  const bonus = pauses.map((p) => Math.log(1 + (p.to - p.from) / 0.12));
  // A part with under 0.2 s of speech is no line: a click or a chance sound
  // between two pauses, as over music, left alone with a line's name on it.
  const partCost = (i, spoken) => {
    if (spoken < 0.2) return Infinity;
    if (!shares) return 0;
    const d = Math.max(0.05, spoken) / speechTotal;
    const e = shares[i] / totalShare;
    return 6 * Math.log(d / e) ** 2;
  };
  const K = count - 1;
  const chosen = choose(P, K, {
    first: (j) => partCost(0, before[j]) - bonus[j],
    between: (k, i, j) => partCost(k, before[j] - before[i]) - bonus[j],
    last: (j) => partCost(K, speechTotal - before[j]),
  });
  if (!chosen) return null;
  const cuts = chosen.map((j) => pauses[j]);
  const parts = [];
  let a = start;
  for (const c of cuts) {
    parts.push({ from: a, to: c.from });
    a = c.to;
  }
  parts.push({ from: a, to: end });
  return { cuts, parts, pauses };
}

// The script's words as the alignment reads them, bare (see words.js), with
// the line each is in: [{ t, line }].
function saidOf(texts) {
  const said = [];
  texts.forEach((text, line) => {
    const seg = typeof Intl.Segmenter === "function" ? [...new Intl.Segmenter(undefined, { granularity: "word" }).segment(text)].filter((s) => s.isWordLike).map((s) => s.segment) : text.split(/\s+/);
    for (const w of seg) {
      const t = bare(w);
      if (t) said.push({ t, line });
    }
  });
  return said;
}

// The words heard, bare, with where each is in the words file: [{ t, i }].
const heardOf = (words) => words.map((w) => bare(w.text)).map((t, i) => ({ t, i })).filter((x) => x.t);

// How many pairs of a script word and a word heard the alignment takes, a
// byte each: 100 million, about 100 MB, holds 9,000 words against as many
// heard, more than a fast reader says in 30 minutes. A fit refuses more
// before any work (see voice-fit's planFit).
const MOST_PAIRS = 1e8;

// Word-level alignment of the script to the words heard (edit distance on
// bare words). Returns, for each script line, the index range of the words
// heard that belong to it.
function byWords(words, texts) {
  const heard = heardOf(words);
  const said = saidOf(texts);
  const n = said.length;
  const m = heard.length;
  if (!n || !m) return null;
  if ((n + 1) * (m + 1) > MOST_PAIRS) throw new Error(`Splitting by the words takes ${n} script words against ${m} heard, past the ${MOST_PAIRS / 1e6} million pairs voiceoverfit holds`);
  // Edit distance, keeping where each script word lands. Each row of costs
  // needs only the row before, so two are kept; the moves, a byte each, are
  // kept whole to walk back along: 20 MB for a 30 minute script of 4,500
  // words against as many heard.
  const width = m + 1;
  const move = new Uint8Array((n + 1) * width);
  let last = new Float64Array(width);
  let row = new Float64Array(width);
  for (let j = 1; j <= m; j++) {
    last[j] = j * 0.5;
    move[j] = 2;
  }
  for (let i = 1; i <= n; i++) {
    row[0] = i;
    move[i * width] = 1;
    const word = said[i - 1].t;
    for (let j = 1; j <= m; j++) {
      const same = word === heard[j - 1].t ? 0 : word.startsWith(heard[j - 1].t) || heard[j - 1].t.startsWith(word) ? 0.4 : 1;
      let c = last[j - 1] + same;
      let mv = 0;
      if (last[j] + 1 < c) {
        c = last[j] + 1;
        mv = 1;
      }
      // A heard word the script does not have (a filler, a repeat) costs less.
      if (row[j - 1] + 0.5 < c) {
        c = row[j - 1] + 0.5;
        mv = 2;
      }
      row[j] = c;
      move[i * width + j] = mv;
    }
    [last, row] = [row, last];
  }
  const lineOf = new Int32Array(m).fill(-1);
  let matched = 0;
  for (let i = n, j = m; i > 0 || j > 0; ) {
    const mv = move[i * width + j];
    if (i > 0 && j > 0 && mv === 0) {
      lineOf[j - 1] = said[i - 1].line;
      if (said[i - 1].t === heard[j - 1].t) matched++;
      i--;
      j--;
    } else if (i > 0 && (mv === 1 || j === 0)) i--;
    else j--;
  }
  if (matched < n * 0.5) return null;
  // Heard words between two lines' words go with the line before.
  let current = 0;
  const ranges = texts.map(() => ({ first: -1, last: -1 }));
  for (let j = 0; j < m; j++) {
    if (lineOf[j] >= 0) current = lineOf[j];
    const r = ranges[current];
    const index = heard[j].i;
    if (r.first < 0) r.first = index;
    r.last = index;
  }
  if (ranges.some((r) => r.first < 0)) return null;
  return { ranges, matched, of: n };
}

module.exports = { byPauses, byWords, saidOf, heardOf, weight, choose, MOST_PAIRS };
