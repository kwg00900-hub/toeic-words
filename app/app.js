import * as E from "./engine.js";
import { BUILD } from "./version.js";

const KEY = "toeic-words-v1";
const DAY = 864e5;
const $app = document.getElementById("app");
const $island = document.getElementById("island");
const $toast = document.getElementById("toast");
const TIER_SUB = { S: "600~700점", A: "750~850점", B: "850~900점", C: "900점 이상", P1: "LC Part 1", D: "Part 5·6 빈출 표현" };

const icon = (id) => `<svg aria-hidden="true"><use href="#i-${id}"/></svg>`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const bold = (example) => esc(example).replace(/\[([^\]]+)\]/, "<b>$1</b>");
const posKo = (w) => w.pos.split(";").map((p) => E.POS_KO[p] || p).join(" · ");
const lessonMinutes = (items) => {
  const rev = items.filter((x) => !x.isNew).length;
  return Math.max(1, Math.ceil((rev * 12 + (items.length - rev) * 30) / 60));
};

let words = [];
let st;
let ui = { view: "home" };
let lesson = null;
let diag = null;

// ── theme (index.html sets it once before first paint; this keeps it in sync) ──
const THEME_KEY = "toeic-theme";
const darkQuery = matchMedia("(prefers-color-scheme: dark)");
const themePref = () => localStorage.getItem(THEME_KEY) || "system";
function applyTheme() {
  const dark = themePref() === "dark" || (themePref() === "system" && darkQuery.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.querySelector('meta[name="theme-color"]').content = dark ? "#17171c" : "#ffffff";
}
darkQuery.addEventListener("change", applyTheme);

// ── storage ──
function load() {
  const raw = localStorage.getItem(KEY);
  if (!raw) return E.freshState();
  try {
    return JSON.parse(raw);
  } catch {
    localStorage.setItem(`${KEY}-broken-${Date.now()}`, raw); // keep the unreadable copy instead of overwriting it
    setTimeout(() => toast("저장된 기록을 읽지 못해 새로 시작해요. 이전 기록은 따로 보관했어요."), 500);
    return E.freshState();
  }
}
const save = () => localStorage.setItem(KEY, JSON.stringify(st));

// ── speech ──
let voice;
function pickVoice() {
  const vs = speechSynthesis.getVoices().filter((v) => v.lang.replace("_", "-").startsWith("en-US"));
  voice = vs.find((v) => /Samantha|Ava|Allison|Google US/.test(v.name)) || vs[0];
}
if ("speechSynthesis" in window) {
  pickVoice();
  speechSynthesis.onvoiceschanged = pickVoice;
}
function speak(text, rate = 0.95) {
  if (!("speechSynthesis" in window)) return toast("이 브라우저는 음성 읽기를 지원하지 않아요.");
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "en-US";
  u.rate = rate;
  if (voice) u.voice = voice;
  speechSynthesis.speak(u);
}

// ── island + toast ──
let islandTimer, toastTimer;
function island(html, ms) {
  clearTimeout(islandTimer);
  $island.innerHTML = html;
  $island.classList.add("open");
  return new Promise((done) => {
    islandTimer = setTimeout(() => { $island.classList.remove("open"); done(); }, ms);
  });
}
const islandHtml = (ok, title, sub, extra = "") =>
  `<span style="color:var(--${ok ? "green" : "red"}500);display:flex">${icon(ok ? "check" : "x")}</span><span class="txt"><b>${esc(title)}</b><span>${esc(sub)}</span></span>${extra}`;
function toast(text, withLock = false) {
  clearTimeout(toastTimer);
  $toast.innerHTML = `${withLock ? icon("lock") : ""}<span>${esc(text)}</span>`;
  $toast.classList.add("show");
  toastTimer = setTimeout(() => $toast.classList.remove("show"), 2600);
}

// ── shared pieces ──
let lastBar = 0; // the bar is rebuilt on every render; start it at the old width so it animates to the new one
const progressBar = (done, total) => `<div class="navbar"><button class="icon-btn" aria-label="그만하기" data-act="quit">${icon("close")}</button>
  <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${done}"><div class="bar"><i style="width:${lastBar}%" data-w="${(lastBar = (done / total) * 100)}"></i></div><span>${done}/${total}</span></div></div>`;
const tabbar = (on) => `<nav class="tabbar">
  <button class="${on === "home" ? "on" : ""}" data-act="home">${icon("home")}학습</button>
  <button class="${on === "book" ? "on" : ""}" data-act="book">${icon("book")}단어장</button>
  <button class="${on === "stats" ? "on" : ""}" data-act="stats">${icon("chart")}기록</button></nav>`;

function optionsHtml(q) {
  const a = q.answered;
  return `<div class="options">${q.options.map((o, i) => {
    if (!a) return `<button class="opt" data-act="pick" data-i="${i}">${esc(o.text)}</button>`;
    const mine = i === a.i;
    const cls = o.correct ? "right" : mine ? "wrong" : "dim";
    const mark = o.correct ? icon("check") : mine ? icon("x") : "";
    const tag = o.correct ? `<span class="tag">정답</span>` : mine ? `<span class="tag">내 답</span>` : "";
    return `<button class="opt ${cls}" disabled>${mark}${esc(o.text)}${tag}</button>`;
  }).join("")}</div>`;
}

// ── 01·02 onboarding + diagnosis ──
function renderOnboard() {
  $app.innerHTML = `<div class="screen"><div class="navbar"></div><div class="body">
    <div class="top"><p class="title">아는 단어부터\n골라낼게요</p><p class="sub">이미 아는 단어는 건너뛰고, 모르는 단어만 공부해요.</p></div>
    <div class="kv"><div><span>확인할 단어</span><span>60개</span></div><div><span>예상 시간</span><span>약 3분</span></div><div><span>중간에 멈추면</span><span>그때까지만 반영돼요</span></div></div></div>
    <div class="cta"><button class="btn primary" data-act="diagStart">시작하기</button><button class="text-btn full" data-act="diagSkip">건너뛰고 처음부터 배울게요</button></div></div>`;
}

function renderDiag() {
  const w = words[diag.ids[diag.i] - 1];
  const bar = progressBar(diag.i, diag.ids.length);
  if (!diag.q) {
    $app.innerHTML = `<div class="screen">${bar}<div class="body center" style="justify-content:center">
      <p class="prompt">이 단어의 뜻을 아나요?</p><p class="word">${esc(w.word)}</p><p class="pos">${posKo(w)}</p></div>
      <div class="cta double"><button class="btn weak" data-act="diagNo">몰라요</button><button class="btn primary" data-act="diagYes">알아요</button></div></div>`;
  } else {
    $app.innerHTML = `<div class="screen">${bar}<div class="body"><p class="prompt">아는지 확인할게요. 뜻을 골라 주세요</p><p class="word">${esc(w.word)}</p>${optionsHtml(diag.q)}</div></div>`;
  }
}

function diagNext(known) {
  diag.results.push({ id: diag.ids[diag.i], known });
  diag.i++;
  diag.q = null;
  if (diag.i >= diag.ids.length) diagFinish();
  else render();
}

function diagFinish() {
  const n = diag.results.filter((r) => r.known).length;
  E.applyDiagnosis(words, st, diag.results, Date.now());
  diag = null;
  save();
  ui = { view: "home" };
  render();
  toast(n ? `아는 단어 ${n}개를 골라냈어요` : "처음부터 차근차근 배워 볼게요");
}

function diagAnswer(i) {
  const q = diag.q;
  if (q.answered) return;
  const ok = q.options[i].correct;
  q.answered = { i, ok };
  render();
  const w = words[diag.ids[diag.i] - 1];
  const shown = ok ? islandHtml(true, "알고 있네요", `${w.word} · ${q.answer}`) : islandHtml(false, `정답은 '${q.answer}'`, w.word);
  island(shown, ok ? 900 : 1500).then(() => { if (diag && diag.q === q) diagNext(ok); });
}

// ── 03 home ──
function renderHome() {
  const now = Date.now();
  const plan = E.todayPlan(words, st, now);
  const open = E.openTiers(words, st);
  const stage = ["S", "A", "B", "C"].find((t) => open.has(t) && words.some((w) => w.tier === t && !st.cards[w.id])) || "C";
  const streak = E.currentStreak(st, now);
  const card = plan.total
    ? `<div class="card"><div class="kv">
        <div style="padding-top:0"><span>복습</span><span>${plan.due}개</span></div>
        <div><span>새 단어</span><span>${plan.fresh}개</span></div>
        <div style="padding-bottom:18px"><span>예상 시간</span><span>약 ${plan.minutes}분 · 레슨 ${plan.lessons}개</span></div></div>
        <button class="btn primary" data-act="intro">${loadPause() ? "레슨 이어서 하기" : st.daily.lessons ? "이어서 학습하기" : "오늘 학습 시작"}</button></div>`
    : `<div class="card"><p style="font:500 var(--t5);color:var(--grey700);margin-bottom:16px">복습할 단어가 생기면 여기에 알려드릴게요.</p>
        <button class="btn primary" data-act="intro" data-extra="1">새 단어 ${E.LESSON_SIZE}개 더 배우기</button></div>`;
  $app.innerHTML = `<div class="screen"><div class="body">
    <div class="top" style="padding-top:20px"><p class="sub" style="margin:0 0 4px;font-size:15px">${streak ? `${streak}일째 공부하고 있어요` : "오늘부터 시작해요"}</p>
    <p class="title t3">${plan.total ? `오늘 공부할 단어 ${plan.total}개` : "오늘 할 일을 다 했어요"}</p></div>${card}
    <div class="stat"><button data-act="memory"><p>기억하고 있는 단어 ›</p><p>${E.rememberedCount(st, now).toLocaleString()}개</p></button><button data-act="book"><p>지금 단계 ›</p><p>${E.TIER_LABEL[stage]}</p></button></div>
    </div>${tabbar("home")}</div>`;
}

// ── 04 lesson intro ──
function renderIntro() {
  const items = ui.items;
  const rev = items.filter((x) => !x.isNew).length, nw = items.length - rev;
  const plan = E.todayPlan(words, st, Date.now());
  const no = st.daily.lessons + 1;
  const total = Math.max(no, st.daily.lessons + plan.lessons);
  $app.innerHTML = `<div class="screen"><div class="navbar"><button class="icon-btn" aria-label="뒤로" data-act="home">${icon("back")}</button></div>
    <div class="body"><div class="top"><span class="badge blue">레슨 ${no} / ${total}</span><p class="title">${ui.resume ? `남은 단어 ${items.length}개를\n이어서 풀어요` : `단어 ${items.length}개를\n익혀요`}</p>
    <p class="sub">${ui.resume ? "멈춘 곳부터 이어서 해요." : rev && nw ? "쉬운 복습 단어부터 시작해요." : rev ? "복습만 있는 레슨이에요." : "새 단어를 하나씩 소개할게요."}</p></div>
    <div class="kv"><div><span>복습</span><span>${rev}개</span></div><div><span>새 단어</span><span>${nw}개</span></div><div><span>예상 시간</span><span>약 ${lessonMinutes(items)}분</span></div></div></div>
    <div class="cta"><button class="btn primary" data-act="start">${ui.resume ? "이어서 하기" : "시작하기"}</button></div></div>`;
}

// ── 05~09 lesson player ──
function startLesson(items) {
  const steps = [];
  for (const it of items) {
    if (it.isNew) steps.push({ kind: "intro", id: it.id });
    steps.push({ kind: "q", id: it.id, type: it.type });
  }
  lastBar = 0;
  lesson = { steps, i: 0, total: items.length, solved: new Set(), first: new Map(), claim: new Set(),
    isNew: new Set(items.filter((x) => x.isNew).map((x) => x.id)), cur: null, started: Date.now() };
  prepStep();
  render();
}

// correct-answer combo carries across lessons and app launches; only a wrong answer resets it
let combo = +localStorage.getItem("toeic-combo") || 0;
const setCombo = (n) => { combo = n; localStorage.setItem("toeic-combo", n); };

// An unfinished lesson is kept (same day only) so quitting or closing the app resumes it instead of building a new one.
const PAUSE_KEY = "toeic-lesson";
function savePause() {
  const from = lesson.i + (lesson.cur?.answered ? 1 : 0);
  if (from >= lesson.steps.length) return localStorage.removeItem(PAUSE_KEY);
  localStorage.setItem(PAUSE_KEY, JSON.stringify({ day: E.dayKey(Date.now()), steps: lesson.steps.slice(from), total: lesson.total,
    solved: [...lesson.solved], first: [...lesson.first], claim: [...lesson.claim], isNew: [...lesson.isNew], ms: Date.now() - lesson.started }));
}
function loadPause() {
  try {
    const p = JSON.parse(localStorage.getItem(PAUSE_KEY));
    if (p?.day === E.dayKey(Date.now()) && p.steps?.length && p.steps.every((x) => words[x.id - 1])) return p;
  } catch {}
  localStorage.removeItem(PAUSE_KEY);
  return null;
}
function resumeLesson(p) {
  lastBar = 0;
  lesson = { steps: p.steps, i: 0, total: p.total, solved: new Set(p.solved), first: new Map(p.first), claim: new Set(p.claim),
    isNew: new Set(p.isNew), cur: null, started: Date.now() - p.ms };
  prepStep();
  render();
}

function prepStep() {
  const s = lesson.steps[lesson.i];
  lesson.cur = s.kind === "q"
    ? { ...E.makeQuestion(words, words[s.id - 1], s.type), t0: performance.now(), hinted: false, hintsShown: 0, answered: null, played: false }
    : { showDerivs: false };
  savePause();
}

function introHtml(w, bar) {
  const c = lesson.cur;
  const derivs = !w.derivatives.length ? ""
    : c.showDerivs ? `<div class="chips">${w.derivatives.map((d) => `<span>${esc(d)}</span>`).join("")}</div>`
    : `<button class="text-btn" data-act="derivs">파생어 보기 ›</button>`;
  return `<div class="screen">${bar}<div class="body">
    <span class="badge green" style="margin-top:16px">새 단어</span>
    <div style="display:flex;align-items:center;gap:6px"><p class="word">${esc(w.word)}</p>
      <button class="icon-btn" style="color:var(--blue500)" aria-label="발음 듣기" data-act="sayWord">${icon("speaker")}</button></div>
    <p style="font:700 ${w.meaning.length > 16 ? "var(--t4)" : "var(--t3)"};margin-top:12px">${esc(w.meaning)}</p>
    <p class="pos" style="margin-top:2px">${posKo(w)}</p>
    <div class="divider"></div>
    <p class="ex">${bold(w.example)}</p>
    ${w.collocations.length ? `<p class="pos" style="margin-top:12px">자주 쓰는 표현 · ${esc(w.collocations.join(", "))}</p>` : ""}
    ${derivs}</div>
    <div class="cta"><button class="btn primary" data-act="next">문제로 확인하기</button><button class="text-btn full" data-act="claim">이미 아는 단어예요</button></div></div>`;
}

function sheetHtml(w, q) {
  const chosen = q.options[q.answered.i];
  const ex = `<p class="ex" style="font-size:15px;line-height:22px">${bold(w.example)}</p>`;
  const body = (chosen.note ? `<p>${esc(chosen.note)}</p>` : "")
    + (q.type === "meaning" ? `<p><b>${esc(w.word)}</b> ${esc(w.meaning)}</p>${ex}` : `${ex}<p><b>${esc(w.word)}</b> ${esc(E.shortMeaning(w))}</p>`);
  return `<div class="sheet-wrap"><div class="sheet" role="dialog" aria-label="오답 해설">
    <p class="fb-head">${icon("x")}<span>${q.type === "listen" ? "들린 단어는" : "정답은"} '${esc(q.answer)}'예요</span></p>
    <div class="fb-body">${body}</div>
    ${q.type === "listen" ? `<button class="text-btn" data-act="play">${icon("speaker")}다시 듣기</button>` : ""}
    <p class="fb-note">이 단어는 레슨이 끝나기 전에 한 번 더 나와요.</p>
    <button class="btn primary" data-act="next">다음</button></div></div>`;
}

function renderLesson() {
  const s = lesson.steps[lesson.i];
  const w = words[s.id - 1];
  const bar = progressBar(lesson.solved.size, lesson.total);
  if (s.kind === "intro") { $app.innerHTML = introHtml(w, bar); return; }
  const q = lesson.cur;
  const main = q.type === "meaning"
    ? `<p class="prompt">뜻을 골라 주세요</p><p class="word">${esc(w.word)}</p>`
    : q.type === "blank"
    ? `<p class="prompt">빈칸에 알맞은 단어를 골라 주세요</p><p class="sentence">${esc(q.sentence)}</p>`
    : `<p class="prompt center">문장을 듣고, 들린 단어를 골라 주세요</p>
       <button class="big-speaker" data-act="play" aria-label="문장 다시 듣기">${icon("speaker")}</button>
       <button class="text-btn center" data-act="slow">천천히 듣기</button>`;
  const hints = (q.hints || []).slice(0, q.hintsShown).map((h, k) => `<div class="hint"><em>힌트 ${k + 1}</em>${esc(h)}</div>`).join("");
  const hintBtn = q.hints && !q.answered && q.hintsShown < q.hints.length
    ? `<button class="text-btn center" style="margin-top:8px" data-act="hint">${icon("bulb")}${q.hintsShown ? "힌트 더 보기" : "힌트 보기"}</button>` : "";
  const muteBtn = q.type === "listen" && !q.answered ? `<button class="text-btn center" data-act="noAudio">지금 들을 수 없어요</button>` : "";
  $app.innerHTML = `<div class="screen">${bar}<div class="body">${main}${hints}${optionsHtml(q)}${hintBtn}${muteBtn}</div></div>${q.answered && !q.answered.ok ? sheetHtml(w, q) : ""}`;
  if (q.type === "listen" && !q.played) { q.played = true; speak(q.audio); }
}

function lessonAnswer(i) {
  const q = lesson.cur;
  if (q.answered) return;
  const id = lesson.steps[lesson.i].id;
  const ok = q.options[i].correct;
  q.answered = { i, ok };
  if (!lesson.first.has(id)) { // only the first attempt in a lesson is scheduled
    const now = Date.now();
    lesson.first.set(id, ok);
    E.logAnswer(st, now, ok);
    let grade = E.gradeFor({ correct: ok, ms: performance.now() - q.t0, hinted: q.hinted, type: q.type });
    if (ok && lesson.claim.has(id)) grade = 4;
    st.cards[id] = E.review(st.cards[id], grade, now);
    if (lesson.isNew.has(id)) { E.rollDay(st, now); st.daily.newIds.push(id); }
    save();
  }
  if (ok) {
    lesson.solved.add(id);
    setCombo(combo + 1);
    render();
    const w = words[id - 1];
    const extra = combo >= 2 ? `<span class="streak">${combo}연속</span>` : "";
    island(islandHtml(true, "정답이에요", `${w.word} · ${E.shortMeaning(w)}`, extra), 900).then(() => { if (lesson && lesson.cur === q) act.next(); });
  } else {
    setCombo(0);
    lesson.steps.splice(Math.min(lesson.i + 4, lesson.steps.length), 0, { kind: "q", id, type: "meaning" });
    render();
  }
  savePause();
}

function finishLessonUI() {
  localStorage.removeItem(PAUSE_KEY);
  E.finishLesson(st, Date.now());
  E.logLesson(st, Date.now(), Date.now() - lesson.started);
  save();
  const wrong = [...lesson.first].filter(([, ok]) => !ok).map(([id]) => id);
  ui = { view: "result", total: lesson.total, ok: lesson.total - wrong.length, wrong, no: st.daily.lessons };
  lesson = null;
  render();
}

// ── 10 result ──
function dueText(due) {
  const days = Math.round((due - E.startOfDay(Date.now())) / DAY);
  return days <= 1 ? "내일 다시 나와요" : `${days}일 뒤 다시 나와요`;
}

function renderResult() {
  const now = Date.now();
  const next = E.buildLesson(words, st, now);
  const plan = E.todayPlan(words, st, now);
  const list = ui.wrong.map((id) => {
    const w = words[id - 1];
    return `<div class="row"><div class="main"><p>${esc(w.word)}</p><p>${esc(E.shortMeaning(w))} · ${dueText(st.cards[id].due)}</p></div></div>`;
  }).join("");
  $app.innerHTML = `<div class="screen"><div class="navbar"></div><div class="body">
    <div class="top"><span class="badge blue">레슨 ${ui.no} / ${ui.no + plan.lessons} 완료</span>
    <p class="score"><span data-count="${ui.ok}">0</span><small> / ${ui.total}</small></p><p class="sub">${ui.total}개 중 ${ui.ok}개를 한 번에 맞혔어요.</p></div>
    <p class="section-label">${ui.wrong.length ? `다시 볼 단어 ${ui.wrong.length}개` : "틀린 단어 없이 끝냈어요."}</p>${list}</div>
    <div class="cta">${next.length
      ? `<button class="btn primary" data-act="intro">다음 레슨 · 약 ${lessonMinutes(next)}분</button><button class="text-btn full" data-act="home">오늘은 여기까지 할게요</button>`
      : `<button class="btn primary" data-act="home">홈으로</button>`}</div></div>`;
}

// ── 11 word book ──
function renderBook() {
  const open = E.openTiers(words, st);
  const rows = E.TIERS.map((t) => {
    const p = E.tierProgress(words, st, t);
    const pct = Math.floor(p.ratio * 100);
    const row = (main, state) => `<button class="row" data-act="tier" data-t="${t}"><div class="main">${main}</div>${state}<span class="chev" aria-hidden="true">›</span></button>`;
    if (!open.has(t)) {
      return row(`<p style="color:var(--grey500)">${E.TIER_LABEL[t]}</p><p>${E.unlockRule[t]}</p>`, `<span class="state locked">${icon("lock")}잠김</span>`);
    }
    if (p.done === p.total) {
      return row(`<p>${E.TIER_LABEL[t]}</p><p>${p.total}개 · ${TIER_SUB[t]}</p>`, `<span class="state ok">${icon("check")}완료</span>`);
    }
    return row(`<p>${E.TIER_LABEL[t]}</p><p>${p.total}개 · ${TIER_SUB[t]} · ${p.done}개 익힘</p><div class="mini-bar"><i style="width:${pct}%"></i></div>`,
      `<span class="state doing">${icon("dot")}${pct}%</span>`);
  }).join("");
  $app.innerHTML = `<div class="screen"><div class="body"><div class="top" style="padding-top:20px"><p class="title t3">단어장</p></div>${rows}
    </div>${tabbar("book")}</div>`;
}

// ── word lists: tier list (from 단어장) and remembered words (from 홈) ──
function nextReview(due) {
  const days = Math.round((due - E.startOfDay(Date.now())) / DAY);
  return days <= 0 ? "오늘 복습" : days === 1 ? "내일 복습" : `${days}일 뒤 복습`;
}

/** one word row; tapping it opens example, collocations, derivatives and pronunciation in place */
function wordRow(w, sub, right) {
  const open = ui.open === w.id;
  const detail = !open ? "" : `<div class="word-detail">
    <p class="ex">${bold(w.example)}</p>
    ${w.collocations.length ? `<p class="pos" style="margin-top:8px">자주 쓰는 표현 · ${esc(w.collocations.join(", "))}</p>` : ""}
    ${w.derivatives.length ? `<div class="chips">${w.derivatives.map((d) => `<span>${esc(d)}</span>`).join("")}</div>` : ""}
    <button class="text-btn blue" data-act="sayId" data-id="${w.id}">${icon("speaker")}발음 듣기</button></div>`;
  return `<div class="word-item"><button class="row" data-act="toggle" data-id="${w.id}" aria-expanded="${open}">
    <div class="main"><p>${esc(w.word)}</p><p>${esc(sub)}</p></div>${right}</button>${detail}</div>`;
}

function backBar(to) {
  return `<div class="navbar"><button class="icon-btn" aria-label="뒤로" data-act="${to}">${icon("back")}</button></div>`;
}

function renderWords() {
  const t = ui.tier;
  const p = E.tierProgress(words, st, t);
  const locked = !E.openTiers(words, st).has(t);
  const list = words.filter((w) => w.tier === t).map((w) => {
    const c = st.cards[w.id];
    const state = !c ? `<span class="state locked">새 단어</span>`
      : c.s >= 3 ? `<span class="state ok">${icon("check")}익힘</span>`
      : `<span class="state doing">${icon("dot")}익히는 중</span>`;
    return wordRow(w, w.meaning, state);
  }).join("");
  $app.innerHTML = `<div class="screen">${backBar("book")}<div class="body">
    <div class="top" style="padding-top:8px"><p class="title t3">${E.TIER_LABEL[t]}</p><p class="sub">${p.total}개 중 ${p.done}개 익힘 · ${TIER_SUB[t]}</p></div>
    ${locked ? `<div class="hint" style="margin:0 0 8px;display:flex;gap:8px;align-items:center;background:var(--grey100)"><span style="width:18px;height:18px;display:flex;color:var(--grey500)">${icon("lock")}</span>학습은 ${E.unlockRule[t].replace("열려요", "열려요. 목록은 미리 볼 수 있어요.")}</div>` : ""}
    ${list}</div></div>`;
}

function renderMemory() {
  const now = Date.now();
  const studied = Object.entries(st.cards).map(([id, c]) => ({ w: words[id - 1], c, r: E.retrievability(c, now) }))
    .sort((a, b) => a.r - b.r);
  const list = studied.map(({ w, c, r }) => {
    const pct = Math.round(r * 100);
    return wordRow(w, `${E.shortMeaning(w)} · ${nextReview(c.due)}`,
      `<span class="state" style="color:${pct < 80 ? "var(--red600)" : "var(--grey700)"}">${pct}%</span>`);
  }).join("");
  $app.innerHTML = `<div class="screen">${backBar("home")}<div class="body">
    <div class="top" style="padding-top:8px"><p class="sub" style="margin:0 0 4px;font-size:15px">기억하고 있는 단어</p>
    <p class="score" style="font-size:40px;line-height:48px">${E.rememberedCount(st, now).toLocaleString()}<small>개</small></p>
    <p class="sub">공부한 단어 ${studied.length.toLocaleString()}개를 지금 떠올릴 확률로 계산했어요.</p></div>
    ${studied.length ? `<p class="section-label">잊기 쉬운 단어부터 · 오른쪽 숫자는 떠올릴 확률</p>${list}`
      : `<p class="sub">아직 공부한 단어가 없어요. 첫 레슨을 끝내면 여기에 쌓여요.</p>`}</div></div>`;
}

// ── 기록 tab ──
function renderStats() {
  const now = Date.now();
  const S = E.stats(words, st, now);
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  const max = Math.max(1, ...S.last7.map((d) => d.answers));
  const level = (n) => (n === 0 ? 0 : n < 10 ? 1 : n < 30 ? 2 : 3);
  const cal = S.calendar.map((c) => `<span class="cal-cell l${c.future ? "f" : level(c.answers)}${c.today ? " today" : ""}"
      aria-label="${c.month}월 ${c.date}일 ${c.future ? "" : `${c.answers}문제`}">${c.date === 1 ? `${c.month}/1` : ""}</span>`).join("");
  const bars = S.last7.map((d) => `<div class="bar-col"><span class="bar-num">${d.answers || ""}</span>
      <div class="bar-track"><i style="height:${(d.answers / max) * 100}%"></i></div>
      <span class="bar-label${d.key === E.dayKey(now) ? " today" : ""}">${d.label}</span></div>`).join("");
  const hard = S.hard.map(({ id, miss }) => wordRow(words[id - 1], `${E.shortMeaning(words[id - 1])}`, `<span class="state" style="color:var(--red600)">${miss}번 틀림</span>`)).join("");
  const empty = !S.studyDays;
  $app.innerHTML = `<div class="screen"><div class="body">
    <div class="top" style="padding-top:20px"><p class="title t3">기록</p></div>
    <div class="stat" style="margin-top:0"><div><p>연속 학습</p><p>${S.streak}일</p></div><div><p>최근 7일 공부 시간</p><p>${Math.round(S.week.ms / 60e3)}분</p></div></div>
    <div class="stat"><div><p>최근 7일 정답률</p><p>${S.week.answers ? `${pct(S.week.correct, S.week.answers)}%` : "–"}</p></div><div><p>익힌 단어</p><p>${S.learned.toLocaleString()}개</p></div></div>
    ${empty ? `<p class="sub" style="margin-top:28px">아직 기록이 없어요. 레슨을 끝내면 여기에 쌓여요.</p>` : `
    <p class="section-label" style="margin-top:32px">최근 7일 푼 문제</p>
    <div class="bars">${bars}</div>
    <p class="section-label" style="margin-top:32px">학습 달력 · 진할수록 많이 푼 날</p>
    <div class="cal-head">${"일월화수목금토".split("").map((d) => `<span>${d}</span>`).join("")}</div>
    <div class="cal">${cal}</div>
    <p class="pos" style="margin-top:8px">공부한 날 ${S.studyDays}일 · 공부한 단어 ${S.studied.toLocaleString()}개</p>`}
    ${hard ? `<p class="section-label" style="margin-top:32px">자주 틀리는 단어</p>${hard}` : ""}
    <p class="section-label" style="margin-top:32px">화면 모드</p>
    <div class="seg" role="radiogroup" aria-label="화면 모드">${[["system", "시스템 설정"], ["light", "라이트"], ["dark", "다크"]].map(([v, label]) =>
      `<button role="radio" aria-checked="${themePref() === v}" class="${themePref() === v ? "on" : ""}" data-act="theme" data-v="${v}">${label}</button>`).join("")}</div>
    <p class="section-label" style="margin-top:32px">학습 기록 백업</p>
    <button class="row" data-act="exportData"><div class="main"><p>기록 내보내기</p><p>파일로 저장해 두면 앱을 지우거나 폰을 바꿔도 되살릴 수 있어요</p></div></button>
    <button class="row" data-act="importData"><div class="main"><p>기록 불러오기</p><p>내보낸 파일로 지금 기록을 바꿔요</p></div></button>
    <input type="file" id="importFile" accept="application/json,.json" hidden>
    <p class="pos center" style="margin:32px 0 16px">버전 ${BUILD} 배포</p>
    </div>${tabbar("stats")}</div>`;
}

// ── backup ──
async function exportData() {
  const name = `toeic-words-${E.dayKey(Date.now())}.json`;
  const blob = new Blob([JSON.stringify(st)], { type: "application/json" });
  const file = new File([blob], name, { type: "application/json" });
  if (navigator.canShare?.({ files: [file] })) { // iOS: share sheet → "파일에 저장"
    try {
      await navigator.share({ files: [file], title: name });
      return toast("기록을 내보냈어요");
    } catch (e) {
      if (e.name === "AbortError") return;
    }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast("기록 파일을 저장했어요");
}

/** imported file is untrusted: accept only a well-formed state for this word list */
function parseBackup(text) {
  let x;
  try { x = JSON.parse(text); } catch { return null; }
  if (!x || typeof x !== "object" || !x.cards || typeof x.cards !== "object" || Array.isArray(x.cards)) return null;
  const okCard = ([id, c]) => /^\d+$/.test(id) && +id >= 1 && +id <= words.length
    && ["s", "d", "due", "last", "reps", "lapses"].every((k) => Number.isFinite(c?.[k]));
  if (!Object.entries(x.cards).every(okCard)) return null;
  const fresh = E.freshState();
  return {
    ...fresh,
    cards: x.cards,
    onboarded: true,
    unlocked: Array.isArray(x.unlocked) ? x.unlocked.filter((t) => ["A", "B", "C"].includes(t)) : [],
    daily: Array.isArray(x.daily?.newIds) && x.daily.newIds.every(Number.isInteger) && typeof x.daily.date === "string" ? x.daily : fresh.daily,
    streak: typeof x.streak?.last === "string" && Number.isInteger(x.streak?.count) ? x.streak : fresh.streak,
    history: Object.fromEntries(Object.entries(x.history && typeof x.history === "object" ? x.history : {})
      .filter(([k, d]) => /^\d{4}-\d{2}-\d{2}$/.test(k) && ["answers", "correct", "lessons", "ms"].every((f) => Number.isFinite(d?.[f])))),
  };
}

async function importData(file) {
  const next = parseBackup(await file.text());
  if (!next) return toast("이 파일은 토익 단어 기록이 아니에요");
  const now = Object.keys(st.cards).length, n = Object.keys(next.cards).length;
  if (!confirm(`지금 기록(단어 ${now}개)을 파일의 기록(단어 ${n}개)으로 바꿀까요?`)) return;
  localStorage.setItem(`${KEY}-before-import-${Date.now()}`, JSON.stringify(st)); // keep the replaced record
  localStorage.removeItem(PAUSE_KEY);
  st = next;
  save();
  render();
  toast(`단어 ${n}개의 기록을 불러왔어요`);
}

// ── actions ──
const act = {
  diagStart: () => { diag = { ids: E.diagnosisSample(words), i: 0, results: [], q: null }; render(); },
  diagSkip: () => { st.onboarded = true; save(); render(); },
  diagNo: () => diagNext(false),
  diagYes: () => { diag.q = { ...E.makeQuestion(words, words[diag.ids[diag.i] - 1], "meaning"), answered: null }; render(); },
  pick: ({ i }) => (diag ? diagAnswer(+i) : lessonAnswer(+i)),
  quit: () => {
    if (diag) return diagFinish();
    lesson = null;
    ui = { view: "home" };
    render();
    toast("멈춘 곳부터 이어서 할 수 있어요");
  },
  home: () => { lesson = null; ui = { view: "home" }; render(); },
  book: () => { ui = { view: "book" }; render(); },
  stats: () => { ui = { view: "stats", open: null }; render(); },
  tier: ({ t }) => { ui = { view: "words", tier: t, open: null }; render(); },
  memory: () => { ui = { view: "memory", open: null }; render(); },
  toggle: ({ id }) => { ui.open = ui.open === +id ? null : +id; render(); },
  sayId: ({ id }) => speak(words[id - 1].word),
  intro: ({ extra }) => {
    const pause = loadPause();
    if (pause) {
      const qs = pause.steps.filter((x) => x.kind === "q").map((x) => x.id);
      const left = qs.filter((id) => !pause.solved.includes(id));
      const ids = [...new Set(left.length ? left : qs)];
      ui = { view: "intro", resume: pause, items: ids.map((id) => ({ id, isNew: pause.isNew.includes(id) })) };
      return render();
    }
    const items = E.buildLesson(words, st, Date.now(), { extraNew: extra === "1" });
    if (!items.length) return toast("지금은 새로 배울 단어가 없어요");
    ui = { view: "intro", items };
    render();
  },
  start: () => (ui.resume ? resumeLesson(ui.resume) : startLesson(ui.items)),
  next: () => {
    lesson.i++;
    if (lesson.i >= lesson.steps.length) return finishLessonUI();
    prepStep();
    render();
  },
  claim: () => { lesson.claim.add(lesson.steps[lesson.i].id); act.next(); },
  derivs: () => { lesson.cur.showDerivs = true; render(); },
  sayWord: () => speak(words[lesson.steps[lesson.i].id - 1].word),
  hint: () => { lesson.cur.hintsShown++; lesson.cur.hinted = true; render(); },
  play: () => speak(lesson.cur.audio),
  noAudio: () => { // this lesson only: remaining listen questions become text questions, no penalty
    speechSynthesis.cancel();
    for (const s of lesson.steps.slice(lesson.i)) if (s.type === "listen") s.type = words[s.id - 1].word.includes(" ") ? "meaning" : "blank";
    prepStep();
    render();
  },
  slow: () => { lesson.cur.hinted = true; speak(lesson.cur.audio, 0.7); },
  exportData,
  theme: ({ v }) => { localStorage.setItem(THEME_KEY, v); applyTheme(); render(); },
  importData: () => document.getElementById("importFile").click(),
};

$app.addEventListener("change", (e) => {
  if (e.target.id === "importFile" && e.target.files[0]) importData(e.target.files[0]);
});

$app.addEventListener("click", (e) => {
  const b = e.target.closest("[data-act]");
  if (b && !b.disabled) act[b.dataset.act]?.(b.dataset);
});

// keyboard: 1~4 pick, Enter = primary button (desktop convenience)
document.addEventListener("keydown", (e) => {
  if (/^[1-4]$/.test(e.key)) document.querySelectorAll('[data-act="pick"]')[+e.key - 1]?.click();
  else if (e.key === "Enter") $app.querySelector(".btn.primary")?.click();
});

// a new day may have started while the app sat in the background
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && !lesson && !diag && ["home", "book", "stats"].includes(ui.view)) render();
});

