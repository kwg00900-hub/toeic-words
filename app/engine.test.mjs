// Run: node app/engine.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as E from "./engine.js";

const words = JSON.parse(readFileSync(new URL("../data/words.json", import.meta.url)));
const DAY = 864e5;
const now = new Date(2026, 10, 28, 21, 0).getTime();
let seed = 42;
const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

// ids are positional (engine uses words[id - 1])
words.forEach((w, i) => assert.equal(w.id, i + 1));

// FSRS: better grades → longer intervals; due lands on local midnight
const ivl = (g) => (E.review(undefined, g, now).due - E.startOfDay(now)) / DAY;
assert.ok(ivl(1) <= ivl(2) && ivl(2) < ivl(3) && ivl(3) < ivl(4), "intervals ordered by grade");
assert.equal(ivl(3), 3);
let c = E.review(undefined, 3, now);
const c2 = E.review(c, 3, c.due + 9 * 3600e3);
assert.ok(c2.s > c.s, "successful review grows stability");
const lapse = E.review(c2, 1, c2.due);
assert.ok(lapse.s < c2.s && lapse.lapses === 1, "lapse shrinks stability");
assert.ok(Math.abs(E.retrievability(c, c.last + c.s * DAY) - 0.9) < 1e-9, "R(S) = 90%");

// grading
assert.equal(E.gradeFor({ correct: false, ms: 500 }), 1);
assert.equal(E.gradeFor({ correct: true, ms: 1000, hinted: true }), 2);
assert.equal(E.gradeFor({ correct: true, ms: 1000 }), 4);
assert.equal(E.gradeFor({ correct: true, ms: 9000, type: "listen" }), 3);

// lesson: due reviews first, then new words from open tiers, daily cap respected
const st = E.freshState();
let lesson = E.buildLesson(words, st, now);
assert.equal(lesson.length, E.LESSON_SIZE);
assert.ok(lesson.every((x) => x.isNew && ["S", "P1", "D"].includes(words[x.id - 1].tier)), "only open tiers");
assert.equal(lesson.filter((x) => ["P1", "D"].includes(words[x.id - 1].tier)).length, E.PHRASE_SLOTS, "phrase slots per lesson");
assert.ok(lesson.slice(-E.PHRASE_SLOTS).every((x) => ["P1", "D"].includes(words[x.id - 1].tier)), "phrases come last");
const prefixes = lesson.map((x) => words[x.id - 1].word.slice(0, 4).toLowerCase());
assert.equal(new Set(prefixes).size, prefixes.length, "no look-alike words in one lesson");
st.cards[lesson[0].id] = { ...E.review(undefined, 3, now - 5 * DAY), due: now - 1 };
st.daily.newIds.push(...lesson.map((x) => x.id));
lesson = E.buildLesson(words, st, now);
assert.equal(lesson[0].isNew, false, "due review comes first");
st.daily.newIds = words.slice(2000, 2000 + E.NEW_PER_DAY).map((w) => w.id);
assert.equal(E.buildLesson(words, st, now).filter((x) => x.isNew).length, 0, "daily new cap");
assert.ok(E.buildLesson(words, st, now, { extraNew: true }).some((x) => x.isNew), "extra new words on request");

// unlocks
const st2 = E.freshState();
assert.ok(!E.openTiers(words, st2).has("A"));
for (const w of words) if (w.tier === "S") st2.cards[w.id] = E.review(undefined, 3, now);
assert.ok(E.openTiers(words, st2).has("A") && !E.openTiers(words, st2).has("B"));

// questions: every word yields 4 distinct options with exactly one correct
for (const w of words) {
  for (const type of ["meaning", "blank", "listen"]) {
    const q = E.makeQuestion(words, w, type, rng);
    assert.equal(q.options.filter((o) => o.correct).length, 1, `${w.word}/${type} one answer`);
    assert.equal(new Set(q.options.map((o) => o.text.toLowerCase())).size, q.options.length, `${w.word}/${type} distinct`);
    assert.ok(q.options.length >= (type === "meaning" ? 3 : 4), `${w.word}/${type} has ${q.options.length} options`);
    if (type === "blank") assert.ok(q.sentence.includes("_____") && !q.sentence.includes("["));
  }
}

// diagnosis
const st3 = E.freshState();
const sample = E.diagnosisSample(words, rng);
assert.equal(sample.length, 60);
E.applyDiagnosis(words, st3, sample.map((id) => ({ id, known: words[id - 1].tier === "S" })), now);
assert.deepEqual(st3.unlocked, ["A"]);
assert.ok(st3.onboarded && Object.keys(st3.cards).length === 20);

// streak
const st4 = E.freshState();
E.finishLesson(st4, now - DAY);
E.finishLesson(st4, now);
E.finishLesson(st4, now);
assert.equal(st4.streak.count, 2);

console.log("engine ok");

// history + stats
const st5 = E.freshState();
E.logAnswer(st5, now, true); E.logAnswer(st5, now, false); E.logLesson(st5, now, 5 * 60e3);
E.logLesson(st5, now - 2 * DAY, 99 * 60e3);
st5.cards[1] = E.review(E.review(undefined, 1, now - DAY), 1, now);
const S = E.stats(words, st5, now);
assert.equal(S.week.answers, 2); assert.equal(S.week.correct, 1);
assert.equal(S.week.ms, 35 * 60e3, "lesson time is capped at 30 min");
assert.equal(S.last7.length, 7); assert.equal(S.last7[6].key, E.dayKey(now));
assert.equal(S.calendar.length, 35); assert.ok(S.calendar.some((c) => c.today && c.answers === 2));
assert.equal(new Date(2026, 10, 28).getDay(), 6); assert.ok(S.calendar[34].today, "Saturday is the last cell");
assert.deepEqual(S.hard, [{ id: 1, miss: 2 }]);
E.logLesson(st5, now + 500 * DAY, 0);
assert.ok(!st5.history[E.dayKey(now)], "old history pruned");
console.log("stats ok");
