#!/usr/bin/env node
"use strict";

// Makes a demo take with test/synth.js (four lines read in a humming,
// noisy room), a demo's steps.json with a note on each step it narrates,
// fits the take to the steps and cleans it on its own, and prints what came
// out. With --readme it also copies the fit's wave.png to .github/assets/
// for the README.
//
//   node tools/demo.js [out dir] [--readme]

const fs = require("node:fs");
const path = require("node:path");
const { voice, addNoise, addHum, wav } = require("../test/synth");
const { fitVoice } = require("../skills/voiceoverfit/scripts/lib/voice-fit");
const { cleanVoice } = require("../skills/voiceoverfit/scripts/lib/voice-clean");

const args = process.argv.slice(2);
const out = path.resolve(args.find((a) => !a.startsWith("--")) || "voiceoverfit-demo");
const readme = args.includes("--readme");

(async () => {
  fs.mkdirSync(out, { recursive: true });
  // Four lines, the second with a pause after a comma, in 18 s of take.
  const spans = [[0.8, 3.1], [4.0, 5.6], [6.0, 8.4], [9.4, 12.6], [13.6, 15.9]];
  const take = path.join(out, "take.wav");
  wav(take, [addHum(addNoise(voice(17, spans, { seed: 21 }), { level: 0.003 }), { level: 0.008, base: 50 })]);
  const steps = {
    version: 1,
    kind: "demo",
    tool: "easyscreenshotkit (a made-up demo)",
    video: { file: "demo.mp4", fps: 30, duration: 16 },
    pages: [{ n: 1, url: "https://acme.example/", start: 0, end: 16 }],
    steps: [
      { n: 1, action: "visit", label: "Open acme.example", start: 0, end: 0, note: "This is the board, every card in one place." },
      { n: 2, action: "wait", label: "Wait 2.5 s", start: 0.001, end: 2.5 },
      { n: 3, action: "click", label: "Click New card", start: 3.4, end: 4.1, note: "Add a card, then give it a name and an owner." },
      { n: 4, action: "type", label: "Type Launch post", start: 4.1, end: 6.6 },
      { n: 5, action: "click", label: "Click Done", start: 7.7, end: 8.4, note: "Drag it to done when it ships." },
      { n: 6, action: "wait", label: "Wait 3 s", start: 10.8, end: 16, note: "And the whole team sees it at once." },
    ],
  };
  const stepsFile = path.join(out, "steps.json");
  fs.writeFileSync(stepsFile, JSON.stringify(steps, null, 2) + "\n");
  const log = (line) => console.log(`  ${line}`);
  const fitted = await fitVoice([take], { cues: stepsFile, lufs: -16, lead: 0.2, gap: 0.3, maxSpeed: 1.1, duck: 10, out: path.join(out, "fit"), log });
  for (const l of fitted.result.lines) console.log(`line ${l.n}  ${l.start.toFixed(2)} to ${l.end.toFixed(2)} s  step ${l.cue}  ${l.fit}`);
  const cleaned = await cleanVoice(take, { lufs: -16, out: path.join(out, "clean"), log });
  console.log(`clean  ${cleaned.result.length.before} s to ${cleaned.result.length.after} s, room ${cleaned.result.room.before} to ${cleaned.result.room.after} dBFS`);
  if (readme) {
    const target = path.resolve(__dirname, "../.github/assets/wave.png");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(out, "fit", "wave.png"), target);
    console.log(`Copied ${path.relative(process.cwd(), target)}`);
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