// ── screen transitions: deeper screen slides in from the right, going back slides out, tabs fade up, questions glide ──
const DEPTH = { home: 0, book: 0, stats: 0, memory: 1, words: 1, intro: 1, lesson: 2, result: 3 };
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
let lastScreen = null;
function render() {
  const [name, sub] = diag ? ["diag", diag.i] : !st.onboarded ? ["onboard", 0] : lesson ? ["lesson", lesson.i] : [ui.view, ui.tier || ""];
  const id = `${name}:${sub}`;
  const prev = lastScreen;
  lastScreen = { name, id };
  if (gestureEnter) { // a swipe already moved the old screen away; just bring the new one in from the matching side
    draw(true);
    $app.querySelector(gestureEnter.sel)?.classList.add(gestureEnter.cls);
    gestureEnter = null;
    return;
  }
  if (!prev || prev.id === id || reduceMotion.matches) return draw(prev?.id !== id);
  const d0 = DEPTH[prev.name] ?? 1, d1 = DEPTH[name] ?? 1;
  const nav = prev.name === name ? "next" : d0 === 0 && d1 === 0 ? "tab" : d1 > d0 ? "push" : "back";
  // iOS Safari misplaces View Transition snapshots (screen lands off by the safe area, then jumps), so slide real DOM instead
  const old = nav === "tab" ? null : $app.querySelector(".screen");
  const ghost = old?.cloneNode(true), top = old?.offsetTop, scroll = old?.querySelector(".body")?.scrollTop;
  draw(true);
  $app.querySelector(".screen")?.classList.add(`enter-${nav}`);
  if (!ghost) return;
  ghost.classList.add("ghost", `leave-${nav}`);
  ghost.classList.remove("fresh", "enter-push", "enter-back", "enter-next", "enter-tab");
  ghost.setAttribute("aria-hidden", "true");
  ghost.inert = true;
  ghost.style.top = `${top}px`;
  $app.append(ghost); // after the live screen so $app.querySelector(".screen") keeps finding the real one
  const b = ghost.querySelector(".body");
  if (b) b.scrollTop = scroll;
  ghost.addEventListener("animationend", (e) => e.target === ghost && ghost.remove());
}

