/* ================= KET 闯关 · 核心逻辑 ================= */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

let WORDS = [];              // 词库
let DB = null;               // 进度库
let session = null;          // 当前答题会话
let saveTimer = null;

/* ---------- 日期工具 ---------- */
const pad = n => String(n).padStart(2, "0");
function dateStr(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function addDays(s, n) {
  const [y, m, d] = s.split("-").map(Number);
  const t = new Date(y, m - 1, d + n);
  return dateStr(t);
}
const today = () => dateStr();

/* ---------- 存储 ---------- */
const KEY = "ket_v2";
function freshDB() {
  return {
    v: 2,
    states: {},
    days: {},
    profile: {
      streak: 0, longest: 0, lastActive: null, totalXp: 0,
      dailyNew: 10, reviewCap: 80, autoAudio: true,
      sfx: true, voice: true, cardSpeech: true, theme: "auto", specialDone: {}, specialStats: {},
      freezes: 1, freezeUsedDate: null, xpBoostUntil: 0, streakCelebratedDate: null,
      boostDate: null, league: { weekKey: "", tier: 0 }, created: today(),
    },
  };
}
function loadDB() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const db = Object.assign(freshDB(), JSON.parse(raw));
      // 旧版本进度补齐新增设置项
      const defP = freshDB().profile;
      db.profile = Object.assign(defP, db.profile || {});
      if (db.profile.freezes == null) db.profile.freezes = 1;
      db.profile.league = Object.assign({ weekKey: "", tier: 0 }, db.profile.league || {});
      return db;
    }
  } catch (e) { console.warn("读取进度失败", e); }
  return freshDB();
}
function save(now = false) {
  if (saveTimer) clearTimeout(saveTimer);
  if (now) { localStorage.setItem(KEY, JSON.stringify(DB)); saveTimer = null; return; }
  saveTimer = setTimeout(() => { localStorage.setItem(KEY, JSON.stringify(DB)); saveTimer = null; }, 400);
}

/* ---------- 单词状态 ---------- */
function stateOf(id) {
  if (!DB.states[id]) {
    DB.states[id] = { ease: 2.5, interval: 0, due: "", reps: 0, lapses: 0, wrong: 0, wrongBy: {}, status: "new", firstSeen: "", lastSeen: "" };
  }
  return DB.states[id];
}
const isLearned = id => !!DB.states[id] && DB.states[id].status !== "new";

/** SM-2 变体：q=0 忘了 / 1 一般 / 2 秒答 */
function gradeWord(id, q, noAdvance = false) {
  const s = stateOf(id);
  const t = today();
  if (!s.firstSeen) s.firstSeen = t;
  s.lastSeen = t;
  if (q === 0) {
    s.lapses += 1;
    s.manual = false;                  // 答错后取消「完全掌握」标记，让它重新进入复习
    s.wrong = 2;                       // 进错词本，需答对两次移出
    s.ease = Math.max(1.3, s.ease - 0.2);
    s.interval = 1;
    s.reps = 0;
    s.status = "learning";
    s.due = addDays(t, 1);
  } else if (noAdvance) {
    // 特殊关里提前练到「还没到期」的词：只记正确，不推进间隔，避免打乱遗忘曲线
    if (s.wrong > 0) s.wrong -= 1;
    if (s.status === "new") { s.status = "review"; s.due = addDays(t, 1); }
  } else {
    if (s.wrong > 0) s.wrong -= 1;
    s.reps += 1;
    if (s.interval < 1) s.interval = q === 2 ? 2 : 1;
    else s.interval = Math.min(180, Math.round(s.interval * s.ease * (q === 2 ? 1.3 : 1)));
    if (q === 2) s.ease = Math.min(3.0, s.ease + 0.05);
    s.status = s.interval >= 21 && s.reps >= 3 ? "mastered" : "review";
    s.due = addDays(t, Math.max(1, s.interval));
  }
  return s;
}

function recordWrong(id, kind) {
  const s = stateOf(id);
  s.wrongBy = s.wrongBy || {};
  const map = { spell: "spell", listen: "listen", reveal: "recall", pronounce: "pronounce" };
  const key = map[kind] || "meaning";
  s.wrongBy[key] = (s.wrongBy[key] || 0) + 1;
  if (key === "pronounce") s.wrong = Math.max(s.wrong || 0, 2); // 发音错也要进错词本
}
function dueWords() {
  const t = today();
  return WORDS.filter(w => {
    const s = DB.states[w.id];
    // manual = 手动标记「完全掌握」，不再进入任何到期复习
    return s && !s.manual && s.status !== "new" && s.due && s.due <= t;
  }).sort((a, b) => DB.states[a.id].due.localeCompare(DB.states[b.id].due));
}
function freshWords(n) {
  return WORDS.filter(w => w.kind !== "phrase" && !isLearned(w.id)).slice(0, n);
}
function learnedCount() {
  return WORDS.reduce((n, w) => n + (isLearned(w.id) ? 1 : 0), 0);
}
function masteredCount() {
  return WORDS.reduce((n, w) => n + (DB.states[w.id]?.status === "mastered" ? 1 : 0), 0);
}
function wrongWords() {
  return WORDS.filter(w => (DB.states[w.id]?.wrong || 0) > 0)
    .sort((a, b) => (DB.states[b.id].wrong || 0) - (DB.states[a.id].wrong || 0));
}
/** 按错误次数加权抽取：错得越多越容易被抽中 */
function weightedPick(pool, n) {
  const items = pool.map(w => ({ w, weight: 1 + (DB.states[w.id]?.wrong || 0) * 2 }));
  const out = [];
  while (out.length < n && items.length) {
    const total = items.reduce((a, x) => a + x.weight, 0);
    let r = Math.random() * total, idx = 0;
    for (; idx < items.length; idx++) { r -= items[idx].weight; if (r <= 0) break; }
    idx = Math.min(idx, items.length - 1);
    out.push(items[idx].w);
    items.splice(idx, 1);
  }
  return out;
}
function groupWords(g) {
  return WORDS.filter(w => w.group === g);
}
function groupLearned(g) {
  return groupWords(g).every(w => isLearned(w.id));
}

/* ---------- 今日统计 ---------- */
function dayRec(d = today()) {
  if (!DB.days[d]) DB.days[d] = { new: 0, rev: 0, correct: 0, total: 0, xp: 0 };
  return DB.days[d];
}
function todayNewDone() {
  return DB.days[today()]?.new || 0;
}
function markActive() {
  const p = DB.profile, t = today();
  if (p.lastActive === t) return;
  p.streak = p.lastActive === addDays(t, -1) ? p.streak + 1 : 1;
  p.lastActive = t;
  p.longest = Math.max(p.longest, p.streak);
}

/* ---------- 音频（Web Audio 预解码，iOS 上瞬时启播） ---------- */
let currentAudio = null;
let currentBufSrc = null;
const wordAudioCache = new Map();
const wordBufCache = new Map();
const wordBufPending = new Map();

function stopWordAudio() {
  if (currentBufSrc) {
    try { currentBufSrc.onended = null; currentBufSrc.stop(); } catch {}
    currentBufSrc = null;
  }
  if (currentAudio) {
    try { currentAudio.pause(); } catch {}
    currentAudio = null;
  }
}
/** 必须在用户手势里调用一次，iOS 才允许之后程序化播放 */
function unlockAudio() {
  ensureAudio();
  if (actx && actx.state === "running") {
    try {
      const b = actx.createBuffer(1, 1, 22050);
      const s = actx.createBufferSource();
      s.buffer = b; s.connect(actx.destination); s.start(0);
    } catch {}
  }
}
function prefetchAudioBuffer(id) {
  if (!id || wordBufCache.has(id) || wordBufPending.has(id)) return;
  const p = fetch(`audio/${id}.mp3`)
    .then(r => { if (!r.ok) throw new Error("404"); return r.arrayBuffer(); })
    .then(ab => {
      ensureAudio();
      if (!actx) return null;
      return actx.decodeAudioData(ab.slice(0));
    })
    .then(buf => {
      if (buf) {
        wordBufCache.set(id, buf);
        if (wordBufCache.size > 120) {
          const oldest = wordBufCache.keys().next().value;
          wordBufCache.delete(oldest);
        }
      }
      return buf;
    })
    .catch(() => null)
    .finally(() => wordBufPending.delete(id));
  wordBufPending.set(id, p);
}
function getWordAudio(id) {
  const key = `audio/${id}.mp3`;
  let a = wordAudioCache.get(key);
  if (!a) {
    a = new Audio(key);
    a.preload = "auto";
    wordAudioCache.set(key, a);
    if (wordAudioCache.size > 80) {
      const oldest = wordAudioCache.keys().next().value;
      wordAudioCache.delete(oldest);
    }
  }
  return a;
}
function preloadQueueAudio(all = false) {
  if (!session) return;
  const slice = all ? session.queue : session.queue.slice(session.i, session.i + 6);
  const ids = new Set();
  slice.forEach(q => { if (q?.word?.id) ids.add(q.word.id); });
  ids.forEach(id => { prefetchAudioBuffer(id); getWordAudio(id); });
}
function playAudio(id, btn, onDone) {
  const w = WORDS.find(x => x.id === id);
  if (!w) return;
  stopWordAudio();
  if (btn) btn.classList.add("playing");
  let finished = false;
  const done = () => btn && btn.classList.remove("playing");
  const finish = () => { if (finished) return; finished = true; done(); onDone?.(); };

  // 优先用已解码的 Buffer：启播无网络/解码等待，iPad 上基本即时出声
  ensureAudio();
  const buf = wordBufCache.get(id);
  if (actx && actx.state === "running" && buf) {
    try {
      const src = actx.createBufferSource();
      src.buffer = buf;
      src.connect(actx.destination);
      currentBufSrc = src;
      src.onended = () => { if (currentBufSrc === src) currentBufSrc = null; finish(); };
      src.start(0);
      setTimeout(done, 4000);
      return;
    } catch {}
  }

  // 未解码/上下文未解锁：本次用 <audio> 播，同时后台解码下次秒播
  prefetchAudioBuffer(id);
  const a = getWordAudio(id);
  try { a.currentTime = 0; } catch {}
  currentAudio = a;
  a.onended = finish;
  a.onerror = () => { finish(); speak(w.word); };
  a.play().catch(() => { finish(); speak(w.word); });
  setTimeout(done, 4000);
}
let enVoice = null;
function pickEnVoice() {
  if (!("speechSynthesis" in window)) return;
  const vs = speechSynthesis.getVoices();
  const prefer = [
    v => /en[-_]GB/i.test(v.lang) && /Daniel|Martha|Arthur|Serena|Premium|Enhanced|Google/i.test(v.name),
    v => /en[-_]GB/i.test(v.lang),
    v => /en[-_]US/i.test(v.lang) && /Samantha|Ava|Allison|Premium|Enhanced|Google/i.test(v.name),
    v => /^en/i.test(v.lang),
  ];
  for (const fn of prefer) {
    const hit = vs.find(fn);
    if (hit) { enVoice = hit; return; }
  }
}
if ("speechSynthesis" in window) {
  pickEnVoice();
  speechSynthesis.addEventListener?.("voiceschanged", pickEnVoice);
}
function speak(text) {
  if (!("speechSynthesis" in window)) return;
  if (!enVoice) pickEnVoice();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = enVoice?.lang || "en-GB";
  u.rate = .92;
  if (enVoice) u.voice = enVoice;
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}

