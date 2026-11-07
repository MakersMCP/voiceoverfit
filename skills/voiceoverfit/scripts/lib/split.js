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
// 60 ms inside the speech.
function candidates(levels) {
  const sp = speech(levels, { minPause: 0.06 });
  return { sp, pauses: sp.pauses };
}

// Picks count - 1 pauses. Returns { cuts: [pause], parts: [{ from, to }] }
// where parts are the stretches of speech each line gets.
function byPauses(levels, count, texts = null) {
  const { sp, pauses } = candidates(levels);
  if (!sp.spans.length) throw new Error("the take holds no speech");
  const start = sp.spans[0].from;
  const end = sp.spans[sp.spans.length - 1].to;
  if (count === 1) return { cuts: [], parts: [{ from: start, to: end }], pauses };
  if (pauses.length < count - 1) return null;
  const shares = texts ? texts.map(weight) : null;
  const totalShare = shares ? shares.reduce((s, x) => s + x, 0) : 1;
  const speechTotal = sp.spans.reduce((s, x) => s + (x.to - x.from), 0);
  // Speech time between two points, pauses left out.
  const spokenBetween = (a, b) => {
    let t = 0;
    for (const s of sp.spans) t += Math.max(0, Math.min(b, s.to) - Math.max(a, s.from));
    return t;
  };
  const P = pauses.length;
  const bonus = pauses.map((p) => Math.log(1 + (p.to - p.from) / 0.12));
  const partCost = (i, a, b) => {
    if (!shares) return 0;
    const d = Math.max(0.05, spokenBetween(a, b)) / speechTotal;
    const e = shares[i] / totalShare;
    return 6 * Math.log(d / e) ** 2;
  };
  // best[k][j]: lowest cost with the k-th cut at pause j.
  const K = count - 1;
  const best = Array.from({ length: K }, () => new Float64Array(P).fill(Infinity));
  const from = Array.from({ length: K }, () => new Int32Array(P).fill(-1));
  for (let j = 0; j < P; j++) best[0][j] = partCost(0, start, pauses[j].from) - bonus[j];
  for (let k = 1; k < K; k++) {
    for (let j = k; j < P; j++) {
      for (let i = k - 1; i < j; i++) {
        if (!Number.isFinite(best[k - 1][i])) continue;
        const cost = best[k - 1][i] + partCost(k, pauses[i].to, pauses[j].from) - bonus[j];
        if (cost < best[k][j]) {
          best[k][j] = cost;
          from[k][j] = i;
        }
      }
    }
  }
  let last = -1;
  let lowest = Infinity;
  for (let j = K - 1; j < P; j++) {
    const cost = best[K - 1][j] + partCost(K, pauses[j].to, end);
    if (cost < lowest) {
      lowest = cost;
      last = j;
    }
  }
  if (last < 0) return null;
  const chosen = [last];
  for (let k = K - 1; k > 0; k--) chosen.unshift(from[k][chosen[0]]);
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

// Word-level alignment of the script to the words heard (edit distance on
// bare words). Returns, for each script line, the index range of the words
// heard that belong to it.
function byWords(words, texts) {
  const heard = words.map((w) => bare(w.text)).map((t, i) => ({ t, i })).filter((x) => x.t);
  const said = [];
  texts.forEach((text, line) => {
    const seg = typeof Intl.Segmenter === "function" ? [...new Intl.Segmenter(undefined, { granularity: "word" }).segment(text)].filter((s) => s.isWordLike).map((s) => s.segment) : text.split(/\s+/);
    for (const w of seg) {
      const t = bare(w);
      if (t) said.push({ t, line });
    }
  });
  const n = said.length;
  const m = heard.length;
  if (!n || !m) return null;
  // Edit distance, keeping where each script word lands.
  const cost = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  const move = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1));
  for (let i = 1; i <= n; i++) {
    cost[i][0] = i;
    move[i][0] = 1;
  }
  for (let j = 1; j <= m; j++) {
    cost[0][j] = j * 0.5;
    move[0][j] = 2;
  }
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const same = said[i - 1].t === heard[j - 1].t ? 0 : said[i - 1].t.startsWith(heard[j - 1].t) || heard[j - 1].t.startsWith(said[i - 1].t) ? 0.4 : 1;
      let c = cost[i - 1][j - 1] + same;
      let mv = 0;
      if (cost[i - 1][j] + 1 < c) {
        c = cost[i - 1][j] + 1;
        mv = 1;
      }
      // A heard word the script does not have (a filler, a repeat) costs less.
      if (cost[i][j - 1] + 0.5 < c) {
        c = cost[i][j - 1] + 0.5;
        mv = 2;
      }
      cost[i][j] = c;
      move[i][j] = mv;
    }
  }
  const lineOf = new Int32Array(m).fill(-1);
  let matched = 0;
  for (let i = n, j = m; i > 0 || j > 0; ) {
    const mv = move[i][j];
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

module.exports = { byPauses, byWords, weight };