// ── swipe gestures: drag from the left edge to go back; drag sideways on a tab to move between tabs ──
const TABS = ["home", "book", "stats"];
let g = null, gestureEnter = null;
$app.addEventListener("touchstart", (e) => {
  g = null;
  if (lesson || diag || !st.onboarded || e.touches.length > 1 || document.querySelector(".sheet")) return;
  const t = e.touches[0];
  const back = $app.querySelector('.navbar [aria-label="뒤로"]');
  const tab = TABS.indexOf(ui.view);
  const mode = back && t.clientX < 32 ? "back" : tab >= 0 ? "tab" : null;
  if (!mode) return;
  const el = mode === "back" ? $app.querySelector(".screen") : $app.querySelector(".screen > .body");
  g = { mode, back, tab, el, x0: t.clientX, y0: t.clientY, axis: mode === "back" ? "x" : null, dx: 0, lx: t.clientX, lt: e.timeStamp, v: 0 };
}, { passive: true });
$app.addEventListener("touchmove", (e) => {
  if (!g) return;
  const t = e.touches[0], dx = t.clientX - g.x0, dy = t.clientY - g.y0;
  if (!g.axis) {
    if (Math.hypot(dx, dy) < 10) return;
    g.axis = Math.abs(dx) > Math.abs(dy) * 1.2 ? "x" : "y";
  }
  if (g.axis === "y") return void (g = null);
  e.preventDefault();
  const edge = g.mode === "back" ? dx < 0 : (dx > 0 && g.tab === 0) || (dx < 0 && g.tab === TABS.length - 1);
  g.dx = g.mode === "back" ? Math.max(0, dx) : edge ? dx * 0.25 : dx; // rubber band where there is nowhere to go
  g.blocked = edge;
  if (e.timeStamp > g.lt) { g.v = (t.clientX - g.lx) / (e.timeStamp - g.lt); g.lx = t.clientX; g.lt = e.timeStamp; }
  g.el.style.transition = "none";
  g.el.style.transform = `translateX(${g.dx}px)`;
  if (g.mode === "back") g.el.style.boxShadow = "-12px 0 32px rgba(0,0,0,.18)";
}, { passive: false });
const endSwipe = () => {
  if (!g || g.axis !== "x") return void (g = null);
  const { el, dx, v, mode } = g, w = innerWidth;
  const go = !g.blocked && (Math.abs(dx) > w * 0.3 || (Math.abs(v) > 0.4 && Math.sign(v) === Math.sign(dx))) && dx !== 0;
  const done = g;
  g = null;
  if (!go) { // spring back
    el.style.transition = "transform .45s cubic-bezier(.2,1.5,.4,1)";
    el.style.transform = "";
    el.addEventListener("transitionend", () => { el.style.boxShadow = ""; }, { once: true });
    return;
  }
  el.style.transition = "transform .18s cubic-bezier(.3,0,.6,1)";
  el.style.transform = `translateX(${Math.sign(dx) * w}px)`;
  setTimeout(() => {
    if (mode === "back") {
      gestureEnter = { sel: ".screen", cls: "enter-under" };
      done.back.click();
    } else {
      gestureEnter = { sel: ".screen > .body", cls: dx < 0 ? "enter-from-right" : "enter-from-left" };
      act[TABS[done.tab + (dx < 0 ? 1 : -1)]]();
    }
  }, 170);
};
$app.addEventListener("touchend", endSwipe);
$app.addEventListener("touchcancel", endSwipe);