/* ---------- 中文语音鼓励 ---------- */
let zhVoice = null;
function pickZhVoice() {
  if (!("speechSynthesis" in window)) return;
  const vs = speechSynthesis.getVoices();
  zhVoice = vs.find(v => /zh[-_]CN|zh[-_]Hans|Chinese/i.test(v.lang + v.name)) || null;
}
if ("speechSynthesis" in window) {
  pickZhVoice();
  speechSynthesis.addEventListener?.("voiceschanged", pickZhVoice);
}
function sayZh(text) {
  if (!DB?.profile?.voice || !text || !("speechSynthesis" in window)) return;
  try {
    speechSynthesis.cancel();
    if (!zhVoice) pickZhVoice();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "zh-CN";
    u.rate = 1.05;
    u.pitch = 1.08;
    u.volume = 1;
    if (zhVoice) u.voice = zhVoice;
    speechSynthesis.speak(u);
  } catch {}
}

/* ---------- 预生成的可爱语音 ---------- */
const VOICE_BANK = { correct: 16, wrong: 8, finish: 3, chest: 3, levelup: 2, game: 4 };
const lastVoice = {};
const voiceCache = {};
let currentVoice = null;
function speakKind(kind, fallback) {
  if (!DB?.profile?.voice) return;
  const n = VOICE_BANK[kind];
  if (!n) { sayZh(fallback || ""); return; }
  let i = 1 + Math.floor(Math.random() * n);
  if (n > 1 && i === lastVoice[kind]) i = (i % n) + 1;
  lastVoice[kind] = i;
  try {
    if (currentVoice) { currentVoice.pause(); currentVoice = null; }
    if ("speechSynthesis" in window) speechSynthesis.cancel();
    const src = `audio/voice/${kind}-${i}.mp3`;
    let a = voiceCache[src];
    if (!a) { a = new Audio(src); a.preload = "auto"; voiceCache[src] = a; }
    a.currentTime = 0;
    currentVoice = a;
    a.onended = () => { if (currentVoice === a) currentVoice = null; };
    a.play().catch(() => sayZh(fallback || ""));
  } catch { sayZh(fallback || ""); }
}

/* ---------- 音效（Web Audio 合成，无需音频文件） ---------- */
let actx = null;
function ensureAudio() {
  try {
    if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === "suspended") actx.resume();
  } catch { actx = null; }
}
function tone(freq, dur, type = "sine", vol = .06, delay = 0) {
  if (!actx) return;
  const t = actx.currentTime + delay;
  const o = actx.createOscillator(), g = actx.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t);
  g.gain.setValueAtTime(.0001, t);
  g.gain.linearRampToValueAtTime(vol, t + .012);
  g.gain.exponentialRampToValueAtTime(.0001, t + dur);
  o.connect(g); g.connect(actx.destination);
  o.start(t); o.stop(t + dur + .03);
}
const SFX_FILES = { ok: "audio/sfx/ok-v2.wav", bad: "audio/sfx/bad-v2.wav", done: "audio/sfx/done-v2.wav", tap: "audio/sfx/tap-v2.wav" };
const sfxCache = {};
function sfx(kind) {
  if (!DB?.profile?.sfx) return;
  const src = SFX_FILES[kind];
  if (src) {
    try {
      let a = sfxCache[src];
      if (!a) {
        a = new Audio(src);
        a.preload = "auto";
        a.volume = .9;
        sfxCache[src] = a;
      }
      a.currentTime = 0;
      a.play().catch(() => webSfx(kind));
      return;
    } catch {}
  }
  webSfx(kind);
}
function webSfx(kind) {
  ensureAudio(); if (!actx) return;
  if (kind === "ok") {
    // 清亮的三连上行音：配对成功 / 答对
    [659.25, 783.99, 1046.5].forEach((f, i) => tone(f, .15, "sine", .075, i * .065));
    tone(1318.5, .18, "sine", .04, .2);
  } else if (kind === "bad") {
    // 两声下行：配对失败 / 答错
    tone(311.13, .13, "triangle", .065, 0);
    tone(233.08, .22, "triangle", .065, .12);
  } else if (kind === "done") {
    [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, i) => tone(f, .2, "sine", .06, i * .1));
  } else if (kind === "tap") {
    tone(660, .05, "sine", .035);
  }
}

/* ---------- 连击升调音效 & XP 飘字 ---------- */
const COMBO_SCALE = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66, 1318.51];
function playComboSfx(combo) {
  if (!DB?.profile?.sfx) return;
  ensureAudio();
  if (!actx) { sfx("ok"); return; }
  const idx = Math.min(Math.max(0, (combo || 1) - 1), COMBO_SCALE.length - 1);
  const f = COMBO_SCALE[idx];
  tone(f, .13, "sine", .08, 0);
  tone(f * 1.25, .15, "sine", .06, .055);
  if (combo >= 5 && combo % 5 === 0) {
    // 每 5 连击奏响暴击和弦
    [f, f * 1.25, f * 1.5, f * 2].forEach((n, i) => tone(n, .22, "triangle", .055, .09 + i * .045));
  }
}
function floatXp(amount, boosted = false) {
  if (!amount) return;
  const el = document.createElement("div");
  el.className = "xp-float" + (boosted ? " boosted" : "");
  el.textContent = `+${amount} XP${boosted ? " ⚡" : ""}`;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 900);
}

