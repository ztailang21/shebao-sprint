(() => {
  'use strict';

  const DATA = window.SHEBAO_CURRICULUM;
  if (!DATA) {
    document.getElementById('app-main').innerHTML = '<div class="card" style="padding:24px">课程数据加载失败，请确认 data/curriculum.js 存在。</div>';
    return;
  }

  const STORAGE_KEY = 'shebao-sprint-state-v1';
  const SYNC_KEY_STORAGE = 'shebao-sprint-sync-key';
  const QUESTIONS = DATA.questions;
  const STAGES = DATA.stages;
  const BY_ID = new Map(QUESTIONS.map(q => [q.id, q]));
  const BY_NUM = new Map(QUESTIONS.map(q => [q.num, q]));
  const STAGE_BY_ID = new Map(STAGES.map(s => [s.id, s]));

  // ---------------- State & Persistence ----------------
  function defaultState() {
    return {
      progress: {},
      labs: { pension: false, medical: false, aaron: false },
      prefs: { hideQuestion: false, autoCloze: false },
      prefsAt: 0,
      updatedAt: 0
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      return {
        ...defaultState(),
        ...parsed,
        progress: parsed.progress || {},
        labs: { pension: false, medical: false, aaron: false, ...(parsed.labs || {}) },
        prefs: { hideQuestion: false, autoCloze: false, ...(parsed.prefs || {}) }
      };
    } catch {
      return defaultState();
    }
  }

  let state = loadState();
  let syncKey = '';
  try { syncKey = localStorage.getItem(SYNC_KEY_STORAGE) || ''; } catch {}
  let syncTimer = null;

  function getItem(id) {
    const rec = state.progress[id];
    return {
      status: rec?.status || 'unseen',
      star: Boolean(rec?.star),
      starAt: rec?.starAt || 0,
      note: rec?.note || '',
      noteAt: rec?.noteAt || 0,
      rubric: Array.isArray(rec?.rubric) ? rec.rubric : [],
      updatedAt: rec?.updatedAt || 0
    };
  }

  function updateItem(id, patch) {
    const cur = getItem(id);
    const now = Date.now();
    const next = { ...cur, ...patch, updatedAt: now };
    if ('star' in patch) next.starAt = now;
    if ('note' in patch) next.noteAt = now;
    state.progress[id] = next;
    state.updatedAt = now;
    saveState();
  }

  function saveState(skipCloud = false) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {}
    updateHeaderBadges();
    if (!skipCloud && syncKey && location.protocol.startsWith('http')) {
      clearTimeout(syncTimer);
      syncTimer = setTimeout(() => pushCloudSync(), 800);
    }
  }

  function mergeStatesClient(left, right) {
    const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
    const num = v => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
    const progress = {};
    const ids = new Set([...Object.keys(obj(left.progress)), ...Object.keys(obj(right.progress))]);
    for (const id of ids) {
      const a = obj(obj(left.progress)[id]);
      const b = obj(obj(right.progress)[id]);
      const pick = num(b.updatedAt) >= num(a.updatedAt) ? b : a;
      const other = pick === b ? a : b;
      progress[id] = {
        status: pick.status ?? other.status ?? 'unseen',
        star: num(b.starAt) >= num(a.starAt) ? Boolean(b.star) : Boolean(a.star),
        starAt: Math.max(num(a.starAt), num(b.starAt)),
        note: num(b.noteAt) >= num(a.noteAt) ? (b.note ?? '') : (a.note ?? ''),
        noteAt: Math.max(num(a.noteAt), num(b.noteAt)),
        rubric: Array.from(new Set([...(Array.isArray(a.rubric) ? a.rubric : []), ...(Array.isArray(b.rubric) ? b.rubric : [])])),
        updatedAt: Math.max(num(a.updatedAt), num(b.updatedAt))
      };
    }
    const labs = {
      pension: Boolean(obj(left.labs).pension || obj(right.labs).pension),
      medical: Boolean(obj(left.labs).medical || obj(right.labs).medical),
      aaron: Boolean(obj(left.labs).aaron || obj(right.labs).aaron)
    };
    const prefs = num(right.prefsAt) >= num(left.prefsAt) ? { ...defaultState().prefs, ...obj(right.prefs) } : { ...defaultState().prefs, ...obj(left.prefs) };
    return {
      progress,
      labs,
      prefs,
      prefsAt: Math.max(num(left.prefsAt), num(right.prefsAt)),
      updatedAt: Math.max(num(left.updatedAt), num(right.updatedAt))
    };
  }

  // ---------------- UI Session State ----------------
  const ui = {
    view: 'route',
    studyId: QUESTIONS[0].id,
    studySort: 'stage', // 'stage' | 'num'
    studyFilter: 'all', // 'all' | 'unseen' | 'fuzzy' | 'mastered' | 'star' | 'must'
    studyStageFilter: 0, // 0 = all
    studySearch: '',
    clozeOn: Boolean(state.prefs.autoCloze),
    showQuestionOverride: null,
    answerExpanded: true,
    mobileSidebarCollapsed: true,
    // Flashcards
    flashPool: 'due', // 'due' | 'fuzzy' | 'must' | 'all' | 'stage-N'
    flashQueue: [],
    flashIndex: 0,
    flashFlipped: false,
    flashShowHint: false,
    flashShowFull: false,
    // Lab
    labTab: 'pension', // 'pension' | 'medical' | 'aaron'
    pensionQuiz: null,
    pensionSandbox: { startAge: 30, retireAge: 60, baseWage: 5000, avgWage: 20000, rate: 0 },
    medicalQuiz: null,
    medicalSandbox: { total: 70000, outCat: 20000, isSecond: false, cap: 40000, mode: 'textbook' },
    aaron: { g: 4.0, n: -0.5, r: 5.5 },
    // Cheat sheet
    cheatTab: 'matrices' // 'matrices' | 'timeline' | 'theorists' | 'numbers'
  };

  // ---------------- Helpers ----------------
  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtMoney(n, digits = 0) {
    return Number(n).toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  }

  function calcStats() {
    let mastered = 0, fuzzy = 0, unseen = 0, starred = 0;
    let remainingMin = 0;
    const stageStats = new Map();
    for (const s of STAGES) {
      const qs = QUESTIONS.filter(q => q.stage === s.id);
      let sm = 0, sf = 0;
      for (const q of qs) {
        const it = getItem(q.id);
        if (it.status === 'mastered') { mastered++; sm++; }
        else if (it.status === 'fuzzy') { fuzzy++; sf++; }
        else { unseen++; }
        if (it.star) starred++;
      }
      const ratioLeft = qs.length ? (qs.length - sm) / qs.length : 0;
      remainingMin += Math.round(s.minutes * ratioLeft);
      stageStats.set(s.id, { total: qs.length, mastered: sm, fuzzy: sf, pct: qs.length ? Math.round((sm / qs.length) * 100) : 0 });
    }
    const labsDone = (state.labs.pension ? 1 : 0) + (state.labs.medical ? 1 : 0);
    return { total: QUESTIONS.length, mastered, fuzzy, unseen, starred, remainingMin, labsDone, stageStats };
  }

  function nextUnmasteredId(stageId = 0) {
    const list = stageId ? QUESTIONS.filter(q => q.stage === stageId) : QUESTIONS;
    const fuzzy = list.find(q => getItem(q.id).status === 'fuzzy');
    if (fuzzy) return fuzzy.id;
    const unseen = list.find(q => getItem(q.id).status === 'unseen');
    if (unseen) return unseen.id;
    return (list[0] || QUESTIONS[0]).id;
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2200);
  }

  function updateHeaderBadges() {
    const st = calcStats();
    const due = st.unseen + st.fuzzy;
    const pill = document.getElementById('flash-due-pill');
    if (pill) pill.textContent = String(due);
  }

  // ---------------- Cloud Sync ----------------
  function setSyncUI(status, text) {
    const btn = document.getElementById('sync-btn');
    const lbl = document.getElementById('sync-label');
    if (btn) btn.dataset.status = status;
    if (lbl) lbl.textContent = text;
  }

  async function pullCloudSync(silent = false) {
    if (!syncKey || !location.protocol.startsWith('http')) return;
    setSyncUI('syncing', '同步中...');
    try {
      const res = await fetch(`/api/sync?key=${encodeURIComponent(syncKey)}`);
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || '同步失败');
      if (data.exists && data.state) {
        state = mergeStatesClient(state, data.state);
        saveState(true);
      }
      await pushCloudSync(true);
      setSyncUI('synced', `云端已连 · ${syncKey.slice(0, 10)}`);
      if (!silent) showToast('已与云端合并最新进度');
      renderCurrentView();
    } catch (err) {
      setSyncUI('error', '同步离线');
      if (!silent) document.getElementById('sync-dialog-msg').textContent = `连接失败：${err.message}（本地离线访问时自动仅用浏览器存储）`;
    }
  }

  async function pushCloudSync(silent = false) {
    if (!syncKey || !location.protocol.startsWith('http')) return;
    setSyncUI('syncing', '上传中...');
    try {
      const res = await fetch(`/api/sync?key=${encodeURIComponent(syncKey)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || '上传失败');
      if (data.state) {
        state = mergeStatesClient(state, data.state);
        saveState(true);
      }
      setSyncUI('synced', `已同步 · ${syncKey.slice(0, 10)}`);
      if (!silent) document.getElementById('sync-dialog-msg').textContent = '同步成功！进度已保存至云端。';
    } catch (err) {
      setSyncUI('error', '同步重试');
      if (!silent) document.getElementById('sync-dialog-msg').textContent = `同步暂不可用：${err.message}`;
    }
  }

  // ---------------- Pomodoro Timer ----------------
  const pomo = { seconds: 25 * 60, running: false, interval: null };
  function renderTimer() {
    const m = String(Math.floor(pomo.seconds / 60)).padStart(2, '0');
    const s = String(pomo.seconds % 60).padStart(2, '0');
    document.getElementById('timer-display').textContent = `${m}:${s}`;
    document.getElementById('timer-btn').classList.toggle('is-running', pomo.running);
  }
  function toggleTimer() {
    if (pomo.running) {
      clearInterval(pomo.interval);
      pomo.running = false;
      renderTimer();
      return;
    }
    if (pomo.seconds <= 0) pomo.seconds = 25 * 60;
    pomo.running = true;
    renderTimer();
    pomo.interval = setInterval(() => {
      pomo.seconds -= 1;
      if (pomo.seconds <= 0) {
        clearInterval(pomo.interval);
        pomo.running = false;
        showToast('🍅 25分钟专注完成！休息 5 分钟再冲下一关');
      }
      renderTimer();
    }, 1000);
  }
  function resetTimer() {
    clearInterval(pomo.interval);
    pomo.running = false;
    pomo.seconds = 25 * 60;
    renderTimer();
    showToast('番茄钟已重置为 25:00');
  }

  // ---------------- View Router ----------------
  function switchView(view, opts = {}) {
    ui.view = view;
    if (opts.studyId) {
      ui.studyId = opts.studyId;
      ui.clozeOn = Boolean(state.prefs.autoCloze);
      ui.showQuestionOverride = null;
      ui.answerExpanded = true;
    }
    if (opts.stageFilter !== undefined) {
      ui.studyStageFilter = opts.stageFilter;
      ui.studySort = 'stage';
    }
    if (opts.labTab) ui.labTab = opts.labTab;
    if (opts.flashPool) {
      ui.flashPool = opts.flashPool;
      initFlashQueue();
    }

    document.querySelectorAll('#mode-tabs .mode-tab').forEach(btn => {
      const active = btn.dataset.view === view;
      btn.classList.toggle('is-active', active);
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });

    ['route', 'study', 'flash', 'lab', 'cheat'].forEach(v => {
      document.getElementById(`view-${v}`).hidden = v !== view;
    });

    renderCurrentView();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function renderCurrentView() {
    updateHeaderBadges();
    if (ui.view === 'route') renderRouteView();
    else if (ui.view === 'study') renderStudyView();
    else if (ui.view === 'flash') renderFlashView();
    else if (ui.view === 'lab') renderLabView();
    else if (ui.view === 'cheat') renderCheatView();
  }

  // ================= VIEW 1: ROUTE =================
  function renderRouteView() {
    const st = calcStats();
    const pct = Math.round((st.mastered / st.total) * 100);
    const hrs = (st.remainingMin / 60).toFixed(1);
    const nextId = nextUnmasteredId(0);
    const nextQ = BY_ID.get(nextId);
    const nextStage = STAGE_BY_ID.get(nextQ.stage);

    const root = document.getElementById('view-route');
    root.innerHTML = `
      <section class="route-hero">
        <div>
          <p class="hero-kicker">1-DAY MASTERY ENGINE · 社会保障学复习范围</p>
          <h1>一天吃透 66 道考题的科学冲刺法</h1>
          <p class="hero-desc">
            别从第 1 题死背到第 72 题！本网站已把原件 66 道零散重题去重聚类为 <strong>7 个逻辑递进关卡</strong>，每题配齐「10秒秒懂 + 记忆口诀 + 关键词遮罩背诵 + 采分点自测」，再配 <strong>2 道必考计算题交互闯关台</strong>，照着 8 小时路线刷完直接上考场。
          </p>
          <div class="hero-cta-row">
            <button type="button" class="btn btn-hero-main" id="hero-continue-btn">
              ${st.mastered === 0 ? '🚀 从第 1 关开始学习' : `▶ 继续攻克：${esc(nextStage.code)} 题 ${esc(nextQ.num)}`}
            </button>
            <button type="button" class="btn btn-hero-ghost" id="hero-lab-btn">🧮 先刷必考计算题</button>
            <button type="button" class="btn btn-hero-ghost" id="hero-cheat-btn">📋 考前30分钟总表</button>
          </div>
        </div>
        <div class="hero-metrics">
          <dl class="metric-grid">
            <div class="metric-box"><dt>已吃透</dt><dd>${st.mastered} / ${st.total}</dd></div>
            <div class="metric-box"><dt>模糊待复盘</dt><dd>${st.fuzzy} 题</dd></div>
            <div class="metric-box"><dt>必考计算通关</dt><dd>${st.labsDone} / 2</dd></div>
            <div class="metric-box"><dt>预计剩余耗时</dt><dd>${st.remainingMin === 0 ? '已通关!' : `~${hrs} h`}</dd></div>
          </dl>
          <div class="hero-bar-wrap">
            <div class="hero-bar-head"><span>一日通关总进度</span><strong>${pct}%</strong></div>
            <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
          </div>
        </div>
      </section>

      <section class="method-strip" aria-label="每题四步学会法">
        <div class="method-card">
          <span class="method-step">STEP 1 · 10秒打通</span>
          <h3>先看大白话秒懂</h3>
          <p>用人话把制度底层逻辑讲穿，理解了就不用死记硬背。</p>
        </div>
        <div class="method-card">
          <span class="method-step">STEP 2 · 压缩骨架</span>
          <h3>背口诀与对比表</h3>
          <p>把长篇大论压成 4–6 字口诀与横向对比矩阵，串联同源联动题。</p>
        </div>
        <div class="method-card">
          <span class="method-step">STEP 3 · 主动回忆</span>
          <h3>一键遮罩关键词</h3>
          <p>开启遮罩模式盖住 487 个高频采分词，默念后逐个点击翻转核对。</p>
        </div>
        <div class="method-card">
          <span class="method-step">STEP 4 · 闭环消错</span>
          <h3>采分点自测 + 闪卡</h3>
          <p>勾采分点打分，模糊题自动进闪卡循环队列，计算题手算通关。</p>
        </div>
      </section>

      <div class="section-title-row">
        <h2>📅 一日 7 关冲刺排班表（09:00 – 21:15）</h2>
        <span class="muted">每关按逻辑聚类，学完一关立刻用「本关闪卡」5 分钟巩固</span>
      </div>

      <div class="stage-grid">
        ${STAGES.map(s => {
          const ss = st.stageStats.get(s.id);
          const done = ss.mastered === ss.total;
          return `
            <article class="stage-card" style="--stage-accent:${s.accent}">
              <div class="stage-top">
                <span class="stage-slot">${esc(s.slot)} · 约 ${s.minutes} 分钟</span>
                <span class="stage-badge">${esc(s.code)} · ${ss.total} 题</span>
              </div>
              <h3>${done ? '✅ ' : ''}${esc(s.title)}</h3>
              <p class="stage-sub">${esc(s.subtitle)}</p>
              <p class="stage-strategy"><strong>通关策略：</strong>${esc(s.strategy)}</p>
              <div class="stage-progress-row">
                <div class="stage-bar"><div class="stage-bar-fill" style="width:${ss.pct}%"></div></div>
                <span class="stage-count">已吃透 ${ss.mastered}/${ss.total}${ss.fuzzy ? ` · 模糊 ${ss.fuzzy}` : ''}</span>
              </div>
              <div class="stage-actions">
                <button type="button" class="btn btn-primary" data-open-stage="${s.id}">
                  ${ss.mastered === 0 ? '开始本关 →' : done ? '复习本关' : '继续本关 →'}
                </button>
                <button type="button" class="btn btn-quiet" data-flash-stage="${s.id}">⚡ 本关闪卡</button>
              </div>
            </article>
          `;
        }).join('')}
      </div>

      <details class="deleted-accordion">
        <summary>📌 原复习范围中标注「删除 / 取消」的 8 道题核对清单（已跳过，无需背诵）</summary>
        <div class="deleted-list">
          ${DATA.deletedItems.map(d => `
            <div class="deleted-chip"><strong>第 ${esc(d.num)} 题（${esc(d.status)}）：</strong>${esc(d.topic)}</div>
          `).join('')}
        </div>
      </details>
    `;

    root.querySelector('#hero-continue-btn').addEventListener('click', () => {
      switchView('study', { studyId: nextId, stageFilter: 0 });
    });
    root.querySelector('#hero-lab-btn').addEventListener('click', () => switchView('lab', { labTab: 'pension' }));
    root.querySelector('#hero-cheat-btn').addEventListener('click', () => switchView('cheat'));
    root.querySelectorAll('[data-open-stage]').forEach(btn => {
      btn.addEventListener('click', () => {
        const sid = Number(btn.dataset.openStage);
        switchView('study', { studyId: nextUnmasteredId(sid), stageFilter: sid });
      });
    });
    root.querySelectorAll('[data-flash-stage]').forEach(btn => {
      btn.addEventListener('click', () => {
        const sid = Number(btn.dataset.flashStage);
        switchView('flash', { flashPool: `stage-${sid}` });
      });
    });
  }

  // ================= VIEW 2: STUDY =================
  function getFilteredStudyQuestions() {
    let list = [...QUESTIONS];
    if (ui.studySort === 'num') {
      list.sort((a, b) => {
        const na = a.num.startsWith('必') ? 100 + Number(a.num.replace(/\D/g, '')) : Number(a.num);
        const nb = b.num.startsWith('必') ? 100 + Number(b.num.replace(/\D/g, '')) : Number(b.num);
        return na - nb;
      });
    }
    if (ui.studyStageFilter > 0) {
      list = list.filter(q => q.stage === ui.studyStageFilter);
    }
    if (ui.studyFilter !== 'all') {
      list = list.filter(q => {
        const it = getItem(q.id);
        if (ui.studyFilter === 'star') return it.star;
        if (ui.studyFilter === 'must') return q.priority === 'must';
        return it.status === ui.studyFilter;
      });
    }
    if (ui.studySearch.trim()) {
      const kw = ui.studySearch.trim().toLowerCase();
      list = list.filter(q =>
        q.num.toLowerCase().includes(kw) ||
        q.question.toLowerCase().includes(kw) ||
        q.tldr.toLowerCase().includes(kw) ||
        q.mnemonic.toLowerCase().includes(kw) ||
        q.answerHtml.toLowerCase().includes(kw)
      );
    }
    return list;
  }

  function renderStudyView() {
    const filtered = getFilteredStudyQuestions();
    let curQ = BY_ID.get(ui.studyId) || QUESTIONS[0];
    if (filtered.length > 0 && !filtered.some(q => q.id === curQ.id)) {
      curQ = filtered[0];
      ui.studyId = curQ.id;
    }

    const curRec = getItem(curQ.id);
    const curStage = STAGE_BY_ID.get(curQ.stage);
    const idxInList = filtered.findIndex(q => q.id === curQ.id);
    const prevQ = idxInList > 0 ? filtered[idxInList - 1] : null;
    const nextQ = idxInList >= 0 && idxInList < filtered.length - 1 ? filtered[idxInList + 1] : null;
    const showQuestion = ui.showQuestionOverride !== null ? ui.showQuestionOverride : !state.prefs.hideQuestion;

    // Build sidebar HTML grouped by stage or flat by num
    let listHtml = '';
    if (filtered.length === 0) {
      listHtml = '<p class="muted" style="padding:14px 4px;font-size:13px">当前筛选下没有题目，点「全部」查看。</p>';
    } else if (ui.studySort === 'stage') {
      let lastStage = -1;
      for (const q of filtered) {
        if (q.stage !== lastStage) {
          lastStage = q.stage;
          const sg = STAGE_BY_ID.get(q.stage);
          listHtml += `<div class="q-group-label">${esc(sg.code)} · ${esc(sg.title)}</div>`;
        }
        const it = getItem(q.id);
        listHtml += `
          <button type="button" class="q-nav-item ${q.id === curQ.id ? 'is-current' : ''}" data-pick-q="${q.id}">
            <span class="status-dot s-${it.status}" aria-hidden="true"></span>
            <span class="q-nav-num">${esc(q.num)}</span>
            <span class="q-nav-snippet">${esc(q.question)}</span>
            ${it.star ? '<span class="star-mini" aria-label="重点">★</span>' : ''}
          </button>
        `;
      }
    } else {
      for (const q of filtered) {
        const it = getItem(q.id);
        listHtml += `
          <button type="button" class="q-nav-item ${q.id === curQ.id ? 'is-current' : ''}" data-pick-q="${q.id}">
            <span class="status-dot s-${it.status}" aria-hidden="true"></span>
            <span class="q-nav-num">${esc(q.num)}</span>
            <span class="q-nav-snippet">${esc(q.question)}</span>
            ${it.star ? '<span class="star-mini" aria-label="重点">★</span>' : ''}
          </button>
        `;
      }
    }

    const rubricHit = curRec.rubric.filter(i => i < curQ.rubric.length).length;
    const rubricTotal = curQ.rubric.length;
    const rubricPass = rubricTotal > 0 && rubricHit / rubricTotal >= 0.8;

    const labMap = {
      pension: { title: '🧮 郭先生养老金交互演练台（分步批改 + 随机变式 + 调参沙盘）', tab: 'pension' },
      medical: { title: '🏥 小王住院医保自费分段闯关台（瀑布图 + 双口径对比 + 二次住院陷阱）', tab: 'medical' },
      aaron: { title: '⚖️ 艾伦条件（g+n vs r）动态滑块模拟器', tab: 'aaron' }
    };

    const root = document.getElementById('view-study');
    root.innerHTML = `
      <div class="study-layout">
        <aside class="card study-sidebar ${ui.mobileSidebarCollapsed ? 'is-collapsed' : ''}" aria-label="题目目录">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
            <strong style="font-size:14.5px">题库导航（${filtered.length} / ${QUESTIONS.length}）</strong>
            <button type="button" class="btn btn-quiet mobile-drawer-btn" id="toggle-sidebar-btn">
              ${ui.mobileSidebarCollapsed ? '展开题号 ▾' : '收起 ▴'}
            </button>
          </div>
          <div class="sidebar-body" style="display:flex;flex-direction:column;gap:9px;min-height:0;flex:1">
            <div class="sidebar-controls">
              <input type="search" id="study-search-input" class="input" placeholder="搜题号/关键词（如 智利、艾伦、401k）" value="${esc(ui.studySearch)}">
              <div class="seg-group" role="group" aria-label="排序方式">
                <button type="button" class="seg-btn ${ui.studySort === 'stage' ? 'is-active' : ''}" data-sort="stage">按 7 大关卡</button>
                <button type="button" class="seg-btn ${ui.studySort === 'num' ? 'is-active' : ''}" data-sort="num">按原题号 1–72</button>
              </div>
              <select id="stage-select" class="input" aria-label="按关卡筛选">
                <option value="0" ${ui.studyStageFilter === 0 ? 'selected' : ''}>全部 7 个关卡（66 题）</option>
                ${STAGES.map(s => `<option value="${s.id}" ${ui.studyStageFilter === s.id ? 'selected' : ''}>${esc(s.code)} · ${esc(s.title)}（${s.count}题）</option>`).join('')}
              </select>
              <div class="filter-pills">
                ${[
                  ['all', '全部'],
                  ['unseen', '未学'],
                  ['fuzzy', '模糊'],
                  ['mastered', '已吃透'],
                  ['must', '🔥必考'],
                  ['star', '★重点']
                ].map(([k, lbl]) => `
                  <button type="button" class="filter-pill ${ui.studyFilter === k ? 'is-active' : ''}" data-filter="${k}">${lbl}</button>
                `).join('')}
              </div>
            </div>
            <div class="q-list" id="q-list">${listHtml}</div>
          </div>
        </aside>

        <article class="card study-stage">
          <div class="study-toolbar">
            <div class="q-meta-row">
              <span class="num-badge ${curQ.num.startsWith('必') ? 'is-req' : ''}">${curQ.num.startsWith('必') ? esc(curQ.num) : `第 ${esc(curQ.num)} 题`}</span>
              <span class="tag-chip">${esc(curStage.code)} · ${esc(curStage.title)}</span>
              ${curQ.priority === 'must' ? '<span class="tag-chip is-must">🔥 核心必考</span>' : curQ.priority === 'high' ? '<span class="tag-chip is-high">✦ 高频重点</span>' : ''}
            </div>
            <div class="study-tool-btns">
              <button type="button" class="btn ${curRec.star ? 'btn-amber' : 'btn-quiet'}" id="btn-star">${curRec.star ? '★ 已标重点' : '☆ 标重点'}</button>
              <button type="button" class="btn ${ui.clozeOn ? 'btn-primary' : 'btn-quiet'}" id="btn-cloze" title="快捷键 C">
                ${ui.clozeOn ? '🙈 遮罩背诵：开' : '👁 遮罩背诵：关'}
              </button>
              <button type="button" class="btn btn-quiet" id="btn-toggle-q">${showQuestion ? '隐藏原题' : '显示原题'}</button>
            </div>
          </div>

          ${showQuestion ? `
            <div class="q-prompt-box">
              <h2>${esc(curQ.question)}</h2>
            </div>
          ` : ''}

          <div class="insight-grid">
            <div class="insight-box insight-tldr">
              <div class="insight-label">⚡ 10 秒秒懂（先理解逻辑）</div>
              <p>${esc(curQ.tldr)}</p>
            </div>
            <div class="insight-box insight-mnemonic">
              <div class="insight-label">🧠 记忆口诀 / 答题骨架</div>
              <p><strong>${esc(curQ.mnemonic)}</strong></p>
            </div>
          </div>

          ${curQ.lab && labMap[curQ.lab] ? `
            <div class="lab-banner">
              <div><strong>配套交互实战：</strong>${labMap[curQ.lab].title}</div>
              <button type="button" class="btn btn-amber" id="open-linked-lab">立即动手演练 →</button>
            </div>
          ` : ''}

          <div class="answer-panel">
            <div class="answer-panel-head">
              <h3>📝 规范考场满分答案 ${ui.clozeOn ? '<span class="muted" style="font-size:12.5px;font-weight:400">（点击蓝色遮罩逐个揭晓核对）</span>' : ''}</h3>
              <div style="display:flex;gap:6px;flex-wrap:wrap">
                ${ui.clozeOn ? `
                  <button type="button" class="btn btn-quiet" id="btn-reveal-all" style="min-height:30px;padding:3px 9px;font-size:12.5px">全部揭晓</button>
                  <button type="button" class="btn btn-quiet" id="btn-hide-all" style="min-height:30px;padding:3px 9px;font-size:12.5px">重新遮盖</button>
                ` : ''}
                <button type="button" class="btn btn-quiet" id="btn-toggle-ans" style="min-height:30px;padding:3px 9px;font-size:12.5px">${ui.answerExpanded ? '收起答案' : '展开答案'}</button>
              </div>
            </div>
            <div class="answer-content ${ui.clozeOn ? 'is-cloze-on' : ''}" id="answer-content" ${ui.answerExpanded ? '' : 'hidden'}>
              ${curQ.answerHtml}
            </div>
          </div>

          <div class="rubric-box">
            <div class="rubric-head">
              <h3>🎯 采分点自测打卡（口述/默写后勾选答中项）</h3>
              <span class="rubric-score ${rubricPass ? 'is-pass' : ''}" id="rubric-score">命中 ${rubricHit} / ${rubricTotal}${rubricPass ? ' · 达标!' : ''}</span>
            </div>
            <div class="rubric-list">
              ${curQ.rubric.map((pt, i) => {
                const checked = curRec.rubric.includes(i);
                return `
                  <label class="rubric-item ${checked ? 'is-checked' : ''}">
                    <input type="checkbox" data-rubric-idx="${i}" ${checked ? 'checked' : ''}>
                    <span>${esc(pt)}</span>
                  </label>
                `;
              }).join('')}
            </div>
          </div>

          <div class="pitfall-box">
            <strong>⚠️ 考场避坑提醒：</strong>${esc(curQ.pitfall)}
          </div>

          ${curQ.related && curQ.related.length ? `
            <div class="related-row">
              <span class="muted"><strong>🔗 同源高频联动（背这道顺手拿下）：</strong></span>
              ${curQ.related.map(rnum => {
                const rq = BY_NUM.get(rnum);
                if (!rq) return '';
                const done = getItem(rq.id).status === 'mastered';
                return `<button type="button" class="related-chip" data-jump-q="${rq.id}">${done ? '✓ ' : ''}题 ${esc(rnum)}</button>`;
              }).join('')}
            </div>
          ` : ''}

          <div class="note-box">
            <label class="field-label" for="study-note-input">📌 我的速记便签（自动保存）</label>
            <textarea id="study-note-input" placeholder="记下你自己的顺口溜、易错点或老师划的重点...">${esc(curRec.note)}</textarea>
          </div>

          <div class="study-footer">
            <button type="button" class="btn btn-quiet" id="btn-prev-q" ${prevQ ? '' : 'disabled'}>← 上一题</button>
            <div class="mastery-btns" role="group" aria-label="掌握程度标记">
              <button type="button" class="btn btn-state ${curRec.status === 'unseen' ? 'is-selected-unseen' : ''}" data-set-status="unseen">⚪ 未学</button>
              <button type="button" class="btn btn-state ${curRec.status === 'fuzzy' ? 'is-selected-fuzzy' : ''}" data-set-status="fuzzy">🟠 模糊二刷</button>
              <button type="button" class="btn btn-state ${curRec.status === 'mastered' ? 'is-selected-mastered' : ''}" data-set-status="mastered">🟢 已吃透</button>
            </div>
            <button type="button" class="btn btn-primary" id="btn-next-q" ${nextQ ? '' : 'disabled'}>${nextQ ? '下一题 →' : '本组已完成'}</button>
          </div>
        </article>
      </div>
    `;

    // Bind events
    const searchEl = root.querySelector('#study-search-input');
    searchEl.addEventListener('input', e => {
      ui.studySearch = e.target.value;
      renderStudyView();
      const el = document.getElementById('study-search-input');
      if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
    });

    root.querySelector('#toggle-sidebar-btn')?.addEventListener('click', () => {
      ui.mobileSidebarCollapsed = !ui.mobileSidebarCollapsed;
      renderStudyView();
    });

    root.querySelectorAll('[data-sort]').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.studySort = btn.dataset.sort;
        renderStudyView();
      });
    });

    root.querySelector('#stage-select').addEventListener('change', e => {
      ui.studyStageFilter = Number(e.target.value);
      renderStudyView();
    });

    root.querySelectorAll('[data-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.studyFilter = btn.dataset.filter;
        renderStudyView();
      });
    });

    root.querySelectorAll('[data-pick-q]').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.studyId = btn.dataset.pickQ;
        ui.clozeOn = Boolean(state.prefs.autoCloze);
        ui.showQuestionOverride = null;
        ui.answerExpanded = true;
        ui.mobileSidebarCollapsed = true;
        renderStudyView();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });

    root.querySelector('#btn-star').addEventListener('click', () => {
      const nextStar = !getItem(curQ.id).star;
      updateItem(curQ.id, { star: nextStar });
      showToast(nextStar ? '已加入考前重点 ★' : '已取消重点标记');
      renderStudyView();
    });

    root.querySelector('#btn-cloze').addEventListener('click', () => {
      ui.clozeOn = !ui.clozeOn;
      if (ui.clozeOn) ui.answerExpanded = true;
      renderStudyView();
    });

    root.querySelector('#btn-toggle-q').addEventListener('click', () => {
      ui.showQuestionOverride = !showQuestion;
      renderStudyView();
    });

    root.querySelector('#btn-toggle-ans').addEventListener('click', () => {
      ui.answerExpanded = !ui.answerExpanded;
      renderStudyView();
    });

    // Individual cloze click-to-reveal
    root.querySelectorAll('#answer-content mark.cloze').forEach(mk => {
      mk.addEventListener('click', () => {
        if (!ui.clozeOn) return;
        mk.classList.toggle('is-revealed');
      });
    });

    root.querySelector('#btn-reveal-all')?.addEventListener('click', () => {
      root.querySelectorAll('#answer-content mark.cloze').forEach(mk => mk.classList.add('is-revealed'));
    });

    root.querySelector('#btn-hide-all')?.addEventListener('click', () => {
      root.querySelectorAll('#answer-content mark.cloze').forEach(mk => mk.classList.remove('is-revealed'));
    });

    // Rubric self-check
    root.querySelectorAll('[data-rubric-idx]').forEach(cb => {
      cb.addEventListener('change', () => {
        const idx = Number(cb.dataset.rubricIdx);
        const cur = new Set(getItem(curQ.id).rubric);
        if (cb.checked) cur.add(idx); else cur.delete(idx);
        const arr = [...cur].sort((a, b) => a - b);
        const autoStatus = arr.length === curQ.rubric.length && getItem(curQ.id).status !== 'mastered'
          ? 'mastered'
          : getItem(curQ.id).status;
        updateItem(curQ.id, { rubric: arr, status: autoStatus });
        if (arr.length === curQ.rubric.length) showToast('🎉 采分点全中！已自动标为「已吃透」');
        renderStudyView();
      });
    });

    root.querySelectorAll('[data-jump-q]').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.studyStageFilter = 0;
        ui.studyFilter = 'all';
        ui.studySearch = '';
        switchView('study', { studyId: btn.dataset.jumpQ });
      });
    });

    root.querySelector('#open-linked-lab')?.addEventListener('click', () => {
      switchView('lab', { labTab: curQ.lab });
    });

    let noteTimer = null;
    root.querySelector('#study-note-input').addEventListener('input', e => {
      clearTimeout(noteTimer);
      noteTimer = setTimeout(() => {
        updateItem(curQ.id, { note: e.target.value });
      }, 350);
    });

    root.querySelectorAll('[data-set-status]').forEach(btn => {
      btn.addEventListener('click', () => {
        const stVal = btn.dataset.setStatus;
        updateItem(curQ.id, { status: stVal });
        const msg = stVal === 'mastered' ? '✅ 已标记为吃透' : stVal === 'fuzzy' ? '🟠 已加入模糊二刷队列' : '已重置为未学';
        showToast(msg);
        renderStudyView();
      });
    });

    root.querySelector('#btn-prev-q').addEventListener('click', () => {
      if (prevQ) switchView('study', { studyId: prevQ.id });
    });
    root.querySelector('#btn-next-q').addEventListener('click', () => {
      if (nextQ) switchView('study', { studyId: nextQ.id });
    });

    // Keep active item visible inside sidebar scroll container
    const activeItem = root.querySelector('.q-nav-item.is-current');
    if (activeItem) activeItem.scrollIntoView({ block: 'nearest' });
  }

  // ================= VIEW 3: FLASHCARDS =================
  function initFlashQueue() {
    let pool = [...QUESTIONS];
    if (ui.flashPool === 'due') {
      pool = pool.filter(q => getItem(q.id).status !== 'mastered');
    } else if (ui.flashPool === 'fuzzy') {
      pool = pool.filter(q => getItem(q.id).status === 'fuzzy');
    } else if (ui.flashPool === 'must') {
      pool = pool.filter(q => q.priority === 'must');
    } else if (ui.flashPool.startsWith('stage-')) {
      const sid = Number(ui.flashPool.split('-')[1]);
      pool = pool.filter(q => q.stage === sid);
    }
    ui.flashQueue = pool.map(q => q.id);
    ui.flashIndex = 0;
    ui.flashFlipped = false;
    ui.flashShowHint = false;
    ui.flashShowFull = false;
  }

  function renderFlashView() {
    if (ui.flashQueue.length === 0 && ui.flashIndex === 0) initFlashQueue();
    const root = document.getElementById('view-flash');
    const curId = ui.flashQueue[ui.flashIndex];
    const curQ = curId ? BY_ID.get(curId) : null;

    const poolOptions = [
      ['due', `全部待攻克（未学+模糊）`],
      ['fuzzy', `仅模糊错题`],
      ['must', `🔥 核心必考题`],
      ['all', `全库 66 题`],
      ...STAGES.map(s => [`stage-${s.id}`, `${s.code} · ${s.title}`])
    ];

    root.innerHTML = `
      <div class="flash-wrap">
        <div class="card flash-controls">
          <div class="inline-row">
            <label for="flash-pool-select" style="font-size:13.5px;font-weight:700">闪卡题池：</label>
            <select id="flash-pool-select" class="input" style="width:auto;min-width:210px">
              ${poolOptions.map(([v, l]) => `<option value="${v}" ${ui.flashPool === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}
            </select>
          </div>
          <div class="inline-row">
            <span class="muted" style="font-family:var(--mono);font-size:13px">
              ${curQ ? `第 ${ui.flashIndex + 1} / ${ui.flashQueue.length} 张` : '本轮已清空'}
            </span>
            <button type="button" class="btn btn-quiet" id="flash-shuffle-btn">🔀 洗牌重刷</button>
          </div>
        </div>

        ${!curQ ? `
          <div class="card flash-card" style="align-items:center;justify-content:center;text-align:center">
            <h2 style="font-size:22px">🎉 当前题池已全部刷完！</h2>
            <p class="muted">切换「全库 66 题」做总复盘，或前往「必考计算沙盘」拿下两道大题。</p>
            <div class="inline-row">
              <button type="button" class="btn btn-primary" id="flash-go-all">刷全库 66 题</button>
              <button type="button" class="btn btn-amber" id="flash-go-lab">🧮 去算必考大题</button>
            </div>
          </div>
        ` : `
          <div class="card flash-card">
            <div>
              <div class="q-meta-row">
                <span class="num-badge ${curQ.num.startsWith('必') ? 'is-req' : ''}">${curQ.num.startsWith('必') ? esc(curQ.num) : `第 ${esc(curQ.num)} 题`}</span>
                <span class="tag-chip">${esc(STAGE_BY_ID.get(curQ.stage).code)} · ${esc(STAGE_BY_ID.get(curQ.stage).title)}</span>
                <button type="button" class="btn btn-quiet" id="flash-jump-study" style="margin-left:auto;min-height:30px;padding:2px 9px;font-size:12.5px">切到精学页 ↗</button>
              </div>
              <p class="flash-front-q">${esc(curQ.question)}</p>
            </div>

            ${!ui.flashFlipped ? `
              <div style="display:flex;flex-direction:column;gap:12px">
                ${ui.flashShowHint ? `
                  <div class="flash-hint-box"><strong>🧠 口诀提示：</strong>${esc(curQ.mnemonic)}</div>
                ` : ''}
                <div class="inline-row" style="justify-content:space-between">
                  <button type="button" class="btn btn-quiet" id="flash-hint-btn">${ui.flashShowHint ? '隐藏口诀' : '💡 偷看口诀提示'}</button>
                  <button type="button" class="btn btn-primary" id="flash-flip-btn" style="padding:10px 26px">翻转核对答案（空格 Space）</button>
                </div>
              </div>
            ` : `
              <div class="flash-back">
                <div class="insight-box insight-tldr">
                  <div class="insight-label">⚡ 10 秒秒懂</div>
                  <p>${esc(curQ.tldr)}</p>
                </div>
                <div class="insight-box insight-mnemonic">
                  <div class="insight-label">🧠 记忆口诀</div>
                  <p><strong>${esc(curQ.mnemonic)}</strong></p>
                </div>
                <div>
                  <strong style="font-size:14px">🎯 核心采分骨架：</strong>
                  <ul style="margin:6px 0 0;padding-left:20px;font-size:14px">
                    ${curQ.rubric.map(r => `<li style="margin-bottom:4px">${esc(r)}</li>`).join('')}
                  </ul>
                </div>
                <div>
                  <button type="button" class="btn btn-quiet" id="flash-toggle-full" style="min-height:32px;font-size:13px">
                    ${ui.flashShowFull ? '收起完整考场答案 ▴' : '展开完整考场答案 ▾'}
                  </button>
                  <div class="answer-content mt-sm" ${ui.flashShowFull ? '' : 'hidden'}>${curQ.answerHtml}</div>
                </div>
                <div class="flash-rate-row mt-sm">
                  <button type="button" class="rate-btn rate-again" data-rate="again">
                    1 · 忘了 / 卡壳
                    <span>稍后 3 题后重现</span>
                  </button>
                  <button type="button" class="rate-btn rate-fuzzy" data-rate="fuzzy">
                    2 · 模糊答漏
                    <span>标为模糊待二刷</span>
                  </button>
                  <button type="button" class="rate-btn rate-easy" data-rate="easy">
                    3 · 秒杀吃透
                    <span>标为已吃透 ✓</span>
                  </button>
                </div>
              </div>
            `}
          </div>
        `}
      </div>
    `;

    root.querySelector('#flash-pool-select').addEventListener('change', e => {
      ui.flashPool = e.target.value;
      initFlashQueue();
      renderFlashView();
    });
    root.querySelector('#flash-shuffle-btn').addEventListener('click', () => {
      initFlashQueue();
      for (let i = ui.flashQueue.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [ui.flashQueue[i], ui.flashQueue[j]] = [ui.flashQueue[j], ui.flashQueue[i]];
      }
      renderFlashView();
      showToast('已随机洗牌');
    });
    root.querySelector('#flash-go-all')?.addEventListener('click', () => {
      ui.flashPool = 'all';
      initFlashQueue();
      renderFlashView();
    });
    root.querySelector('#flash-go-lab')?.addEventListener('click', () => switchView('lab', { labTab: 'pension' }));
    root.querySelector('#flash-jump-study')?.addEventListener('click', () => switchView('study', { studyId: curQ.id }));
    root.querySelector('#flash-hint-btn')?.addEventListener('click', () => {
      ui.flashShowHint = !ui.flashShowHint;
      renderFlashView();
    });
    root.querySelector('#flash-flip-btn')?.addEventListener('click', () => {
      ui.flashFlipped = true;
      renderFlashView();
    });
    root.querySelector('#flash-toggle-full')?.addEventListener('click', () => {
      ui.flashShowFull = !ui.flashShowFull;
      renderFlashView();
    });
    root.querySelectorAll('[data-rate]').forEach(btn => {
      btn.addEventListener('click', () => handleFlashRate(btn.dataset.rate));
    });
  }

  function handleFlashRate(rating) {
    const curId = ui.flashQueue[ui.flashIndex];
    if (!curId) return;
    if (rating === 'again') {
      updateItem(curId, { status: 'fuzzy' });
      const insertAt = Math.min(ui.flashQueue.length, ui.flashIndex + 4);
      ui.flashQueue.splice(insertAt, 0, curId);
      showToast('已安排 3 题后再次重考！');
    } else if (rating === 'fuzzy') {
      updateItem(curId, { status: 'fuzzy' });
    } else if (rating === 'easy') {
      updateItem(curId, { status: 'mastered' });
    }
    ui.flashIndex += 1;
    ui.flashFlipped = false;
    ui.flashShowHint = false;
    ui.flashShowFull = false;
    renderFlashView();
  }

  // ================= VIEW 4: INTERACTIVE LABS =================
  const DIVISOR_MAP = { 50: 195, 55: 170, 60: 139 };

  function makePensionProblem(isOriginal = true) {
    if (isOriginal) {
      return {
        isOriginal: true,
        name: '郭先生（原题）',
        startAge: 30,
        retireAge: 60,
        baseWage: 5000,
        avgWage: 20000
      };
    }
    const retireAge = [50, 55, 60][Math.floor(Math.random() * 3)];
    const years = [20, 25, 30, 35].filter(y => retireAge - y >= 20);
    const y = years[Math.floor(Math.random() * years.length)];
    const baseWage = [4000, 5000, 6000, 8000, 10000][Math.floor(Math.random() * 5)];
    const avgWage = [10000, 12000, 15000, 18000, 20000][Math.floor(Math.random() * 5)];
    return {
      isOriginal: false,
      name: `随机变式（${retireAge}岁退休）`,
      startAge: retireAge - y,
      retireAge,
      baseWage,
      avgWage
    };
  }

  function solvePension(p, ratePct = 0) {
    const years = p.retireAge - p.startAge;
    const divisor = DIVISOR_MAP[p.retireAge] || 139;
    const basic = ((p.avgWage + p.baseWage) / 2) * years * 0.01;
    const annualContrib = p.baseWage * 0.08 * 12;
    let acctTotal;
    if (ratePct <= 0) {
      acctTotal = annualContrib * years;
    } else {
      const r = ratePct / 100;
      acctTotal = annualContrib * ((Math.pow(1 + r, years) - 1) / r);
    }
    const acctMonthly = acctTotal / divisor;
    const total = basic + acctMonthly;
    return { years, divisor, basic, acctTotal, acctMonthly, total };
  }

  function makeMedicalProblem(isOriginal = true) {
    if (isOriginal) {
      return {
        isOriginal: true,
        label: '小王住院（原题）',
        total: 70000,
        outCat: 20000,
        isSecond: false,
        cap: 40000
      };
    }
    const isSecond = Math.random() < 0.55;
    const outCat = [10000, 15000, 20000, 25000][Math.floor(Math.random() * 4)];
    const inCat = [35000, 45000, 50000, 60000][Math.floor(Math.random() * 4)];
    return {
      isOriginal: false,
      label: isSecond ? '随机变式（⚠️年内第二次住院·起付线减半）' : '随机变式（首次住院）',
      total: outCat + inCat,
      outCat,
      isSecond,
      cap: 40000
    };
  }

  function solveMedical(m) {
    const cap = m.cap ?? 40000;
    const inCat = Math.max(0, m.total - m.outCat);
    const ded = Math.min(inCat, m.isSecond ? 500 : 1000);
    const seg1Amt = Math.max(0, Math.min(inCat, 3000) - ded);
    const seg2Amt = Math.max(0, Math.min(inCat, 10000) - 3000);
    const seg3Amt = Math.max(0, Math.min(inCat, cap) - 10000);

    const seg1Self = seg1Amt * 0.30;
    const seg2Self = seg2Amt * 0.20;
    const seg3Self = seg3Amt * 0.10;
    const segSelf = seg1Self + seg2Self + seg3Self;
    const segPool = (seg1Amt * 0.70) + (seg2Amt * 0.80) + (seg3Amt * 0.90);

    const overCap = Math.max(0, inCat - cap);
    // 口径一：教材费用封顶（超过40000全部自费）
    const totalSelfTextbook = m.outCat + ded + segSelf + overCap;
    const totalPoolTextbook = segPool;

    // 口径二：实务统筹支付上限40000（超4万仍按10%自付90%统筹，直至统筹累计达40000）
    const extraPoolNeed = overCap * 0.90;
    const extraPoolActual = Math.min(Math.max(0, cap - segPool), extraPoolNeed);
    const totalPoolReal = segPool + extraPoolActual;
    const totalSelfReal = m.total - totalPoolReal;

    return {
      inCat, ded, seg1Amt, seg2Amt, seg3Amt,
      seg1Self, seg2Self, seg3Self, segSelf, segPool,
      overCap, totalSelfTextbook, totalPoolTextbook,
      extraPoolActual, totalPoolReal, totalSelfReal
    };
  }

  function renderLabView() {
    if (!ui.pensionQuiz) ui.pensionQuiz = makePensionProblem(true);
    if (!ui.medicalQuiz) ui.medicalQuiz = makeMedicalProblem(true);

    const root = document.getElementById('view-lab');
    root.innerHTML = `
      <div class="lab-tabs" role="tablist">
        <button type="button" class="lab-tab-btn ${ui.labTab === 'pension' ? 'is-active' : ''}" data-lab="pension">
          🧮 必选题 1 · 郭先生养老金演练台 ${state.labs.pension ? '✅' : ''}
        </button>
        <button type="button" class="lab-tab-btn ${ui.labTab === 'medical' ? 'is-active' : ''}" data-lab="medical">
          🏥 必选题 2 · 小王医保自费瀑布台 ${state.labs.medical ? '✅' : ''}
        </button>
        <button type="button" class="lab-tab-btn ${ui.labTab === 'aaron' ? 'is-active' : ''}" data-lab="aaron">
          ⚖️ 艾伦条件（g+n vs r）模拟器
        </button>
      </div>
      <div id="lab-body"></div>
    `;

    root.querySelectorAll('[data-lab]').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.labTab = btn.dataset.lab;
        renderLabView();
      });
    });

    const body = root.querySelector('#lab-body');
    if (ui.labTab === 'pension') renderPensionLab(body);
    else if (ui.labTab === 'medical') renderMedicalLab(body);
    else renderAaronLab(body);
  }

  function renderPensionLab(container) {
    const p = ui.pensionQuiz;
    const ans = solvePension(p, 0);
    const sb = ui.pensionSandbox;
    const sbRes = solvePension(sb, sb.rate);
    const basicPct = Math.round((sbRes.basic / sbRes.total) * 100);
    const acctPct = 100 - basicPct;

    container.innerHTML = `
      <div class="lab-grid">
        <section class="card lab-panel">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
            <h2>✍️ 必考手算闯关：${esc(p.name)}</h2>
            <div class="inline-row">
              ${!p.isOriginal ? '<button type="button" class="btn btn-quiet" id="pq-reset-orig" style="min-height:30px;font-size:12.5px">还原原题</button>' : ''}
              <button type="button" class="btn btn-amber" id="pq-random" style="min-height:30px;font-size:12.5px">🎲 换一组新数练习</button>
            </div>
          </div>
          <div class="lab-question-box">
            参保人 <strong>${p.startAge} 岁</strong>参加工作，预计 <strong>${p.retireAge} 岁</strong>退休（提示：计发月数 50岁=195 / 55岁=170 / 60岁=139）。假设平均月缴费基数为 <strong>${fmtMoney(p.baseWage)} 元</strong>，退休时上年度月社平工资为 <strong>${fmtMoney(p.avgWage)} 元</strong>，暂不计利息。请逐步计算月领基本养老金：
          </div>
          <div class="quiz-fields" id="pq-fields">
            <div class="quiz-field" data-f="years">
              <label>1. 累计缴费年限（年）<small>退休年龄 − 参保年龄</small></label>
              <input type="number" step="1" class="input" id="in-p-years" placeholder="填整数">
              <div class="quiz-feedback" id="fb-p-years"></div>
            </div>
            <div class="quiz-field" data-f="basic">
              <label>2. 基础养老金（元/月）<small>(社平 + 缴费基数) ÷ 2 × 年限 × 1%</small></label>
              <input type="number" step="0.01" class="input" id="in-p-basic" placeholder="如 3750">
              <div class="quiz-feedback" id="fb-p-basic"></div>
            </div>
            <div class="quiz-field" data-f="acctTotal">
              <label>3. 个人账户储存额（元）<small>月基数 × 8% × 12个月 × 年限</small></label>
              <input type="number" step="1" class="input" id="in-p-acctTotal" placeholder="别漏乘 12">
              <div class="quiz-feedback" id="fb-p-acctTotal"></div>
            </div>
            <div class="quiz-field" data-f="acctMonthly">
              <label>4. 个人账户养老金（元/月）<small>储存额 ÷ ${ans.divisor}（${p.retireAge}岁计发月数）</small></label>
              <input type="number" step="0.01" class="input" id="in-p-acctMonthly" placeholder="保留2位小数">
              <div class="quiz-feedback" id="fb-p-acctMonthly"></div>
            </div>
            <div class="quiz-field" data-f="total">
              <label>5. 月领养老金合计（元/月）<small>基础养老金 + 个人账户养老金</small></label>
              <input type="number" step="0.01" class="input" id="in-p-total" placeholder="保留2位小数">
              <div class="quiz-feedback" id="fb-p-total"></div>
            </div>
          </div>
          <div class="inline-row mt-md">
            <button type="button" class="btn btn-primary" id="pq-check-btn">核对本题答案</button>
            <button type="button" class="btn btn-quiet" id="pq-fill-btn">填入标准答案看过程</button>
          </div>
          <p class="status-note mt-sm" id="pq-summary"></p>
        </section>

        <section class="card lab-panel">
          <h2>🎛️ 调参沙盘：直观秒懂“公平与效率兼顾”</h2>
          <p class="muted" style="font-size:13px">拖动滑块观察：为什么缴费基数低反而享有更高自身替代率（再分配公平），而晚退/长缴又让养老金猛增（效率激励）。</p>
          <div class="slider-group">
            <div class="slider-row">
              <label><span>参保年龄</span><strong id="lbl-sb-start">${sb.startAge} 岁（缴费 ${sbRes.years} 年）</strong></label>
              <input type="range" id="sb-start" min="20" max="45" step="1" value="${sb.startAge}">
            </div>
            <div class="slider-row">
              <label><span>退休年龄（计发月数）</span><strong id="lbl-sb-retire">${sb.retireAge} 岁（${sbRes.divisor} 个月）</strong></label>
              <div class="seg-group" style="grid-template-columns:repeat(3,1fr)">
                ${[50, 55, 60].map(a => `<button type="button" class="seg-btn ${sb.retireAge === a ? 'is-active' : ''}" data-sb-age="${a}">${a}岁（${DIVISOR_MAP[a]}月）</button>`).join('')}
              </div>
            </div>
            <div class="slider-row">
              <label><span>本人月均缴费基数</span><strong id="lbl-sb-base">${fmtMoney(sb.baseWage)} 元/月</strong></label>
              <input type="range" id="sb-base" min="3000" max="30000" step="500" value="${sb.baseWage}">
            </div>
            <div class="slider-row">
              <label><span>退休时上年度月社平工资</span><strong id="lbl-sb-avg">${fmtMoney(sb.avgWage)} 元/月</strong></label>
              <input type="range" id="sb-avg" min="6000" max="30000" step="1000" value="${sb.avgWage}">
            </div>
            <div class="slider-row">
              <label><span>模拟个人账户年化记账利率</span><strong id="lbl-sb-rate">${sb.rate.toFixed(1)}%${sb.rate === 0 ? '（教材原题不计息）' : '（复利）'}</strong></label>
              <input type="range" id="sb-rate" min="0" max="6" step="0.5" value="${sb.rate}">
            </div>
          </div>

          <dl class="result-kpi-grid">
            <div class="kpi-card"><dt>基础养老金</dt><dd>${fmtMoney(sbRes.basic, 0)} 元</dd></div>
            <div class="kpi-card"><dt>个人账户养老金</dt><dd>${fmtMoney(sbRes.acctMonthly, 2)} 元</dd></div>
            <div class="kpi-card is-highlight"><dt>月领合计</dt><dd>${fmtMoney(sbRes.total, 2)} 元</dd></div>
          </dl>

          <div class="stacked-bar" aria-label="基础与个人账户占比">
            <div class="stacked-seg" style="width:${basicPct}%;background:#1b365d">基础 ${basicPct}%</div>
            <div class="stacked-seg" style="width:${acctPct}%;background:#b45309">个账 ${acctPct}%</div>
          </div>
          <p class="muted" style="font-size:13px">
            相对本人缴费基数替代率：<strong>${((sbRes.total / sb.baseWage) * 100).toFixed(1)}%</strong> ｜
            相对社平工资替代率：<strong>${((sbRes.total / sb.avgWage) * 100).toFixed(1)}%</strong>
          </p>
        </section>
      </div>
    `;

    container.querySelector('#pq-reset-orig')?.addEventListener('click', () => {
      ui.pensionQuiz = makePensionProblem(true);
      renderLabView();
    });
    container.querySelector('#pq-random').addEventListener('click', () => {
      ui.pensionQuiz = makePensionProblem(false);
      renderLabView();
    });

    function gradePension(fillOnly = false) {
      const checks = [
        ['years', ans.years, 0.01, `${p.retireAge} − ${p.startAge} = ${ans.years} 年`],
        ['basic', ans.basic, 0.1, `(${fmtMoney(p.avgWage)} + ${fmtMoney(p.baseWage)}) ÷ 2 × ${ans.years} × 1% = ${fmtMoney(ans.basic, 2)} 元`],
        ['acctTotal', ans.acctTotal, 1, `${fmtMoney(p.baseWage)} × 8% × 12 × ${ans.years} = ${fmtMoney(ans.acctTotal)} 元`],
        ['acctMonthly', ans.acctMonthly, 0.15, `${fmtMoney(ans.acctTotal)} ÷ ${ans.divisor} ≈ ${ans.acctMonthly.toFixed(2)} 元`],
        ['total', ans.total, 0.15, `${ans.basic.toFixed(2)} + ${ans.acctMonthly.toFixed(2)} = ${ans.total.toFixed(2)} 元/月`]
      ];
      let allOk = true;
      for (const [key, expected, tol, formula] of checks) {
        const inp = container.querySelector(`#in-p-${key}`);
        const fb = container.querySelector(`#fb-p-${key}`);
        const box = container.querySelector(`.quiz-field[data-f="${key}"]`);
        if (fillOnly) inp.value = Number(expected.toFixed(2));
        const val = parseFloat(inp.value);
        const ok = !Number.isNaN(val) && Math.abs(val - expected) <= tol;
        box.classList.toggle('is-ok', ok);
        box.classList.toggle('is-bad', !ok);
        fb.textContent = ok ? `✓ 正确（${formula}）` : `✗ 应为 ${expected.toFixed(key === 'years' || key === 'acctTotal' ? 0 : 2)}：${formula}`;
        if (!ok) allOk = false;
      }
      const sum = container.querySelector('#pq-summary');
      if (allOk && !fillOnly) {
        state.labs.pension = true;
        saveState();
        sum.innerHTML = `<strong style="color:var(--green)">🎉 全部 5 步一次算对！必选题 1 实战通关！</strong>`;
        showToast('🎉 郭先生养老金计算闯关通过！');
      } else if (fillOnly) {
        sum.textContent = '已填入标准过程，建议点「换一组新数练习」自己再独立手算一遍！';
      } else {
        sum.innerHTML = `<strong style="color:var(--crimson)">有步骤算偏，请对照上方红框公式修正后再核对！</strong>`;
      }
    }

    container.querySelector('#pq-check-btn').addEventListener('click', () => gradePension(false));
    container.querySelector('#pq-fill-btn').addEventListener('click', () => gradePension(true));

    // Sandbox listeners
    container.querySelector('#sb-start').addEventListener('input', e => {
      ui.pensionSandbox.startAge = Math.min(Number(e.target.value), ui.pensionSandbox.retireAge - 15);
      renderPensionLab(container);
    });
    container.querySelectorAll('[data-sb-age]').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.pensionSandbox.retireAge = Number(btn.dataset.sbAge);
        if (ui.pensionSandbox.startAge > ui.pensionSandbox.retireAge - 15) {
          ui.pensionSandbox.startAge = ui.pensionSandbox.retireAge - 15;
        }
        renderPensionLab(container);
      });
    });
    container.querySelector('#sb-base').addEventListener('input', e => {
      ui.pensionSandbox.baseWage = Number(e.target.value);
      renderPensionLab(container);
    });
    container.querySelector('#sb-avg').addEventListener('input', e => {
      ui.pensionSandbox.avgWage = Number(e.target.value);
      renderPensionLab(container);
    });
    container.querySelector('#sb-rate').addEventListener('input', e => {
      ui.pensionSandbox.rate = Number(e.target.value);
      renderPensionLab(container);
    });
  }

  function renderMedicalLab(container) {
    const m = ui.medicalQuiz;
    const ans = solveMedical(m);
    const sb = ui.medicalSandbox;
    const sbRes = solveMedical(sb);
    const isReal = sb.mode === 'real';
    const selfFinal = isReal ? sbRes.totalSelfReal : sbRes.totalSelfTextbook;
    const poolFinal = isReal ? sbRes.totalPoolReal : sbRes.totalPoolTextbook;
    const overSelf = isReal ? (sbRes.overCap - sbRes.extraPoolActual) : sbRes.overCap;
    const pct = v => (sb.total > 0 ? Math.max(0, (v / sb.total) * 100).toFixed(1) : 0);

    container.innerHTML = `
      <div class="lab-grid">
        <section class="card lab-panel">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
            <h2>✍️ 必考手算闯关：${esc(m.label)}</h2>
            <div class="inline-row">
              ${!m.isOriginal ? '<button type="button" class="btn btn-quiet" id="mq-reset-orig" style="min-height:30px;font-size:12.5px">还原原题</button>' : ''}
              <button type="button" class="btn btn-amber" id="mq-random" style="min-height:30px;font-size:12.5px">🎲 随机变式（含二次住院坑）</button>
            </div>
          </div>
          <div class="lab-question-box">
            职工在三甲医院住院（<strong>${m.isSecond ? '⚠️ 本年内第二次住院，起付线减半！' : '本年内首次住院'}</strong>），总医疗费 <strong>${fmtMoney(m.total)} 元</strong>，其中医保目录外 <strong>${fmtMoney(m.outCat)} 元</strong>。起付线三甲标准 1,000 元，封顶线 40,000 元；起付线–3,000 自费 30%，3,000–10,000 自费 20%，10,000–40,000 自费 10%。按教材费用封顶口径计算：
          </div>
          <div class="quiz-fields">
            <div class="quiz-field" data-mf="inCat">
              <label>1. 医保目录内合规费用（元）<small>总费用 − 目录外全自费</small></label>
              <input type="number" class="input" id="in-m-inCat" placeholder="先剥离目录外">
              <div class="quiz-feedback" id="fb-m-inCat"></div>
            </div>
            <div class="quiz-field" data-mf="ded">
              <label>2. 起付线以下自费（元）<small>${m.isSecond ? '第二次住院起付线减半!' : '首次住院三甲标准'}</small></label>
              <input type="number" class="input" id="in-m-ded" placeholder="1000 或 500">
              <div class="quiz-feedback" id="fb-m-ded"></div>
            </div>
            <div class="quiz-field" data-mf="segSelf">
              <label>3. 分段共付个人自费小计（元）<small>30%段 + 20%段 + 10%段</small></label>
              <input type="number" class="input" id="in-m-segSelf" placeholder="三段相加">
              <div class="quiz-feedback" id="fb-m-segSelf"></div>
            </div>
            <div class="quiz-field" data-mf="overCap">
              <label>4. 超 40,000 封顶线自费（元）<small>⚠️ 用目录内费用减 40,000，别用总费用!</small></label>
              <input type="number" class="input" id="in-m-overCap" placeholder="目录内 − 40000">
              <div class="quiz-feedback" id="fb-m-overCap"></div>
            </div>
            <div class="quiz-field" data-mf="totalSelf">
              <label>5. 个人总自费金额（元）<small>目录外 + 起付线 + 分段自费 + 超封顶</small></label>
              <input type="number" class="input" id="in-m-totalSelf" placeholder="四项合计">
              <div class="quiz-feedback" id="fb-m-totalSelf"></div>
            </div>
          </div>
          <div class="inline-row mt-md">
            <button type="button" class="btn btn-primary" id="mq-check-btn">核对本题答案</button>
            <button type="button" class="btn btn-quiet" id="mq-fill-btn">填入标准答案看过程</button>
          </div>
          <p class="status-note mt-sm" id="mq-summary"></p>
        </section>

        <section class="card lab-panel">
          <h2>📊 费用拆解瀑布图 & 双口径一键对照</h2>
          <div class="seg-group mt-sm" role="group" aria-label="口径切换">
            <button type="button" class="seg-btn ${sb.mode === 'textbook' ? 'is-active' : ''}" data-m-mode="textbook">教材费用封顶口径（36,000元）</button>
            <button type="button" class="seg-btn ${sb.mode === 'real' ? 'is-active' : ''}" data-m-mode="real">实务统筹支付限额口径（30,000元）</button>
          </div>

          <div class="slider-group">
            <div class="slider-row">
              <label><span>住院总费用</span><strong>${fmtMoney(sb.total)} 元</strong></label>
              <input type="range" id="msb-total" min="15000" max="120000" step="5000" value="${sb.total}">
            </div>
            <div class="slider-row">
              <label><span>其中目录外全自费</span><strong>${fmtMoney(sb.outCat)} 元</strong></label>
              <input type="range" id="msb-out" min="0" max="${Math.max(0, sb.total - 5000)}" step="5000" value="${Math.min(sb.outCat, Math.max(0, sb.total - 5000))}">
            </div>
            <label style="display:flex;align-items:center;gap:8px;font-size:13.5px;font-weight:600;cursor:pointer">
              <input type="checkbox" id="msb-second" ${sb.isSecond ? 'checked' : ''} style="width:16px;height:16px;accent-color:var(--navy)">
              年内第二次住院（起付线减半：1,000 元 → 500 元）
            </label>
          </div>

          <dl class="result-kpi-grid">
            <div class="kpi-card is-highlight"><dt>个人总自费</dt><dd>${fmtMoney(selfFinal)} 元</dd></div>
            <div class="kpi-card"><dt>统筹基金支付</dt><dd>${fmtMoney(poolFinal)} 元</dd></div>
            <div class="kpi-card"><dt>个人自费占比</dt><dd>${pct(selfFinal)}%</dd></div>
          </dl>

          <div class="stacked-bar" aria-label="医疗费用拆分瀑布图">
            <div class="stacked-seg" style="width:${pct(sb.outCat)}%;background:#9b2c2c" title="目录外自费">目录外</div>
            <div class="stacked-seg" style="width:${pct(sbRes.ded + sbRes.segSelf)}%;background:#d97706" title="起付+分段自费">共付</div>
            <div class="stacked-seg" style="width:${pct(overSelf)}%;background:#7c3aed" title="超封顶自费">超封顶</div>
            <div class="stacked-seg" style="width:${pct(poolFinal)}%;background:#1f6f54" title="医保统筹报销">医保报销 ${pct(poolFinal)}%</div>
          </div>
          <div class="seg-legend">
            <span class="legend-item"><i class="legend-swatch" style="background:#9b2c2c"></i>目录外 ${fmtMoney(sb.outCat)}</span>
            <span class="legend-item"><i class="legend-swatch" style="background:#d97706"></i>起付 ${fmtMoney(sbRes.ded)} + 分段 ${fmtMoney(sbRes.segSelf)}</span>
            <span class="legend-item"><i class="legend-swatch" style="background:#7c3aed"></i>超封顶自付 ${fmtMoney(overSelf)}</span>
            <span class="legend-item"><i class="legend-swatch" style="background:#1f6f54"></i>统筹支付 ${fmtMoney(poolFinal)}</span>
          </div>
          <p class="muted mt-sm" style="font-size:12.8px">
            ${isReal
              ? `实务口径：前段统筹已付 ${fmtMoney(sbRes.segPool)} 元，距 40,000 元支付上限还有 ${fmtMoney(Math.max(0, 40000 - sbRes.segPool))} 元额度，对超4万部分统筹再补付 ${fmtMoney(sbRes.extraPoolActual)} 元。`
              : `教材标准口径（与原题分段止于 40,000 元一致）：目录内超出 40,000 元的 ${fmtMoney(sbRes.overCap)} 元全部由个人自费。考场写主答案 36,000 元 + 附注实务口径 30,000 元滴水不漏！`
            }
          </p>
        </section>
      </div>
    `;

    container.querySelector('#mq-reset-orig')?.addEventListener('click', () => {
      ui.medicalQuiz = makeMedicalProblem(true);
      renderLabView();
    });
    container.querySelector('#mq-random').addEventListener('click', () => {
      ui.medicalQuiz = makeMedicalProblem(false);
      renderLabView();
    });

    function gradeMedical(fillOnly = false) {
      const checks = [
        ['inCat', ans.inCat, `${fmtMoney(m.total)} − ${fmtMoney(m.outCat)} = ${fmtMoney(ans.inCat)} 元`],
        ['ded', ans.ded, m.isSecond ? `年内二次住院起付线减半 = 500 元` : `首次住院三甲起付线 = 1,000 元`],
        ['segSelf', ans.segSelf, `${fmtMoney(ans.seg1Self)}(30%) + ${fmtMoney(ans.seg2Self)}(20%) + ${fmtMoney(ans.seg3Self)}(10%) = ${fmtMoney(ans.segSelf)} 元`],
        ['overCap', ans.overCap, `max(0, 目录内 ${fmtMoney(ans.inCat)} − 40,000) = ${fmtMoney(ans.overCap)} 元`],
        ['totalSelf', ans.totalSelfTextbook, `${fmtMoney(m.outCat)} + ${fmtMoney(ans.ded)} + ${fmtMoney(ans.segSelf)} + ${fmtMoney(ans.overCap)} = ${fmtMoney(ans.totalSelfTextbook)} 元`]
      ];
      let allOk = true;
      for (const [key, expected, formula] of checks) {
        const inp = container.querySelector(`#in-m-${key}`);
        const fb = container.querySelector(`#fb-m-${key}`);
        const box = container.querySelector(`.quiz-field[data-mf="${key}"]`);
        if (fillOnly) inp.value = expected;
        const val = parseFloat(inp.value);
        const ok = !Number.isNaN(val) && Math.abs(val - expected) < 0.5;
        box.classList.toggle('is-ok', ok);
        box.classList.toggle('is-bad', !ok);
        fb.textContent = ok ? `✓ 正确（${formula}）` : `✗ 应为 ${fmtMoney(expected)} 元：${formula}`;
        if (!ok) allOk = false;
      }
      const sum = container.querySelector('#mq-summary');
      if (allOk && !fillOnly) {
        state.labs.medical = true;
        saveState();
        sum.innerHTML = `<strong style="color:var(--green)">🎉 全部 5 步一次算对！必选题 2 实战通关！</strong>`;
        showToast('🎉 小王住院医保自费计算闯关通过！');
      } else if (fillOnly) {
        sum.textContent = '已填入标准过程，点「随机变式」练一把“年内二次住院起付线减半”陷阱题！';
      } else {
        sum.innerHTML = `<strong style="color:var(--crimson)">有步骤算错，检查是否错把总费用直接减 40,000 或忘算起付线减半！</strong>`;
      }
    }

    container.querySelector('#mq-check-btn').addEventListener('click', () => gradeMedical(false));
    container.querySelector('#mq-fill-btn').addEventListener('click', () => gradeMedical(true));

    container.querySelectorAll('[data-m-mode]').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.medicalSandbox.mode = btn.dataset.mMode;
        renderMedicalLab(container);
      });
    });
    container.querySelector('#msb-total').addEventListener('input', e => {
      ui.medicalSandbox.total = Number(e.target.value);
      if (ui.medicalSandbox.outCat > ui.medicalSandbox.total - 5000) {
        ui.medicalSandbox.outCat = Math.max(0, ui.medicalSandbox.total - 5000);
      }
      renderMedicalLab(container);
    });
    container.querySelector('#msb-out').addEventListener('input', e => {
      ui.medicalSandbox.outCat = Number(e.target.value);
      renderMedicalLab(container);
    });
    container.querySelector('#msb-second').addEventListener('change', e => {
      ui.medicalSandbox.isSecond = e.target.checked;
      renderMedicalLab(container);
    });
  }

  function renderAaronLab(container) {
    const a = ui.aaron;
    const gn = Number((a.g + a.n).toFixed(2));
    const diff = Number((gn - a.r).toFixed(2));
    const verdictCls = diff > 0.05 ? 'is-payg' : diff < -0.05 ? 'is-fund' : 'is-tie';
    const verdictTitle = diff > 0.05
      ? `✅ 现收现付制（PAYG）占优：g + n (${gn}%) > r (${a.r.toFixed(1)}%)`
      : diff < -0.05
      ? `✅ 完全积累基金制（FDC）占优：g + n (${gn}%) < r (${a.r.toFixed(1)}%)`
      : `⚖️ 两种制度长期回报无差异：g + n (${gn}%) = r (${a.r.toFixed(1)}%)`;

    const verdictDesc = diff > 0.05
      ? '人口较年轻且实际工资高增长，靠下一代人缴费的“生物收益率”跑赢资本市场实际利率，采用现收现付制可实现帕累托改进（如二战后欧美黄金增长期）。'
      : diff < -0.05
      ? '少子老龄化拉低劳动力增速 n，或经济进入中低速增长阶段，资本市场长期投资回报率 r 高于代际转移收益率 g+n——这正是全球及我国向多层次基金积累制转型的核心经济学依据（但实操仍须权衡历史转轨成本与资本市场风险）。'
      : '现收现付制的代际生物收益率与完全积累制的资本回报率持平，政策选择应更多取决于政府治理能力、转轨债务与社会公平偏好。';

    container.innerHTML = `
      <section class="card lab-panel" style="max-width:860px">
        <h2>⚖️ 艾伦条件（Aaron Condition, 1966）动态模拟器（对应题 27 / 68 / 72）</h2>
        <p class="muted" style="font-size:13.5px">拖动下方三个宏观变量，或一键切换典型历史场景，直观掌握为什么“年轻高增长利现收现付，老龄低增长利基金积累”。</p>
        <div class="inline-row mt-sm">
          <button type="button" class="btn btn-quiet" data-preset="boom">场景1：战后婴儿潮高增长</button>
          <button type="button" class="btn btn-quiet" data-preset="aging">场景2：当下深度老龄化少子化</button>
          <button type="button" class="btn btn-quiet" data-preset="tie">场景3：临界均衡点</button>
        </div>
        <div class="slider-group">
          <div class="slider-row">
            <label><span>人均实际工资年增长率 <i>g</i></span><strong>${a.g.toFixed(1)}%</strong></label>
            <input type="range" id="aaron-g" min="-2" max="10" step="0.5" value="${a.g}">
          </div>
          <div class="slider-row">
            <label><span>人口 / 劳动力年增长率 <i>n</i></span><strong>${a.n.toFixed(1)}%</strong></label>
            <input type="range" id="aaron-n" min="-3" max="5" step="0.5" value="${a.n}">
          </div>
          <div class="slider-row">
            <label><span>资本市场实际回报率（利率）<i>r</i></span><strong>${a.r.toFixed(1)}%</strong></label>
            <input type="range" id="aaron-r" min="0" max="10" step="0.5" value="${a.r}">
          </div>
        </div>

        <dl class="result-kpi-grid">
          <div class="kpi-card"><dt>现收现付生物收益率 (g + n)</dt><dd>${gn.toFixed(1)}%</dd></div>
          <div class="kpi-card"><dt>基金制资本回报率 (r)</dt><dd>${a.r.toFixed(1)}%</dd></div>
          <div class="kpi-card is-highlight"><dt>差值 (g + n − r)</dt><dd>${diff > 0 ? '+' : ''}${diff.toFixed(1)}%</dd></div>
        </dl>

        <div class="aaron-verdict ${verdictCls}">
          <h3 style="font-size:16px;margin-bottom:6px">${verdictTitle}</h3>
          <p style="font-size:14px">${verdictDesc}</p>
        </div>
      </section>
    `;

    container.querySelectorAll('[data-preset]').forEach(btn => {
      btn.addEventListener('click', () => {
        const p = btn.dataset.preset;
        if (p === 'boom') ui.aaron = { g: 5.5, n: 2.0, r: 4.0 };
        else if (p === 'aging') ui.aaron = { g: 3.0, n: -1.0, r: 5.5 };
        else ui.aaron = { g: 4.0, n: 1.0, r: 5.0 };
        renderAaronLab(container);
      });
    });
    container.querySelector('#aaron-g').addEventListener('input', e => { ui.aaron.g = Number(e.target.value); renderAaronLab(container); });
    container.querySelector('#aaron-n').addEventListener('input', e => { ui.aaron.n = Number(e.target.value); renderAaronLab(container); });
    container.querySelector('#aaron-r').addEventListener('input', e => { ui.aaron.r = Number(e.target.value); renderAaronLab(container); });
  }

  // ================= VIEW 5: CHEAT SHEET =================
  function renderCheatView() {
    const ch = DATA.cheat;
    const root = document.getElementById('view-cheat');

    let bodyHtml = '';
    if (ui.cheatTab === 'matrices') {
      bodyHtml = ch.matrices.map(m => `
        <section class="card matrix-card">
          <h3>${esc(m.title)}</h3>
          <table class="mini-table">
            <thead><tr>${m.headers.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead>
            <tbody>
              ${m.rows.map(row => `<tr>${row.map((cell, i) => `<td>${i === 0 ? `<strong>${esc(cell)}</strong>` : esc(cell)}</td>`).join('')}</tr>`).join('')}
            </tbody>
          </table>
        </section>
      `).join('');
    } else if (ui.cheatTab === 'timeline') {
      bodyHtml = `
        <div class="timeline-list">
          ${ch.timeline.map(t => `
            <article class="tl-card ${t.tag === '中国' ? 'is-cn' : ''}">
              <div class="tl-head">
                <span class="tl-year">${esc(t.year)}</span>
                <span class="tag-chip">${esc(t.tag)}</span>
              </div>
              <h3 style="font-size:15px;margin-bottom:4px">${esc(t.title)}</h3>
              <p class="muted" style="font-size:13.2px">${esc(t.note)}</p>
            </article>
          `).join('')}
        </div>
      `;
    } else if (ui.cheatTab === 'theorists') {
      bodyHtml = `
        <div class="card matrix-card">
          <h3>高频理论学派与大师速查表（遇到理论题直接套）</h3>
          <table class="mini-table">
            <thead><tr><th style="width:24%">代表人物 / 学派</th><th style="width:24%">核心理论</th><th>考场一句必杀金句</th></tr></thead>
            <tbody>
              ${ch.theorists.map(t => `
                <tr>
                  <td><strong>${esc(t.name)}</strong></td>
                  <td>${esc(t.theory)}</td>
                  <td>${esc(t.core)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
    } else {
      bodyHtml = `
        <div class="number-grid">
          ${ch.numbers.map(n => `
            <article class="num-card">
              <div class="muted" style="font-size:12.5px;font-weight:700">${esc(n.label)}</div>
              <div class="num-val">${esc(n.value)}</div>
              <p class="muted" style="font-size:12.8px">${esc(n.detail)}</p>
            </article>
          `).join('')}
        </div>
      `;
    }

    root.innerHTML = `
      <div class="cheat-subnav">
        <div class="lab-tabs" style="margin:0">
          ${[
            ['matrices', '📊 五大超级对比矩阵'],
            ['timeline', '🕰 历史里程碑时间轴'],
            ['theorists', '🎓 理论大师速查表'],
            ['numbers', '🔢 11 组必背数字公式']
          ].map(([k, lbl]) => `
            <button type="button" class="lab-tab-btn ${ui.cheatTab === k ? 'is-active' : ''}" data-cheat="${k}">${lbl}</button>
          `).join('')}
        </div>
        <button type="button" class="btn btn-quiet" id="print-cheat-btn">🖨 打印当前急救表</button>
      </div>
      ${bodyHtml}
    `;

    root.querySelectorAll('[data-cheat]').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.cheatTab = btn.dataset.cheat;
        renderCheatView();
      });
    });
    root.querySelector('#print-cheat-btn').addEventListener('click', () => window.print());
  }

  // ---------------- Global Event Wiring ----------------
  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('shebao-theme', theme); } catch {}
    document.getElementById('theme-label').textContent = theme === 'dark' ? '浅色' : '深色';
  }

  function wireGlobalEvents() {
    applyTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
    renderTimer();

    document.getElementById('brand-home').addEventListener('click', e => {
      e.preventDefault();
      switchView('route');
    });

    document.querySelectorAll('#mode-tabs .mode-tab').forEach(btn => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    const timerBtn = document.getElementById('timer-btn');
    timerBtn.addEventListener('click', toggleTimer);
    timerBtn.addEventListener('contextmenu', e => { e.preventDefault(); resetTimer(); });

    document.getElementById('theme-btn').addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      applyTheme(next);
    });

    // Sync dialog
    const syncDialog = document.getElementById('sync-dialog');
    const syncInput = document.getElementById('sync-key-input');
    document.getElementById('sync-btn').addEventListener('click', () => {
      syncInput.value = syncKey;
      document.getElementById('sync-dialog-msg').textContent = syncKey
        ? `当前已绑定同步码：${syncKey}`
        : '当前为纯浏览器本地存储模式，设置同步码后可跨设备同步。';
      syncDialog.showModal();
    });

    document.getElementById('sync-connect-btn').addEventListener('click', () => {
      const key = syncInput.value.trim();
      if (!/^[a-zA-Z0-9_-]{3,48}$/.test(key)) {
        document.getElementById('sync-dialog-msg').textContent = '同步码须为 3–48 位字母、数字、下划线或短横线。';
        return;
      }
      syncKey = key;
      try { localStorage.setItem(SYNC_KEY_STORAGE, key); } catch {}
      pullCloudSync(false);
    });

    document.getElementById('sync-now-btn').addEventListener('click', () => {
      if (!syncKey) {
        document.getElementById('sync-dialog-msg').textContent = '请先输入同步码并点击「连接同步」。';
        return;
      }
      pullCloudSync(false);
    });

    document.getElementById('sync-disconnect-btn').addEventListener('click', () => {
      syncKey = '';
      try { localStorage.removeItem(SYNC_KEY_STORAGE); } catch {}
      setSyncUI('local', '本地保存');
      document.getElementById('sync-dialog-msg').textContent = '已断开云同步，切换回纯本地存储。';
    });

    // Settings dialog
    const settingsDialog = document.getElementById('settings-dialog');
    const prefHideQ = document.getElementById('pref-hide-question');
    const prefCloze = document.getElementById('pref-auto-cloze');

    document.getElementById('settings-btn').addEventListener('click', () => {
      prefHideQ.checked = Boolean(state.prefs.hideQuestion);
      prefCloze.checked = Boolean(state.prefs.autoCloze);
      document.getElementById('settings-msg').textContent = '';
      settingsDialog.showModal();
    });

    prefHideQ.addEventListener('change', () => {
      state.prefs.hideQuestion = prefHideQ.checked;
      state.prefsAt = Date.now();
      ui.showQuestionOverride = null;
      saveState();
      renderCurrentView();
    });

    prefCloze.addEventListener('change', () => {
      state.prefs.autoCloze = prefCloze.checked;
      state.prefsAt = Date.now();
      ui.clozeOn = prefCloze.checked;
      saveState();
      renderCurrentView();
    });

    document.getElementById('export-btn').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `shebao-sprint-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      document.getElementById('settings-msg').textContent = '已导出进度备份文件！';
    });

    document.getElementById('import-input').addEventListener('change', async e => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        state = mergeStatesClient(state, parsed);
        saveState();
        renderCurrentView();
        document.getElementById('settings-msg').textContent = '导入并合并进度成功！';
      } catch {
        document.getElementById('settings-msg').textContent = '备份文件格式不正确。';
      }
      e.target.value = '';
    });

    document.getElementById('reset-btn').addEventListener('click', () => {
      if (!confirm('确定要清空所有本地学习进度、笔记与打卡记录吗？此操作不可撤销。')) return;
      state = defaultState();
      saveState();
      initFlashQueue();
      renderCurrentView();
      settingsDialog.close();
      showToast('已清空所有进度');
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', e => {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (syncDialog.open || settingsDialog.open) return;

      if (ui.view === 'study') {
        if (e.key === 'c' || e.key === 'C') {
          e.preventDefault();
          ui.clozeOn = !ui.clozeOn;
          renderStudyView();
        } else if (e.key === 'ArrowRight') {
          document.getElementById('btn-next-q')?.click();
        } else if (e.key === 'ArrowLeft') {
          document.getElementById('btn-prev-q')?.click();
        } else if (e.key === '/') {
          e.preventDefault();
          document.getElementById('study-search-input')?.focus();
        }
      } else if (ui.view === 'flash') {
        if (e.code === 'Space' && !ui.flashFlipped) {
          e.preventDefault();
          ui.flashFlipped = true;
          renderFlashView();
        } else if (ui.flashFlipped && e.key === '1') {
          handleFlashRate('again');
        } else if (ui.flashFlipped && e.key === '2') {
          handleFlashRate('fuzzy');
        } else if (ui.flashFlipped && e.key === '3') {
          handleFlashRate('easy');
        }
      }
    });

    // Initial sync if previously configured
    if (syncKey && location.protocol.startsWith('http')) {
      pullCloudSync(true);
    } else if (!location.protocol.startsWith('http')) {
      setSyncUI('local', '离线模式');
      document.getElementById('footer-status').textContent = '离线模式 · 进度保存在当前浏览器';
    }
  }

  wireGlobalEvents();
  renderRouteView();
})();