function countUp(el) {
  const end = +el.dataset.count, t0 = performance.now();
  const tick = (t) => {
    const k = Math.min(1, (t - t0) / 700);
    el.textContent = Math.round(end * (1 - (1 - k) ** 3));
    if (k < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function draw(fresh) {
  // toasts sit above the tab bar; elsewhere they would cover the bottom CTA
  if (diag || lesson || !["home", "book", "stats"].includes(ui.view) || !st.onboarded) $toast.classList.remove("show");
  // keep the list where it was when re-rendering the same screen (e.g. opening a word)
  const key = diag || lesson ? null : `${ui.view}:${ui.tier || ""}`;
  const keep = key && key === lastKey ? $app.querySelector(".body")?.scrollTop : 0;
  lastKey = key;
  if (diag) renderDiag();
  else if (!st.onboarded) renderOnboard();
  else if (lesson) renderLesson();
  else ({ intro: renderIntro, result: renderResult, book: renderBook, words: renderWords, memory: renderMemory, stats: renderStats }[ui.view] || renderHome)();
  if (keep) $app.querySelector(".body").scrollTop = keep;
  if (fresh) $app.querySelector(".screen")?.classList.add("fresh"); // entrance animations run once per screen, not on every re-render
  $app.querySelectorAll("[data-w]").forEach((el) => { el.offsetWidth; el.style.width = `${el.dataset.w}%`; });
  $app.querySelectorAll("[data-count]").forEach(!fresh || reduceMotion.matches ? (el) => { el.textContent = el.dataset.count; } : countUp);
}

// iOS Safari only shows :active press states when a touch listener exists
document.addEventListener("touchstart", () => {}, { passive: true });
let lastKey = null;

async function init() {
  st = load();
  try {
    const res = await fetch("../data/words.json");
    if (!res.ok) throw new Error(res.status);
    words = await res.json();
  } catch {
    $app.innerHTML = `<div class="screen"><div class="body"><div class="top"><p class="title t3">단어 목록을 불러오지 못했어요</p><p class="sub">연결을 확인하고 다시 열어 주세요.</p></div></div></div>`;
    return;
  }
  E.rollDay(st, Date.now());
  render();
}
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {}); // offline is a bonus; app works without it
init();