/* ---------- 10 分钟双倍经验药水 (2× XP Boost) ---------- */
let boostTick = null;
function isXpBoostActive() {
  return (DB?.profile?.xpBoostUntil || 0) > Date.now();
}
function activateXpBoost(mins = 10) {
  const now = Date.now();
  const base = Math.max(now, DB.profile.xpBoostUntil || 0);
  DB.profile.xpBoostUntil = Math.min(now + 30 * 60000, base + mins * 60000);
  save(true);
  updateBoostUI();
}
function formatRemain(ms) {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${pad(m)}:${pad(s)}`;
}
function updateBoostUI() {
  const rem = (DB?.profile?.xpBoostUntil || 0) - Date.now();
  const banner = $("#boostBanner");
  const lbanner = $("#lessonBoost");
  if (rem > 0) {
    const txt = formatRemain(rem);
    if (banner) {
      banner.hidden = false;
      banner.innerHTML = `<span>⚡ 双倍经验生效中（答题 & 消消乐全 2×）</span><span class="bb-time">${txt}</span>`;
    }
    if (lbanner) {
      lbanner.hidden = false;
      lbanner.textContent = `⚡ 2× XP 药水生效中 · 剩余 ${txt}`;
    }
    if (!boostTick) boostTick = setInterval(updateBoostUI, 1000);
  } else {
    if (banner) banner.hidden = true;
    if (lbanner) lbanner.hidden = true;
    if (boostTick) { clearInterval(boostTick); boostTick = null; }
  }
}

/* ---------- 每周段位联赛榜 ---------- */
const LEAGUE_TIERS = [
  { name: "青铜联赛", icon: "🥉", mult: 1.0 },
  { name: "白银联赛", icon: "🥈", mult: 1.35 },
  { name: "黄金联赛", icon: "🥇", mult: 1.75 },
  { name: "铂金联赛", icon: "💎", mult: 2.2 },
  { name: "钻石联赛", icon: "👑", mult: 2.75 },
  { name: "传奇联赛", icon: "🔥", mult: 3.4 },
];
const LEAGUE_BOTS = [
  { name: "Alex_K",  ava: "🦊", pace: 1.18 },
  { name: "Mia_06",  ava: "🐱", pace: 1.02 },
  { name: "Leo_Pro", ava: "🦁", pace: 0.92 },
  { name: "Chloe_7", ava: "🐰", pace: 0.78 },
  { name: "Ryan_X",  ava: "🐺", pace: 0.65 },
  { name: "Nina_S",  ava: "🐼", pace: 0.50 },
  { name: "Kevin_G", ava: "🐸", pace: 0.36 },
];
function getWeekStart(d = new Date()) {
  const dow = (d.getDay() + 6) % 7;
  return dateStr(new Date(d.getFullYear(), d.getMonth(), d.getDate() - dow));
}
function weeklyXp(weekStart = getWeekStart()) {
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    sum += DB.days[addDays(weekStart, i)]?.xp || 0;
  }
  return sum;
}
function ensureLeagueWeek() {
  const lg = DB.profile.league = Object.assign({ weekKey: "", tier: 0 }, DB.profile.league || {});
  const wk = getWeekStart();
  if (lg.weekKey && lg.weekKey !== wk) {
    // 跨周自动结算：上周只要拿到 >= 120 XP 就晋级一档
    const prevXp = weeklyXp(lg.weekKey);
    if (prevXp >= 120 && lg.tier < LEAGUE_TIERS.length - 1) lg.tier += 1;
    lg.weekKey = wk;
    save();
  } else if (!lg.weekKey) {
    lg.weekKey = wk;
    save();
  }
  return lg;
}
function getLeagueRows() {
  const lg = ensureLeagueWeek();
  const tier = LEAGUE_TIERS[lg.tier] || LEAGUE_TIERS[0];
  const wk = lg.weekKey;
  const [y, m, d] = wk.split("-").map(Number);
  const monStart = new Date(y, m - 1, d, 0, 0, 0).getTime();
  const elapsedDays = Math.max(0.25, Math.min(7, (Date.now() - monStart) / 86400000));
  const seedBase = Number(wk.replace(/-/g, ""));
  const rows = LEAGUE_BOTS.map((b, idx) => {
    const jitter = 0.88 + (((seedBase + idx * 37) % 25) / 100);
    const xp = Math.round(elapsedDays * 48 * tier.mult * b.pace * jitter);
    return { name: b.name, ava: b.ava, xp, me: false };
  });
  rows.push({
    name: (DB.profile.name || "ZOE") + "（你）",
    ava: "🐲",
    xp: weeklyXp(wk),
    me: true,
  });
  rows.sort((a, b) => b.xp - a.xp || (a.me ? -1 : 1));
  const myRank = rows.findIndex(r => r.me) + 1;
  return { tier, rows, myRank };
}
function openLeagueModal() {
  const modal = $("#leagueModal");
  if (!modal) return;
  const { tier, rows, myRank } = getLeagueRows();
  const daysLeft = 7 - ((new Date().getDay() + 6) % 7);
  modal.hidden = false;
  modal.innerHTML = `
    <div class="league-card">
      <div class="lg-head">
        <h2>${tier.icon} ${tier.name}</h2>
        <button class="icon-btn" id="lgClose">✕</button>
      </div>
      <p class="lg-meta">本周满 120 XP 下周一自动晋级 · 距结算还有 ${daysLeft} 天 · 你当前第 <b>${myRank}</b> 名</p>
      <div class="lg-list">
        ${rows.map((r, i) => `
          <div class="lg-row ${r.me ? "me" : ""}">
            <span class="lg-rank">${["🥇", "🥈", "🥉"][i] || (i + 1)}</span>
            <span class="lg-ava">${r.ava}</span>
            <span class="lg-name">${esc(r.name)}</span>
            <span class="lg-xp">${r.xp} XP</span>
          </div>
          ${i === 2 ? `<div class="lg-zone">🎯 本周目标：120 XP</div>` : ""}
        `).join("")}
      </div>
      <button class="btn btn-green btn-block" id="lgRushBtn">⚡ 打一局消消乐冲榜</button>
    </div>`;
  $("#lgClose").onclick = () => { modal.hidden = true; };
  $("#lgRushBtn").onclick = () => { modal.hidden = true; Game.start("rush"); };
  modal.onclick = e => { if (e.target === modal) modal.hidden = true; };
}

/* ---------- 全屏连胜点火 & 冻结卡弹窗 ---------- */
function flameTier(streak) {
  if (streak >= 30) return { icon: "🟣", label: "传奇紫焰", cls: "tier-purple" };
  if (streak >= 14) return { icon: "💠", label: "高能蓝焰", cls: "tier-blue" };
  if (streak >= 7)  return { icon: "✨", label: "黄金火焰", cls: "tier-gold" };
  return { icon: "🔥", label: "连胜火苗", cls: "" };
}
function openStreakModal(isIgnition = false, prevStreak = null) {
  const modal = $("#streakModal");
  if (!modal) return;
  const st = DB.profile.streak || 0;
  const ft = flameTier(st);
  const wk = getWeekStart();
  const labels = ["一", "二", "三", "四", "五", "六", "日"];
  const t = today();
  const dots = labels.map((lb, i) => {
    const ds = addDays(wk, i);
    const active = (DB.days[ds]?.total || 0) > 0 || (ds === t && DB.profile.lastActive === t);
    const frozen = DB.profile.freezeUsedDate === ds;
    const isToday = ds === t;
    return `<div class="wd-item">
      <div class="wd-dot ${active ? "done" : (frozen ? "frozen" : "")} ${isToday && active ? "today" : ""}">
        ${active ? "✓" : (frozen ? "❄️" : "")}
      </div>
      <span>${lb}</span>
    </div>`;
  }).join("");
  const freezes = DB.profile.freezes || 0;
  const nextGoal = st < 7 ? 7 : st < 14 ? 14 : st < 30 ? 30 : st + 10;
  modal.hidden = false;
  modal.innerHTML = `
    <div class="streak-card">
      <div class="streak-flame ${ft.cls}">${st > 0 ? ft.icon : "🔥"}</div>
      <div class="streak-num-big" id="streakRollNum">${isIgnition && prevStreak != null ? prevStreak : st}</div>
      <h2>${isIgnition ? `今日火苗已点亮！` : `${ft.label} · 连续 ${st} 天`}</h2>
      <p class="streak-sub">${st > 0 ? `最高纪录 ${DB.profile.longest || st} 天 · 距 ${nextGoal} 天里程碑还差 ${Math.max(1, nextGoal - st)} 天` : "今天完成任意 1 局即可点亮连胜火苗！"}</p>
      <div class="week-dots">${dots}</div>
      <div class="freeze-pill">❄️ 连胜冻结卡：${freezes} / 2 张（漏签自动保连胜）</div>
      <button class="btn btn-green btn-block" id="stClose">${isIgnition ? "太燃了，继续冲！" : "知道了"}</button>
    </div>`;
  if (isIgnition) {
    sfx("done");
    confetti();
    setTimeout(() => {
      const el = $("#streakRollNum");
      if (el) el.textContent = st;
    }, 320);
  }
  $("#stClose").onclick = () => { modal.hidden = true; };
  modal.onclick = e => { if (e.target === modal) modal.hidden = true; };
}
function maybeShowStreakIgnition(prevStreak) {
  const t = today();
  if (DB.profile.lastActive !== t) return;
  if (DB.profile.streakCelebratedDate === t) return;
  DB.profile.streakCelebratedDate = t;
  save(true);
  openStreakModal(true, prevStreak);
}

/* ---------- 主题 ---------- */
const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
function applyTheme() {
  const t = DB?.profile?.theme || "auto";
  const dark = t === "dark" || (t === "auto" && darkQuery.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = dark ? "#141619" : "#58cc02";
}
darkQuery.addEventListener?.("change", () => { if ((DB?.profile?.theme || "auto") === "auto") applyTheme(); });

/* ---------- 结算彩带 ---------- */
function confetti() {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const colors = ["#58cc02", "#ffc800", "#1cb0f6", "#ff4b4b", "#ce82ff", "#ff9600"];
  const layer = document.createElement("div");
  layer.className = "confetti-layer";
  for (let i = 0; i < 64; i++) {
    const p = document.createElement("i");
    p.style.left = Math.random() * 100 + "%";
    p.style.background = pick(colors);
    p.style.width = 6 + Math.random() * 7 + "px";
    p.style.height = 10 + Math.random() * 9 + "px";
    layer.appendChild(p);
    p.animate([
      { transform: "translate3d(0,-20px,0) rotate(0deg)", opacity: 1 },
      { transform: `translate3d(${(Math.random() * 2 - 1) * 90}px, 106vh, 0) rotate(${360 + Math.random() * 540}deg)`, opacity: .8 },
    ], { duration: 1600 + Math.random() * 1400, delay: Math.random() * 500, easing: "cubic-bezier(.2,.6,.4,1)", fill: "forwards" });
  }
  document.body.appendChild(layer);
  setTimeout(() => layer.remove(), 3600);
}

/* ---------- 页面切换 ---------- */
function showPage(name) {
  $$(".page").forEach(p => p.classList.toggle("active", p.id === `page-${name}`));
  $$("#tabs button").forEach(b => b.classList.toggle("active", b.dataset.page === name));
  $("#app").scrollTop = 0;
  if (name === "wrong") renderWrong();
  if (name === "buddy") Buddy.render();
  if (name === "stats") renderStats();
  if (name === "settings") renderSettings();
}
$("#userChip").addEventListener("click", () => showPage("settings"));
$("#streakStat")?.addEventListener("click", () => openStreakModal(false));
$("#xpStat")?.addEventListener("click", () => openLeagueModal());
$("#tabs").addEventListener("click", e => {
  const b = e.target.closest("button");
  if (b) showPage(b.dataset.page);
});

/* ---------- 首页 ---------- */
function renderHome() {
  $("#userName").textContent = DB.profile.name || "ZOE";
  $("#streakNum").textContent = DB.profile.streak;
  $("#xpNum").textContent = DB.profile.totalXp;
  $("#masterNum").textContent = DB.profile.stars || 0;

  const due = dueWords().length;
  const doneNew = Math.min(todayNewDone(), DB.profile.dailyNew);
  const dailyDone = todayNewDone() >= DB.profile.dailyNew && due === 0;

  $("#todayBar").innerHTML = `
    <div class="today-bar ${dailyDone ? "done" : ""}">
      <div class="tb-art" id="homeBuddy" role="button">${Buddy.avatar()}</div>
      <div class="tb-main">
        <b>${dailyDone ? "今天完成啦 🎉" : `今天 ${doneNew}/${DB.profile.dailyNew} 个新词`}</b>
        <span>${due ? `🔁 ${due} 个到期复习` : "🔁 没有到期复习"} · 🔥 ${DB.profile.streak} 天</span>
      </div>
      <button class="btn ${dailyDone ? "btn-blue" : "btn-green"} btn-sm" id="startDaily">${dailyDone ? "再练" : "开始"}</button>
    </div>`;
  $("#startDaily").onclick = () => startDaily();
  $("#homeBuddy").onclick = () => showPage("buddy");

  updateBoostUI();
  const hub = $("#quickHub");
  if (hub) {
    const { tier, myRank } = getLeagueRows();
    const rushBest = DB.profile.gameBest?.rush?.pairs || 0;
    hub.innerHTML = `
      <button class="qh-card rush" id="qhRush">
        <span class="qh-ico">⚡</span>
        <span class="qh-txt"><b>极速消消乐</b><small>${rushBest ? `最高 ${rushBest} 对 · 60 秒狂刷 XP` : "60 秒无限连消 · 狂赚 XP"}</small></span>
      </button>
      <button class="qh-card league" id="qhLeague">
        <span class="qh-ico">${tier.icon}</span>
        <span class="qh-txt"><b>${tier.name}</b><small>当前第 ${myRank} 名 · 前 3 晋级</small></span>
      </button>`;
    $("#qhRush").onclick = () => Game.start("rush");
    $("#qhLeague").onclick = () => openLeagueModal();
  }
  renderMap();
  Buddy.renderChest();
}

const SPECIALS = {
  recall:    { label: "回忆复习", icon: "🧠", cls: "sp-recall" },
  wrong:     { label: "错题复习", icon: "📕", cls: "sp-wrong" },
  intensive: { label: "强化训练", icon: "💪", cls: "sp-intensive" },
};
const SPECIAL_POS = { 3: "recall", 7: "wrong", 10: "intensive" };

function startSpecial(kind, unit) {
  const unitWords = WORDS.filter(w => Math.ceil(w.group / 10) === unit);
  const learned = unitWords.filter(w => isLearned(w.id) && !isManualMastered(w));
  const allWrong = wrongWords().filter(w => !isManualMastered(w));
  const uniq = arr => [...new Map(arr.map(w => [w.id, w])).values()];
  const t = today();
  const horizon = addDays(t, 2);
  let pool = [];
  let qn = 15;
  const label = SPECIALS[kind].label;

  if (kind === "recall") {
    // 只练「已学、还没到期、至少隔一天」的词，避免刚学完立刻回忆
    pool = learned.filter(w => {
      const st = DB.states[w.id];
      return st && !st.manual && st.firstSeen && st.firstSeen < t && (!st.due || st.due > t);
    });
    if (!pool.length) pool = learned.filter(w => DB.states[w.id]?.firstSeen && DB.states[w.id].firstSeen < t);
    if (!pool.length) pool = learned;
  } else if (kind === "wrong") {
    // 只练错词；错词太少时最多补 5 个，避免变成普通复习
    pool = allWrong;
    qn = Math.min(15, Math.max(8, allWrong.length * 2));
    if (pool.length < qn) {
      const extra = uniq([...dueWords(), ...learned]).filter(w => !pool.some(x => x.id === w.id));
      pool = [...pool, ...extra.slice(0, Math.min(5, qn - pool.length))];
    }
    if (!pool.length) pool = uniq([...dueWords(), ...learned]);
  } else {
    // 强化训练：未来 2 天内到期的词优先，再补错词/已学词
    pool = uniq([...dueWords(), ...WORDS.filter(w => {
      const st = DB.states[w.id];
      return st && !st.manual && st.status !== "new" && st.due && st.due > t && st.due <= horizon;
    })]);
    if (pool.length < 15) pool = uniq([...pool, ...allWrong, ...learned]);
  }
  if (!pool.length) return toast("这一单元还没有可复习的词");

  const picked = weightedPick(pool, Math.min(qn, pool.length));
  const qs = picked.map(w => {
    if (kind === "recall") return makeRecallQuestion(w);
    if (kind === "wrong") {
      const by = DB.states[w.id]?.wrongBy || {};
      const top = Object.entries(by).sort((a, b) => b[1] - a[1])[0]?.[0];
      if (top === "spell") return { kind: "spell", word: w };
      if (top === "listen") return makeListen(w);
      if (top === "meaning") return makeChoice(w, "en2cn");
      if (top === "recall") return { kind: "reveal", word: w };
    }
    return makeReviewQuestion(w);
  });
  beginSession(qs, `第 ${unit} 单元 · ${label}`, { special: { kind, unit } });
}

function renderMap() {
  const map = $("#map");
  const groups = WORDS.reduce((m, w) => Math.max(m, w.group), 0);
  const cur = WORDS.filter(w => !isLearned(w.id)).reduce((g, w) => Math.min(g, w.group), Infinity);
  const curGroup = cur === Infinity ? null : cur;
  // 短语组的起始组号与总量从数据推导，避免硬编码 170 后词库一扩就错位
  const phraseWords = WORDS.filter(w => w.kind === "phrase");
  const firstPhraseGroup = phraseWords.length
    ? phraseWords.reduce((g, w) => Math.min(g, w.group), Infinity) : Infinity;
  const wordCount = WORDS.length - phraseWords.length;
  const lastWordGroup = WORDS.reduce((m, w) => w.kind === "phrase" ? m : Math.max(m, w.group), 0);

  let html = "";
  let stationIdx = 0;
  for (let g = 1; g <= groups; g++) {
    const isPhraseGroup = g >= firstPhraseGroup;
    const isPhraseBlockStart = isPhraseGroup && (g - firstPhraseGroup) % 10 === 0;
    const isWordBlockStart = !isPhraseGroup && (g - 1) % 10 === 0;
    if (isPhraseBlockStart) {
      const pn = Math.floor((g - firstPhraseGroup) / 10) + 1;
      const start = (g - firstPhraseGroup) * 10 + 1;
      const end = Math.min(start + 9, phraseWords.length);
      html += `<div class="unit-head u-phrase">
        <span>常用搭配 ${pn}</span>
        <small>第 ${start}–${end} 个搭配</small>
      </div>`;
    } else if (isWordBlockStart) {
      const unit = Math.ceil(g / 10);
      const start = (unit - 1) * 100 + 1;
      const end = Math.min(unit * 100, wordCount);
      html += `<div class="unit-head u${(unit - 1) % 5}">
        <span>第 ${unit} 单元</span>
        <small>第 ${start}–${end} 个单词</small>
      </div>`;
    }
    const ws = groupWords(g);
    const learned = ws.every(w => isLearned(w.id));
    const anyDue = ws.some(w => {
      const s = DB.states[w.id];
      return s && !s.manual && s.status !== "new" && s.due && s.due <= today();
    });
    const isCur = g === curGroup;
    let cls = "pnode";
    if (learned && !anyDue) cls += " done";
    else if (learned && anyDue) cls += " reviewdue";
    else if (isCur) cls += " current";
    else if (!isPhraseGroup && g > (curGroup ?? groups)) cls += " locked";
    if (isPhraseGroup) cls += " phrase-node";
    const posInUnit = ((g - 1) % 10) + 1;
    const x = Math.round(Math.sin((posInUnit - 1) * 0.7) * 62);
    html += `<div class="path-row">
      <button class="${cls}" data-group="${g}" style="--x:${x}px">
        ${isCur ? `<span class="bubble">${anyDue ? "复习" : "开始"}</span>` : ""}
        ${learned && !anyDue ? "✓" : g}
      </button>
    </div>`;
    const unit = Math.ceil(g / 10);
    // 单词不是整 10 组结束时（当前是第 169 组），把第 10 个「强化训练」补在最后一个单词组后
    const atWordUnitEnd = !isPhraseGroup && g === lastWordGroup;
    const specialKind = SPECIAL_POS[posInUnit] || (atWordUnitEnd ? "intensive" : null);
    if (!isPhraseGroup && specialKind) {
      const kind = specialKind;
      const done = DB.profile.specialDone?.[`${unit}-${kind}`];
      const stat = DB.profile.specialStats?.[`${unit}-${kind}`];
      const tip = stat ? `${SPECIALS[kind].label} · 上次 ${stat.acc}%` : SPECIALS[kind].label;
      const spx = Math.round(Math.sin((posInUnit - 0.5) * 0.7) * 62);
      let spBtn = "";
      if (kind === "recall" || kind === "wrong") {
        const STATIONS = ["pair", "listen", "daily", "spell", "listenWrong", "meaning"];
        const STATION_NAMES = { pair: "单词配对", listen: "听音配对", daily: "每日挑战", spell: "拼写错题", listenWrong: "听音错题", meaning: "词义错题" };
        const key = STATIONS[stationIdx % STATIONS.length];
        const isDrill = ["spell", "listenWrong", "meaning"].includes(key);
        const attr = isDrill ? `data-drill-img="${key}"` : `data-gstart="${key}"`;
        const side = kind === "recall" ? -1 : 1;
        stationIdx++;
        spBtn = `<button class="side-game" ${attr} style="--side:${side}" title="${STATION_NAMES[key]}">${Buddy.gameIcon(key)}</button>`;
      }
      html += `<div class="path-row">
        <button class="pnode special ${SPECIALS[kind].cls} ${done ? "done" : ""}" data-special="${kind}" data-unit="${unit}" title="${tip}" style="--x:${spx}px">
          <span class="sp-ico">${done ? "✓" : SPECIALS[kind].icon}</span>
          <span class="sp-txt">${SPECIALS[kind].label}</span>
        </button>
        ${spBtn}
      </div>`;
    }
  }
  map.innerHTML = html;

  const el = map.querySelector(".pnode.current");
  if (el && curGroup > 12) setTimeout(() => el.scrollIntoView({ block: "center" }), 80);
}

$("#map").addEventListener("click", e => {
  const gs = e.target.closest("[data-gstart]");
  if (gs) { Game.start(gs.dataset.gstart); return; }
  const di = e.target.closest("[data-drill-img]");
  if (di) {
    const map = { spell: "spell", listenWrong: "listen", meaning: "meaning" };
    startDrill(map[di.dataset.drillImg]); return;
  }
  const sp = e.target.closest("[data-special]");
  if (sp) {
    const unit = Number(sp.dataset.unit);
    const cur = WORDS.filter(w => !isLearned(w.id)).reduce((g, w) => Math.min(g, w.group), Infinity);
    const curUnit = cur === Infinity ? Infinity : Math.ceil(cur / 10);
    if (unit > curUnit) return toast("先完成前面的单元");
    startSpecial(sp.dataset.special, unit); return;
  }
  const b = e.target.closest(".pnode");
  if (!b) return;
  const g = Number(b.dataset.group);
  if (b.classList.contains("locked")) return toast("先完成前面的关卡");
  if (groupLearned(g)) startGroupReview(g);
  else startGroup(g);
});

/* ---------- 会话构造 ---------- */
function posOf(meaning) {
  const m = /^(n|v|adj|adv|prep|pron|conj|num|int|pl|abbr)\./i.exec((meaning || "").trim());
  return m ? m[1].toLowerCase() : "";
}
/** 干扰项：优先邻近关卡、释义长度相近、词性相同，再从候选中随机，避免一眼看穿 */
function distill(word, key) {
  const seen = new Set([word[key]]);
  const scored = [];
  for (const w of WORDS) {
    if (w.id === word.id || seen.has(w[key])) continue;
    seen.add(w[key]);
    let score = 60 - Math.abs(w.group - word.group) * 6;
    score -= Math.abs(w.meaning.length - word.meaning.length) * 0.4;
    if (posOf(w.meaning) === posOf(word.meaning)) score += 18;
    scored.push({ w, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return shuffle(scored.slice(0, 24)).slice(0, 3).map(x => x.w);
}
function makeChoice(word, dir) {
  const key = dir === "en2cn" ? "meaning" : "word";
  const answer = word[key];
  const opts = shuffle([answer, ...distill(word, key).map(w => w[key])]);
  return { kind: "choice", word, dir, opts, answer };
}
function lev(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}
/** 拼写相近的干扰项：编辑距离小、长度接近、首字母相同优先 */
function distillSimilar(word) {
  const w0 = word.word.toLowerCase();
  const scored = [];
  for (const w of WORDS) {
    if (w.id === word.id) continue;
    const s = w.word.toLowerCase();
    if (s === w0) continue;
    let score = -lev(w0, s) * 10 - Math.abs(s.length - w0.length) * 2;
    if (s[0] === w0[0]) score += 10;
    scored.push({ w, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return shuffle(scored.slice(0, 20)).slice(0, 3).map(x => x.w);
}
function makeListen(word, similar = false) {
  const picks = similar ? distillSimilar(word) : distill(word, "word");
  const opts = [word.word, ...picks.map(w => w.word)];
  return { kind: "listen", word, opts: shuffle(opts), answer: word.word };
}
const KINDS_REVIEW = ["choice", "choice", "listen", "spell", "reveal", "reveal"];
function makeRecallQuestion(word) {
  const r = Math.random();
  if (r < 0.4) return { kind: "reveal", word };          // 看英回想中
  if (r < 0.7) return { kind: "spell", word };           // 看中写英
  return makeListen(word, true);                         // 听音选英（相似词干扰）
}
function makeReviewQuestion(word) {
  if (word.kind === "phrase") {
    return Math.random() < .5 ? makeListen(word) : makeChoice(word, Math.random() < .5 ? "en2cn" : "cn2en");
  }
  const k = KINDS_REVIEW[Math.floor(Math.random() * KINDS_REVIEW.length)];
  if (k === "reveal") return { kind: "reveal", word };
  if (k === "choice") return makeChoice(word, Math.random() < .5 ? "en2cn" : "cn2en");
  if (k === "listen") return makeListen(word);
  return { kind: "spell", word };
}
function makeBlock(word, isNew) {
  const qs = [];
  if (isNew) qs.push({ kind: "card", word });
  qs.push(makeChoice(word, "en2cn"));
  if (word.kind === "phrase") {
    qs.push(Math.random() < .5 ? makeListen(word) : makeChoice(word, "cn2en"));
    return qs;
  }
  const r = Math.random();
  if (r < .42) qs.push({ kind: "spell", word });
  else if (r < .72) qs.push({ kind: "listen", word, opts: shuffle([word.word, ...distill(word, "word").map(w => w.word)]), answer: word.word });
  else qs.push(makeChoice(word, "cn2en"));
  return qs;
}

function startDaily() {
  // 每局控制在 2-3 分钟短冲刺（最多 5 新词 + 8 复习），答完立刻结算 XP & 点火
  const remainNew = Math.max(0, DB.profile.dailyNew - todayNewDone());
  const newW = freshWords(Math.min(5, remainNew));
  const dueBudget = newW.length ? 6 : 10;
  const due = dueWords().slice(0, Math.min(DB.profile.reviewCap, dueBudget));
  if (!newW.length && !due.length) {
    const review = WORDS.filter(w => isLearned(w.id) && !isManualMastered(w));
    if (!review.length) return toast("先完成第一关吧");
    return beginSession(shuffle(review).slice(0, 8).map(w => makeReviewQuestion(w)), "自由复习");
  }
  const queue = [];
  newW.forEach(w => queue.push(...makeBlock(w, true)));
  shuffle(due).forEach(w => queue.push(makeReviewQuestion(w)));
  if (queue.length < 10) {
    const dueIds = new Set(due.map(w => w.id));
    const newIds = new Set(newW.map(w => w.id));
    const pool = WORDS.filter(w => w.kind !== "phrase" && isLearned(w.id) && !isManualMastered(w) && !dueIds.has(w.id) && !newIds.has(w.id));
    weightedPick(pool, Math.min(4, 10 - queue.length)).forEach(w => queue.push(makeReviewQuestion(w)));
  }
  beginSession(queue, "今日学习", { newIds: newW.map(w => w.id), totalNew: newW.length });
}
function startGroup(g) {
  const ws = groupWords(g).filter(w => !isLearned(w.id));
  const queue = [];
  ws.forEach(w => queue.push(...makeBlock(w, true)));
  beginSession(queue, `第 ${g} 关`, { newIds: ws.map(w => w.id), totalNew: ws.length });
}
function startGroupReview(g) {
  const ws = groupWords(g).filter(w => !isManualMastered(w)).map(w => makeReviewQuestion(w));
  if (!ws.length) return toast("这一关没有可复习的词");
  beginSession(shuffle(ws).slice(0, 12), `第 ${g} 关复习`);
}
function startDrill(type = "all") {
  let ws = wrongWords();
  if (type !== "all") ws = ws.filter(w => (DB.states[w.id]?.wrongBy?.[type] || 0) > 0);
  if (!ws.length) return toast(type === "all" ? "错词本是空的" : "这一类的错词已经清空啦");
  const qs = weightedPick(ws, 15).map(w => {
    if (type === "spell") return { kind: "spell", word: w };
    if (type === "listen") return makeListen(w);
    if (type === "meaning") return makeChoice(w, "en2cn");
    if (type === "recall") return { kind: "reveal", word: w };
    return makeReviewQuestion(w);
  });
  beginSession(qs, type === "all" ? "强化训练" : `错词专项 · ${TYPE_LABEL[type] || ""}`);
}
const TYPE_LABEL = { spell: "拼写", listen: "听音", meaning: "词义", recall: "回忆", pronounce: "发音" };
/** 考前冲刺：错词 + 未来 3 天到期词，混合主动回忆，最多 20 题 */
function startSprint() {
  const pool = new Map();
  wrongWords().forEach(w => pool.set(w.id, w));
  const horizon = addDays(today(), 3);
  WORDS.forEach(w => {
    const s = DB.states[w.id];
    if (s && !s.manual && s.status !== "new" && s.due && s.due <= horizon) pool.set(w.id, w);
  });
  const list = [...pool.values()];
  if (!list.length) return toast("还没有需要冲刺的单词，先学几组吧");
  const qs = shuffle(list).slice(0, 20).map(w =>
    Math.random() < .4 ? { kind: "reveal", word: w } : makeReviewQuestion(w)
  );
  beginSession(qs, "考前冲刺");
}
/** 只做到期复习，不掺新词 */
function startDueReview() {
  const due = dueWords().slice(0, DB.profile.reviewCap);
  if (!due.length) return toast("今天没有到期复习");
  beginSession(shuffle(due).map(w => makeReviewQuestion(w)), "到期复习");
}

function beginSession(queue, title, meta = {}) {
  if (!queue.length) return toast("今天没有需要复习的内容");
  session = {
    queue, i: 0, title,
    total: queue.length,
    reviewed: new Set(), newSeen: new Set(),
    correct: 0, answered: 0, xp: 0, combo: 0, maxCombo: 0, comboBonus: 0,
    firstTry: {}, retried: {}, recheck: new Set(),
    ...meta,
  };
  $("#lesson").classList.add("open");
  unlockAudio();                       // 在用户点击开局的这次手势里解锁 iOS 音频
  updateBoostUI();
  updateComboUI();
  $("#result").classList.remove("open");
  preloadQueueAudio(true);             // 整局音频后台解码，后面每题瞬时出声
  renderQuestion();
}

/* ---------- 渲染题目 ---------- */
function renderQuestion() {
  const s = session;
  if (!s || s.i >= s.queue.length) return finishSession();
  const q = s.queue[s.i];
  const body = $("#qbody");
  const fb = $("#feedback");
  fb.className = "feedback"; fb.querySelector("#fbTitle").textContent = ""; fb.querySelector("#fbAnswer").textContent = "";
  const check = $("#checkBtn");
  check.textContent = "检查"; check.disabled = true; check.classList.remove("btn-blue");
  check.className = "btn btn-green btn-block";
  $("#skipBtn").style.display = "block";
  $(".lesson-bar i").style.width = `${Math.round(s.i / s.queue.length * 100)}%`;
  $("#lessonCounter").textContent = `${Math.min(s.i + 1, s.queue.length)}/${s.queue.length}`;
  body.scrollTop = 0;
  body.classList.toggle("center", q.kind === "card");

  preloadQueueAudio();
  if (q.kind === "card") {
    body.innerHTML = `
      <p class="q-prompt">新单词</p>
      <div class="q-card">
        <span class="tag">${q.word.kind === "phrase" ? "常用搭配" : `${q.word.group} 组`}</span>
        <div class="q-word-line">
          <div class="big-word">${esc(q.word.word)}</div>
          <button class="spk-inline" data-spk="${q.word.id}">🔊</button>
        </div>
        ${q.word.phonetic ? `<div class="ph">${esc(q.word.phonetic)}</div>` : ""}
        <div class="cn">${esc(q.word.meaning)}${q.word.pos && q.word.pos !== "phrase" && !q.word.meaning.startsWith(q.word.pos) ? `<span class="card-pos">${esc(q.word.pos)}</span>` : ""}</div>
        ${q.word.example ? `<div class="card-example">${esc(q.word.example)}</div>` : ""}
      </div>
      <div id="cardVerify" class="card-verify"></div>`;
    check.textContent = DB.profile.cardSpeech !== false ? "🎤 跟读" : "我记住了";
    check.disabled = false; check.className = "btn btn-green btn-block";
    $("#skipBtn").style.display = "block";
    $("#cardVerify").innerHTML = DB.profile.cardSpeech !== false
      ? `<span class="cv-tip">点「跟读」，先听一遍再读出来</span><br><button type="button" class="cv-skip" id="cardSkipSpeech">先跳过跟读 ›</button>` : "";
    const skipSp = $("#cardSkipSpeech");
    if (skipSp) skipSp.onclick = () => advance(true);
    if (DB.profile.autoAudio) setTimeout(() => playAudio(q.word.id), 120);
    return;
  }

  if (q.kind === "choice") {
    const isEn = q.dir === "en2cn";
    body.innerHTML = `
      <p class="q-prompt">选择正确的${isEn ? "中文释义" : "英文单词"}</p>
      ${isEn
        ? `<div class="q-word-line"><div class="q-word">${esc(q.word.word)}</div><button class="spk-inline" data-spk="${q.word.id}">🔊</button></div>
           ${q.word.phonetic ? `<div class="q-ph">${esc(q.word.phonetic)}</div>` : ""}`
        : `<div class="q-cn">${esc(q.word.meaning)}</div>`}
      <div class="options">${q.opts.map((o, k) => `<button class="opt" data-k="${k}">${esc(o)}</button>`).join("")}</div>`;
    if (isEn && DB.profile.autoAudio) setTimeout(() => playAudio(q.word.id), 120);
    return;
  }

  if (q.kind === "listen") {
    body.innerHTML = `
      <p class="q-prompt">听发音，选出正确的单词</p>
      <button class="spk-big" data-spk="${q.word.id}">🔊</button>
      <div class="options">${q.opts.map((o, k) => `<button class="opt" data-k="${k}">${esc(o)}</button>`).join("")}</div>`;
    setTimeout(() => playAudio(q.word.id), 250);
    return;
  }

  if (q.kind === "reveal") {
    body.innerHTML = `
      <p class="q-prompt">先在心里回想意思，再翻开答案</p>
      <div class="q-card reveal-card">
        <div class="q-word-line" style="justify-content:center">
          <div class="rc-word">${esc(q.word.word)}</div>
          <button class="spk-inline" data-spk="${q.word.id}">🔊</button>
        </div>
        ${q.word.phonetic ? `<div class="rc-ph">${esc(q.word.phonetic)}</div>` : ""}
        <div class="rc-body" hidden>
          <div class="rc-cn">${esc(q.word.meaning)}</div>
          <div class="rc-tip">这次记得怎么样？</div>
          <div class="self-grade">
            <button class="sg-bad" data-grade="0">😵<br>没记住</button>
            <button class="sg-good" data-grade="1">🤔<br>有点模糊</button>
            <button class="sg-easy" data-grade="2">😎<br>记住了</button>
          </div>
        </div>
      </div>`;
    check.textContent = "显示答案"; check.disabled = false; check.className = "btn btn-blue btn-block";
    $("#skipBtn").style.display = "none";
    if (DB.profile.autoAudio) setTimeout(() => playAudio(q.word.id), 150);
    return;
  }

  if (q.kind === "spell") {
    body.innerHTML = `
      <p class="q-prompt">根据释义拼出单词</p>
      <div class="q-cn">${esc(q.word.meaning)}</div>
      <div class="spell-wrap">
        <input id="spellInput" class="spell-input" autocomplete="off" autocorrect="off"
               autocapitalize="off" spellcheck="false" placeholder="输入英文单词">
        <div class="spell-hint">${q.word.word.length} 个字母${q.word.word.includes(" ") ? "，含空格" : ""}</div>
      </div>`;
    setTimeout(() => { const el = $("#spellInput"); if (el) el.focus(); }, 200);
    $("#spellInput").addEventListener("input", e => {
      check.disabled = !e.target.value.trim();
    });
    return;
  }
}

/* 选择答案 */
$("#qbody").addEventListener("click", e => {
  ensureAudio();
  const spk = e.target.closest("[data-spk]");
  if (spk) { playAudio(Number(spk.dataset.spk), spk); return; }


  // 主动回忆自评
  const gbtn = e.target.closest("[data-grade]");
  if (gbtn && !gbtn.disabled) {
    const s = session, q = s?.queue?.[s.i];
    if (!s || !q || q.kind !== "reveal") return;
    const g = Number(gbtn.dataset.grade);
    const correct = g > 0;
    if (!correct) recordWrong(q.word.id, "reveal");
    const rst = DB.states[q.word.id];
    const rnoAdv = !!s.special && rst && rst.due && rst.due > today();
    gradeWord(q.word.id, g, rnoAdv);
    // 回忆关：自评「记住了」的词，隔几题再抽查一次，验证不是短期印象
    if (g === 2 && s.special?.kind === "recall" && !s.recheck.has(q.word.id)) {
      s.recheck.add(q.word.id);
      const rq = makeRecallQuestion(q.word);
      rq.recheck = true;
      s.queue.splice(Math.min(s.i + 4, s.queue.length), 0, rq);
      s.total = s.queue.length;
    }
    if (!(s.newIds || []).includes(q.word.id)) s.reviewed.add(q.word.id);
    s.answered += 1;
    if (correct) {
      s.correct += 1;
      s.combo += 1;
      s.maxCombo = Math.max(s.maxCombo, s.combo);
      const bonus = s.combo >= 3 ? 2 : 0;
      s.comboBonus += bonus;
      s.xp += 10 + bonus;
      floatXp((10 + bonus) * (isXpBoostActive() ? 2 : 1), isXpBoostActive());
    } else {
      s.combo = 0;
      s.xp += 2;
    }
    updateComboUI();
    s.checked = true;
    markDay(correct ? 1 : 0);
    $$("[data-grade]", $("#qbody")).forEach(b => b.disabled = true);
    gbtn.classList.add("sel");
    showFeedback(correct, q);
    Buddy.onAnswer(correct, q);
    return;
  }

  const opt = e.target.closest(".opt");
  if (!opt || opt.disabled) return;
  sfx("tap");
  $$(".opt", $("#qbody")).forEach(o => o.classList.remove("sel"));
  opt.classList.add("sel");
  session.pick = Number(opt.dataset.k);
  $("#checkBtn").disabled = false;
});

/* 检查 / 继续 */
$("#checkBtn").addEventListener("click", () => {
  const s = session;
  const q = s.queue[s.i];
  if (!q) return;
  if (q.kind === "card") {
    if (q._srSkip) { q._srSkip = false; return advance(true); }
    if (DB.profile.cardSpeech !== false) return cardSpeechVerify(q);
    return advance(true);
  }

  // 主动回忆：第一次点击只翻开答案，由下面三个自评按钮判分
  if (q.kind === "reveal" && !s.revealed) {
    s.revealed = true;
    const rb = $(".rc-body", $("#qbody"));
    if (rb) rb.hidden = false;
    $("#checkBtn").style.display = "none";
    ensureAudio();
    return;
  }

  if (s.checked) return advance(false);   // 第二次点击：继续
  const correct = isCorrect(q);
  s.checked = true;
  s.answered += 1;
  if (correct) s.correct += 1;
  markDay(correct ? 1 : 0);

  const wordId = q.word.id;
  if (!s.firstTry[wordId]) s.firstTry[wordId] = correct;
  if (q.kind === "spell") {
    const el = $("#spellInput");
    el.classList.add(correct ? "ok" : "bad");
    el.disabled = true;
  } else {
    $$(".opt", $("#qbody")).forEach(o => {
      const k = Number(o.dataset.k);
      o.disabled = true;
      if (k === s.pick && !correct) o.classList.add("bad");
      if (q.opts[k] === q.answer) o.classList.add("ok");
    });
  }

  if (!correct) recordWrong(wordId, q.kind);
  const st = DB.states[wordId];
  const noAdv = !!s.special && st && st.due && st.due > today();
  gradeWord(wordId, correct ? (s.retried[wordId] ? 1 : (q.kind === "spell" ? 2 : 1)) : 0, noAdv);
  if (!(s.newIds || []).includes(wordId)) s.reviewed.add(wordId);   // 复习过的不同词数
  if (correct) {
    s.combo += 1;
    s.maxCombo = Math.max(s.maxCombo, s.combo);
    const bonus = s.combo >= 3 ? 2 : 0;
    s.comboBonus += bonus;
    s.xp += 10 + bonus;
    floatXp((10 + bonus) * (isXpBoostActive() ? 2 : 1), isXpBoostActive());
  } else {
    s.combo = 0;
    s.xp += 2;
  }
  updateComboUI();

  showFeedback(correct, q);
  Buddy.onAnswer(correct, q);
  if (!correct && !s.retried[wordId]) {
    // 同词最多追加一次重试（换个题型），避免连续答错无限刷题
    s.retried[wordId] = true;
    const retry = q.kind === "spell" ? makeChoice(q.word, "en2cn") : { kind: "spell", word: q.word };
    s.queue.splice(Math.min(s.i + 2, s.queue.length), 0, retry);
    s.total = s.queue.length;
  }
});

$("#skipBtn").addEventListener("click", () => {
  const q = session?.queue?.[session.i];
  if (!q) return;
  showSkipChoice(q);
});

function showSkipChoice(q) {
  const overlay = document.createElement("div");
  overlay.className = "skip-overlay";
  overlay.innerHTML = `
    <div class="skip-card">
      <div class="skip-word">${esc(q.word.word)}<small>${esc(q.word.meaning)}</small></div>
      <p>这个单词现在的状态是？</p>
      <button class="btn btn-red btn-block" data-skip="unknown">😵 记不住</button>
      <button class="btn btn-green btn-block" data-skip="known">😎 完全掌握了</button>
      <button class="btn btn-ghost btn-block" data-skip="cancel">取消</button>
    </div>`;
  document.body.appendChild(overlay);
  overlay.querySelectorAll("[data-skip]").forEach(b => {
    b.onclick = () => {
      overlay.remove();
      const val = b.dataset.skip;
      if (val === "cancel" || !session) return;
      resolveSkip(q, val === "known");
    };
  });
}

function resolveSkip(q, known) {
  const id = q.word.id;
  const isCard = q.kind === "card";
  if (known) {
    const st = stateOf(id);
    st.status = "mastered";
    st.manual = true;                 // 手动标记，后续不抽到
    st.interval = 180;
    st.due = addDays(today(), 180);
    st.reps = Math.max(st.reps, 3);
    st.ease = Math.max(st.ease, 2.6);
    st.wrong = 0;
    save();
    toast(`「${q.word.word}」已放进已掌握词库`);
    if (isCard) {
      // 已掌握：把这个词在本轮的所有题都移出队列
      session.queue = session.queue.filter(x => x.word?.id !== id);
      session.total = session.queue.length;
      save();
      if (session.i >= session.queue.length) return finishSession();
      return renderQuestion();
    }
  } else {
    gradeWord(id, 0);
    recordWrong(id, isCard ? "pronounce" : (q.kind === "reveal" ? "recall" : q.kind));
    markDay(0);
    if (isCard) return advance(true);
  }
  if (!(session.newIds || []).includes(id)) session.reviewed.add(id);
  session.answered += 1;
  advance(false, true);
}

/* ---------- 已掌握词库 ---------- */
const isManualMastered = w => !!DB.states[w.id]?.manual;
function renderKnown() {
  const list = WORDS.filter(isManualMastered);
  $("#knownCount").textContent = `${list.length} 个`;
  $("#knownList").innerHTML = list.length
    ? list.slice(0, 40).map(w => `
      <div class="word-row">
        <div class="w-txt">
          <div><span class="w-en">${esc(w.word)}</span><span class="w-ph">${esc(w.phonetic)}</span></div>
          <div class="w-cn">${esc(w.meaning)}</div>
        </div>
        <button class="spk" data-spk="${w.id}">🔊</button>
      </div>`).join("") + (list.length > 40 ? `<p class="fine">还有 ${list.length - 40} 个…</p>` : "")
    : `<div class="empty"><span class="emoji">📚</span>还没有手动标记为「完全掌握」的词</div>`;
}

function isCorrect(q) {
  if (q.kind === "spell") return norm($("#spellInput").value) === norm(q.word.word);
  if (q.kind === "listen" || q.kind === "choice") return session.pick != null && q.opts[session.pick] === q.answer;
  return false;
}
const norm = s => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

function updateComboUI() {
  const wrap = $("#lessonBarWrap");
  const pill = $("#lessonCombo");
  const c = session?.combo || 0;
  if (wrap) wrap.classList.toggle("on-fire", c >= 3);
  if (pill) {
    if (c >= 3) {
      pill.hidden = false;
      pill.textContent = `🔥 ${c}连击`;
    } else {
      pill.hidden = true;
    }
  }
}
function showFeedback(ok, q) {
  const c = session?.combo || 0;
  if (ok) {
    playComboSfx(c || 1);
    if (DB.profile.voice && c > 0 && c % 5 === 0) speakKind("correct", Buddy.line("correct"));
  } else {
    sfx("bad");
    if (DB.profile.voice) speakKind("wrong", Buddy.line("wrong"));
  }
  const fb = $("#feedback");
  fb.className = `feedback ${ok ? "good" : "bad"} show`;
  $("#fbTitle").textContent = ok ? (c >= 5 ? `🔥 ${c} 连击！太稳了` : c >= 3 ? `✨ ${c} 连击！` : "答对了！") : "再看一眼";
  $("#fbAnswer").textContent = ok
    ? (q.kind === "card" ? "" : `${q.word.word} · ${q.word.meaning}`)
    : `${q.word.word}${q.word.phonetic ? " " + q.word.phonetic : ""} · ${q.word.meaning}`;
  const check = $("#checkBtn");
  check.textContent = "继续";
  check.className = "btn btn-blue btn-block";
  check.disabled = false;
  check.style.display = "";
  $("#skipBtn").style.display = "none";
  if (ok) $("#qbody").classList.add("celebrate");
  else $("#qbody").classList.add("shake");
}

function advance(fromCard, skipped) {
  const s = session;
  try { cardSR?.abort?.(); } catch {}
  const q = s.queue[s.i];
  if (q.kind === "card" && !s.newSeen.has(q.word.id)) {
    const st = stateOf(q.word.id);
    if (st.status === "new") { st.status = "learning"; st.due = addDays(today(), 1); }
    s.newSeen.add(q.word.id);
    dayRec().new += 1;
    save();
  }
  s.checked = false;
  s.revealed = false;
  s.pick = null;
  s.i += 1;
  $("#feedback").className = "feedback";
  $("#qbody").classList.remove("shake", "celebrate");
  $("#skipBtn").style.display = "block";
  if (fromCard || skipped) { /* 已计分 */ }
  renderQuestion();
}

function markDay(correct) {
  const d = dayRec();
  d.total += 1;
  d.correct += correct;
  save();
}

/* ---------- 新词卡片语音验证（0 等待开麦 + 实时边说边判） ---------- */
let cardSR = null;
function cardSpeechVerify(q) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const box = $("#cardVerify");
  const check = $("#checkBtn");
  if (!SR) {
    toast("这台 iPad 的浏览器不支持语音识别，建议用 Safari 打开");
    return advance(true);
  }
  if (!box) return advance(true);

  // 停掉正在播的音频并复用已有识别器，避免扬声器回声与状态残留
  stopWordAudio();
  try { cardSR?.abort?.(); } catch {}
  try { cardSR = new SR(); } catch { return advance(true); }

  cardSR.lang = "en-GB";
  cardSR.interimResults = true;
  cardSR.maxAlternatives = 5;

  let handled = false;
  let lastHeard = "";
  let bestHit = { ok: false, score: 0, heard: "" };
  let guardTimer = null;

  const alive = () => !!session && session.queue[session.i] === q;
  const cleanup = () => { if (guardTimer) { clearTimeout(guardTimer); guardTimer = null; } };
  const skip = () => { try { cardSR?.abort?.(); } catch {} advance(true); };

  const passNow = heard => {
    if (handled) return;
    handled = true;
    cleanup();
    try { cardSR.abort(); } catch {}
    if (!alive()) return;
    box.innerHTML = `<span class="cv-ok">✓ ${heard ? "听到：" + esc(heard) : "通过"}，秒过！</span>`;
    playComboSfx(3);
    check.disabled = true;
    setTimeout(() => { if (alive()) advance(true); }, 320);
  };
  const failNow = heard => {
    if (handled) return;
    handled = true;
    cleanup();
    try { cardSR.abort(); } catch {}
    if (!alive()) return;
    recordWrong(q.word.id, "pronounce");
    save();
    q._srFails = (q._srFails || 0) + 1;
    if (q._srFails >= 2) {
      box.innerHTML = `<span class="cv-tip">已跟读练习，点下方按钮直接继续 ›</span>`;
      q._srSkip = true;                 // 交给 checkBtn 主处理器跳过，避免双 handler
      check.disabled = false;
      check.textContent = "继续下一题 ›";
    } else {
      box.innerHTML = `<span class="cv-bad">听到「${esc(heard || "没听清")}」，靠近麦克风再读一次</span><br><button type="button" class="cv-skip" id="cardSkipSpeech2">先跳过跟读 ›</button>`;
      const sk = $("#cardSkipSpeech2");
      if (sk) sk.onclick = skip;
      check.disabled = false;
      check.textContent = "🎤 再读一次";
    }
    sfx("bad");
  };

  check.disabled = true;
  check.textContent = "🔴 正在听…请直接读";
  box.innerHTML = `<span class="cv-tip">🎤 请读出 <b>${esc(q.word.word)}</b>（可先点 🔊 听一遍）</span>`;

  cardSR.onresult = e => {
    if (handled || !alive()) return;
    const res = e.results[e.results.length - 1];
    const alts = [...res].map(r => r.transcript).filter(Boolean);
    if (alts[0]) {
      lastHeard = alts[0];
      box.innerHTML = `<span class="cv-tip">🎤 实时听到：<b>${esc(lastHeard)}</b></span>`;
    }
    for (const t of alts) {
      const m = Buddy.matchPronunciation(t, q.word.word);
      if (m.score > bestHit.score) bestHit = { ...m, heard: t };
      if (m.ok) return passNow(t);
    }
    if (res.isFinal) failNow(bestHit.heard || lastHeard);
  };
  cardSR.onerror = err => {
    if (handled) return;
    handled = true;
    cleanup();
    if (!alive()) return;
    const fatal = ["not-allowed", "service-not-allowed", "audio-capture"].includes(err.error);
    const tip = err.error === "no-speech"
      ? "没听到声音，靠近麦克风再点一次"
      : (fatal ? "这台设备暂时无法语音识别，可先跳过" : "这次没识别出来，可再试一次或直接跳过");
    if (fatal) {
      q._srSkip = true;
      toast("语音识别不可用，已切到跳过模式");
    }
    box.innerHTML = `<span class="cv-bad">${tip}</span><br><button type="button" class="cv-skip" id="cardSkipSpeechErr">先跳过跟读 ›</button>`;
    const sk = $("#cardSkipSpeechErr");
    if (sk) sk.onclick = skip;
    check.disabled = false;
    check.textContent = fatal ? "继续下一题 ›" : "🎤 再读一次";
  };
  cardSR.onend = () => {
    cleanup();
    if (!alive() || handled) return;
    if (bestHit.ok) return passNow(bestHit.heard);
    if (lastHeard) return failNow(lastHeard);
    box.innerHTML = `<span class="cv-bad">没听到完整声音，再点一次直接读</span><br><button type="button" class="cv-skip" id="cardSkipSpeechEnd">先跳过跟读 ›</button>`;
    const sk = $("#cardSkipSpeechEnd");
    if (sk) sk.onclick = skip;
    check.disabled = false;
    check.textContent = "🎤 再读一次";
  };

  try {
    cardSR.start();
    guardTimer = setTimeout(() => {
      if (!handled) { try { cardSR.stop(); } catch {} }
    }, 4500);
  } catch {
    cleanup();
    check.disabled = false;
    check.textContent = "🎤 再读一次";
  }
}

/* ---------- 结束 ---------- */
/** 结算一局：XP、当天复习数、连胜统一入账（中途退出也走这里，避免丢 XP） */
function bankSession(s, finalXp = s.xp) {
  DB.profile.totalXp += finalXp;
  const d = dayRec();
  d.xp += finalXp;
  d.rev += [...s.reviewed].filter(id => !s.newSeen.has(id)).length;
  if (s.answered > 0) markActive();
  save(true);
}
let pendingStreakIgnition = null;
function animateCount(el, target) {
  if (!el) return;
  const start = performance.now();
  const dur = 680;
  function step(now) {
    const t = Math.min(1, (now - start) / dur);
    const eased = 1 - Math.pow(1 - t, 3);
    el.textContent = Math.round(target * eased);
    if (t < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}
function finishSession() {
  const s = session;
  const acc = s.answered ? Math.round(s.correct / s.answered * 100) : 100;
  const newDone = s.newSeen.size;
  const revDone = [...s.reviewed].filter(id => !s.newSeen.has(id)).length;
  const perfectBonus = (s.answered >= 5 && acc === 100) ? 15 : 0;
  const boosted = isXpBoostActive();
  const rawTotal = s.xp + perfectBonus;
  const finalXp = boosted ? rawTotal * 2 : rawTotal;
  const prevStreak = DB.profile.streak || 0;
  // 用独立日期标记「今日首局奖励」，避免中途退出后被误判为已领
  const wasFirstToday = DB.profile.boostDate !== today();

  bankSession(s, finalXp);
  // 每日首局完成赠送 10 分钟双倍经验药水，诱导乘胜追击再刷 1-2 局
  let grantedBoost = false;
  if (wasFirstToday) {
    DB.profile.boostDate = today();
    activateXpBoost(10);
    grantedBoost = true;
    pendingStreakIgnition = prevStreak;
  }
  save(true);

  $("#resTitle").textContent = acc === 100 && s.answered >= 5 ? "完美通关！🏆" : (s.title === "今日学习" ? "这一小节搞定！" : "训练完成！");
  animateCount($("#resXp"), finalXp);
  $("#resAcc").textContent = acc + "%";
  $("#resNew").textContent = newDone;
  $("#resRev").textContent = revDone;
  $("#resStreak").textContent = DB.profile.streak;

  const badge = $("#resBoostBadge");
  if (badge) {
    if (grantedBoost) {
      badge.hidden = false;
      badge.textContent = "🎁 首局奖励：已激活 10 分钟 2× XP 药水！";
    } else if (boosted) {
      badge.hidden = false;
      badge.textContent = "⚡ 2× XP 双倍经验已暴击生效！";
    } else {
      badge.hidden = true;
    }
  }
  const bd = $("#resBreakdown");
  if (bd) {
    const basePart = Math.max(0, s.xp - (s.comboBonus || 0));
    const rows = [
      `<div class="rb-row"><span>答题基础经验</span><b>+${basePart} XP</b></div>`,
      s.comboBonus ? `<div class="rb-row"><span>🔥 最高 ${s.maxCombo} 连击奖励</span><b>+${s.comboBonus} XP</b></div>` : "",
      perfectBonus ? `<div class="rb-row gold"><span>💯 全对完美奖励</span><b>+${perfectBonus} XP</b></div>` : "",
      boosted ? `<div class="rb-row gold"><span>⚡ 双倍经验药水</span><b>× 2</b></div>` : "",
    ].filter(Boolean);
    bd.innerHTML = rows.join("");
  }
  const moreBtn = $("#resMore");
  if (moreBtn) {
    const hasMore = todayNewDone() < DB.profile.dailyNew || dueWords().length > 0;
    moreBtn.hidden = !(isXpBoostActive() || hasMore);
    moreBtn.textContent = isXpBoostActive() ? "趁 2× XP 再来一局 ⚡" : "再来一小节 ›";
    moreBtn.onclick = () => {
      $("#result").classList.remove("open");
      startDaily();
    };
  }

  $("#lesson").classList.remove("open");
  $("#result").classList.add("open");
  if (s.special) {
    DB.profile.specialDone = DB.profile.specialDone || {};
    DB.profile.specialDone[`${s.special.unit}-${s.special.kind}`] = true;
    DB.profile.specialStats = DB.profile.specialStats || {};
    DB.profile.specialStats[`${s.special.unit}-${s.special.kind}`] = {
      acc: s.answered ? Math.round(s.correct / s.answered * 100) : 0,
      date: today(),
    };
    save(true);
  }
  confetti();
  sfx("done");
  if (DB.profile.voice && s.title === "今日学习") speakKind("finish");
  Buddy.onSessionEnd(s);
  session = null;
  renderHome();
}

$("#resDone").onclick = () => {
  $("#result").classList.remove("open");
  showPage("home");
  if (pendingStreakIgnition !== null) {
    const prev = pendingStreakIgnition;
    pendingStreakIgnition = null;
    maybeShowStreakIgnition(prev);
  }
};

$("#quitBtn").onclick = () => {
  if (!session) return;
  if (!confirm("确定退出当前学习？已答的题和获得的 XP 会保留。")) return;
  bankSession(session, isXpBoostActive() ? session.xp * 2 : session.xp);
  session = null;
  $("#lesson").classList.remove("open");
  renderHome();
  toast("进度已保存");
};

/* ---------- 错词本 ---------- */
function renderWrong() {
  const list = wrongWords();
  $("#wrongCount").textContent = list.length;
  $("#drillBtn").disabled = !list.length;
  $("#wrongList").innerHTML = list.length
    ? list.map(w => {
      const by = DB.states[w.id].wrongBy || {};
      const tags = Object.entries(by).filter(([, v]) => v > 0)
        .map(([k, v]) => `<span class="w-type t-${k}">${TYPE_LABEL[k] || k} ${v}</span>`).join("");
      return `
      <div class="word-row">
        <div class="w-txt">
          <div><span class="w-en">${esc(w.word)}</span><span class="w-ph">${esc(w.phonetic)}</span></div>
          <div class="w-cn">${esc(w.meaning)}</div>
          ${tags ? `<div class="w-types">${tags}</div>` : ""}
        </div>
        <span class="w-badge">再对 ${DB.states[w.id].wrong} 次</span>
        <button class="spk" data-spk="${w.id}">🔊</button>
      </div>`;
    }).join("")
    : `<div class="empty"><span class="emoji">🎯</span>还没有错词<br>答错的单词会自动收录到这里</div>`;
}
$("#knownList").addEventListener("click", e => {
  const b = e.target.closest("[data-spk]");
  if (b) playAudio(Number(b.dataset.spk), b);
});
$("#wrongList").addEventListener("click", e => {
  const b = e.target.closest("[data-spk]");
  if (b) playAudio(Number(b.dataset.spk), b);
});
$("#drillBtn").onclick = () => startDrill("all");
$("#drillTypes")?.addEventListener("click", e => {
  const b = e.target.closest("[data-drill]");
  if (b) startDrill(b.dataset.drill);
});
$("#sprintBtn").onclick = startSprint;

/* ---------- 统计 ---------- */
function renderStats() {
  const learned = learnedCount(), mastered = masteredCount(), due = dueWords().length;
  const totalXp = DB.profile.totalXp;
  const todayRec = DB.days[today()] || { total: 0 };
  $("#statCards").innerHTML = `
    <div class="s-card"><b>${learned}</b><span>已学单词</span></div>
    <div class="s-card"><b>${mastered}</b><span>已掌握</span></div>
    <div class="s-card"><b>${due}</b><span>今日待复习</span></div>
    <div class="s-card"><b>${todayRec.total}</b><span>今日答题</span></div>
    <div class="s-card"><b>${DB.profile.streak}</b><span>连续打卡（天）</span></div>
    <div class="s-card"><b>${totalXp}</b><span>累计 XP</span></div>`;

  const learning = learned - mastered;
  const untouched = WORDS.length - learned;
  const pct = Math.round(mastered / WORDS.length * 100);
  $("#masterRing").innerHTML = `
    <div class="donut" style="background:conic-gradient(var(--green) 0 ${pct}%, #b8e986 ${pct}% ${Math.round(learned / WORDS.length * 100)}%, #eee 0)">
      <div><b>${pct}%</b><small>已掌握</small></div>
    </div>
    <div class="legend">
      <div><i style="background:var(--green)"></i>已掌握<span class="v">${mastered}</span></div>
      <div><i style="background:#b8e986"></i>学习中<span class="v">${learning}</span></div>
      <div><i style="background:#eee"></i>未学习<span class="v">${untouched}</span></div>
    </div>`;

  renderHeatmap();
  renderKnown();
}

function renderHeatmap() {
  const weeks = 16;
  const t = new Date();
  // 找到本周周一
  const dow = (t.getDay() + 6) % 7;
  const thisMon = new Date(t.getFullYear(), t.getMonth(), t.getDate() - dow);
  const start = new Date(thisMon.getFullYear(), thisMon.getMonth(), thisMon.getDate() - (weeks - 1) * 7);
  const cells = [];
  for (let i = 0; i < weeks * 7; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const ds = dateStr(d);
    const rec = DB.days[ds];
    const n = rec ? rec.total : 0;
    const lvl = n === 0 ? 0 : n < 10 ? 1 : n < 25 ? 2 : n < 45 ? 3 : 4;
    cells.push(`<div class="hm-cell l${lvl} ${d > t ? "future" : ""}" title="${ds} · ${n} 题"></div>`);
  }
  $("#heatmap").innerHTML = cells.join("");
  $("#heatLegend").innerHTML = `少 <span class="hm-cell l0"></span><span class="hm-cell l1"></span><span class="hm-cell l2"></span><span class="hm-cell l3"></span><span class="hm-cell l4"></span> 多`;
}

/* ---------- 设置 ---------- */
function renderSettings() {
  const p = DB.profile;
  $("#dailyNew").value = p.dailyNew;
  $("#dailyNewVal").textContent = p.dailyNew;
  $("#reviewCap").value = p.reviewCap;
  $("#reviewCapVal").textContent = p.reviewCap;
  $("#autoAudio").checked = p.autoAudio;
  $("#sfxOn").checked = p.sfx;
  $("#voiceOn").checked = p.voice !== false;
  $("#cardSpeechOn").checked = p.cardSpeech !== false;
  const srSupported = !!(window.SpeechRecognition || window.webkitSpeechRecognition);
  const srEl = $("#srState");
  if (srEl) {
    srEl.textContent = srSupported ? "支持" : "不支持";
    srEl.className = "offline-badge " + (srSupported ? "ok" : "warn");
  }
  $("#learnerName").value = p.name || "ZOE";
  $$("#themeSeg button").forEach(b => b.classList.toggle("on", b.dataset.theme === (p.theme || "auto")));
  updateOfflineState();
  fetch("sw.js").then(r => r.text()).then(t => {
    const m = t.match(/ket-v\d+/);
    const el = $("#appVersion");
    if (el) el.textContent = m ? m[0] : "未知";
  }).catch(() => {});
}
function updateOfflineState() {
  const el = $("#offlineState"), hint = $("#offlineHint");
  if (!el) return;
  const say = (text, cls, h) => {
    el.textContent = text; el.className = "offline-badge " + cls;
    if (hint) { hint.textContent = h; hint.style.display = h ? "" : "none"; }
  };
  if (!("serviceWorker" in navigator)) {
    say("不支持", "warn", "当前浏览器不支持离线缓存，建议用 Safari / Chrome 打开。");
    return;
  }
  if (!window.isSecureContext) {
    say("未启用（需 HTTPS）", "warn",
      "当前是局域网 http 地址，浏览器不提供离线缓存。想要装成完全离线的 App，请用 deploy-vercel.command 部署出 https 地址后再添加到主屏幕。");
    return;
  }
  navigator.serviceWorker.getRegistration().then(r => {
    say(r ? "已启用" : "未启用", r ? "ok" : "warn",
      r ? "网页与用过的音频已缓存，断网也能继续学。" : "首次打开后会自动启用。");
  }).catch(() => say("未知", "warn", ""));
}
$("#dailyNew").addEventListener("input", e => {
  DB.profile.dailyNew = Number(e.target.value);
  $("#dailyNewVal").textContent = e.target.value;
  save(true);
});
$("#reviewCap").addEventListener("input", e => {
  DB.profile.reviewCap = Number(e.target.value);
  $("#reviewCapVal").textContent = e.target.value;
  save(true);
});
$("#autoAudio").addEventListener("change", e => { DB.profile.autoAudio = e.target.checked; save(true); });
$("#sfxOn").addEventListener("change", e => {
  DB.profile.sfx = e.target.checked; save(true);
  if (e.target.checked) { ensureAudio(); sfx("ok"); }
});
$("#cardSpeechOn").addEventListener("change", e => {
  DB.profile.cardSpeech = e.target.checked;
  DB.profile.cardSpeechManual = true;
  save(true);
});
$("#voiceOn").addEventListener("change", e => {
  DB.profile.voice = e.target.checked; save(true);
  if (e.target.checked) sayZh("语音鼓励已打开");
});
$("#learnerName").addEventListener("input", e => {
  DB.profile.name = e.target.value.trim() || "ZOE";
  save();
});
$("#cacheAudioBtn")?.addEventListener("click", async () => {
  const btn = $("#cacheAudioBtn");
  if (!btn || btn.disabled) return;
  const pool = [...wrongWords(), ...dueWords(), ...freshWords(120)];
  const targets = [...new Map(pool.map(w => [w.id, w])).values()].slice(0, 120);
  if (!targets.length) return toast("近期音频都已就绪");
  btn.disabled = true;
  const total = targets.length;
  const batchSize = 6;
  for (let i = 0; i < total; i += batchSize) {
    const batch = targets.slice(i, i + batchSize);
    await Promise.all(batch.map(w =>
      fetch(`audio/${w.id}.mp3`).then(r => r.ok ? r.arrayBuffer() : null).catch(() => null)
    ));
    btn.textContent = `${Math.min(total, i + batch.length)}/${total}`;
  }
  btn.disabled = false;
  btn.textContent = "已缓存 ✓";
  toast(`已预缓存 ${total} 个常用单词音频，播放更跟手！`);
});
$("#forceUpdate").addEventListener("click", async () => {
  if (!confirm("强制更新会重新下载所有资源，学习进度不会丢失。继续？")) return;
  try {
    const rs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(rs.map(r => r.unregister()));
    const cs = await caches.keys();
    await Promise.all(cs.map(k => caches.delete(k)));
  } catch {}
  location.href = location.pathname + "?fresh=" + Date.now();
});
$("#reportBtn").addEventListener("click", () => Buddy.openReport());
$("#reportClose").addEventListener("click", () => $("#report").classList.remove("open"));
$("#themeSeg").addEventListener("click", e => {
  const b = e.target.closest("button");
  if (!b) return;
  DB.profile.theme = b.dataset.theme;
  save(true); applyTheme(); renderSettings();
});

$("#exportBtn").onclick = () => {
  const blob = new Blob([JSON.stringify(DB)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `ket-progress-${today()}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast("已导出备份文件");
};
$("#importBtn").onclick = () => $("#importFile").click();
$("#importFile").addEventListener("change", e => {
  const f = e.target.files[0];
  if (!f) return;
  const r = new FileReader();
  r.onload = () => {
    try {
      const data = JSON.parse(r.result);
      if (!data.states || !data.profile) throw new Error("格式不对");
      DB = Object.assign(freshDB(), data);
      // 旧备份可能缺少后来新增的 profile 字段，与 loadDB 一样补默认值
      DB.profile = Object.assign(freshDB().profile, data.profile || {});
      DB.v = 2;
      Buddy.init();
      Game.ensureProfile();
      save(true);
      renderHome(); renderSettings();
      toast("进度已导入");
    } catch (err) { toast("导入失败：文件格式不对"); }
  };
  r.readAsText(f);
  e.target.value = "";
});
$("#resetBtn").onclick = () => {
  if (!confirm("确定清空全部学习进度？此操作不可撤销。")) return;
  if (!confirm("真的确定？建议先导出备份。")) return;
  DB = freshDB();
  // 重置后必须重新补齐伙伴/游戏字段，否则伙伴页、宝箱、答题奖励都会报错
  Buddy.init();
  Game.ensureProfile();
  save(true);
  renderHome(); renderSettings();
  toast("已重置");
};

