// Pure learning engine (no DOM): scheduling, lesson building, question generation.
// Runs in the browser and in node (engine.test.mjs).

export const LESSON_SIZE = 15;
export const NEW_PER_DAY = 30; // 20 words + 10 phrases
export const PHRASE_SLOTS = 5; // a third of each lesson
export const TIERS = ["S", "A", "B", "C", "P1", "D"];
export const TIER_LABEL = { S: "S 최빈출", A: "A 고빈출", B: "B 중빈출", C: "C 고난도", P1: "P1 사진 묘사", D: "D 덩어리 표현" };
const DAY = 864e5;

// ── FSRS-5 (default weights) ──
// shortcut: no learning/relearning steps (in-lesson retry covers same-day repeats); swap in ts-fsrs if a bundler is added.
const W = [0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575, 0.1192,
  1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621];
const DECAY = -0.5, FACTOR = 19 / 81;
const clampD = (d) => Math.min(10, Math.max(1, d));
const d0 = (g) => clampD(W[4] - Math.exp(W[5] * (g - 1)) + 1);

export function retrievability(c, now) {
  if (!c) return 0;
  const t = Math.max(0, (now - c.last) / DAY);
  return Math.pow(1 + (FACTOR * t) / c.s, DECAY);
}

export function startOfDay(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** grade: 1 Again, 2 Hard, 3 Good, 4 Easy */
export function review(c, g, now) {
  let s, d;
  if (!c) {
    s = W[g - 1];
    d = d0(g);
  } else {
    const t = (now - c.last) / DAY;
    if (t < 1) {
      s = c.s * Math.exp(W[17] * (g - 3 + W[18]));
    } else {
      const r = retrievability(c, now);
      s = g === 1
        ? Math.min(c.s, W[11] * Math.pow(c.d, -W[12]) * (Math.pow(c.s + 1, W[13]) - 1) * Math.exp(W[14] * (1 - r)))
        : c.s * (1 + Math.exp(W[8]) * (11 - c.d) * Math.pow(c.s, -W[9]) * (Math.exp(W[10] * (1 - r)) - 1)
          * (g === 2 ? W[15] : 1) * (g === 4 ? W[16] : 1));
    }
    d = clampD(W[7] * d0(4) + (1 - W[7]) * (c.d - W[6] * (g - 3) * (10 - c.d) / 9));
  }
  s = Math.max(0.1, s);
  const ivl = g === 1 ? 1 : Math.max(1, Math.round(s)); // at 90% target retention the interval equals S
  return {
    s, d, last: now, due: startOfDay(now) + ivl * DAY,
    reps: (c?.reps || 0) + 1, lapses: (c?.lapses || 0) + (c && g === 1 ? 1 : 0),
    miss: (c?.miss || 0) + (g === 1 ? 1 : 0), // every first-attempt miss, new words included (for '자주 틀리는 단어')
  };
}

export function gradeFor({ correct, ms, hinted, type }) {
  if (!correct) return 1;
  if (hinted) return 2;
  if (type === "listen") return 3; // audio length makes response time meaningless
  if (ms > 6000) return 2;
  return ms < 2000 ? 4 : 3;
}

// ── state helpers ──
export const dayKey = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export function freshState() {
  return { v: 1, cards: {}, unlocked: [], onboarded: false, daily: { date: "", newIds: [], lessons: 0 }, streak: { last: "", count: 0 }, history: {} };
}

export function rollDay(st, now) {
  const k = dayKey(now);
  if (st.daily.date !== k) st.daily = { date: k, newIds: [], lessons: 0 };
  return st;
}

export function finishLesson(st, now) {
  rollDay(st, now);
  st.daily.lessons++;
  const today = dayKey(now), yesterday = dayKey(now - DAY);
  if (st.streak.last !== today) {
    st.streak.count = st.streak.last === yesterday ? st.streak.count + 1 : 1;
    st.streak.last = today;
  }
}

export function currentStreak(st, now) {
  return [dayKey(now), dayKey(now - DAY)].includes(st.streak.last) ? st.streak.count : 0;
}

// ── history (per day) ──
const HISTORY_DAYS = 400;
function dayLog(st, now) {
  st.history ??= {};
  return (st.history[dayKey(now)] ??= { answers: 0, correct: 0, lessons: 0, ms: 0 });
}
export function logAnswer(st, now, ok) {
  const d = dayLog(st, now);
  d.answers++;
  if (ok) d.correct++;
}
export function logLesson(st, now, ms) {
  const d = dayLog(st, now);
  d.lessons++;
  d.ms += Math.min(Math.max(0, ms), 30 * 60e3); // cap: a lesson left open overnight shouldn't count as hours
  const cutoff = dayKey(now - HISTORY_DAYS * DAY);
  for (const k of Object.keys(st.history)) if (k < cutoff) delete st.history[k];
}

export function stats(words, st, now) {
  const h = st.history || {};
  const day = (offset) => { const d = new Date(now); d.setDate(d.getDate() + offset); return d; };
  const last7 = Array.from({ length: 7 }, (_, i) => {
    const d = day(i - 6), log = h[dayKey(d.getTime())] || { answers: 0, correct: 0, ms: 0 };
    return { key: dayKey(d.getTime()), label: "일월화수목금토"[d.getDay()], ...log };
  });
  const week = last7.reduce((a, x) => ({ answers: a.answers + x.answers, correct: a.correct + x.correct, ms: a.ms + x.ms }), { answers: 0, correct: 0, ms: 0 });
  const today = new Date(now);
  const end = 6 - today.getDay(); // calendar ends on this week's Saturday
  const calendar = Array.from({ length: 35 }, (_, i) => {
    const d = day(end - 34 + i), key = dayKey(d.getTime());
    return { key, date: d.getDate(), month: d.getMonth() + 1, answers: h[key]?.answers || 0, today: key === dayKey(now), future: i > 34 - end };
  });
  const cards = Object.entries(st.cards);
  const hard = cards.map(([id, c]) => ({ id: +id, miss: c.miss ?? c.lapses })).filter((x) => x.miss > 0)
    .sort((a, b) => b.miss - a.miss).slice(0, 10);
  return {
    streak: currentStreak(st, now), studyDays: Object.values(h).filter((x) => x.answers > 0).length,
    studied: cards.length, learned: cards.filter(([, c]) => learned(c)).length,
    week, last7, calendar, hard,
  };
}

const learned = (c) => !!c && c.s >= 3;

export function tierProgress(words, st, tier) {
  let total = 0, done = 0;
  for (const w of words) if (w.tier === tier) { total++; if (learned(st.cards[w.id])) done++; }
  return { total, done, ratio: total ? done / total : 0 };
}

export function openTiers(words, st) {
  const open = new Set(["S", "P1", "D", ...st.unlocked]);
  const half = (t) => tierProgress(words, st, t).ratio >= 0.5;
  if (half("S")) open.add("A");
  if (open.has("A") && half("A")) open.add("B");
  if (open.has("B") && half("B")) open.add("C");
  return open;
}

export const unlockRule = { A: "S단계를 절반 익히면 열려요", B: "A단계를 절반 익히면 열려요", C: "B단계를 절반 익히면 열려요" };

/** words seen as "learned" weighted by recall probability right now */
export function rememberedCount(st, now) {
  let sum = 0;
  for (const c of Object.values(st.cards)) sum += retrievability(c, now);
  return Math.round(sum);
}

function dueIds(st, now) {
  return Object.entries(st.cards).filter(([, c]) => c.due <= now).sort((a, b) => a[1].due - b[1].due).map(([id]) => +id);
}

// shortcut: "similar words" = same first 4 letters; catches comply/complete, misses affect/effect.
const prefix = (w) => w.word.toLowerCase().slice(0, 4);

// fixed pseudo-random order so new words aren't alphabetical (a-words first) but stay stable across reloads
let mixedCache;
const mixed = (words) => {
  if (mixedCache?.src !== words) mixedCache = { src: words, list: [...words].sort((a, b) => Math.imul(a.id, 2654435761) - Math.imul(b.id, 2654435761)) };
  return mixedCache.list;
};

function pickNew(words, st, n, now) {
  rollDay(st, now);
  if (n <= 0) return [];
  const open = openTiers(words, st);
  const usedPrefixes = new Set(st.daily.newIds.map((id) => prefix(words[id - 1])));
  const picks = [];
  const take = (w) => { picks.push(w.id); usedPrefixes.add(prefix(w)); };
  // the last PHRASE_SLOTS of a lesson are phrases: one Part 1 photo phrase while any are left, the rest chunk expressions
  const unseen = (w) => !st.cards[w.id] && !st.daily.newIds.includes(w.id);
  const want = Math.min(PHRASE_SLOTS, Math.round(n / 3));
  const phrases = [];
  const p1 = words.find((w) => w.tier === "P1" && unseen(w));
  if (p1 && want) phrases.push(p1);
  for (const w of mixed(words)) {
    if (phrases.length >= want) break;
    if (w.tier === "D" && unseen(w) && !usedPrefixes.has(prefix(w)) && !phrases.some((x) => prefix(x) === prefix(w))) phrases.push(w);
  }
  for (const w of phrases) usedPrefixes.add(prefix(w));
  const reserve = phrases.length;
  const done = () => { phrases.forEach(take); return picks; };
  for (const tier of ["S", "A", "B", "C"]) {
    if (!open.has(tier)) continue;
    for (const w of mixed(words)) {
      if (picks.length >= n - reserve) return done();
      if (w.tier !== tier || st.cards[w.id] || st.daily.newIds.includes(w.id) || picks.includes(w.id)) continue;
      if (usedPrefixes.has(prefix(w))) continue;
      take(w);
    }
  }
  return done();
}

export function todayPlan(words, st, now) {
  rollDay(st, now);
  const due = dueIds(st, now).length;
  const newLeft = Math.max(0, NEW_PER_DAY - st.daily.newIds.length);
  const fresh = Math.min(newLeft, pickNew(words, st, newLeft, now).length);
  const total = due + fresh;
  return { due, fresh, total, lessons: Math.ceil(total / LESSON_SIZE), minutes: Math.ceil((due * 12 + fresh * 30) / 60) };
}

/** extra: allow new words beyond the daily limit (button on a finished day) */
export function buildLesson(words, st, now, { extraNew = false } = {}) {
  rollDay(st, now);
  const reviews = dueIds(st, now).slice(0, LESSON_SIZE);
  const room = LESSON_SIZE - reviews.length;
  const newLeft = extraNew ? room : Math.min(room, NEW_PER_DAY - st.daily.newIds.length);
  const fresh = pickNew(words, st, newLeft, now);
  return [
    ...reviews.map((id) => ({ id, isNew: false, type: reviewType(words[id - 1], st.cards[id]) })),
    ...fresh.map((id) => ({ id, isNew: true, type: "meaning" })),
  ];
}

export function reviewType(w, c) {
  const order = ["meaning", "blank", "listen"];
  let t = order[(c?.reps || 0) % 3];
  if (t === "blank" && w.word.includes(" ")) t = "listen"; // phrases make poor Part 5 blanks
  return t;
}

// ── questions ──
const strip = (s) => s.replace(/\s*\([^)]*:[^)]*\)/g, "").trim();
export const shortMeaning = (w) => strip(w.meaning.split(";")[0].split(",")[0]);
export const target = (w) => w.example.match(/\[([^\]]+)\]/)[1];
export const plainSentence = (w) => w.example.replace(/[[\]]/g, "");
const baseForm = (d) => d.replace(/\(.*?\)/g, "").trim();
const posOf = (d) => (d.match(/\((\w+)\)/) || [])[1];
export const POS_KO = { n: "명사", v: "동사", adj: "형용사", adv: "부사", prep: "전치사", conj: "접속사", phr: "구" };

