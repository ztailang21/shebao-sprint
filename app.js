(() => {
  'use strict';

  const DATA = window.SHEBAO_CURRICULUM;
  if (!DATA || !Array.isArray(DATA.units)) {
    document.getElementById('app-main').innerHTML = '<div class="card" style="padding:24px">课程数据加载失败，请确认 data/curriculum.js 已更新。</div>';
    return;
  }

  const STORAGE_KEY = 'shebao-sprint-state-v2';
  const SYNC_KEY_STORAGE = 'shebao-sprint-sync-key';
  const UNITS = DATA.units;
  const MODULES = DATA.modules;
  const REVERSE = DATA.reverseLookup || [];
  const BY_ID = new Map(UNITS.map(u => [u.id, u]));
  const MOD_BY_ID = new Map(MODULES.map(m => [m.id, m]));

  const PACE_CONFIG = {
    '1day': {
      label: '🎯 老师划重点攻坚',
      target: '16 重点 + 2 计算',
      hours: '1天冲80',
      desc: '紧扣群内重点：产生发展一章（含经济学理论）+ 养老保障一章（含经济理论与财务基础）+ 两道必考计算。自动过滤非重点章节！',
      onlyCore: true
    },
    '2day': {
      label: '全量 24 单元兜底',
      target: '全 24 单元',
      hours: '约 2 天',
      desc: '在吃透 16 个老师划重点单元基础上，补齐医疗/生育/工伤/失业与基金投资管理等剩余 8 单元，彻底杜绝偏题失分。',
      onlyCore: false
    },
    '3day': {
      label: '🧠 理论 + 财务专攻',
      target: '7 大硬核单元',
      hours: '约 2.5h',
      desc: '直击老师点名的硬骨头：新历史学派/凯恩斯/庇古/新自由/第三条道路 + 现收/基金/NDC/艾伦条件 + 退休三市场 + 费尔德斯坦/巴罗/增长五学派！',
      onlyCore: false,
      onlyTheory: true
    }
  };

  // ---------------- State & Persistence ----------------
  function defaultState() {
    return {
      pace: '1day',
      progress: {},
      labs: { pensionLevels: [], medicalLevels: [], aaron: false },
      prefs: { showSubqs: true, autoCloze: false },
      prefsAt: 0,
      updatedAt: 0
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      const merged = {
        ...defaultState(),
        ...parsed,
        progress: parsed.progress || {},
        labs: {
          pensionLevels: Array.isArray(parsed.labs?.pensionLevels) ? parsed.labs.pensionLevels : [],
          medicalLevels: Array.isArray(parsed.labs?.medicalLevels) ? parsed.labs.medicalLevels : [],
          aaron: Boolean(parsed.labs?.aaron)
        },
        prefs: { showSubqs: true, autoCloze: false, ...(parsed.prefs || {}) }
      };
      if (!merged.focusSyncV3) {
        merged.pace = '1day';
        merged.focusSyncV3 = true;
      }
      return merged;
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
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch {}
    updateHeaderBadges();
    if (!skipCloud && syncKey && location.protocol.startsWith('http')) {
      clearTimeout(syncTimer);
      syncTimer = setTimeout(() => pushCloudSync(true), 800);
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
      pensionLevels: Array.from(new Set([...(obj(left.labs).pensionLevels || []), ...(obj(right.labs).pensionLevels || [])])),
      medicalLevels: Array.from(new Set([...(obj(left.labs).medicalLevels || []), ...(obj(right.labs).medicalLevels || [])])),
      aaron: Boolean(obj(left.labs).aaron || obj(right.labs).aaron)
    };
    const prefs = num(right.prefsAt) >= num(left.prefsAt) ? { ...defaultState().prefs, ...obj(right.prefs) } : { ...defaultState().prefs, ...obj(left.prefs) };
    return {
      pace: right.pace || left.pace || '2day',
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
    studyId: UNITS[0].id,
    sidebarMode: 'units', // 'units' | 'reverse'
    studyFilter: 'all', // 'all' | 'core' | 'unseen' | 'fuzzy' | 'mastered' | 'star'
    studyModule: 0,
    studySearch: '',
    clozeOn: Boolean(state.prefs.autoCloze),
    answerExpanded: true,
    mobileSidebarCollapsed: true,
    // Flashcards
    flashPool: 'due',
    flashQueue: [],
    flashIndex: 0,
    flashFlipped: false,
    flashShowHint: false,
    flashShowFull: false,
    // Lab
    labTab: 'pension',
    pensionLv: 1,
    pensionProblem: null,
    pensionSandbox: { startAge: 30, retireAge: 60, baseWage: 5000, avgWage: 20000, rate: 0 },
    medicalLv: 1,
    medicalProblem: null,
    medicalSandbox: { total: 70000, outCat: 20000, isSecond: false, cap: 40000, mode: 'textbook' },
    aaron: { g: 3.0, n: -1.0, r: 5.5 },
    // Cheat
    cheatTab: 'matrices'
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

  function activePoolUnits() {
    if (state.pace === '1day') return UNITS.filter(u => u.tier === 'core');
    if (state.pace === '3day') return UNITS.filter(u => u.isTheoryFinance);
    return UNITS;
  }

  function calcStats() {
    const targetUnits = activePoolUnits();
    let mastered = 0, fuzzy = 0, unseen = 0, remainingMin = 0;
    let allMastered = 0;
    for (const u of UNITS) {
      if (getItem(u.id).status === 'mastered') allMastered++;
    }
    for (const u of targetUnits) {
      const st = getItem(u.id).status;
      if (st === 'mastered') mastered++;
      else if (st === 'fuzzy') { fuzzy++; remainingMin += Math.round(u.minutes * 0.5); }
      else { unseen++; remainingMin += u.minutes; }
    }
    const modStats = new Map();
    for (const m of MODULES) {
      const mus = UNITS.filter(u => u.module === m.id);
      const scoped = state.pace === '1day'
        ? mus.filter(u => u.tier === 'core')
        : state.pace === '3day'
        ? mus.filter(u => u.isTheoryFinance)
        : mus;
      const done = scoped.filter(u => getItem(u.id).status === 'mastered').length;
      const fz = scoped.filter(u => getItem(u.id).status === 'fuzzy').length;
      modStats.set(m.id, {
        totalAll: mus.length,
        totalScoped: scoped.length,
        done,
        fuzzy: fz,
        pct: scoped.length ? Math.round((done / scoped.length) * 100) : 0
      });
    }
    const calcDone = (state.labs.pensionLevels.length > 0 ? 1 : 0) + (state.labs.medicalLevels.length > 0 ? 1 : 0);
    return {
      total: targetUnits.length,
      allTotal: UNITS.length,
      allMastered,
      mastered,
      fuzzy,
      unseen,
      remainingMin,
      calcDone,
      modStats
    };
  }

  function nextUnmasteredId(moduleId = 0) {
    let list = moduleId
      ? activePoolUnits().filter(u => u.module === moduleId)
      : activePoolUnits();
    if (list.length === 0 && moduleId) list = UNITS.filter(u => u.module === moduleId);
    if (list.length === 0) list = UNITS;
    const fuzzy = list.find(u => getItem(u.id).status === 'fuzzy');
    if (fuzzy) return fuzzy.id;
    const unseen = list.find(u => getItem(u.id).status === 'unseen');
    if (unseen) return unseen.id;
    return list[0].id;
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2400);
  }

  function updateHeaderBadges() {
    const st = calcStats();
    const pill = document.getElementById('flash-due-pill');
    if (pill) pill.textContent = String(st.unseen + st.fuzzy);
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
      setSyncUI('synced', `已连 · ${syncKey.slice(0, 10)}`);
      if (!silent) showToast('已与云端合并最新进度');
      renderCurrentView();
    } catch (err) {
      setSyncUI('error', '同步离线');
      if (!silent) document.getElementById('sync-dialog-msg').textContent = `连接失败：${err.message}`;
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
        showToast('🍅 25 分钟专注完成！休息 5 分钟再冲下一单元');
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

  const IS_EMBEDDED = document.documentElement.classList.contains('is-embedded');

  function notifyParentHeight() {
    if (!IS_EMBEDDED || window.parent === window) return;
    requestAnimationFrame(() => {
      const body = document.body;
      const h = Math.max(body ? body.scrollHeight : 0, document.documentElement.scrollHeight);
      try {
        window.parent.postMessage({ type: 'p268-embed-height', height: Math.ceil(h) }, '*');
      } catch {}
    });
  }

  function scrollToTopClean(smooth = false) {
    if (IS_EMBEDDED && window.parent !== window) {
      try { window.parent.postMessage({ type: 'p268-scroll-top' }, '*'); } catch {}
    } else {
      window.scrollTo({ top: 0, behavior: smooth ? 'smooth' : 'instant' });
    }
  }

  // ---------------- View Router ----------------
  function switchView(view, opts = {}) {
    ui.view = view;
    if (opts.studyId) {
      ui.studyId = opts.studyId;
      ui.clozeOn = Boolean(state.prefs.autoCloze);
      ui.answerExpanded = true;
    }
    if (opts.moduleFilter !== undefined) {
      ui.studyModule = opts.moduleFilter;
      ui.sidebarMode = 'units';
    }
    if (opts.studyFilter !== undefined) ui.studyFilter = opts.studyFilter;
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
    ['route', 'study', 'lab', 'flash', 'cheat'].forEach(v => {
      document.getElementById(`view-${v}`).hidden = v !== view;
    });

    renderCurrentView();
    scrollToTopClean(false);
  }

  function renderCurrentView() {
    updateHeaderBadges();
    if (ui.view === 'route') renderRouteView();
    else if (ui.view === 'study') renderStudyView();
    else if (ui.view === 'lab') renderLabView();
    else if (ui.view === 'flash') renderFlashView();
    else if (ui.view === 'cheat') renderCheatView();
    notifyParentHeight();
  }

  // ================= VIEW 1: ROUTE =================
  function renderRouteView() {
    const st = calcStats();
    const pace = PACE_CONFIG[state.pace] || PACE_CONFIG['2day'];
    const pct = st.total ? Math.round((st.mastered / st.total) * 100) : 0;
    const nextId = nextUnmasteredId(0);
    const nextU = BY_ID.get(nextId);

    const root = document.getElementById('view-route');
    root.innerHTML = `
      <section class="route-hero">
        <div>
          <p class="hero-kicker">🎯 群内考前划重点已同步 · 16 靶心母单元 + 2 套必考计算</p>
          <h1>精准锁定老师重点：产生发展 + 养老保障与财务理论</h1>
          <p class="hero-desc">
            <strong>核心靶心：</strong>①<strong>产生发展一章</strong>及经济学理论（<code>U01/U03/U04/U05</code>）；②<strong>养老保障一章</strong>、经济理论与<strong>财务基础</strong>（<code>U06/U09–U19</code>）；③两道必考计算大题。砍掉非重点章节后，1 天集中 8 小时冲 75–85 分完全现实！
          </p>
          <div class="hero-cta-row">
            <button type="button" class="btn btn-hero-main" id="hero-continue-btn">
              ${st.mastered === 0 ? `🚀 开始学习：${esc(nextU.code)} ${esc(nextU.title.slice(0, 12))}...` : `▶ 继续攻克：${esc(nextU.code)}`}
            </button>
            <button type="button" class="btn btn-hero-ghost" id="hero-lab-btn">🧮 先学两套计算通法</button>
            <button type="button" class="btn btn-hero-ghost" id="hero-cheat-btn">📋 考前30分钟总表</button>
          </div>
        </div>
        <div class="hero-metrics">
          <dl class="metric-grid">
            <div class="metric-box"><dt>当前节奏进度</dt><dd>${st.mastered} / ${st.total}</dd></div>
            <div class="metric-box"><dt>模糊待复盘</dt><dd>${st.fuzzy} 单元</dd></div>
            <div class="metric-box"><dt>计算通法通关</dt><dd>${st.calcDone} / 2 套</dd></div>
            <div class="metric-box"><dt>一轮剩余精学</dt><dd>${st.remainingMin === 0 ? '已完成!' : `~${(st.remainingMin / 60).toFixed(1)} h`}</dd></div>
          </dl>
          <div class="hero-bar-wrap">
            <div class="hero-bar-head"><span>${esc(pace.label)} 达成率</span><strong>${pct}%</strong></div>
            <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
          </div>
        </div>
      </section>

      <div class="section-title-row">
        <h2>⏱️ 选择你的真实备考节奏（按目标分精准分配精力）</h2>
        <span class="muted">切换后自动过滤下方模块目标与闪卡范围</span>
      </div>
      <div class="pace-bar" role="group" aria-label="学习节奏选择">
        ${Object.entries(PACE_CONFIG).map(([k, cfg]) => `
          <button type="button" class="pace-card ${state.pace === k ? 'is-active' : ''}" data-set-pace="${k}">
            <div class="pace-top">
              <strong>${esc(cfg.label)}</strong>
              <span class="pace-tag">${esc(cfg.target)} · ${esc(cfg.hours)}</span>
            </div>
            <p>${esc(cfg.desc)}</p>
          </button>
        `).join('')}
      </div>

      <section class="focus-board" aria-label="老师群内划重点直达清单">
        <div class="focus-board-head">
          <h2>🎯 老师群内划重点 · 直达清单（点任意一项直接开背）</h2>
          <span class="muted" style="font-size:12.5px">原话：产生发展一章（经济学理论）+ 养老保障一章（经济理论、财务基础）+ 必选计算</span>
        </div>
        <div class="focus-group">
          <div class="focus-group-label">🧠 一级超重点 · 经济学理论与财务基础（7 单元，大题重灾区）</div>
          <div class="focus-pills">
            ${UNITS.filter(u => u.isTheoryFinance).map(u => {
              const done = getItem(u.id).status === 'mastered';
              return `<button type="button" class="focus-pill ${done ? 'is-done' : 'is-theory'}" data-jump-unit="${u.id}"><code>${esc(u.code)}</code>${done ? '✓ ' : ''}${esc(u.title)}</button>`;
            }).join('')}
          </div>
        </div>
        <div class="focus-group">
          <div class="focus-group-label">🎯 二级必背重点 · 产生发展与养老保障主体（9 单元）</div>
          <div class="focus-pills">
            ${UNITS.filter(u => u.tier === 'core' && !u.isTheoryFinance).map(u => {
              const done = getItem(u.id).status === 'mastered';
              return `<button type="button" class="focus-pill ${done ? 'is-done' : 'is-core'}" data-jump-unit="${u.id}"><code>${esc(u.code)}</code>${done ? '✓ ' : ''}${esc(u.title)}</button>`;
            }).join('')}
          </div>
        </div>
        <div class="focus-group">
          <div class="focus-group-label">🧮 两道必选计算大题（无论怎么改数都要稳拿满分）</div>
          <div class="focus-pills">
            <button type="button" class="focus-pill ${state.labs.pensionLevels.length ? 'is-done' : 'is-calc'}" data-jump-lab="pension"><code>必选1</code>${state.labs.pensionLevels.length ? '✓ ' : ''}养老金计算通法（郭先生 + 4档变式）</button>
            <button type="button" class="focus-pill ${state.labs.medicalLevels.length ? 'is-done' : 'is-calc'}" data-jump-lab="medical"><code>必选2</code>${state.labs.medicalLevels.length ? '✓ ' : ''}医保住院自费通法（小王 + 5档变式）</button>
          </div>
        </div>
      </section>

      <div class="section-title-row">
        <h2>📚 5 大去重知识模块（共 24 母单元，覆盖全部 66 道原题）</h2>
        <span class="muted">学完每个模块立刻点「本模块闪卡」做 5 分钟主动提取</span>
      </div>

      <div class="stage-grid">
        ${MODULES.map(m => {
          const ms = st.modStats.get(m.id);
          const done = ms.done === ms.totalScoped && ms.totalScoped > 0;
          return `
            <article class="stage-card" style="--stage-accent:${m.accent}">
              <div class="stage-top">
                <span class="stage-slot">${esc(m.day2Slot)}</span>
                <span class="stage-badge">${esc(m.code)} · ${m.unitCount} 单元（原 ${m.originalCovered} 题）</span>
              </div>
              <h3>${done ? '✅ ' : ''}${esc(m.title)}</h3>
              <p class="stage-sub">${esc(m.subtitle)}</p>
              <div class="stage-progress-row">
                <div class="stage-bar"><div class="stage-bar-fill" style="width:${ms.pct}%"></div></div>
                <span class="stage-count">${ms.totalScoped === 0 ? '⚪ 非本次划重点（可跳过）' : state.pace === '1day' ? `🎯 老师重点 ${ms.done}/${ms.totalScoped}` : state.pace === '3day' ? `🧠 理论财务 ${ms.done}/${ms.totalScoped}` : `${ms.done}/${ms.totalAll} 单元`}${ms.fuzzy ? ` · 模糊 ${ms.fuzzy}` : ''}</span>
              </div>
              <div class="stage-actions">
                <button type="button" class="btn ${ms.totalScoped === 0 ? 'btn-quiet' : 'btn-primary'}" data-open-mod="${m.id}">
                  ${ms.totalScoped === 0 ? '查看兜底内容' : ms.done === 0 ? '开始本模块 →' : done ? '复盘本模块' : '继续本模块 →'}
                </button>
                <button type="button" class="btn btn-quiet" data-flash-mod="${m.id}">⚡ 闪卡自测</button>
              </div>
            </article>
          `;
        }).join('')}

        <article class="stage-card" style="--stage-accent:#b45309">
          <div class="stage-top">
            <span class="stage-slot">建议先学 · 约 1.5 小时</span>
            <span class="stage-badge">CALC · 必考 2 套计算通法</span>
          </div>
          <h3>${st.calcDone === 2 ? '✅ ' : ''}养老金 & 医保住院计算通法教室</h3>
          <p class="stage-sub">覆盖原题 36 / 必选题 1 / 必选题 2，更覆盖改年龄、给缴费指数、二次住院减半、中途截断、乙类先行自付、双封顶口径等全部考场变形！</p>
          <div class="stage-progress-row">
            <div class="stage-bar"><div class="stage-bar-fill" style="width:${Math.round((st.calcDone / 2) * 100)}%"></div></div>
            <span class="stage-count">养老金 ${state.labs.pensionLevels.length}/4 档 · 医保 ${state.labs.medicalLevels.length}/5 档</span>
          </div>
          <div class="stage-actions">
            <button type="button" class="btn btn-amber" id="card-go-pension">🧮 养老金通法</button>
            <button type="button" class="btn btn-primary" id="card-go-medical">🏥 医保通法</button>
          </div>
        </article>
      </div>

      <details class="deleted-accordion">
        <summary>📌 原件标注「删除 / 取消」的 8 道题核对（第 15, 20, 45, 58, 59, 60, 63, 65 题已剔除）</summary>
        <div class="deleted-list">
          ${DATA.deletedItems.map(d => `<div class="deleted-chip"><strong>第 ${esc(d.num)} 题（${esc(d.status)}）：</strong>${esc(d.topic)}</div>`).join('')}
        </div>
      </details>
    `;

    root.querySelector('#hero-continue-btn').addEventListener('click', () => {
      const f = state.pace === '1day' ? 'core' : state.pace === '3day' ? 'theory' : 'all';
      switchView('study', { studyId: nextId, moduleFilter: 0, studyFilter: f });
    });
    root.querySelector('#hero-lab-btn').addEventListener('click', () => switchView('lab', { labTab: 'pension' }));
    root.querySelector('#hero-cheat-btn').addEventListener('click', () => switchView('cheat'));
    root.querySelector('#card-go-pension').addEventListener('click', () => switchView('lab', { labTab: 'pension' }));
    root.querySelector('#card-go-medical').addEventListener('click', () => switchView('lab', { labTab: 'medical' }));

    root.querySelectorAll('[data-set-pace]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.pace = btn.dataset.setPace;
        saveState();
        showToast(`已切换为「${PACE_CONFIG[state.pace].label}」`);
        renderRouteView();
      });
    });
    root.querySelectorAll('[data-jump-unit]').forEach(btn => {
      btn.addEventListener('click', () => {
        switchView('study', { studyId: btn.dataset.jumpUnit, moduleFilter: 0, studyFilter: 'core' });
      });
    });
    root.querySelectorAll('[data-jump-lab]').forEach(btn => {
      btn.addEventListener('click', () => switchView('lab', { labTab: btn.dataset.jumpLab }));
    });
    root.querySelectorAll('[data-open-mod]').forEach(btn => {
      btn.addEventListener('click', () => {
        const mid = Number(btn.dataset.openMod);
        const ms = st.modStats.get(mid);
        const f = ms.totalScoped === 0 ? 'all' : state.pace === '1day' ? 'core' : state.pace === '3day' ? 'theory' : 'all';
        switchView('study', { studyId: nextUnmasteredId(mid), moduleFilter: mid, studyFilter: f });
      });
    });
    root.querySelectorAll('[data-flash-mod]').forEach(btn => {
      btn.addEventListener('click', () => {
        switchView('flash', { flashPool: `mod-${btn.dataset.flashMod}` });
      });
    });
  }

  // ================= VIEW 2: 24 MASTER UNITS STUDY =================
  function getFilteredUnits() {
    let list = [...UNITS];
    if (ui.studyModule > 0) list = list.filter(u => u.module === ui.studyModule);
    if (ui.studyFilter !== 'all') {
      list = list.filter(u => {
        const it = getItem(u.id);
        if (ui.studyFilter === 'core') return u.tier === 'core';
        if (ui.studyFilter === 'theory') return Boolean(u.isTheoryFinance);
        if (ui.studyFilter === 'star') return it.star;
        return it.status === ui.studyFilter;
      });
    }
    if (ui.studySearch.trim()) {
      const kw = ui.studySearch.trim().toLowerCase();
      list = list.filter(u =>
        u.code.toLowerCase().includes(kw) ||
        u.title.toLowerCase().includes(kw) ||
        u.tldr.toLowerCase().includes(kw) ||
        u.mnemonic.toLowerCase().includes(kw) ||
        u.covers.some(n => n.toLowerCase() === kw || n.includes(kw)) ||
        u.answerHtml.toLowerCase().includes(kw)
      );
    }
    return list;
  }

  function renderStudyView() {
    const filtered = getFilteredUnits();
    let curU = BY_ID.get(ui.studyId) || UNITS[0];
    if (ui.sidebarMode === 'units' && filtered.length > 0 && !filtered.some(u => u.id === curU.id)) {
      curU = filtered[0];
      ui.studyId = curU.id;
    }

    const curRec = getItem(curU.id);
    const curMod = MOD_BY_ID.get(curU.module);
    const idxInList = filtered.findIndex(u => u.id === curU.id);
    const prevU = idxInList > 0 ? filtered[idxInList - 1] : null;
    const nextU = idxInList >= 0 && idxInList < filtered.length - 1 ? filtered[idxInList + 1] : null;

    // Sidebar list: either 24 Master Units or Reverse Lookup 1..72 + 必选1-2
    let listHtml = '';
    if (ui.sidebarMode === 'units') {
      if (filtered.length === 0) {
        listHtml = '<p class="muted" style="padding:14px 4px;font-size:13px">当前筛选下无匹配单元，点「全部」查看。</p>';
      } else {
        let lastMod = -1;
        for (const u of filtered) {
          if (u.module !== lastMod) {
            lastMod = u.module;
            const m = MOD_BY_ID.get(u.module);
            listHtml += `<div class="q-group-label">${esc(m.code)} · ${esc(m.title)}</div>`;
          }
          const it = getItem(u.id);
          const tagHtml = u.isTheoryFinance
            ? '<span class="sb-tag sb-tag-theory">理论/财务</span>'
            : u.tier === 'core'
            ? '<span class="sb-tag sb-tag-core">重点</span>'
            : '';
          const dimmed = u.tier !== 'core' && ui.studyFilter === 'all' ? 'is-dimmed' : '';
          listHtml += `
            <button type="button" class="q-nav-item ${u.id === curU.id ? 'is-current' : ''} ${dimmed}" data-pick-u="${u.id}">
              <span class="status-dot s-${it.status}" aria-hidden="true"></span>
              <span class="q-nav-num">${esc(u.code)}</span>
              <span class="q-nav-snippet">${esc(u.title)}</span>
              ${tagHtml}
              ${it.star ? '<span class="star-mini">★</span>' : ''}
            </button>
          `;
        }
      }
    } else {
      const kw = ui.studySearch.trim().toLowerCase();
      const revList = kw
        ? REVERSE.filter(r => r.num.toLowerCase().includes(kw) || r.question.toLowerCase().includes(kw))
        : REVERSE;
      listHtml = revList.map(r => {
        if (r.deleted) {
          return `
            <div class="rev-item is-del">
              <div class="rev-top"><strong>原题 ${esc(r.num)}</strong><span class="tag-chip">${esc(r.status)}</span></div>
              <span class="muted" style="font-size:12px">${esc(r.question)}</span>
            </div>
          `;
        }
        const firstT = r.targets[0];
        const isFocusRev = r.targets.some(t => t.type === 'lab' || (BY_ID.get(t.unitId)?.tier === 'core'));
        const badges = r.targets.map(t =>
          t.type === 'lab'
            ? `<span class="rev-target is-lab">🧮 计算教室</span>`
            : `<span class="rev-target">${esc(t.code)}</span>`
        ).join(' ') + (isFocusRev ? ' <span class="sb-tag sb-tag-core">重点</span>' : '');
        return `
          <button type="button" class="rev-item ${isFocusRev ? '' : 'is-del'}" data-rev-type="${firstT.type}" data-rev-target="${firstT.type === 'lab' ? firstT.lab : firstT.unitId}">
            <div class="rev-top"><strong>原题 ${esc(r.num)}</strong><span>${badges}</span></div>
            <span class="q-nav-snippet" style="max-width:100%">${esc(r.question)}</span>
          </button>
        `;
      }).join('');
    }

    const rubricHit = curRec.rubric.filter(i => i < curU.rubric.length).length;
    const rubricTotal = curU.rubric.length;
    const rubricPass = rubricTotal > 0 && rubricHit / rubricTotal >= 0.8;

    const labInfo = {
      pension: { title: '🧮 配套实战：养老金计算 4 档变式通法教室（含郭先生原题 + 缴费指数 + 55岁变式）', tab: 'pension' },
      medical: { title: '🏥 配套实战：医保住院自费 5 档变式通法教室（含小王原题 + 二次住院 + 乙类先行自付）', tab: 'medical' },
      aaron: { title: '⚖️ 配套实战：艾伦条件（g+n vs r）动态滑块模拟器', tab: 'aaron' }
    };

    const root = document.getElementById('view-study');
    root.innerHTML = `
      <div class="study-layout">
        <aside class="card study-sidebar ${ui.mobileSidebarCollapsed ? 'is-collapsed' : ''}" aria-label="知识单元导航">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
            <strong style="font-size:14px">${ui.sidebarMode === 'units' ? `精编母单元（${filtered.length}/${UNITS.length}）` : '原题号反查（1–72 + 必选）'}</strong>
            <button type="button" class="btn btn-quiet mobile-drawer-btn" id="toggle-sidebar-btn">
              ${ui.mobileSidebarCollapsed ? '展开目录 ▾' : '收起 ▴'}
            </button>
          </div>
          <div class="sidebar-body" style="display:flex;flex-direction:column;gap:9px;min-height:0;flex:1">
            <div class="sidebar-controls">
              <div class="seg-group" role="group" aria-label="目录模式">
                <button type="button" class="seg-btn ${ui.sidebarMode === 'units' ? 'is-active' : ''}" data-sb-mode="units">24 母单元（去重）</button>
                <button type="button" class="seg-btn ${ui.sidebarMode === 'reverse' ? 'is-active' : ''}" data-sb-mode="reverse">原题 1–72 反查</button>
              </div>
              <input type="search" id="study-search-input" class="input" placeholder="搜原题号或词（如 56、智利、艾伦）" value="${esc(ui.studySearch)}">
              ${ui.sidebarMode === 'units' ? `
                <select id="mod-select" class="input" aria-label="按模块筛选">
                  <option value="0" ${ui.studyModule === 0 ? 'selected' : ''}>全部 5 大模块（24 单元）</option>
                  ${MODULES.map(m => `<option value="${m.id}" ${ui.studyModule === m.id ? 'selected' : ''}>${esc(m.code)} · ${esc(m.title)}（${m.unitCount}单元）</option>`).join('')}
                </select>
                <div class="filter-pills">
                  ${[
                    ['all', '全部24'],
                    ['core', '🎯老师重点16'],
                    ['theory', '🧠理论财务7'],
                    ['unseen', '未学'],
                    ['fuzzy', '模糊'],
                    ['mastered', '已吃透'],
                    ['star', '★重点']
                  ].map(([k, lbl]) => `
                    <button type="button" class="filter-pill ${ui.studyFilter === k ? 'is-active' : ''}" data-filter="${k}">${lbl}</button>
                  `).join('')}
                </div>
              ` : ''}
            </div>
            <div class="q-list" id="q-list">${listHtml}</div>
          </div>
        </aside>

        <article class="card study-stage">
          <div class="study-toolbar">
            <div class="q-meta-row">
              <span class="num-badge">${esc(curU.code)}</span>
              <span class="tag-chip">${esc(curMod.code)} · ${esc(curMod.title)}</span>
              <span class="tag-chip">约 ${curU.minutes} 分钟</span>
              ${curU.isTheoryFinance ? '<span class="tag-chip is-must">🧠 老师点名·理论/财务重中之重</span>' : curU.tier === 'core' ? '<span class="tag-chip is-must">🎯 老师划重点</span>' : '<span class="tag-chip">⚪ 非划重点·兜底</span>'}
            </div>
            <div class="study-tool-btns">
              <button type="button" class="btn ${curRec.star ? 'btn-amber' : 'btn-quiet'}" id="btn-star">${curRec.star ? '★ 已标重点' : '☆ 标重点'}</button>
              <button type="button" class="btn ${ui.clozeOn ? 'btn-primary' : 'btn-quiet'}" id="btn-cloze" title="快捷键 C">
                ${ui.clozeOn ? '🙈 遮罩背诵：开' : '👁 遮罩背诵：关'}
              </button>
            </div>
          </div>

          <h2 style="font-size:20px;line-height:1.35">${esc(curU.title)}</h2>

          <details class="covers-accordion" ${state.prefs.showSubqs ? 'open' : ''}>
            <summary>🎯 背通本单元 = 一举拿下以下 ${curU.subQuestions.length} 道原题（原题号：${curU.covers.join('、')}）</summary>
            <div class="covers-list">
              ${curU.subQuestions.map(sq => `<div class="covers-item"><strong>题 ${esc(sq.num)}</strong>${esc(sq.question)}</div>`).join('')}
            </div>
          </details>

          <div class="insight-grid">
            <div class="insight-box insight-tldr">
              <div class="insight-label">⚡ 10 秒打通底层逻辑</div>
              <p>${esc(curU.tldr)}</p>
            </div>
            <div class="insight-box insight-mnemonic">
              <div class="insight-label">🧠 考场记忆口诀 / 骨架</div>
              <p><strong>${esc(curU.mnemonic)}</strong></p>
            </div>
          </div>

          ${curU.lab && labInfo[curU.lab] ? `
            <div class="lab-banner">
              <div><strong>${labInfo[curU.lab].title}</strong></div>
              <button type="button" class="btn btn-amber" id="open-linked-lab">进入计算教室 →</button>
            </div>
          ` : ''}

          <div class="answer-panel">
            <div class="answer-panel-head">
              <h3>📝 去重整合满分答案 ${ui.clozeOn ? '<span class="muted" style="font-size:12.5px;font-weight:400">（点击蓝色遮罩逐个揭晓）</span>' : ''}</h3>
              <div style="display:flex;gap:6px;flex-wrap:wrap">
                ${ui.clozeOn ? `
                  <button type="button" class="btn btn-quiet" id="btn-reveal-all" style="min-height:30px;padding:3px 9px;font-size:12.5px">全部揭晓</button>
                  <button type="button" class="btn btn-quiet" id="btn-hide-all" style="min-height:30px;padding:3px 9px;font-size:12.5px">重新遮盖</button>
                ` : ''}
                <button type="button" class="btn btn-quiet" id="btn-toggle-ans" style="min-height:30px;padding:3px 9px;font-size:12.5px">${ui.answerExpanded ? '收起答案' : '展开答案'}</button>
              </div>
            </div>
            <div class="answer-content ${ui.clozeOn ? 'is-cloze-on' : ''}" id="answer-content" ${ui.answerExpanded ? '' : 'hidden'}>
              ${curU.answerHtml}
            </div>
          </div>

          <div class="rubric-box">
            <div class="rubric-head">
              <h3>🎯 采分点自测打卡（合上答案口述，答对几条勾几条）</h3>
              <span class="rubric-score ${rubricPass ? 'is-pass' : ''}">命中 ${rubricHit} / ${rubricTotal}${rubricPass ? ' · 达标!' : ''}</span>
            </div>
            <div class="rubric-list">
              ${curU.rubric.map((pt, i) => {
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
            <strong>⚠️ 考场避坑提醒：</strong>${esc(curU.pitfall)}
          </div>

          <div class="note-box">
            <label class="field-label" for="study-note-input">📌 我的速记便签（自动保存）</label>
            <textarea id="study-note-input" placeholder="记下自己最容易混的点或老师课堂强调的补充...">${esc(curRec.note)}</textarea>
          </div>

          <div class="study-footer">
            <button type="button" class="btn btn-quiet" id="btn-prev-u" ${prevU ? '' : 'disabled'}>← 上一单元</button>
            <div class="mastery-btns" role="group" aria-label="掌握状态">
              <button type="button" class="btn btn-state ${curRec.status === 'unseen' ? 'is-selected-unseen' : ''}" data-set-status="unseen">⚪ 未学</button>
              <button type="button" class="btn btn-state ${curRec.status === 'fuzzy' ? 'is-selected-fuzzy' : ''}" data-set-status="fuzzy">🟠 模糊二刷</button>
              <button type="button" class="btn btn-state ${curRec.status === 'mastered' ? 'is-selected-mastered' : ''}" data-set-status="mastered">🟢 已吃透</button>
            </div>
            <button type="button" class="btn btn-primary" id="btn-next-u" ${nextU ? '' : 'disabled'}>${nextU ? '下一单元 →' : '本组已完成'}</button>
          </div>
        </article>
      </div>
    `;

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
    root.querySelectorAll('[data-sb-mode]').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.sidebarMode = btn.dataset.sbMode;
        renderStudyView();
      });
    });
    root.querySelector('#mod-select')?.addEventListener('change', e => {
      ui.studyModule = Number(e.target.value);
      renderStudyView();
    });
    root.querySelectorAll('[data-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.studyFilter = btn.dataset.filter;
        renderStudyView();
      });
    });
    root.querySelectorAll('[data-pick-u]').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.studyId = btn.dataset.pickU;
        ui.clozeOn = Boolean(state.prefs.autoCloze);
        ui.answerExpanded = true;
        ui.mobileSidebarCollapsed = true;
        renderStudyView();
        scrollToTopClean(true);
      });
    });
    root.querySelectorAll('[data-rev-target]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (btn.dataset.revType === 'lab') {
          switchView('lab', { labTab: btn.dataset.revTarget });
        } else {
          ui.studyId = btn.dataset.revTarget;
          ui.sidebarMode = 'units';
          ui.studyModule = 0;
          ui.studyFilter = 'all';
          ui.studySearch = '';
          ui.mobileSidebarCollapsed = true;
          renderStudyView();
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      });
    });

    root.querySelector('#btn-star').addEventListener('click', () => {
      const nextStar = !getItem(curU.id).star;
      updateItem(curU.id, { star: nextStar });
      showToast(nextStar ? '已加入考前重点 ★' : '已取消重点');
      renderStudyView();
    });
    root.querySelector('#btn-cloze').addEventListener('click', () => {
      ui.clozeOn = !ui.clozeOn;
      if (ui.clozeOn) ui.answerExpanded = true;
      renderStudyView();
    });
    root.querySelector('#btn-toggle-ans').addEventListener('click', () => {
      ui.answerExpanded = !ui.answerExpanded;
      renderStudyView();
    });
    root.querySelectorAll('#answer-content mark.cloze').forEach(mk => {
      mk.addEventListener('click', () => { if (ui.clozeOn) mk.classList.toggle('is-revealed'); });
    });
    root.querySelector('#btn-reveal-all')?.addEventListener('click', () => {
      root.querySelectorAll('#answer-content mark.cloze').forEach(mk => mk.classList.add('is-revealed'));
    });
    root.querySelector('#btn-hide-all')?.addEventListener('click', () => {
      root.querySelectorAll('#answer-content mark.cloze').forEach(mk => mk.classList.remove('is-revealed'));
    });
    root.querySelectorAll('[data-rubric-idx]').forEach(cb => {
      cb.addEventListener('change', () => {
        const idx = Number(cb.dataset.rubricIdx);
        const cur = new Set(getItem(curU.id).rubric);
        if (cb.checked) cur.add(idx); else cur.delete(idx);
        const arr = [...cur].sort((a, b) => a - b);
        const autoStatus = arr.length === curU.rubric.length ? 'mastered' : getItem(curU.id).status;
        updateItem(curU.id, { rubric: arr, status: autoStatus });
        if (arr.length === curU.rubric.length) showToast('🎉 本单元采分点全中！已自动标为已吃透');
        renderStudyView();
      });
    });
    root.querySelector('#open-linked-lab')?.addEventListener('click', () => switchView('lab', { labTab: curU.lab }));
    let noteTimer = null;
    root.querySelector('#study-note-input').addEventListener('input', e => {
      clearTimeout(noteTimer);
      noteTimer = setTimeout(() => updateItem(curU.id, { note: e.target.value }), 350);
    });
    root.querySelectorAll('[data-set-status]').forEach(btn => {
      btn.addEventListener('click', () => {
        const v = btn.dataset.setStatus;
        updateItem(curU.id, { status: v });
        showToast(v === 'mastered' ? '✅ 已标为吃透' : v === 'fuzzy' ? '🟠 已加入模糊二刷' : '已重置为未学');
        renderStudyView();
      });
    });
    root.querySelector('#btn-prev-u').addEventListener('click', () => { if (prevU) switchView('study', { studyId: prevU.id }); });
    root.querySelector('#btn-next-u').addEventListener('click', () => { if (nextU) switchView('study', { studyId: nextU.id }); });

    root.querySelector('.q-nav-item.is-current')?.scrollIntoView({ block: 'nearest' });
  }

  // ================= VIEW 3: CALCULATION MASTERY CLASSROOM =================
  const DIVISOR_MAP = { 50: 195, 55: 170, 60: 139 };

  function buildPensionVariant(lv) {
    if (lv === 1) {
      return {
        lv: 1, title: 'Lv1 · 原题标准型（郭先生）',
        mode: 'base',
        prompt: '郭先生 <strong>30 岁</strong>参加工作，预计 <strong>60 岁</strong>退休（计发月数 139）。平均月缴费基数 <strong>5,000 元</strong>，退休时上年度月社平工资 <strong>20,000 元</strong>（暂不计利息）。求月领基本养老金。',
        startAge: 30, retireAge: 60, years: 30, divisor: 139,
        avgWage: 20000, indexedWage: 5000, baseWage: 5000,
        givenAcct: null, indexVal: null, floorApplied: false
      };
    }
    if (lv === 2) {
      const pick = Math.random() < 0.5
        ? { gender: '女工人', retireAge: 50, divisor: 195, startAge: [20, 22, 25][Math.floor(Math.random() * 3)] }
        : { gender: '女干部', retireAge: 55, divisor: 170, startAge: [22, 25, 27][Math.floor(Math.random() * 3)] };
      const years = pick.retireAge - pick.startAge;
      const baseWage = [4000, 5000, 6000, 8000][Math.floor(Math.random() * 4)];
      const avgWage = [10000, 12000, 15000, 18000][Math.floor(Math.random() * 4)];
      return {
        lv: 2, title: `Lv2 · 改性别与退休年龄（${pick.gender} ${pick.retireAge} 岁）`,
        mode: 'base',
        prompt: `某${pick.gender} <strong>${pick.startAge} 岁</strong>参加工作，<strong>${pick.retireAge} 岁</strong>退休（⚠️ 注意对应计发月数：50岁=195 / 55岁=170 / 60岁=139）。平均月缴费基数 <strong>${fmtMoney(baseWage)} 元</strong>，退休时上年度月社平工资 <strong>${fmtMoney(avgWage)} 元</strong>（暂不计利息）。`,
        startAge: pick.startAge, retireAge: pick.retireAge, years, divisor: pick.divisor,
        avgWage, indexedWage: baseWage, baseWage,
        givenAcct: null, indexVal: null, floorApplied: false
      };
    }
    if (lv === 3) {
      const retireAge = [55, 60][Math.floor(Math.random() * 2)];
      const divisor = DIVISOR_MAP[retireAge];
      const years = [25, 28, 30, 32][Math.floor(Math.random() * 4)];
      const avgWage = [10000, 12000, 15000][Math.floor(Math.random() * 3)];
      const indexVal = [0.8, 1.0, 1.2, 1.5][Math.floor(Math.random() * 4)];
      const indexedWage = avgWage * indexVal;
      const givenAcct = [139000, 170000, 208500, 255000][Math.floor(Math.random() * 4)];
      return {
        lv: 3, title: 'Lv3 · 期末高频变式（给“缴费指数”+ 直接给“储存额”）',
        mode: 'index_given_acct',
        prompt: `某职工累计缴费 <strong>${years} 年</strong>，<strong>${retireAge} 岁</strong>退休。历年平均缴费工资指数为 <strong>${indexVal}</strong>，退休时上年度月社平工资为 <strong>${fmtMoney(avgWage)} 元</strong>，退休时个人账户累计储存额（含本息）为 <strong>${fmtMoney(givenAcct)} 元</strong>。求其月领基本养老金。`,
        startAge: retireAge - years, retireAge, years, divisor,
        avgWage, indexedWage, baseWage: indexedWage,
        givenAcct, indexVal, floorApplied: false
      };
    }
    // Lv4: 60%基数下限陷阱
    const retireAge = 60, divisor = 139, years = [25, 30][Math.floor(Math.random() * 2)];
    const avgWage = [10000, 12000, 15000][Math.floor(Math.random() * 3)];
    const actualWage = Math.round(avgWage * 0.45);
    const floorBase = Math.round(avgWage * 0.60);
    return {
      lv: 4, title: 'Lv4 · 实务 60% 下限陷阱变式',
      mode: 'floor60',
      prompt: `某职工累计缴费 <strong>${years} 年</strong>，<strong>60 岁</strong>退休。退休时上年度月社平工资 <strong>${fmtMoney(avgWage)} 元</strong>；该职工实发月薪长期仅 <strong>${fmtMoney(actualWage)} 元</strong>（低于社平 60%），按规定<strong>须按社平工资 60% 下限核定缴费基数</strong>（暂不计利息）。求月领基本养老金。`,
      startAge: 60 - years, retireAge, years, divisor,
      avgWage, indexedWage: floorBase, baseWage: floorBase,
      actualWage, givenAcct: null, indexVal: 0.6, floorApplied: true
    };
  }

  function solvePensionProblem(p) {
    const basic = ((p.avgWage + p.indexedWage) / 2) * p.years * 0.01;
    const acctTotal = p.givenAcct !== null ? p.givenAcct : p.baseWage * 0.08 * 12 * p.years;
    const acctMonthly = acctTotal / p.divisor;
    const total = basic + acctMonthly;
    return { years: p.years, divisor: p.divisor, indexedWage: p.indexedWage, basic, acctTotal, acctMonthly, total };
  }

  function solvePensionSandbox(sb) {
    const years = sb.retireAge - sb.startAge;
    const divisor = DIVISOR_MAP[sb.retireAge] || 139;
    const basic = ((sb.avgWage + sb.baseWage) / 2) * years * 0.01;
    const annual = sb.baseWage * 0.08 * 12;
    const acctTotal = sb.rate <= 0 ? annual * years : annual * ((Math.pow(1 + sb.rate / 100, years) - 1) / (sb.rate / 100));
    const acctMonthly = acctTotal / divisor;
    return { years, divisor, basic, acctTotal, acctMonthly, total: basic + acctMonthly };
  }

  function buildMedicalVariant(lv) {
    if (lv === 1) {
      return {
        lv: 1, title: 'Lv1 · 原题标准型（小王）',
        total: 70000, outCat: 20000, classB: 0, classBRate: 0,
        baseDed: 1000, isSecond: false, cap: 40000, capMode: 'textbook',
        prompt: '职工在三甲医院<strong>首次住院</strong>，总费用 <strong>70,000 元</strong>，其中目录外 <strong>20,000 元</strong>。三甲起付线 1,000 元（年内二次减半），封顶线 40,000 元；1,000–3,000 自费 30%，3,000–10,000 自费 20%，10,000–40,000 自费 10%。按教材费用封顶口径求总自费。'
      };
    }
    if (lv === 2) {
      const hosp = Math.random() < 0.5 ? { name: '三甲医院', ded: 1000 } : { name: '二级医院', ded: 800 };
      const outCat = [10000, 15000, 20000][Math.floor(Math.random() * 3)];
      const inCat = [45000, 50000, 55000][Math.floor(Math.random() * 3)];
      return {
        lv: 2, title: `Lv2 · 年内二次住院起付线减半（${hosp.name}）`,
        total: outCat + inCat, outCat, classB: 0, classBRate: 0,
        baseDed: hosp.ded, isSecond: true, cap: 40000, capMode: 'textbook',
        prompt: `职工本年内<strong>⚠️ 第二次住院</strong>（${hosp.name}，首次起付线 ${hosp.ded} 元，二次减半！），总医疗费 <strong>${fmtMoney(outCat + inCat)} 元</strong>，其中目录外 <strong>${fmtMoney(outCat)} 元</strong>。封顶线 40,000 元；起付线–3,000 自费 30%，3,000–10,000 自费 20%，10,000–40,000 自费 10%。按教材费用封顶口径求总自费。`
      };
    }
    if (lv === 3) {
      const outCat = [4000, 6000, 8000][Math.floor(Math.random() * 3)];
      const inCat = [8000, 15000, 24000][Math.floor(Math.random() * 3)];
      return {
        lv: 3, title: 'Lv3 · 中途截断型（⚠️ 未触及 40,000 封顶线！）',
        total: outCat + inCat, outCat, classB: 0, classBRate: 0,
        baseDed: 1000, isSecond: false, cap: 40000, capMode: 'textbook',
        prompt: `职工在三甲医院首次住院，总费用 <strong>${fmtMoney(outCat + inCat)} 元</strong>，其中目录外 <strong>${fmtMoney(outCat)} 元</strong>。起付线 1,000 元，封顶线 40,000 元；1,000–3,000 自费 30%，3,000–10,000 自费 20%，10,000–40,000 自费 10%。⚠️ 注意核查是否触及封顶线！`
      };
    }
    if (lv === 4) {
      const outCat = 10000;
      const classB = [10000, 20000][Math.floor(Math.random() * 2)];
      const classBRate = 0.10;
      const classA = [35000, 40000][Math.floor(Math.random() * 2)];
      const total = outCat + classB + classA;
      return {
        lv: 4, title: 'Lv4 · 乙类药品先行自付 10% 进阶型',
        total, outCat, classB, classBRate,
        baseDed: 1000, isSecond: false, cap: 40000, capMode: 'textbook',
        prompt: `职工三甲首次住院共花费 <strong>${fmtMoney(total)} 元</strong>：其中丙类目录外 <strong>${fmtMoney(outCat)} 元</strong>（全自费），<strong>乙类药品 ${fmtMoney(classB)} 元（需先由个人自付 10%，其余 90% 再并入医保目录内）</strong>，其余甲类 ${fmtMoney(classA)} 元。起付线 1,000、封顶 40,000，分段比例同原题（30%/20%/10%）。按教材费用封顶口径求总自费。`
      };
    }
    // Lv5: 实务统筹最高支付限额 40,000 元口径专练
    const outCat = [15000, 20000][Math.floor(Math.random() * 2)];
    const inCat = [50000, 60000][Math.floor(Math.random() * 2)];
    return {
      lv: 5, title: 'Lv5 · 实务“统筹基金最高支付限额 40,000 元”口径专练',
      total: outCat + inCat, outCat, classB: 0, classBRate: 0,
      baseDed: 1000, isSecond: false, cap: 40000, capMode: 'real',
      prompt: `职工三甲首次住院总花费 <strong>${fmtMoney(outCat + inCat)} 元</strong>，目录外 <strong>${fmtMoney(outCat)} 元</strong>。起付线 1,000 元，分段 1,000–3,000 自费 30%、3,000–10,000 自费 20%、10,000 元以上自费 10%；<strong>⚠️ 明确规定：封顶线 40,000 元指“统筹基金累计最高支付额为 40,000 元”</strong>。请按实务支付上限口径计算总自费！`
    };
  }

  function solveMedicalObj(m) {
    const cap = m.cap ?? 40000;
    const baseDed = m.baseDed ?? 1000;
    const classBSelf = Math.round((m.classB || 0) * (m.classBRate || 0));
    const directSelf = (m.outCat || 0) + classBSelf;
    const inCat = Math.max(0, m.total - directSelf);
    const ded = Math.min(inCat, m.isSecond ? baseDed / 2 : baseDed);

    const seg1Amt = Math.max(0, Math.min(inCat, 3000) - ded);
    const seg2Amt = Math.max(0, Math.min(inCat, 10000) - 3000);
    const seg3Amt = Math.max(0, Math.min(inCat, cap) - 10000);
    const seg1Self = seg1Amt * 0.30;
    const seg2Self = seg2Amt * 0.20;
    const seg3Self = seg3Amt * 0.10;
    const segSelf = seg1Self + seg2Self + seg3Self;
    const segPool = seg1Amt * 0.70 + seg2Amt * 0.80 + seg3Amt * 0.90;

    const overCap = Math.max(0, inCat - cap);
    const totalSelfTextbook = directSelf + ded + segSelf + overCap;
    const totalPoolTextbook = segPool;

    const extraPoolActual = Math.min(Math.max(0, cap - segPool), overCap * 0.90);
    const totalPoolReal = segPool + extraPoolActual;
    const totalSelfReal = m.total - totalPoolReal;
    const overSelfReal = overCap - extraPoolActual;

    return {
      classBSelf, directSelf, inCat, ded,
      seg1Amt, seg2Amt, seg3Amt,
      seg1Self, seg2Self, seg3Self, segSelf, segPool,
      overCap, totalSelfTextbook, totalPoolTextbook,
      extraPoolActual, overSelfReal, totalPoolReal, totalSelfReal
    };
  }

  function renderLabView() {
    if (!ui.pensionProblem) ui.pensionProblem = buildPensionVariant(ui.pensionLv);
    if (!ui.medicalProblem) ui.medicalProblem = buildMedicalVariant(ui.medicalLv);

    const root = document.getElementById('view-lab');
    root.innerHTML = `
      <div class="lab-tabs" role="tablist">
        <button type="button" class="lab-tab-btn ${ui.labTab === 'pension' ? 'is-active' : ''}" data-lab="pension">
          🧮 养老金通法教室（已通 ${state.labs.pensionLevels.length}/4 档）
        </button>
        <button type="button" class="lab-tab-btn ${ui.labTab === 'medical' ? 'is-active' : ''}" data-lab="medical">
          🏥 医保住院自费通法教室（已通 ${state.labs.medicalLevels.length}/5 档）
        </button>
        <button type="button" class="lab-tab-btn ${ui.labTab === 'aaron' ? 'is-active' : ''}" data-lab="aaron">
          ⚖️ 艾伦条件（g+n vs r）模拟器
        </button>
      </div>
      <div id="lab-body"></div>
    `;

    root.querySelectorAll('[data-lab]').forEach(btn => {
      btn.addEventListener('click', () => { ui.labTab = btn.dataset.lab; renderLabView(); });
    });

    const body = root.querySelector('#lab-body');
    if (ui.labTab === 'pension') renderPensionClassroom(body);
    else if (ui.labTab === 'medical') renderMedicalClassroom(body);
    else renderAaronLab(body);
  }

  function renderPensionClassroom(container) {
    const p = ui.pensionProblem;
    const ans = solvePensionProblem(p);
    const sb = ui.pensionSandbox;
    const sbRes = solvePensionSandbox(sb);
    const basicPct = Math.round((sbRes.basic / sbRes.total) * 100);

    container.innerHTML = `
      <details class="method-guide" open>
        <summary>📖 万能 4 步养老金计算通法（搞懂这套公式，老师怎么改题都秒杀）</summary>
        <div class="guide-steps">
          <div class="guide-step">
            <strong>第 1 步：抠出缴费年限 N 与计发月数</strong>
            直接看工龄或用「退休年龄 − 参保年龄」。必背计发月数：<strong>50 岁 = 195 · 55 岁 = 170 · 60 岁 = 139</strong>。
          </div>
          <div class="guide-step">
            <strong>第 2 步：算「本人指数化月平均工资」</strong>
            ① 只给固定月基数 → 直接代入；<br>
            ② 给<strong>平均缴费指数 I</strong> → <code>退休社平 × I</code>；<br>
            ③ 工资低于社平 60% 且提下限 → 按 <code>社平 × 60%</code> 核定。
          </div>
          <div class="guide-step">
            <strong>第 3 步：算基础养老金（统筹发）</strong>
            <code>(退休上年度月社平 + 本人指数化月工资) ÷ 2 × N × 1%</code>。牢记别漏 <strong>÷ 2</strong> 和 <strong>× 1%</strong>！
          </div>
          <div class="guide-step">
            <strong>第 4 步：算个人账户养老金（自己存）</strong>
            ① 题干直接给储存额 → <code>储存额 ÷ 计发月数</code>；<br>
            ② 未给储存额 → <code>月基数 × 8% × 12 × N ÷ 计发月数</code>（记住是 <strong>8%</strong>，且别漏乘 <strong>12个月</strong>！）。
          </div>
        </div>
      </details>

      <div class="lab-grid">
        <section class="card lab-panel">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
            <h2>✍️ 阶梯变式闯关：${esc(p.title)}</h2>
            <button type="button" class="btn btn-amber" id="pq-new" style="min-height:30px;font-size:12.5px">🎲 本档再出一道新题</button>
          </div>
          <div class="lv-strip">
            ${[
              [1, 'Lv1 原题标准'],
              [2, 'Lv2 改50/55岁'],
              [3, 'Lv3 给缴费指数/储存额'],
              [4, 'Lv4 60%基数下限']
            ].map(([lv, lbl]) => `
              <button type="button" class="lv-btn ${ui.pensionLv === lv ? 'is-active' : ''}" data-p-lv="${lv}">
                ${state.labs.pensionLevels.includes(lv) ? '✓ ' : ''}${lbl}
              </button>
            `).join('')}
          </div>
          <div class="lab-question-box">${p.prompt}</div>

          <div class="quiz-fields">
            <div class="quiz-field" data-pf="indexedWage">
              <label>1. 本人指数化月平均缴费工资（元）<small>${p.lv === 3 ? '退休社平 × 平均缴费指数' : p.lv === 4 ? '按社平 60% 下限核定' : '按题干给定月缴费基数代入'}</small></label>
              <input type="number" step="0.01" class="input" id="in-p-indexedWage" placeholder="填数值">
              <div class="quiz-feedback" id="fb-p-indexedWage"></div>
            </div>
            <div class="quiz-field" data-pf="basic">
              <label>2. 基础养老金（元/月）<small>(社平 + 指数化工资) ÷ 2 × ${p.years} × 1%</small></label>
              <input type="number" step="0.01" class="input" id="in-p-basic" placeholder="保留2位小数">
              <div class="quiz-feedback" id="fb-p-basic"></div>
            </div>
            <div class="quiz-field" data-pf="acctTotal">
              <label>3. 个人账户累计储存额（元）<small>${p.givenAcct !== null ? '题干已直接给出（核对后填入）' : `核定基数 × 8% × 12个月 × ${p.years}年`}</small></label>
              <input type="number" step="0.01" class="input" id="in-p-acctTotal" placeholder="填数值">
              <div class="quiz-feedback" id="fb-p-acctTotal"></div>
            </div>
            <div class="quiz-field" data-pf="acctMonthly">
              <label>4. 个人账户养老金（元/月）<small>储存额 ÷ ${p.retireAge}岁对应计发月数</small></label>
              <input type="number" step="0.01" class="input" id="in-p-acctMonthly" placeholder="保留2位小数">
              <div class="quiz-feedback" id="fb-p-acctMonthly"></div>
            </div>
            <div class="quiz-field" data-pf="total">
              <label>5. 月领基本养老金合计（元/月）<small>基础养老金 + 个人账户养老金</small></label>
              <input type="number" step="0.01" class="input" id="in-p-total" placeholder="保留2位小数">
              <div class="quiz-feedback" id="fb-p-total"></div>
            </div>
          </div>

          <div class="inline-row mt-md">
            <button type="button" class="btn btn-primary" id="pq-check">核对并诊断错因</button>
            <button type="button" class="btn btn-quiet" id="pq-fill">填入标准过程</button>
          </div>
          <p class="status-note mt-sm" id="pq-summary"></p>
        </section>

        <section class="card lab-panel">
          <h2>🎛️ 调参沙盘：直观理解公平与效率</h2>
          <p class="muted" style="font-size:13px">拉动滑块，观察为什么低收入者自身替代率更高（再分配公平），而晚退/长缴又显著拉高月领额（效率激励）。</p>
          <div class="slider-group">
            <div class="slider-row">
              <label><span>参保年龄</span><strong>${sb.startAge} 岁（缴费 ${sbRes.years} 年）</strong></label>
              <input type="range" id="sb-start" min="20" max="45" step="1" value="${sb.startAge}">
            </div>
            <div class="slider-row">
              <label><span>退休年龄（计发月数）</span><strong>${sb.retireAge} 岁（${sbRes.divisor} 月）</strong></label>
              <div class="seg-group" style="grid-template-columns:repeat(3,1fr)">
                ${[50, 55, 60].map(a => `<button type="button" class="seg-btn ${sb.retireAge === a ? 'is-active' : ''}" data-sb-age="${a}">${a}岁(${DIVISOR_MAP[a]})</button>`).join('')}
              </div>
            </div>
            <div class="slider-row">
              <label><span>本人月均缴费基数</span><strong>${fmtMoney(sb.baseWage)} 元/月</strong></label>
              <input type="range" id="sb-base" min="3000" max="30000" step="500" value="${sb.baseWage}">
            </div>
            <div class="slider-row">
              <label><span>退休时上年度月社平工资</span><strong>${fmtMoney(sb.avgWage)} 元/月</strong></label>
              <input type="range" id="sb-avg" min="6000" max="30000" step="1000" value="${sb.avgWage}">
            </div>
            <div class="slider-row">
              <label><span>模拟年化记账利率</span><strong>${sb.rate.toFixed(1)}%${sb.rate === 0 ? '（教材原题不计息）' : '（复利）'}</strong></label>
              <input type="range" id="sb-rate" min="0" max="6" step="0.5" value="${sb.rate}">
            </div>
          </div>

          <dl class="result-kpi-grid">
            <div class="kpi-card"><dt>基础养老金</dt><dd>${fmtMoney(sbRes.basic, 0)} 元</dd></div>
            <div class="kpi-card"><dt>个人账户养老金</dt><dd>${fmtMoney(sbRes.acctMonthly, 2)} 元</dd></div>
            <div class="kpi-card is-highlight"><dt>月领合计</dt><dd>${fmtMoney(sbRes.total, 2)} 元</dd></div>
          </dl>
          <div class="stacked-bar">
            <div class="stacked-seg" style="width:${basicPct}%;background:#1b365d">基础 ${basicPct}%</div>
            <div class="stacked-seg" style="width:${100 - basicPct}%;background:#b45309">个账 ${100 - basicPct}%</div>
          </div>
          <p class="muted" style="font-size:13px">
            相对自身基数替代率：<strong>${((sbRes.total / sb.baseWage) * 100).toFixed(1)}%</strong> ｜
            相对社平工资替代率：<strong>${((sbRes.total / sb.avgWage) * 100).toFixed(1)}%</strong>
          </p>
        </section>
      </div>
    `;

    container.querySelectorAll('[data-p-lv]').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.pensionLv = Number(btn.dataset.pLv);
        ui.pensionProblem = buildPensionVariant(ui.pensionLv);
        renderLabView();
      });
    });
    container.querySelector('#pq-new').addEventListener('click', () => {
      ui.pensionProblem = buildPensionVariant(ui.pensionLv);
      renderLabView();
    });

    function diagnosePension(key, val) {
      if (Number.isNaN(val)) return '请先填入你的计算结果。';
      if (key === 'indexedWage') {
        if (p.lv === 3 && Math.abs(val - p.indexVal) < 0.01) return '⚠️ 你填的是“指数”本身！指数化工资 = 退休社平 × 缴费指数。';
        if (p.lv === 4 && Math.abs(val - p.actualWage) < 1) return '⚠️ 踩坑！实发工资低于社平 60%，须按社平 × 60% 核定下限基数！';
      }
      if (key === 'basic') {
        if (Math.abs(val - ans.basic * 2) < 1) return '⚠️ 典型错误：基础养老金公式忘了除以 2（是社平与指数化工资的算术平均值）！';
        if (Math.abs(val - ans.basic * 100) < 10) return '⚠️ 典型错误：忘了乘 1%（0.01）！';
      }
      if (key === 'acctTotal' && p.givenAcct === null) {
        if (Math.abs(val - p.baseWage * 0.11 * 12 * p.years) < 10) return '⚠️ 典型错误：错用了 1997 年旧比例 11%！国发〔2005〕38 号已统一调整为 8%！';
        if (Math.abs(val - p.baseWage * 0.08 * p.years) < 10) return '⚠️ 典型错误：漏乘了每年 12 个月！';
      }
      if (key === 'acctMonthly') {
        for (const [age, div] of Object.entries(DIVISOR_MAP)) {
          if (Number(age) !== p.retireAge && Math.abs(val - ans.acctTotal / div) < 1) {
            return `⚠️ 典型错误：你错用了 ${age} 岁的计发月数（${div}）！本题 ${p.retireAge} 岁退休应除以 ${p.divisor}！`;
          }
        }
      }
      return '';
    }

    function gradePension(fillOnly = false) {
      const checks = [
        ['indexedWage', ans.indexedWage, 0.5, p.lv === 3 ? `${fmtMoney(p.avgWage)} × ${p.indexVal} = ${fmtMoney(ans.indexedWage)}` : `${fmtMoney(ans.indexedWage)} 元`],
        ['basic', ans.basic, 0.15, `(${fmtMoney(p.avgWage)} + ${fmtMoney(ans.indexedWage)}) ÷ 2 × ${p.years} × 1% = ${ans.basic.toFixed(2)} 元`],
        ['acctTotal', ans.acctTotal, 1, p.givenAcct !== null ? `题干已给出 ${fmtMoney(ans.acctTotal)} 元` : `${fmtMoney(p.baseWage)} × 8% × 12 × ${p.years} = ${fmtMoney(ans.acctTotal)} 元`],
        ['acctMonthly', ans.acctMonthly, 0.15, `${fmtMoney(ans.acctTotal)} ÷ ${p.divisor} ≈ ${ans.acctMonthly.toFixed(2)} 元`],
        ['total', ans.total, 0.2, `${ans.basic.toFixed(2)} + ${ans.acctMonthly.toFixed(2)} = ${ans.total.toFixed(2)} 元/月`]
      ];
      let allOk = true;
      for (const [key, expected, tol, formula] of checks) {
        const inp = container.querySelector(`#in-p-${key}`);
        const fb = container.querySelector(`#fb-p-${key}`);
        const box = container.querySelector(`.quiz-field[data-pf="${key}"]`);
        if (fillOnly) inp.value = Number(expected.toFixed(2));
        const val = parseFloat(inp.value);
        const ok = !Number.isNaN(val) && Math.abs(val - expected) <= tol;
        box.classList.toggle('is-ok', ok);
        box.classList.toggle('is-bad', !ok);
        if (ok) {
          fb.innerHTML = `✓ 正确（${formula}）`;
        } else {
          const diag = diagnosePension(key, val);
          fb.innerHTML = `✗ 应为 ${expected.toFixed(key === 'acctTotal' || key === 'indexedWage' ? 0 : 2)}：${formula}${diag ? `<span class="diag-tip">${diag}</span>` : ''}`;
          allOk = false;
        }
      }
      const sum = container.querySelector('#pq-summary');
      if (allOk && !fillOnly) {
        if (!state.labs.pensionLevels.includes(p.lv)) {
          state.labs.pensionLevels.push(p.lv);
          saveState();
        }
        sum.innerHTML = `<strong style="color:var(--green)">🎉 ${esc(p.title)} 全部 5 步算对通关！建议切换下一档变式继续练！</strong>`;
        showToast(`🎉 养老金 Lv${p.lv} 通关！`);
      } else if (fillOnly) {
        sum.textContent = '已填入标准过程，点「本档再出一道新题」自己独立重算一遍才算真会！';
      } else {
        sum.innerHTML = `<strong style="color:var(--crimson)">有步骤算错，看上方红字错因诊断直接排雷！</strong>`;
      }
    }

    container.querySelector('#pq-check').addEventListener('click', () => gradePension(false));
    container.querySelector('#pq-fill').addEventListener('click', () => gradePension(true));

    container.querySelector('#sb-start').addEventListener('input', e => {
      ui.pensionSandbox.startAge = Math.min(Number(e.target.value), ui.pensionSandbox.retireAge - 15);
      renderPensionClassroom(container);
    });
    container.querySelectorAll('[data-sb-age]').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.pensionSandbox.retireAge = Number(btn.dataset.sbAge);
        if (ui.pensionSandbox.startAge > ui.pensionSandbox.retireAge - 15) ui.pensionSandbox.startAge = ui.pensionSandbox.retireAge - 15;
        renderPensionClassroom(container);
      });
    });
    container.querySelector('#sb-base').addEventListener('input', e => { ui.pensionSandbox.baseWage = Number(e.target.value); renderPensionClassroom(container); });
    container.querySelector('#sb-avg').addEventListener('input', e => { ui.pensionSandbox.avgWage = Number(e.target.value); renderPensionClassroom(container); });
    container.querySelector('#sb-rate').addEventListener('input', e => { ui.pensionSandbox.rate = Number(e.target.value); renderPensionClassroom(container); });
  }

  function renderMedicalClassroom(container) {
    const m = ui.medicalProblem;
    const ans = solveMedicalObj(m);
    const isRealQuiz = m.capMode === 'real';
    const expectedOver = isRealQuiz ? ans.overSelfReal : ans.overCap;
    const expectedTotalSelf = isRealQuiz ? ans.totalSelfReal : ans.totalSelfTextbook;

    const sb = ui.medicalSandbox;
    const sbRes = solveMedicalObj(sb);
    const isRealSb = sb.mode === 'real';
    const selfFinal = isRealSb ? sbRes.totalSelfReal : sbRes.totalSelfTextbook;
    const poolFinal = isRealSb ? sbRes.totalPoolReal : sbRes.totalPoolTextbook;
    const overSelfSb = isRealSb ? sbRes.overSelfReal : sbRes.overCap;
    const pct = v => (sb.total > 0 ? Math.max(0, (v / sb.total) * 100).toFixed(1) : 0);

    container.innerHTML = `
      <details class="method-guide" open>
        <summary>📖 万能「四刀切蛋糕」医保住院自费通法（任凭医院/乙类/封顶怎么变都不慌）</summary>
        <div class="guide-steps">
          <div class="guide-step">
            <strong>第 1 刀：先踢「目录外 + 乙类先行自付」</strong>
            ① 丙类目录外 100% 全自费；② 若题干提<strong>乙类药先自付 10%</strong>，先把 10% 踢进自费，余下 90% 才算目录内！<strong>切忌拿总费用直接减封顶线！</strong>
          </div>
          <div class="guide-step">
            <strong>第 2 刀：目录内先切「起付线以下」</strong>
            看清医院等级及是否<strong>年内第二次住院（起付线减半）</strong>。注意：起付线减半后，第一段区间同步拉宽（如 <code>500~3,000 = 2,500元</code>）！
          </div>
          <div class="guide-step">
            <strong>第 3 刀：中间阶梯分段乘自付比</strong>
            看清目录内总额到底落在哪一段！若目录内仅 8,000 元，绝不能硬算 10,000–40,000 段（未触及的段金额为 <strong>0</strong>）。
          </div>
          <div class="guide-step">
            <strong>第 4 刀：判封顶线（看清双口径！）</strong>
            ① 教材口径（分段止于 40,000）：超 40,000 的目录内全自费；<br>
            ② 实务口径（统筹最高付 40,000）：先算前段统筹已付多少，余下额度继续按比例补付至满 40,000，其余自费。
          </div>
        </div>
      </details>

      <div class="lab-grid">
        <section class="card lab-panel">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
            <h2>✍️ 阶梯变式闯关：${esc(m.title)}</h2>
            <button type="button" class="btn btn-amber" id="mq-new" style="min-height:30px;font-size:12.5px">🎲 本档再出一道新题</button>
          </div>
          <div class="lv-strip">
            ${[
              [1, 'Lv1 原题标准'],
              [2, 'Lv2 二次住院减半'],
              [3, 'Lv3 未达封顶截断'],
              [4, 'Lv4 乙类先自付'],
              [5, 'Lv5 统筹支付上限']
            ].map(([lv, lbl]) => `
              <button type="button" class="lv-btn ${ui.medicalLv === lv ? 'is-active' : ''}" data-m-lv="${lv}">
                ${state.labs.medicalLevels.includes(lv) ? '✓ ' : ''}${lbl}
              </button>
            `).join('')}
          </div>
          <div class="lab-question-box">${m.prompt}</div>

          <div class="quiz-fields">
            <div class="quiz-field" data-mf="inCat">
              <label>1. 纳入医保计算的合规目录内费用（元）<small>${m.classB ? '总费用 − 目录外 − 乙类先行自付' : '总费用 − 目录外全自费'}</small></label>
              <input type="number" class="input" id="in-m-inCat" placeholder="先切第一刀">
              <div class="quiz-feedback" id="fb-m-inCat"></div>
            </div>
            <div class="quiz-field" data-mf="ded">
              <label>2. 起付线以下自费（元）<small>${m.isSecond ? '⚠️ 年内第二次住院减半！' : `首次住院起付线 ${m.baseDed} 元`}</small></label>
              <input type="number" class="input" id="in-m-ded" placeholder="填起付线">
              <div class="quiz-feedback" id="fb-m-ded"></div>
            </div>
            <div class="quiz-field" data-mf="segSelf">
              <label>3. 分段共付个人自费小计（元）<small>1万内及1万–4万三段按实际落入金额相加</small></label>
              <input type="number" class="input" id="in-m-segSelf" placeholder="三段自付之和">
              <div class="quiz-feedback" id="fb-m-segSelf"></div>
            </div>
            <div class="quiz-field" data-mf="over">
              <label>4. 超 40,000 封顶段个人自付（元）<small>${isRealQuiz ? '统筹付满 40,000 封顶后，超 4 万段剩余由个人付' : '目录内超过 40,000 部分（未超过则填 0）'}</small></label>
              <input type="number" class="input" id="in-m-over" placeholder="未超封顶填 0">
              <div class="quiz-feedback" id="fb-m-over"></div>
            </div>
            <div class="quiz-field" data-mf="totalSelf">
              <label>5. 个人最终总自费金额（元）<small>${m.classB ? '目录外 + 乙类先自付 + 起付 + 分段 + 超封顶' : '目录外 + 起付线 + 分段自费 + 超封顶自付'}</small></label>
              <input type="number" class="input" id="in-m-totalSelf" placeholder="总自费合计">
              <div class="quiz-feedback" id="fb-m-totalSelf"></div>
            </div>
          </div>

          <div class="inline-row mt-md">
            <button type="button" class="btn btn-primary" id="mq-check">核对并诊断错因</button>
            <button type="button" class="btn btn-quiet" id="mq-fill">填入标准过程</button>
          </div>
          <p class="status-note mt-sm" id="mq-summary"></p>
        </section>

        <section class="card lab-panel">
          <h2>📊 费用拆解瀑布图 & 双口径一键对照</h2>
          <div class="seg-group mt-sm" role="group">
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

          <div class="stacked-bar">
            <div class="stacked-seg" style="width:${pct(sb.outCat)}%;background:#9b2c2c">目录外</div>
            <div class="stacked-seg" style="width:${pct(sbRes.ded + sbRes.segSelf)}%;background:#d97706">共付</div>
            <div class="stacked-seg" style="width:${pct(overSelfSb)}%;background:#7c3aed">超封顶</div>
            <div class="stacked-seg" style="width:${pct(poolFinal)}%;background:#1f6f54">医保报销 ${pct(poolFinal)}%</div>
          </div>
          <div class="seg-legend">
            <span class="legend-item"><i class="legend-swatch" style="background:#9b2c2c"></i>目录外 ${fmtMoney(sb.outCat)}</span>
            <span class="legend-item"><i class="legend-swatch" style="background:#d97706"></i>起付 ${fmtMoney(sbRes.ded)} + 分段 ${fmtMoney(sbRes.segSelf)}</span>
            <span class="legend-item"><i class="legend-swatch" style="background:#7c3aed"></i>超封顶自付 ${fmtMoney(overSelfSb)}</span>
            <span class="legend-item"><i class="legend-swatch" style="background:#1f6f54"></i>统筹支付 ${fmtMoney(poolFinal)}</span>
          </div>
          <p class="muted mt-sm" style="font-size:12.8px">
            ${isRealSb
              ? `实务口径：前段统筹已付 ${fmtMoney(sbRes.segPool)} 元，距 40,000 上限余 ${fmtMoney(Math.max(0, 40000 - sbRes.segPool))} 元，对超 4 万段统筹再补付 ${fmtMoney(sbRes.extraPoolActual)} 元。`
              : `教材标准口径：目录内超出 40,000 的 ${fmtMoney(sbRes.overCap)} 元全额自费。考场写主答案并加 1 句实务口径备注，双口径通吃！`
            }
          </p>
        </section>
      </div>
    `;

    container.querySelectorAll('[data-m-lv]').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.medicalLv = Number(btn.dataset.mLv);
        ui.medicalProblem = buildMedicalVariant(ui.medicalLv);
        renderLabView();
      });
    });
    container.querySelector('#mq-new').addEventListener('click', () => {
      ui.medicalProblem = buildMedicalVariant(ui.medicalLv);
      renderLabView();
    });

    function diagnoseMedical(key, val) {
      if (Number.isNaN(val)) return '请先填入你的计算结果。';
      if (key === 'inCat' && m.classB > 0 && Math.abs(val - (m.total - m.outCat)) < 1) {
        return `⚠️ 忘了先扣乙类先行自付 ${fmtMoney(ans.classBSelf)} 元（${fmtMoney(m.classB)} × 10%）！`;
      }
      if (key === 'ded' && m.isSecond && Math.abs(val - m.baseDed) < 1) {
        return `⚠️ 审题！本题是年内第二次住院，起付线须减半为 ${m.baseDed / 2} 元！`;
      }
      if (key === 'segSelf' && m.isSecond) {
        const wrongSeg = Math.max(0, Math.min(ans.inCat, 3000) - m.baseDed) * 0.30 + ans.seg2Self + ans.seg3Self;
        if (Math.abs(val - wrongSeg) < 1) {
          return `⚠️ 起付线减半为 ${ans.ded} 后，第一段（30%）范围同步拉宽为 ${ans.ded}~3,000 元，宽度增加了 ${m.baseDed / 2} 元！`;
        }
      }
      if (key === 'over' && Math.abs(val - Math.max(0, m.total - 40000)) < 1 && m.outCat > 0) {
        return `⚠️ 踩中头号陷阱！你拿总费用 ${fmtMoney(m.total)} 直接减 40,000，把目录外重复扣了两次！必须用目录内合规费 ${fmtMoney(ans.inCat)} 减 40,000！`;
      }
      if (key === 'over' && isRealQuiz && Math.abs(val - ans.overCap) < 1) {
        return `⚠️ 本档练的是实务统筹支付上限口径：前段统筹仅付了 ${fmtMoney(ans.segPool)} 元，距 40,000 上限还有 ${fmtMoney(40000 - ans.segPool)} 元额度会继续报销！`;
      }
      return '';
    }

    function gradeMedical(fillOnly = false) {
      const checks = [
        ['inCat', ans.inCat, m.classB ? `${fmtMoney(m.total)} − ${fmtMoney(m.outCat)} − 乙类先自付${fmtMoney(ans.classBSelf)} = ${fmtMoney(ans.inCat)} 元` : `${fmtMoney(m.total)} − ${fmtMoney(m.outCat)} = ${fmtMoney(ans.inCat)} 元`],
        ['ded', ans.ded, m.isSecond ? `二次住院减半：${m.baseDed} ÷ 2 = ${ans.ded} 元` : `首次住院起付线 ${ans.ded} 元`],
        ['segSelf', ans.segSelf, `${fmtMoney(ans.seg1Self)}(30%段) + ${fmtMoney(ans.seg2Self)}(20%段) + ${fmtMoney(ans.seg3Self)}(10%段) = ${fmtMoney(ans.segSelf)} 元`],
        ['over', expectedOver, isRealQuiz ? `前段统筹付 ${fmtMoney(ans.segPool)}，补付 ${fmtMoney(ans.extraPoolActual)} 达4万封顶，超4万段个人付 ${fmtMoney(ans.overCap)} − ${fmtMoney(ans.extraPoolActual)} = ${fmtMoney(ans.overSelfReal)} 元` : `max(0, 目录内 ${fmtMoney(ans.inCat)} − 40,000) = ${fmtMoney(ans.overCap)} 元`],
        ['totalSelf', expectedTotalSelf, `${fmtMoney(ans.directSelf)} + ${fmtMoney(ans.ded)} + ${fmtMoney(ans.segSelf)} + ${fmtMoney(expectedOver)} = ${fmtMoney(expectedTotalSelf)} 元`]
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
        if (ok) {
          fb.innerHTML = `✓ 正确（${formula}）`;
        } else {
          const diag = diagnoseMedical(key, val);
          fb.innerHTML = `✗ 应为 ${fmtMoney(expected)} 元：${formula}${diag ? `<span class="diag-tip">${diag}</span>` : ''}`;
          allOk = false;
        }
      }
      const sum = container.querySelector('#mq-summary');
      if (allOk && !fillOnly) {
        if (!state.labs.medicalLevels.includes(m.lv)) {
          state.labs.medicalLevels.push(m.lv);
          saveState();
        }
        sum.innerHTML = `<strong style="color:var(--green)">🎉 ${esc(m.title)} 全部 5 步一次算对通关！继续冲下一档变式！</strong>`;
        showToast(`🎉 医保计算 Lv${m.lv} 通关！`);
      } else if (fillOnly) {
        sum.textContent = '已填入标准过程，点「本档再出一道新题」自己独立重算一遍！';
      } else {
        sum.innerHTML = `<strong style="color:var(--crimson)">有步骤算偏，看红字错因诊断立刻排雷！</strong>`;
      }
    }

    container.querySelector('#mq-check').addEventListener('click', () => gradeMedical(false));
    container.querySelector('#mq-fill').addEventListener('click', () => gradeMedical(true));

    container.querySelectorAll('[data-m-mode]').forEach(btn => {
      btn.addEventListener('click', () => { ui.medicalSandbox.mode = btn.dataset.mMode; renderMedicalClassroom(container); });
    });
    container.querySelector('#msb-total').addEventListener('input', e => {
      ui.medicalSandbox.total = Number(e.target.value);
      if (ui.medicalSandbox.outCat > ui.medicalSandbox.total - 5000) ui.medicalSandbox.outCat = Math.max(0, ui.medicalSandbox.total - 5000);
      renderMedicalClassroom(container);
    });
    container.querySelector('#msb-out').addEventListener('input', e => { ui.medicalSandbox.outCat = Number(e.target.value); renderMedicalClassroom(container); });
    container.querySelector('#msb-second').addEventListener('change', e => { ui.medicalSandbox.isSecond = e.target.checked; renderMedicalClassroom(container); });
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
      ? '人口年轻且实际工资高增长，“生物收益率”跑赢资本市场实际利率，现收现付可实现帕累托改进（如二战后欧美黄金期）。'
      : diff < -0.05
      ? '少子老龄化拉低劳动力增速 n，资本市场回报率 r 高于代际收益率 g+n——这是全球与我国向多支柱基金积累转型的核心经济学依据（实操仍须权衡转轨债务与金融监管）。'
      : '两者长期效率持平，决策更多取决于历史转轨成本与社会公平偏好。';

    container.innerHTML = `
      <section class="card lab-panel" style="max-width:860px">
        <h2>⚖️ 艾伦条件（Aaron Condition, 1966）动态模拟器（对应 U13 / 题 27、68、72）</h2>
        <div class="inline-row mt-sm">
          <button type="button" class="btn btn-quiet" data-preset="boom">场景1：战后高增长年轻期</button>
          <button type="button" class="btn btn-quiet" data-preset="aging">场景2：当下深度老龄少子化</button>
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
            <label><span>资本市场实际回报率 <i>r</i></span><strong>${a.r.toFixed(1)}%</strong></label>
            <input type="range" id="aaron-r" min="0" max="10" step="0.5" value="${a.r}">
          </div>
        </div>
        <dl class="result-kpi-grid">
          <div class="kpi-card"><dt>现收现付收益率 (g + n)</dt><dd>${gn.toFixed(1)}%</dd></div>
          <div class="kpi-card"><dt>基金制回报率 (r)</dt><dd>${a.r.toFixed(1)}%</dd></div>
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
        ui.aaron = p === 'boom' ? { g: 5.5, n: 2.0, r: 4.0 } : p === 'aging' ? { g: 3.0, n: -1.0, r: 5.5 } : { g: 4.0, n: 1.0, r: 5.0 };
        renderAaronLab(container);
      });
    });
    container.querySelector('#aaron-g').addEventListener('input', e => { ui.aaron.g = Number(e.target.value); renderAaronLab(container); });
    container.querySelector('#aaron-n').addEventListener('input', e => { ui.aaron.n = Number(e.target.value); renderAaronLab(container); });
    container.querySelector('#aaron-r').addEventListener('input', e => { ui.aaron.r = Number(e.target.value); renderAaronLab(container); });
  }

  // ================= VIEW 4: FLASHCARDS =================
  function initFlashQueue() {
    let pool = [...UNITS];
    if (ui.flashPool === 'due') {
      pool = activePoolUnits().filter(u => getItem(u.id).status !== 'mastered');
    } else if (ui.flashPool === 'fuzzy') {
      pool = UNITS.filter(u => getItem(u.id).status === 'fuzzy');
    } else if (ui.flashPool === 'core') {
      pool = UNITS.filter(u => u.tier === 'core');
    } else if (ui.flashPool === 'theory') {
      pool = UNITS.filter(u => u.isTheoryFinance);
    } else if (ui.flashPool.startsWith('mod-')) {
      const mid = Number(ui.flashPool.split('-')[1]);
      pool = UNITS.filter(u => u.module === mid);
    }
    ui.flashQueue = pool.map(u => u.id);
    ui.flashIndex = 0;
    ui.flashFlipped = false;
    ui.flashShowHint = false;
    ui.flashShowFull = false;
  }

  function renderFlashView() {
    if (ui.flashQueue.length === 0 && ui.flashIndex === 0) initFlashQueue();
    const root = document.getElementById('view-flash');
    const curId = ui.flashQueue[ui.flashIndex];
    const curU = curId ? BY_ID.get(curId) : null;

    const poolOptions = [
      ['due', `当前模式待攻克（未学+模糊）`],
      ['core', `🎯 老师划重点（16 靶心单元）`],
      ['theory', `🧠 理论 + 财务基础（7 单元速刷）`],
      ['fuzzy', `仅模糊待复盘`],
      ['all', `全量 24 母单元`],
      ...MODULES.map(m => [`mod-${m.id}`, `${m.code} · ${m.title}`])
    ];

    root.innerHTML = `
      <div class="flash-wrap">
        <div class="card flash-controls">
          <div class="inline-row">
            <label for="flash-pool-select" style="font-size:13.5px;font-weight:700">闪卡范围：</label>
            <select id="flash-pool-select" class="input" style="width:auto;min-width:210px">
              ${poolOptions.map(([v, l]) => `<option value="${v}" ${ui.flashPool === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}
            </select>
          </div>
          <div class="inline-row">
            <span class="muted" style="font-family:var(--mono);font-size:13px">${curU ? `第 ${ui.flashIndex + 1} / ${ui.flashQueue.length} 张` : '本轮已清空'}</span>
            <button type="button" class="btn btn-quiet" id="flash-shuffle-btn">🔀 洗牌重刷</button>
          </div>
        </div>

        ${!curU ? `
          <div class="card flash-card" style="align-items:center;justify-content:center;text-align:center">
            <h2 style="font-size:22px">🎉 当前闪卡池已清空！</h2>
            <p class="muted">切换「全量 24 母单元」做总复盘，或进「计算通法教室」把 Lv1–Lv5 刷一遍。</p>
            <div class="inline-row">
              <button type="button" class="btn btn-primary" id="flash-go-all">刷全部 24 单元</button>
              <button type="button" class="btn btn-amber" id="flash-go-lab">🧮 去练计算通法</button>
            </div>
          </div>
        ` : `
          <div class="card flash-card">
            <div>
              <div class="q-meta-row">
                <span class="num-badge">${esc(curU.code)}</span>
                <span class="tag-chip">覆盖原题：${curU.covers.join('、')}</span>
                <button type="button" class="btn btn-quiet" id="flash-jump-study" style="margin-left:auto;min-height:30px;padding:2px 9px;font-size:12.5px">切到精学页 ↗</button>
              </div>
              <p class="flash-front-q">${esc(curU.title)}</p>
              <p class="muted mt-sm" style="font-size:13.5px"><strong>试着口述覆盖到的考点：</strong>${curU.subQuestions.map(s => `【题${s.num}】${s.question}`).join(' ')}</p>
            </div>

            ${!ui.flashFlipped ? `
              <div style="display:flex;flex-direction:column;gap:12px">
                ${ui.flashShowHint ? `<div class="flash-hint-box"><strong>🧠 口诀提示：</strong>${esc(curU.mnemonic)}</div>` : ''}
                <div class="inline-row" style="justify-content:space-between">
                  <button type="button" class="btn btn-quiet" id="flash-hint-btn">${ui.flashShowHint ? '隐藏口诀' : '💡 偷看口诀提示'}</button>
                  <button type="button" class="btn btn-primary" id="flash-flip-btn" style="padding:10px 26px">翻转核对答案（空格 Space）</button>
                </div>
              </div>
            ` : `
              <div class="flash-back">
                <div class="insight-box insight-tldr"><div class="insight-label">⚡ 10 秒秒懂</div><p>${esc(curU.tldr)}</p></div>
                <div class="insight-box insight-mnemonic"><div class="insight-label">🧠 记忆口诀</div><p><strong>${esc(curU.mnemonic)}</strong></p></div>
                <div>
                  <strong style="font-size:14px">🎯 核心采分骨架：</strong>
                  <ul style="margin:6px 0 0;padding-left:20px;font-size:14px">
                    ${curU.rubric.map(r => `<li style="margin-bottom:4px">${esc(r)}</li>`).join('')}
                  </ul>
                </div>
                <div>
                  <button type="button" class="btn btn-quiet" id="flash-toggle-full" style="min-height:32px;font-size:13px">
                    ${ui.flashShowFull ? '收起完整答案 ▴' : '展开完整答案 ▾'}
                  </button>
                  <div class="answer-content mt-sm" ${ui.flashShowFull ? '' : 'hidden'}>${curU.answerHtml}</div>
                </div>
                <div class="flash-rate-row mt-sm">
                  <button type="button" class="rate-btn rate-again" data-rate="again">1 · 忘了 / 卡壳<span>3 题后重现</span></button>
                  <button type="button" class="rate-btn rate-fuzzy" data-rate="fuzzy">2 · 模糊答漏<span>标模糊待二刷</span></button>
                  <button type="button" class="rate-btn rate-easy" data-rate="easy">3 · 秒杀吃透<span>标为已吃透 ✓</span></button>
                </div>
              </div>
            `}
          </div>
        `}
      </div>
    `;

    root.querySelector('#flash-pool-select').addEventListener('change', e => { ui.flashPool = e.target.value; initFlashQueue(); renderFlashView(); });
    root.querySelector('#flash-shuffle-btn').addEventListener('click', () => {
      initFlashQueue();
      for (let i = ui.flashQueue.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [ui.flashQueue[i], ui.flashQueue[j]] = [ui.flashQueue[j], ui.flashQueue[i]];
      }
      renderFlashView();
      showToast('已随机洗牌');
    });
    root.querySelector('#flash-go-all')?.addEventListener('click', () => { ui.flashPool = 'all'; initFlashQueue(); renderFlashView(); });
    root.querySelector('#flash-go-lab')?.addEventListener('click', () => switchView('lab', { labTab: 'pension' }));
    root.querySelector('#flash-jump-study')?.addEventListener('click', () => switchView('study', { studyId: curU.id }));
    root.querySelector('#flash-hint-btn')?.addEventListener('click', () => { ui.flashShowHint = !ui.flashShowHint; renderFlashView(); });
    root.querySelector('#flash-flip-btn')?.addEventListener('click', () => { ui.flashFlipped = true; renderFlashView(); });
    root.querySelector('#flash-toggle-full')?.addEventListener('click', () => { ui.flashShowFull = !ui.flashShowFull; renderFlashView(); });
    root.querySelectorAll('[data-rate]').forEach(btn => btn.addEventListener('click', () => handleFlashRate(btn.dataset.rate)));
  }

  function handleFlashRate(rating) {
    const curId = ui.flashQueue[ui.flashIndex];
    if (!curId) return;
    if (rating === 'again') {
      updateItem(curId, { status: 'fuzzy' });
      ui.flashQueue.splice(Math.min(ui.flashQueue.length, ui.flashIndex + 4), 0, curId);
      showToast('已安排 3 题后重考！');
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
            <tbody>${m.rows.map(row => `<tr>${row.map((c, i) => `<td>${i === 0 ? `<strong>${esc(c)}</strong>` : esc(c)}</td>`).join('')}</tr>`).join('')}</tbody>
          </table>
        </section>
      `).join('');
    } else if (ui.cheatTab === 'timeline') {
      bodyHtml = `<div class="timeline-list">${ch.timeline.map(t => `
        <article class="tl-card ${t.tag === '中国' ? 'is-cn' : ''}">
          <div class="tl-head"><span class="tl-year">${esc(t.year)}</span><span class="tag-chip">${esc(t.tag)}</span></div>
          <h3 style="font-size:15px;margin-bottom:4px">${esc(t.title)}</h3>
          <p class="muted" style="font-size:13.2px">${esc(t.note)}</p>
        </article>`).join('')}</div>`;
    } else if (ui.cheatTab === 'theorists') {
      bodyHtml = `<div class="card matrix-card"><h3>高频理论学派与大师速查表</h3><table class="mini-table">
        <thead><tr><th style="width:24%">代表人物/学派</th><th style="width:24%">核心理论</th><th>考场一句必杀金句</th></tr></thead>
        <tbody>${ch.theorists.map(t => `<tr><td><strong>${esc(t.name)}</strong></td><td>${esc(t.theory)}</td><td>${esc(t.core)}</td></tr>`).join('')}</tbody>
      </table></div>`;
    } else {
      bodyHtml = `<div class="number-grid">${ch.numbers.map(n => `
        <article class="num-card"><div class="muted" style="font-size:12.5px;font-weight:700">${esc(n.label)}</div>
        <div class="num-val">${esc(n.value)}</div><p class="muted" style="font-size:12.8px">${esc(n.detail)}</p></article>`).join('')}</div>`;
    }

    root.innerHTML = `
      <div class="cheat-subnav">
        <div class="lab-tabs" style="margin:0">
          ${[['matrices', '📊 五大对比矩阵'], ['timeline', '🕰 历史时间轴'], ['theorists', '🎓 理论大师表'], ['numbers', '🔢 11组必背数字']].map(([k, l]) =>
            `<button type="button" class="lab-tab-btn ${ui.cheatTab === k ? 'is-active' : ''}" data-cheat="${k}">${l}</button>`).join('')}
        </div>
        <button type="button" class="btn btn-quiet" id="print-cheat-btn">🖨 打印当前急救表</button>
      </div>
      ${bodyHtml}
    `;
    root.querySelectorAll('[data-cheat]').forEach(btn => btn.addEventListener('click', () => { ui.cheatTab = btn.dataset.cheat; renderCheatView(); }));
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

    document.getElementById('brand-home').addEventListener('click', e => { e.preventDefault(); switchView('route'); });
    document.querySelectorAll('#mode-tabs .mode-tab').forEach(btn => btn.addEventListener('click', () => switchView(btn.dataset.view)));

    const timerBtn = document.getElementById('timer-btn');
    timerBtn.addEventListener('click', toggleTimer);
    timerBtn.addEventListener('contextmenu', e => { e.preventDefault(); resetTimer(); });

    document.getElementById('theme-btn').addEventListener('click', () => {
      applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
    });

    const syncDialog = document.getElementById('sync-dialog');
    const syncInput = document.getElementById('sync-key-input');
    document.getElementById('sync-btn').addEventListener('click', () => {
      syncInput.value = syncKey;
      document.getElementById('sync-dialog-msg').textContent = syncKey ? `当前已绑定同步码：${syncKey}` : '当前为纯浏览器本地存储模式。';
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
      if (!syncKey) document.getElementById('sync-dialog-msg').textContent = '请先输入同步码并连接。';
      else pullCloudSync(false);
    });
    document.getElementById('sync-disconnect-btn').addEventListener('click', () => {
      syncKey = '';
      try { localStorage.removeItem(SYNC_KEY_STORAGE); } catch {}
      setSyncUI('local', '本地保存');
      document.getElementById('sync-dialog-msg').textContent = '已断开云同步。';
    });

    const settingsDialog = document.getElementById('settings-dialog');
    const prefSubqs = document.getElementById('pref-show-subqs');
    const prefCloze = document.getElementById('pref-auto-cloze');
    document.getElementById('settings-btn').addEventListener('click', () => {
      prefSubqs.checked = Boolean(state.prefs.showSubqs);
      prefCloze.checked = Boolean(state.prefs.autoCloze);
      document.getElementById('settings-msg').textContent = '';
      settingsDialog.showModal();
    });
    prefSubqs.addEventListener('change', () => { state.prefs.showSubqs = prefSubqs.checked; state.prefsAt = Date.now(); saveState(); renderCurrentView(); });
    prefCloze.addEventListener('change', () => { state.prefs.autoCloze = prefCloze.checked; state.prefsAt = Date.now(); ui.clozeOn = prefCloze.checked; saveState(); renderCurrentView(); });
    document.getElementById('export-btn').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `shebao-v2-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      document.getElementById('settings-msg').textContent = '已导出进度备份文件！';
    });
    document.getElementById('import-input').addEventListener('change', async e => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        state = mergeStatesClient(state, JSON.parse(await f.text()));
        saveState();
        renderCurrentView();
        document.getElementById('settings-msg').textContent = '导入并合并进度成功！';
      } catch {
        document.getElementById('settings-msg').textContent = '备份文件格式不正确。';
      }
      e.target.value = '';
    });
    document.getElementById('reset-btn').addEventListener('click', () => {
      if (!confirm('确定要清空所有本地学习进度与笔记吗？')) return;
      state = defaultState();
      saveState();
      initFlashQueue();
      renderCurrentView();
      settingsDialog.close();
      showToast('已清空所有进度');
    });

    document.addEventListener('keydown', e => {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (syncDialog.open || settingsDialog.open) return;
      if (ui.view === 'study') {
        if (e.key === 'c' || e.key === 'C') { e.preventDefault(); ui.clozeOn = !ui.clozeOn; renderStudyView(); }
        else if (e.key === 'ArrowRight') document.getElementById('btn-next-u')?.click();
        else if (e.key === 'ArrowLeft') document.getElementById('btn-prev-u')?.click();
        else if (e.key === '/') { e.preventDefault(); document.getElementById('study-search-input')?.focus(); }
      } else if (ui.view === 'flash') {
        if (e.code === 'Space' && !ui.flashFlipped) { e.preventDefault(); ui.flashFlipped = true; renderFlashView(); }
        else if (ui.flashFlipped && e.key === '1') handleFlashRate('again');
        else if (ui.flashFlipped && e.key === '2') handleFlashRate('fuzzy');
        else if (ui.flashFlipped && e.key === '3') handleFlashRate('easy');
      }
    });

    if (syncKey && location.protocol.startsWith('http')) pullCloudSync(true);
    else if (!location.protocol.startsWith('http')) setSyncUI('local', '离线模式');

    if (IS_EMBEDDED) {
      window.addEventListener('message', e => {
        if (e.data && e.data.type === 'p268-theme' && (e.data.theme === 'dark' || e.data.theme === 'light')) {
          applyTheme(e.data.theme);
        } else if (e.data && e.data.type === 'p268-ping-height') {
          notifyParentHeight();
        }
      });
      if (typeof ResizeObserver !== 'undefined') {
        const ro = new ResizeObserver(() => notifyParentHeight());
        ro.observe(document.body);
      }
      document.addEventListener('toggle', () => notifyParentHeight(), true);
      window.addEventListener('load', () => notifyParentHeight());
      setTimeout(notifyParentHeight, 120);
      setTimeout(notifyParentHeight, 500);
    }
  }

  wireGlobalEvents();
  renderRouteView();
  notifyParentHeight();
})();