/* ---------- 小工具 ---------- */
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function shuffle(a) {
  const r = [...a];
  for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; }
  return r;
}
const pick = a => a[Math.floor(Math.random() * a.length)];
let toastTimer = null;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg; t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2200);
}

/* ---------- 启动 ---------- */
async function boot() {
  try {
    const res = await fetch("words.json", { cache: "no-cache" });
    WORDS = await res.json();
  } catch (e) {
    $("#boot").innerHTML = `<p style="padding:30px;text-align:center;line-height:1.8">
      词库载入失败。<br>请确认通过本地服务器打开（不要直接双击 html）。<br><br>
      在电脑终端执行：<br><code>cd ket-app && python3 -m http.server 8000</code></p>`;
    return;
  }
  DB = loadDB();
  DB.profile.streak = computeStreak();
  // v49 迁移：修复旧版识别失败导致的永久关闭
  if (DB.profile.cardSpeech === false && !DB.profile.cardSpeechManual) {
    DB.profile.cardSpeech = true;
    save(true);
  }
  Buddy.init();
  applyTheme();
  $("#userName").textContent = DB.profile.name || "ZOE";
  renderHome();
  showPage("home");
  setTimeout(() => $("#boot").classList.add("hide"), 250);
  if (DB.profile.autoAudio) preloadNextAudio();
  // 预加载常用音效与语音，避免第一次播放延迟
  Object.values(SFX_FILES).forEach(src => {
    if (!sfxCache[src]) { const a = new Audio(src); a.preload = "auto"; sfxCache[src] = a; }
  });
  ["correct-1", "correct-2", "correct-3", "correct-4", "wrong-1", "wrong-2", "wrong-3", "finish-1", "chest-1", "levelup-1", "game-1"].forEach(k => {
    const src = `audio/voice/${k}.mp3`;
    if (!voiceCache[src]) { const a = new Audio(src); a.preload = "auto"; voiceCache[src] = a; }
  });
}