function lev(a, b) {
  const m = a.length, n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

function shuffle(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** words that look/sound alike: nearest by edit distance, random pick among the closest few */
function lookalikes(words, w, n, rng, ok = () => true) {
  const me = w.word.toLowerCase();
  const pool = words.filter((x) => x.id !== w.id && ok(x) && x.word.includes(" ") === w.word.includes(" "))
    .map((x) => [x, lev(me, x.word.toLowerCase())])
    .sort((a, b) => a[1] - b[1])
    .slice(0, n * 3)
    .map(([x]) => x);
  return shuffle(pool, rng).slice(0, n);
}

export function makeQuestion(words, w, type, rng = Math.random) {
  if (type === "blank") {
    const t = target(w);
    const seen = new Set([t.toLowerCase()]);
    const pool = [];
    const add = (text, note) => { if (!seen.has(text.toLowerCase())) { seen.add(text.toLowerCase()); pool.push({ text, note }); } };
    if (w.word.toLowerCase() !== t.toLowerCase()) add(w.word, `${w.word}는 기본형이에요. 문장에 맞는 형태가 따로 있어요.`);
    for (const d of shuffle([...w.derivatives], rng)) {
      const p = posOf(d);
      add(baseForm(d), p ? `고른 ${baseForm(d)}는 ${POS_KO[p] || p}예요.` : "");
    }
    for (const x of lookalikes(words, w, 6, rng)) add(x.word, `고른 ${x.word}는 '${shortMeaning(x)}'라는 뜻이에요.`);
    const options = shuffle([{ text: t, correct: true }, ...pool.slice(0, 3).map((o) => ({ ...o, correct: false }))], rng);
    return { type, w, sentence: w.example.replace(/\[[^\]]+\]/, "_____"), options, answer: t,
      hints: [`정답 단어의 뜻은 '${shortMeaning(w)}'예요.`, `첫 글자는 '${t[0]}'예요.`] };
  }
  if (type === "listen") {
    const phrase = w.word.includes(" ");
    const answer = phrase ? target(w) : w.word;
    const derivs = new Set(w.derivatives.map((d) => baseForm(d).toLowerCase()));
    const others = lookalikes(words, w, 3, rng, (x) => !derivs.has(x.word.toLowerCase()))
      .map((x) => ({ text: phrase ? target(x) : x.word, correct: false, note: `고른 ${x.word}는 '${shortMeaning(x)}'라는 뜻이에요.` }));
    return { type, w, audio: plainSentence(w), options: shuffle([{ text: answer, correct: true }, ...others], rng), answer };
  }
  // meaning (default): English word → Korean meaning
  const right = shortMeaning(w);
  const head = right.slice(0, 2);
  const used = new Set([right]);
  const distract = [];
  const pos = w.pos.split(";")[0];
  const candidates = [...lookalikes(words, w, 12, rng, (x) => x.pos.split(";")[0] === pos), ...lookalikes(words, w, 12, rng)];
  for (const x of candidates) {
    const m = shortMeaning(x);
    if (used.has(m) || m.startsWith(head)) continue; // skip near-synonyms (comply/compliance both '준수')
    used.add(m);
    distract.push({ text: m, correct: false, note: `고른 '${m}'는 ${x.word}의 뜻이에요.` });
    if (distract.length === 3) break;
  }
  return { type: "meaning", w, options: shuffle([{ text: right, correct: true }, ...distract], rng), answer: right,
    hints: [w.example.replace(/\[([^\]]+)\]/, "$1"), w.collocations.length ? `자주 쓰는 표현: ${w.collocations[0]}` : `품사: ${w.pos.split(";").map((p) => POS_KO[p]).join(", ")}`] };
}

// ── diagnosis ──
export function diagnosisSample(words, rng = Math.random) {
  const by = (t, n) => shuffle(words.filter((w) => w.tier === t), rng).slice(0, n);
  return shuffle([...by("S", 20), ...by("A", 20), ...by("B", 10), ...by("C", 10)], rng).map((w) => w.id);
}

/** results: [{id, known:boolean}] — known words get an Easy first review; tiers where ≥80% known unlock early */
export function applyDiagnosis(words, st, results, now) {
  const tally = {};
  for (const { id, known } of results) {
    const t = words[id - 1].tier;
    tally[t] ??= { k: 0, n: 0 };
    tally[t].n++;
    if (known) { tally[t].k++; st.cards[id] = review(undefined, 4, now); }
  }
  const good = (t) => tally[t] && tally[t].n >= 5 && tally[t].k / tally[t].n >= 0.8;
  for (const [t, next] of [["S", "A"], ["A", "B"], ["B", "C"]]) {
    if (good(t) && !st.unlocked.includes(next)) st.unlocked.push(next);
    else break;
  }
  st.onboarded = true;
  return tally;
}
