"use strict";

// What VOICE.md says of the stretches --cut took out of a take and those
// --keep held, beside what clean cut by itself.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { take } = require("./helpers");
const { PLAIN, clean } = require("./cuts");
const { sec, stretchesSaid } = require("../skills/voiceoverfit/scripts/lib/report");

// A talk of 24 s with pauses of 2, 2 and 3 s among short ones.
const talk = take("talk.wav", { seconds: 24, spans: [[0.9, 3], [3.6, 6], [8, 10.4], [11, 12.6], [14.6, 17], [17.5, 19], [22, 23.2]], noise: 0.0004, seed: 5 });
const row = (md) => md.split("\n").filter((l) => /asked as/.test(l));

test("where clean joined stretches asked for into one cut, what went beside and between them as it cuts by itself is all of the row but what was asked", () => {
  // Both lie in the pause of 3 s, which clean brings down to 0.3 s.
  const two = clean(talk, [...PLAIN, "--max-pause", "0.3", "--cut", "19.6-19.9,21.0-21.3"]);
  assert.equal(row(two.md).length, 1, two.md);
  const joined = two.c.cuts.find((c) => c.kind === "asked");
  const own = joined.seconds - two.c.asked.reduce((t, s) => t + s.to - s.from, 0);
  assert.ok(own > 1.9 && own < 2.3, JSON.stringify([joined, two.c.asked]));
  assert.ok(row(two.md)[0].includes(`; ${sec(own)} beside or between them went as clean cuts by itself |`), row(two.md)[0]);
  const one = clean(talk, [...PLAIN, "--max-pause", "0.3", "--cut", "19.6-19.9"]);
  const cut = one.c.cuts.find((c) => c.kind === "asked");
  assert.ok(row(one.md)[0].includes(`; ${sec(cut.seconds - (one.c.asked[0].to - one.c.asked[0].from))} beside it went as clean cuts by itself |`), row(one.md)[0]);
});

test("each edge that moved is in VOICE.md with both its times, where one cut holds more of them than its row takes too", () => {
  const { c, md } = clean(talk, [...PLAIN, "--max-pause", "0.3", "--cut", "0:04-0:06,0:08-0:10,0:11-0:12"]);
  assert.equal(row(md).length, 1, md);
  assert.equal(c.asked.length, 3);
  const edges = c.asked.flatMap((s) => [["start", s.asked.from, s.from], ["end", s.asked.to, s.to]].map(([side, asked, at]) => ({ s, side, asked, at }))).filter((e) => Math.abs(e.at - e.asked) > 0.1 + 1e-6);
  assert.ok(edges.length > 4, JSON.stringify(c.asked));
  assert.match(row(md)[0], new RegExp(`, ${edges.length} edges moved to a pause, as listed below`));
  const below = md.slice(md.indexOf(row(md)[0]));
  for (const e of edges) {
    const line = below.split("\n").find((l) => l.startsWith(`- ${stretchesSaid([e.s.asked])}: `));
    assert.ok(line && line.includes(`its ${e.side} moved from ${sec(e.asked)} to ${sec(e.at)}`), `${JSON.stringify(e)}\n${below}`);
  }
});

test("a cut of one end that says what it leaves is set off by a comma from what became of the other", () => {
  const { c, md } = clean(talk, [...PLAIN, "--keep", "0.0-0.2"]);
  const head = c.cuts[0];
  assert.deepEqual([head.kind, head.left > 0.3], ["head", true]);
  assert.ok(md.includes(`. Cut ${sec(head.seconds)} of the stretch before the first word, leaving ${sec(head.left)}, and the stretch after the last word down to a moment.`), md);
});

test("a --keep that changed nothing is a note alone, not also a step that says what it held", () => {
  const none = clean(talk, [...PLAIN, "--max-pause", "0", "--keep", "5.0-6.0"]);
  assert.ok(none.c.notes.some((n) => /so it changed nothing\.$/.test(n)), none.c.notes.join("\n"));
  assert.doesNotMatch(none.md, /Held /);
  assert.match(clean(talk, [...PLAIN, "--keep", "6.0-8.0"]).md, /\. Held 0:06-0:08 whole, as `--keep` asked\./);
});