function computeStreak() {
  const last = DB.profile.lastActive;
  if (!last) return 0;
  const t = today();
  if (last === t || last === addDays(t, -1)) return DB.profile.streak;
  // 恰好漏打卡 1 天且持有冻结卡：自动消耗 1 张保住连胜
  if (last === addDays(t, -2) && DB.profile.streak > 0 && (DB.profile.freezes || 0) > 0) {
    DB.profile.freezes -= 1;
    DB.profile.lastActive = addDays(t, -1);
    DB.profile.freezeUsedDate = addDays(t, -1);
    save(true);
    setTimeout(() => toast(`❄️ 连胜冻结卡帮你保住了 ${DB.profile.streak} 天连胜！`), 900);
    return DB.profile.streak;
  }
  return 0;
}

function preloadNextAudio() {
  const next = freshWords(3);
  next.forEach(w => { const a = new Audio(); a.src = `audio/${w.id}.mp3`; a.preload = "auto"; });
}

/* Service Worker */
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" })
      .then(reg => { reg.update().catch(() => {}); })
      .catch(() => {});
    // 新版本接管时自动刷新一次（仅当之前已安装过）
    if (hadController) {
      let reloaded = false;
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (reloaded) return;
        reloaded = true;
        location.reload();
      });
    }
  });
}

boot();
