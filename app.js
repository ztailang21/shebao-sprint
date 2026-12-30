(() => {
  'use strict';

  const DATA = window.SHEBAO_CURRICULUM;
  if (!DATA || !Array.isArray(DATA.units)) {
    document.getElementById('app-main').innerHTML = '<div class="surface" style="padding:24px">课程数据加载失败，请刷新重试。</div>';
    return;
  }

  const STORAGE_KEY = 'shebao-sprint-state-v2';
  const SYNC_KEY_STORAGE = 'shebao-sprint-sync-key';
  const IS_EMBEDDED = document.documentElement.classList.contains('is-embedded');

  const UNITS = DATA.units;
  const MODULES = DATA.modules;
  const REVERSE = DATA.reverseLookup || [];
  const BY_ID = new Map(UNITS.map(u => [u.id, u]));
  const MOD_BY_ID = new Map(MODULES.map(m => [m.id, m]));

  // ---------------- State & Persistence ----------------
  function defaultState() {
    return {
      pace: '1day', // '1day' (老师重点16) | '3day' (理论财务7) | '2day' (全量24)
      focusSyncV3: true,
      uiCleanV4: true,
      progress: {},
      labs: { pensionLevels: [], medicalLevels: [], aaron: false },
      prefs: { showSubqs: false, autoCloze: false },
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
        prefs: { showSubqs: false, autoCloze: false, ...(parsed.prefs || {}) }
      };
      if (!parsed.focusSyncV3) {
        merged.pace = '1day';
        merged.focusSyncV3 = true;
      }
      if (!parsed.uiCleanV4) {
        merged.prefs.showSubqs = false;
        merged.uiCleanV4 = true;
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(merged)); } catch {}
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
      pace: right.pace || left.pace || '1day',
      focusSyncV3: true,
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
    studyId: 'u04', // 默认定位在第一个超重点单元 U04
    sidebarMode: 'units',
    studyFilter: 'core', // 默认聚焦老师重点 16 单元
    studySearch: '',
    clozeOn: Boolean(state.prefs.autoCloze),
    answerExpanded: true,
    focusMode: false,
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
    const target = activePoolUnits();
    let mastered = 0, fuzzy = 0, unseen = 0, remainingMin = 0;
    for (const u of target) {
      const st = getItem(u.id).status;
      if (st === 'mastered') mastered++;
      else if (st === 'fuzzy') { fuzzy++; remainingMin += Math.round(u.minutes * 0.5); }
      else { unseen++; remainingMin += u.minutes; }
    }
    const calcDone = (state.labs.pensionLevels.length > 0 ? 1 : 0) + (state.labs.medicalLevels.length > 0 ? 1 : 0);
    return { total: target.length, mastered, fuzzy, unseen, remainingMin, calcDone };
  }

  function nextUnmasteredId() {
    const list = activePoolUnits();
    // 优先先攻理论与财务超重点
    const ordered = [...list].sort((a, b) => Number(Boolean(b.isTheoryFinance)) - Number(Boolean(a.isTheoryFinance)));
    const fuzzy = ordered.find(u => getItem(u.id).status === 'fuzzy');
    if (fuzzy) return fuzzy.id;
    const unseen = ordered.find(u => getItem(u.id).status === 'unseen');
    if (unseen) return unseen.id;
    return ordered[0].id;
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
    const pill = document.getElementById('flash-due-pill');
    if (pill) pill.textContent = String(st.unseen + st.fuzzy);
  }

  function notifyParentHeight() {
    if (!IS_EMBEDDED || window.parent === window) return;
    requestAnimationFrame(() => {
      const h = Math.max(document.body ? document.body.scrollHeight : 0, document.documentElement.scrollHeight);
      try { window.parent.postMessage({ type: 'p268-embed-height', height: Math.ceil(h) }, '*'); } catch {}
    });
  }

  function scrollToTopClean(smooth = false) {
    if (IS_EMBEDDED && window.parent !== window) {
      try { window.parent.postMessage({ type: 'p268-scroll-top' }, '*'); } catch {}
    } else {
      window.scrollTo({ top: 0, behavior: smooth ? 'smooth' : 'instant' });
    }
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
    setSyncUI('syncing', '同步中');
    try {
      const res = await fetch(`/api/sync?key=${encodeURIComponent(syncKey)}`);
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || '同步失败');
      if (data.exists && data.state) {
        state = mergeStatesClient(state, data.state);
        saveState(true);
      }
      await pushCloudSync(true);
      setSyncUI('synced', '已同步');
      if (!silent) showToast('已与云端合并最新进度');
      renderCurrentView();
    } catch (err) {
      setSyncUI('error', '离线');
      if (!silent) document.getElementById('sync-dialog-msg').textContent = `连接失败：${err.message}`;
    }
  }

  async function pushCloudSync(silent = false) {
    if (!syncKey || !location.protocol.startsWith('http')) return;
    setSyncUI('syncing', '上传中');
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
      setSyncUI('synced', '已同步');
      if (!silent) document.getElementById('sync-dialog-msg').textContent = '已同步至云端。';
    } catch (err) {
      setSyncUI('error', '重试');
      if (!silent) document.getElementById('sync-dialog-msg').textContent = `暂不可用：${err.message}`;
    }
  }

  // ---------------- Pomodoro ----------------
  const pomo = { seconds: 25 * 60, running: false, interval: null };
  function renderTimer() {
    const m = String(Math.floor(pomo.seconds / 60)).padStart(2, '0');
    const s = String(pomo.seconds % 60).padStart(2, '0');
    document.getElementById('timer-display').textContent = `${m}:${s}`;
    document.getElementById('timer-btn').classList.toggle('is-running', pomo.running);
  }
  function toggleTimer() {
    if (pomo.running) { clearInterval(pomo.interval); pomo.running = false; renderTimer(); return; }
    if (pomo.seconds <= 0) pomo.seconds = 25 * 60;
    pomo.running = true;
    renderTimer();
    pomo.interval = setInterval(() => {
      pomo.seconds -= 1;
      if (pomo.seconds <= 0) {
        clearInterval(pomo.interval);
        pomo.running = false;
        showToast('25 分钟专注完成，休息 5 分钟再继续');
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
      ui.answerExpanded = true;
    }
    if (opts.studyFilter !== undefined) ui.studyFilter = opts.studyFilter;
    if (opts.labTab) ui.labTab = opts.labTab;
    if (opts.flashPool) { ui.flashPool = opts.flashPool; initFlashQueue(); }

    document.querySelectorAll('#mode-tabs .nav-tab').forEach(btn => {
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

  // ================= VIEW 1: CLEAN OVERVIEW =================
  function renderUnitRowHtml(u) {
    const rec = getItem(u.id);
    const statusText = rec.status === 'mastered' ? '已吃透' : rec.status === 'fuzzy' ? '模糊' : `~${u.minutes}m`;
    return `
      <button type="button" class="unit-row" data-open-unit="${u.id}">
        <span class="unit-row-dot s-${rec.status}" aria-hidden="true"></span>
        <span class="unit-row-code">${esc(u.code)}</span>
        <div class="unit-row-main">
          <div class="unit-row-title">${esc(u.title)}</div>
          <div class="unit-row-meta">对应原题 ${u.covers.join('、')}</div>
        </div>
        <span class="unit-row-arrow">${statusText} →</span>
      </button>
    `;
  }

  function renderRouteView() {
    const st = calcStats();
    const pct = st.total ? Math.round((st.mastered / st.total) * 100) : 0;
    const nextId = nextUnmasteredId();
    const nextU = BY_ID.get(nextId);

    const theoryUnits = UNITS.filter(u => u.isTheoryFinance);
    const coreMainUnits = UNITS.filter(u => u.tier === 'core' && !u.isTheoryFinance);
    const secondaryUnits = UNITS.filter(u => u.tier !== 'core');

    const scopeText = state.pace === '1day'
      ? '当前模式：仅攻老师群内划重点（产生发展 + 养老保障 + 相关经济学理论与财务基础，16 单元 + 2 套计算）'
      : state.pace === '3day'
      ? '当前模式：专攻老师点名的 7 个经济学理论与财务基础硬核大题单元'
      : '当前模式：全量 24 母单元全覆盖（66 道原题零遗漏）';

    const root = document.getElementById('view-route');
    root.innerHTML = `
      <section class="surface overview-head">
        <div>
          <div class="overview-kicker">老师群内划重点 · 产生发展（经济学理论）+ 养老保障（经济理论、财务基础）</div>
          <h1>社会保障学 · 考前重点总览</h1>
          <p class="overview-sub">${scopeText}</p>
          <div class="row-inline">
            <button type="button" class="btn btn-primary" id="btn-start-next">
              ${st.mastered === 0 ? `开始学习 ${esc(nextU.code)}` : `继续攻克 ${esc(nextU.code)}`} →
            </button>
            <button type="button" class="btn" id="btn-go-lab">进入计算通法教室</button>
            <button type="button" class="btn btn-ghost" id="btn-go-flash">闪卡抽查</button>
          </div>
          <div class="progress-thin"><div class="progress-thin-fill" style="width:${pct}%"></div></div>
        </div>

        <div class="overview-stats">
          <div class="seg" role="group" aria-label="复习范围切换">
            <button type="button" class="seg-item ${state.pace === '1day' ? 'is-active' : ''}" data-pace="1day">老师重点 16</button>
            <button type="button" class="seg-item ${state.pace === '3day' ? 'is-active' : ''}" data-pace="3day">理论财务 7</button>
            <button type="button" class="seg-item ${state.pace === '2day' ? 'is-active' : ''}" data-pace="2day">全量 24</button>
          </div>
          <div class="kpi-strip">
            <div class="kpi-item"><span>已吃透</span><strong>${st.mastered}/${st.total}</strong></div>
            <div class="kpi-item"><span>必考计算</span><strong>${st.calcDone}/2</strong></div>
            <div class="kpi-item"><span>剩余精学</span><strong>${st.remainingMin === 0 ? '完成' : `${(st.remainingMin / 60).toFixed(1)}h`}</strong></div>
          </div>
        </div>
      </section>

      <div class="focus-grid">
        <section class="surface list-panel">
          <div class="list-panel-head">
            <h2><span class="badge badge-theory">一级核心</span>经济学理论与财务基础</h2>
            <span>${theoryUnits.length} 单元 · 大题重灾区</span>
          </div>
          <div class="unit-rows">
            ${theoryUnits.map(renderUnitRowHtml).join('')}
          </div>
        </section>

        <section class="surface list-panel">
          <div class="list-panel-head">
            <h2><span class="badge badge-focus">二级必背</span>产生发展与养老保障主体</h2>
            <span>${coreMainUnits.length} 单元 · 覆盖 27 道原题</span>
          </div>
          <div class="unit-rows">
            ${coreMainUnits.map(renderUnitRowHtml).join('')}
          </div>
        </section>
      </div>

      <div class="calc-strip">
        <button type="button" class="surface calc-entry" data-open-lab="pension">
          <div>
            <h3>必选题 1 · 养老金计算通法教室</h3>
            <p>万能 4 步公式 + 4 档真变式（改 50/55 岁、缴费指数、60% 下限）与智能错因诊断</p>
          </div>
          <span class="badge ${state.labs.pensionLevels.length ? 'badge-ok' : 'badge-muted'}">已通 ${state.labs.pensionLevels.length}/4 档</span>
        </button>

        <button type="button" class="surface calc-entry" data-open-lab="medical">
          <div>
            <h3>必选题 2 · 医保住院自费通法教室</h3>
            <p>四刀切蛋糕通法 + 5 档变式（二次住院减半、未达封顶、乙类先自付、双封顶口径）</p>
          </div>
          <span class="badge ${state.labs.medicalLevels.length ? 'badge-ok' : 'badge-muted'}">已通 ${state.labs.medicalLevels.length}/5 档</span>
        </button>
      </div>

      <details class="surface secondary-disclosure" ${state.pace === '2day' ? 'open' : ''}>
        <summary>其余 8 个非划重点兜底单元（商保、基金投资管理、医/生/工/失纯理论）及 8 道原件已删题</summary>
        <div class="secondary-grid">
          ${secondaryUnits.map(renderUnitRowHtml).join('')}
        </div>
        <p class="deleted-note">
          原复习范围标注「删除 / 取消」无需背诵：第 ${DATA.deletedItems.map(d => d.num).join('、')} 题（共 8 题）。
        </p>
      </details>
    `;

    root.querySelector('#btn-start-next').addEventListener('click', () => {
      const f = state.pace === '3day' ? 'theory' : state.pace === '1day' ? 'core' : 'all';
      switchView('study', { studyId: nextId, studyFilter: f });
    });
    root.querySelector('#btn-go-lab').addEventListener('click', () => switchView('lab', { labTab: 'pension' }));
    root.querySelector('#btn-go-flash').addEventListener('click', () => switchView('flash', { flashPool: 'due' }));

    root.querySelectorAll('[data-pace]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.pace = btn.dataset.pace;
        saveState();
        renderRouteView();
        notifyParentHeight();
      });
    });
    root.querySelectorAll('[data-open-unit]').forEach(btn => {
      btn.addEventListener('click', () => {
        const u = BY_ID.get(btn.dataset.openUnit);
        const f = u && u.tier !== 'core' ? 'all' : 'core';
        switchView('study', { studyId: btn.dataset.openUnit, studyFilter: f });
      });
    });
    root.querySelectorAll('[data-open-lab]').forEach(btn => {
      btn.addEventListener('click', () => switchView('lab', { labTab: btn.dataset.openLab }));
    });
  }

  // ================= VIEW 2: CLEAN READING STUDIO =================
  function getFilteredUnits() {
    let list = [...UNITS];
    if (ui.studyFilter === 'core') list = list.filter(u => u.tier === 'core');
    else if (ui.studyFilter === 'theory') list = list.filter(u => u.isTheoryFinance);
    else if (ui.studyFilter === 'fuzzy') list = list.filter(u => getItem(u.id).status === 'fuzzy');

    if (ui.studySearch.trim()) {
      const kw = ui.studySearch.trim().toLowerCase();
      list = list.filter(u =>
        u.code.toLowerCase().includes(kw) ||
        u.title.toLowerCase().includes(kw) ||
        u.tldr.toLowerCase().includes(kw) ||
        u.mnemonic.toLowerCase().includes(kw) ||
        u.covers.some(n => n.toLowerCase().includes(kw)) ||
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
    const idx = filtered.findIndex(u => u.id === curU.id);
    const prevU = idx > 0 ? filtered[idx - 1] : null;
    const nextU = idx >= 0 && idx < filtered.length - 1 ? filtered[idx + 1] : null;

    let listHtml = '';
    if (ui.sidebarMode === 'units') {
      if (filtered.length === 0) {
        listHtml = '<p class="muted" style="padding:12px 6px;font-size:13px">无匹配单元。</p>';
      } else {
        let lastMod = -1;
        for (const u of filtered) {
          if (u.module !== lastMod) {
            lastMod = u.module;
            const m = MOD_BY_ID.get(u.module);
            listHtml += `<div class="list-section-lbl">${esc(m.code)} · ${esc(m.title)}</div>`;
          }
          const it = getItem(u.id);
          const mark = u.isTheoryFinance
            ? '<span class="sb-mark sb-mark-theory">理论</span>'
            : (u.tier === 'core' && ui.studyFilter === 'all')
            ? '<span class="sb-mark sb-mark-core">重点</span>'
            : '';
          const dim = u.tier !== 'core' && ui.studyFilter === 'all' ? 'is-dim' : '';
          listHtml += `
            <button type="button" class="sb-item ${u.id === curU.id ? 'is-current' : ''} ${dim}" data-pick-u="${u.id}">
              <span class="unit-row-dot s-${it.status}" aria-hidden="true"></span>
              <span class="sb-code">${esc(u.code)}</span>
              <span class="sb-txt">${esc(u.title)}</span>
              ${mark}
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
          return `<div class="rev-row is-dim"><div class="rev-head"><strong>题 ${esc(r.num)}</strong><span class="badge badge-muted">${esc(r.status)}</span></div><span class="muted">${esc(r.question)}</span></div>`;
        }
        const firstT = r.targets[0];
        const isFocus = r.targets.some(t => t.type === 'lab' || (BY_ID.get(t.unitId)?.tier === 'core'));
        const badge = firstT.type === 'lab'
          ? '<span class="sb-mark sb-mark-theory">计算</span>'
          : `<span class="sb-mark ${isFocus ? 'sb-mark-core' : 'badge-muted'}">${esc(firstT.code)}</span>`;
        return `
          <button type="button" class="rev-row ${isFocus ? '' : 'is-dim'}" data-rev-type="${firstT.type}" data-rev-target="${firstT.type === 'lab' ? firstT.lab : firstT.unitId}">
            <div class="rev-head"><strong>题 ${esc(r.num)}</strong>${badge}</div>
            <span class="sb-txt muted">${esc(r.question)}</span>
          </button>
        `;
      }).join('');
    }

    const rubricHit = curRec.rubric.filter(i => i < curU.rubric.length).length;
    const rubricTotal = curU.rubric.length;
    const rubricPass = rubricTotal > 0 && rubricHit / rubricTotal >= 0.8;

    const labLabels = {
      pension: '配套计算：养老金计算 4 档变式通法教室',
      medical: '配套计算：医保住院自费 5 档变式通法教室',
      aaron: '配套工具：艾伦条件（g+n vs r）动态模拟器'
    };

    const root = document.getElementById('view-study');
    root.innerHTML = `
      <div class="study-layout ${ui.focusMode ? 'is-focus' : ''}">
        <aside class="surface study-sidebar ${ui.mobileSidebarCollapsed ? 'is-collapsed' : ''}" aria-label="单元目录">
          <div style="display:flex;align-items:center;justify-content:space-between">
            <div class="seg" style="width:100%;display:grid;grid-template-columns:1fr 1fr">
              <button type="button" class="seg-item ${ui.sidebarMode === 'units' ? 'is-active' : ''}" data-sb-mode="units">母单元</button>
              <button type="button" class="seg-item ${ui.sidebarMode === 'reverse' ? 'is-active' : ''}" data-sb-mode="reverse">原题 1–72</button>
            </div>
            <button type="button" class="btn btn-ghost mobile-only" id="toggle-sidebar-btn" style="margin-left:6px;padding:4px 8px">
              ${ui.mobileSidebarCollapsed ? '目录 ▾' : '收起 ▴'}
            </button>
          </div>
          <div class="sidebar-body" style="display:flex;flex-direction:column;gap:8px;min-height:0;flex:1">
            <input type="search" id="study-search-input" class="input" placeholder="搜索题号或关键词..." value="${esc(ui.studySearch)}">
            ${ui.sidebarMode === 'units' ? `
              <div class="seg" style="width:100%;display:grid;grid-template-columns:repeat(4,1fr)">
                <button type="button" class="seg-item ${ui.studyFilter === 'core' ? 'is-active' : ''}" data-filter="core">重点16</button>
                <button type="button" class="seg-item ${ui.studyFilter === 'theory' ? 'is-active' : ''}" data-filter="theory">理论7</button>
                <button type="button" class="seg-item ${ui.studyFilter === 'fuzzy' ? 'is-active' : ''}" data-filter="fuzzy">模糊</button>
                <button type="button" class="seg-item ${ui.studyFilter === 'all' ? 'is-active' : ''}" data-filter="all">全部24</button>
              </div>
            ` : ''}
            <div class="unit-list">${listHtml}</div>
          </div>
        </aside>

        <article class="surface study-canvas">
          <div class="doc-topbar">
            <div class="row-inline">
              <button type="button" class="btn btn-ghost desktop-only" id="btn-focus-mode" title="快捷键 F 切换专注阅读模式" style="min-height:30px;padding:3px 9px;font-size:12.5px">
                ${ui.focusMode ? '显示目录' : '专注阅读'}
              </button>
              <span class="badge badge-code">${esc(curU.code)}</span>
              <span class="muted" style="font-size:13px">${esc(curMod.code)} · ${esc(curMod.title)}</span>
              ${curU.isTheoryFinance ? '<span class="badge badge-focus">老师重点 · 理论/财务</span>' : curU.tier === 'core' ? '<span class="badge badge-focus">老师重点</span>' : '<span class="badge badge-muted">非重点兜底</span>'}
            </div>
            <div class="row-inline">
              <button type="button" class="btn ${ui.clozeOn ? 'btn-primary' : ''}" id="btn-cloze" title="快捷键 C">
                ${ui.clozeOn ? '遮罩背诵：开' : '遮罩背诵'}
              </button>
              <button type="button" class="btn btn-ghost" id="btn-star">${curRec.star ? '★ 已收藏' : '☆ 收藏'}</button>
            </div>
          </div>

          <h1 class="doc-title">${esc(curU.title)}</h1>

          <details class="covers-disclosure" ${state.prefs.showSubqs ? 'open' : ''}>
            <summary>涵盖 ${curU.subQuestions.length} 道原题（原题号：${curU.covers.join('、')}）· 展开核对原题干</summary>
            <ul class="covers-ul">
              ${curU.subQuestions.map(sq => `<li><strong>题 ${esc(sq.num)}：</strong>${esc(sq.question)}</li>`).join('')}
            </ul>
          </details>

          <div class="takeaway-strip">
            <div class="takeaway-col">
              <h3>一句话打通本质</h3>
              <p>${esc(curU.tldr)}</p>
            </div>
            <div class="takeaway-col takeaway-col-right">
              <h3>考场记忆口诀</h3>
              <p><strong>${esc(curU.mnemonic)}</strong></p>
            </div>
          </div>

          ${curU.lab && labLabels[curU.lab] ? `
            <div class="lab-inline">
              <span><strong>${labLabels[curU.lab]}</strong></span>
              <button type="button" class="btn btn-primary" id="open-linked-lab" style="min-height:30px;padding:3px 11px;font-size:12.5px">打开交互教室 →</button>
            </div>
          ` : ''}

          <section class="doc-section">
            <div class="doc-section-head">
              <h3>规范考场答案 ${ui.clozeOn ? '<span class="muted" style="font-weight:400;font-size:12.5px">（点击色块逐个揭晓）</span>' : ''}</h3>
              <div class="row-inline">
                ${ui.clozeOn ? `
                  <button type="button" class="btn btn-ghost" id="btn-reveal-all" style="min-height:28px;padding:2px 8px;font-size:12.5px">全部揭晓</button>
                  <button type="button" class="btn btn-ghost" id="btn-hide-all" style="min-height:28px;padding:2px 8px;font-size:12.5px">重新遮盖</button>
                ` : ''}
                <button type="button" class="btn btn-ghost" id="btn-toggle-ans" style="min-height:28px;padding:2px 8px;font-size:12.5px">${ui.answerExpanded ? '收起' : '展开'}</button>
              </div>
            </div>
            <div class="answer-body ${ui.clozeOn ? 'is-cloze-on' : ''}" id="answer-content" ${ui.answerExpanded ? '' : 'hidden'}>
              ${curU.answerHtml}
            </div>
            <div class="pitfall-line"><strong>考场避坑：</strong>${esc(curU.pitfall)}</div>
          </section>

          <section class="doc-section">
            <div class="doc-section-head">
              <h3>采分点自测</h3>
              <span class="badge ${rubricPass ? 'badge-ok' : 'badge-muted'}">命中 ${rubricHit} / ${rubricTotal}</span>
            </div>
            <div class="rubric-list">
              ${curU.rubric.map((pt, i) => {
                const ck = curRec.rubric.includes(i);
                return `<label class="rubric-row ${ck ? 'is-checked' : ''}"><input type="checkbox" data-rubric-idx="${i}" ${ck ? 'checked' : ''}><span>${esc(pt)}</span></label>`;
              }).join('')}
            </div>

            <details class="note-disclosure" ${curRec.note.trim() ? 'open' : ''}>
              <summary>${curRec.note.trim() ? '个人速记便签（已记录）' : '添加个人速记便签'}</summary>
              <textarea id="study-note-input" class="note-area" placeholder="记下你自己的顺口溜或课堂补充（自动保存）...">${esc(curRec.note)}</textarea>
            </details>
          </section>

          <div class="doc-footer">
            <button type="button" class="btn" id="btn-prev-u" ${prevU ? '' : 'disabled'}>← 上一单元</button>
            <div class="row-inline" role="group" aria-label="掌握程度">
              <button type="button" class="btn state-btn" data-set-status="unseen">未学</button>
              <button type="button" class="btn state-btn ${curRec.status === 'fuzzy' ? 'is-on-fuzzy' : ''}" data-set-status="fuzzy">模糊二刷</button>
              <button type="button" class="btn state-btn ${curRec.status === 'mastered' ? 'is-on-mastered' : ''}" data-set-status="mastered">已吃透</button>
            </div>
            <button type="button" class="btn btn-primary" id="btn-next-u" ${nextU ? '' : 'disabled'}>${nextU ? '下一单元 →' : '本组完成'}</button>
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
    root.querySelector('#toggle-sidebar-btn')?.addEventListener('click', () => { ui.mobileSidebarCollapsed = !ui.mobileSidebarCollapsed; renderStudyView(); });
    root.querySelector('#btn-focus-mode')?.addEventListener('click', () => { ui.focusMode = !ui.focusMode; renderStudyView(); notifyParentHeight(); });
    root.querySelectorAll('[data-sb-mode]').forEach(btn => btn.addEventListener('click', () => { ui.sidebarMode = btn.dataset.sbMode; renderStudyView(); }));
    root.querySelectorAll('[data-filter]').forEach(btn => btn.addEventListener('click', () => { ui.studyFilter = btn.dataset.filter; renderStudyView(); }));
    root.querySelectorAll('[data-pick-u]').forEach(btn => btn.addEventListener('click', () => {
      ui.studyId = btn.dataset.pickU;
      ui.clozeOn = Boolean(state.prefs.autoCloze);
      ui.answerExpanded = true;
      ui.mobileSidebarCollapsed = true;
      renderStudyView();
      scrollToTopClean(true);
    }));
    root.querySelectorAll('[data-rev-target]').forEach(btn => btn.addEventListener('click', () => {
      if (btn.dataset.revType === 'lab') switchView('lab', { labTab: btn.dataset.revTarget });
      else {
        ui.studyId = btn.dataset.revTarget;
        ui.sidebarMode = 'units';
        ui.studyFilter = 'all';
        ui.studySearch = '';
        ui.mobileSidebarCollapsed = true;
        renderStudyView();
        scrollToTopClean(true);
      }
    }));
    root.querySelector('#btn-star').addEventListener('click', () => {
      const next = !getItem(curU.id).star;
      updateItem(curU.id, { star: next });
      showToast(next ? '已收藏到重点' : '已取消收藏');
      renderStudyView();
    });
    root.querySelector('#btn-cloze').addEventListener('click', () => { ui.clozeOn = !ui.clozeOn; if (ui.clozeOn) ui.answerExpanded = true; renderStudyView(); });
    root.querySelector('#btn-toggle-ans').addEventListener('click', () => { ui.answerExpanded = !ui.answerExpanded; renderStudyView(); });
    root.querySelectorAll('#answer-content mark.cloze').forEach(mk => mk.addEventListener('click', () => { if (ui.clozeOn) mk.classList.toggle('is-revealed'); }));
    root.querySelector('#btn-reveal-all')?.addEventListener('click', () => root.querySelectorAll('#answer-content mark.cloze').forEach(mk => mk.classList.add('is-revealed')));
    root.querySelector('#btn-hide-all')?.addEventListener('click', () => root.querySelectorAll('#answer-content mark.cloze').forEach(mk => mk.classList.remove('is-revealed')));
    root.querySelectorAll('[data-rubric-idx]').forEach(cb => cb.addEventListener('change', () => {
      const i = Number(cb.dataset.rubricIdx);
      const set = new Set(getItem(curU.id).rubric);
      if (cb.checked) set.add(i); else set.delete(i);
      const arr = [...set].sort((a, b) => a - b);
      const autoSt = arr.length === curU.rubric.length ? 'mastered' : getItem(curU.id).status;
      updateItem(curU.id, { rubric: arr, status: autoSt });
      if (arr.length === curU.rubric.length) showToast('采分点全中，已自动标记为已吃透');
      renderStudyView();
    }));
    root.querySelector('#open-linked-lab')?.addEventListener('click', () => switchView('lab', { labTab: curU.lab }));
    let noteTimer = null;
    root.querySelector('#study-note-input').addEventListener('input', e => {
      clearTimeout(noteTimer);
      noteTimer = setTimeout(() => updateItem(curU.id, { note: e.target.value }), 350);
    });
    root.querySelectorAll('[data-set-status]').forEach(btn => btn.addEventListener('click', () => {
      const v = btn.dataset.setStatus;
      updateItem(curU.id, { status: v });
      showToast(v === 'mastered' ? '已标为吃透' : v === 'fuzzy' ? '已加入模糊二刷' : '已重置');
      renderStudyView();
    }));
    root.querySelector('#btn-prev-u').addEventListener('click', () => { if (prevU) switchView('study', { studyId: prevU.id }); });
    root.querySelector('#btn-next-u').addEventListener('click', () => { if (nextU) switchView('study', { studyId: nextU.id }); });
    root.querySelector('.sb-item.is-current')?.scrollIntoView({ block: 'nearest' });
  }

  // ================= VIEW 3: CALCULATION CLASSROOMS =================
  const DIVISOR_MAP = { 50: 195, 55: 170, 60: 139 };

  function buildPensionVariant(lv) {
    if (lv === 1) {
      return {
        lv: 1, title: 'Lv1 · 原题标准型（郭先生）',
        prompt: '郭先生 <strong>30 岁</strong>参加工作，预计 <strong>60 岁</strong>退休（计发月数 139）。平均月缴费基数 <strong>5,000 元</strong>，退休时上年度月社平工资 <strong>20,000 元</strong>（暂不计利息）。求月领基本养老金。',
        startAge: 30, retireAge: 60, years: 30, divisor: 139,
        avgWage: 20000, indexedWage: 5000, baseWage: 5000, givenAcct: null, indexVal: null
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
        prompt: `某${pick.gender} <strong>${pick.startAge} 岁</strong>参加工作，<strong>${pick.retireAge} 岁</strong>退休（50岁=195 / 55岁=170 / 60岁=139）。平均月缴费基数 <strong>${fmtMoney(baseWage)} 元</strong>，退休时上年度月社平工资 <strong>${fmtMoney(avgWage)} 元</strong>（暂不计利息）。`,
        startAge: pick.startAge, retireAge: pick.retireAge, years, divisor: pick.divisor,
        avgWage, indexedWage: baseWage, baseWage, givenAcct: null, indexVal: null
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
        lv: 3, title: 'Lv3 · 给“缴费指数”+ 直接给“储存额”',
        prompt: `某职工累计缴费 <strong>${years} 年</strong>，<strong>${retireAge} 岁</strong>退休。历年平均缴费工资指数为 <strong>${indexVal}</strong>，退休时上年度月社平工资 <strong>${fmtMoney(avgWage)} 元</strong>，退休时个人账户累计储存额（含本息）为 <strong>${fmtMoney(givenAcct)} 元</strong>。求月领基本养老金。`,
        startAge: retireAge - years, retireAge, years, divisor,
        avgWage, indexedWage, baseWage: indexedWage, givenAcct, indexVal
      };
    }
    const years = [25, 30][Math.floor(Math.random() * 2)];
    const avgWage = [10000, 12000, 15000][Math.floor(Math.random() * 3)];
    const actualWage = Math.round(avgWage * 0.45);
    const floorBase = Math.round(avgWage * 0.60);
    return {
      lv: 4, title: 'Lv4 · 实务 60% 缴费基数下限变式',
      prompt: `某职工累计缴费 <strong>${years} 年</strong>，<strong>60 岁</strong>退休。退休时上年度月社平工资 <strong>${fmtMoney(avgWage)} 元</strong>；实发月薪长期仅 <strong>${fmtMoney(actualWage)} 元</strong>（低于社平 60%），按规定<strong>须按社平 60% 下限核定缴费基数</strong>（暂不计利息）。求月领基本养老金。`,
      startAge: 60 - years, retireAge: 60, years, divisor: 139,
      avgWage, indexedWage: floorBase, baseWage: floorBase, actualWage, givenAcct: null, indexVal: 0.6
    };
  }

  function solvePensionProblem(p) {
    const basic = ((p.avgWage + p.indexedWage) / 2) * p.years * 0.01;
    const acctTotal = p.givenAcct !== null ? p.givenAcct : p.baseWage * 0.08 * 12 * p.years;
    const acctMonthly = acctTotal / p.divisor;
    return { years: p.years, divisor: p.divisor, indexedWage: p.indexedWage, basic, acctTotal, acctMonthly, total: basic + acctMonthly };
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
        total: 70000, outCat: 20000, classB: 0, classBRate: 0, baseDed: 1000, isSecond: false, cap: 40000, capMode: 'textbook',
        prompt: '职工在三甲医院<strong>首次住院</strong>，总费用 <strong>70,000 元</strong>，其中目录外 <strong>20,000 元</strong>。三甲起付线 1,000 元（年内二次减半），封顶线 40,000 元；1,000–3,000 自费 30%，3,000–10,000 自费 20%，10,000–40,000 自费 10%。按教材费用封顶口径求总自费。'
      };
    }
    if (lv === 2) {
      const hosp = Math.random() < 0.5 ? { name: '三甲医院', ded: 1000 } : { name: '二级医院', ded: 800 };
      const outCat = [10000, 15000, 20000][Math.floor(Math.random() * 3)];
      const inCat = [45000, 50000, 55000][Math.floor(Math.random() * 3)];
      return {
        lv: 2, title: `Lv2 · 年内二次住院起付线减半（${hosp.name}）`,
        total: outCat + inCat, outCat, classB: 0, classBRate: 0, baseDed: hosp.ded, isSecond: true, cap: 40000, capMode: 'textbook',
        prompt: `职工本年内<strong>第二次住院</strong>（${hosp.name}，首次起付线 ${hosp.ded} 元，二次减半），总费用 <strong>${fmtMoney(outCat + inCat)} 元</strong>，目录外 <strong>${fmtMoney(outCat)} 元</strong>。封顶线 40,000 元；起付线–3,000 自费 30%，3,000–10,000 自费 20%，10,000–40,000 自费 10%。按教材费用封顶口径求总自费。`
      };
    }
    if (lv === 3) {
      const outCat = [4000, 6000, 8000][Math.floor(Math.random() * 3)];
      const inCat = [8000, 15000, 24000][Math.floor(Math.random() * 3)];
      return {
        lv: 3, title: 'Lv3 · 未触及 40,000 封顶线（中途截断）',
        total: outCat + inCat, outCat, classB: 0, classBRate: 0, baseDed: 1000, isSecond: false, cap: 40000, capMode: 'textbook',
        prompt: `职工在三甲医院首次住院，总费用 <strong>${fmtMoney(outCat + inCat)} 元</strong>，目录外 <strong>${fmtMoney(outCat)} 元</strong>。起付线 1,000 元，封顶线 40,000 元；1,000–3,000 自费 30%，3,000–10,000 自费 20%，10,000–40,000 自费 10%。注意核查是否触及封顶线。`
      };
    }
    if (lv === 4) {
      const outCat = 10000, classB = [10000, 20000][Math.floor(Math.random() * 2)], classA = [35000, 40000][Math.floor(Math.random() * 2)];
      return {
        lv: 4, title: 'Lv4 · 乙类药品先行自付 10%',
        total: outCat + classB + classA, outCat, classB, classBRate: 0.10, baseDed: 1000, isSecond: false, cap: 40000, capMode: 'textbook',
        prompt: `职工三甲首次住院共花费 <strong>${fmtMoney(outCat + classB + classA)} 元</strong>：丙类目录外 <strong>${fmtMoney(outCat)} 元</strong>，<strong>乙类药品 ${fmtMoney(classB)} 元（须先自付 10%，其余 90% 并入目录内）</strong>，其余甲类 ${fmtMoney(classA)} 元。起付 1,000、封顶 40,000，分段比例 30%/20%/10%。`
      };
    }
    const outCat = [15000, 20000][Math.floor(Math.random() * 2)], inCat = [50000, 60000][Math.floor(Math.random() * 2)];
    return {
      lv: 5, title: 'Lv5 · 实务统筹最高支付限额 40,000 口径',
      total: outCat + inCat, outCat, classB: 0, classBRate: 0, baseDed: 1000, isSecond: false, cap: 40000, capMode: 'real',
      prompt: `职工三甲首次住院总花费 <strong>${fmtMoney(outCat + inCat)} 元</strong>，目录外 <strong>${fmtMoney(outCat)} 元</strong>。起付 1,000，1,000–3,000 自费 30%、3,000–10,000 自费 20%、10,000 以上自费 10%；<strong>规定封顶线 40,000 元指“统筹基金累计最高支付 40,000 元”</strong>，求总自费。`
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
    const seg1Self = seg1Amt * 0.30, seg2Self = seg2Amt * 0.20, seg3Self = seg3Amt * 0.10;
    const segSelf = seg1Self + seg2Self + seg3Self;
    const segPool = seg1Amt * 0.70 + seg2Amt * 0.80 + seg3Amt * 0.90;
    const overCap = Math.max(0, inCat - cap);
    const totalSelfTextbook = directSelf + ded + segSelf + overCap;
    const extraPoolActual = Math.min(Math.max(0, cap - segPool), overCap * 0.90);
    const totalPoolReal = segPool + extraPoolActual;
    return {
      classBSelf, directSelf, inCat, ded, seg1Self, seg2Self, seg3Self, segSelf, segPool,
      overCap, totalSelfTextbook, totalPoolTextbook: segPool,
      extraPoolActual, overSelfReal: overCap - extraPoolActual, totalPoolReal, totalSelfReal: m.total - totalPoolReal
    };
  }

  function renderLabView() {
    if (!ui.pensionProblem) ui.pensionProblem = buildPensionVariant(ui.pensionLv);
    if (!ui.medicalProblem) ui.medicalProblem = buildMedicalVariant(ui.medicalLv);

    const root = document.getElementById('view-lab');
    root.innerHTML = `
      <div class="sub-nav">
        <div class="seg" role="tablist">
          <button type="button" class="seg-item ${ui.labTab === 'pension' ? 'is-active' : ''}" data-lab="pension">养老金通法（${state.labs.pensionLevels.length}/4）</button>
          <button type="button" class="seg-item ${ui.labTab === 'medical' ? 'is-active' : ''}" data-lab="medical">医保自费通法（${state.labs.medicalLevels.length}/5）</button>
          <button type="button" class="seg-item ${ui.labTab === 'aaron' ? 'is-active' : ''}" data-lab="aaron">艾伦条件模拟</button>
        </div>
      </div>
      <div id="lab-body"></div>
    `;

    root.querySelectorAll('[data-lab]').forEach(btn => btn.addEventListener('click', () => { ui.labTab = btn.dataset.lab; renderLabView(); }));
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
      <details class="surface guide-box" open>
        <summary>万能 4 步养老金计算通法（点击收起 / 展开）</summary>
        <div class="guide-grid">
          <div class="guide-step"><strong>1. 定年限 N 与计发月数</strong>退休年龄 − 参保年龄；记死 50岁=195、55岁=170、60岁=139。</div>
          <div class="guide-step"><strong>2. 算指数化月工资</strong>直接给基数就代入；给指数 I 则 <code>社平 × I</code>；低于下限按 <code>社平 × 60%</code>。</div>
          <div class="guide-step"><strong>3. 算基础养老金</strong><code>(社平 + 指数化) ÷ 2 × N × 1%</code>，切忌漏 ÷2 或 ×1%。</div>
          <div class="guide-step"><strong>4. 算个人账户养老金</strong>已知储存额直接除计发月数；否则 <code>基数 × 8% × 12 × N ÷ 计发月数</code>。</div>
        </div>
      </details>

      <div class="lab-grid">
        <section class="surface lab-panel">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
            <h2>${esc(p.title)}</h2>
            <button type="button" class="btn" id="pq-new" style="min-height:30px;font-size:12.5px">本档换新题</button>
          </div>
          <div class="lv-row">
            ${[[1, 'Lv1 原题'], [2, 'Lv2 改50/55岁'], [3, 'Lv3 指数/储存额'], [4, 'Lv4 60%下限']].map(([lv, l]) =>
              `<button type="button" class="lv-pill ${ui.pensionLv === lv ? 'is-active' : ''}" data-p-lv="${lv}">${state.labs.pensionLevels.includes(lv) ? '✓ ' : ''}${l}</button>`
            ).join('')}
          </div>
          <div class="prompt-strip">${p.prompt}</div>
          <div class="quiz-fields">
            <div class="quiz-field" data-pf="indexedWage">
              <label>1. 本人指数化月工资（元）<small>${p.lv === 3 ? '退休社平 × 平均缴费指数' : p.lv === 4 ? '按社平 60% 下限核定' : '按题干给定月基数'}</small></label>
              <input type="number" step="0.01" class="input" id="in-p-indexedWage" placeholder="填数值">
              <div class="quiz-fb" id="fb-p-indexedWage"></div>
            </div>
            <div class="quiz-field" data-pf="basic">
              <label>2. 基础养老金（元/月）<small>(社平 + 指数化) ÷ 2 × ${p.years} × 1%</small></label>
              <input type="number" step="0.01" class="input" id="in-p-basic" placeholder="保留2位">
              <div class="quiz-fb" id="fb-p-basic"></div>
            </div>
            <div class="quiz-field" data-pf="acctTotal">
              <label>3. 个人账户储存额（元）<small>${p.givenAcct !== null ? '题干已直接给出' : `核定基数 × 8% × 12 × ${p.years}`}</small></label>
              <input type="number" step="0.01" class="input" id="in-p-acctTotal" placeholder="填数值">
              <div class="quiz-fb" id="fb-p-acctTotal"></div>
            </div>
            <div class="quiz-field" data-pf="acctMonthly">
              <label>4. 个人账户养老金（元/月）<small>储存额 ÷ ${p.retireAge}岁计发月数</small></label>
              <input type="number" step="0.01" class="input" id="in-p-acctMonthly" placeholder="保留2位">
              <div class="quiz-fb" id="fb-p-acctMonthly"></div>
            </div>
            <div class="quiz-field" data-pf="total">
              <label>5. 月领基本养老金合计（元/月）<small>基础养老金 + 个人账户养老金</small></label>
              <input type="number" step="0.01" class="input" id="in-p-total" placeholder="保留2位">
              <div class="quiz-fb" id="fb-p-total"></div>
            </div>
          </div>
          <div class="row-inline mt-md">
            <button type="button" class="btn btn-primary" id="pq-check">核对并诊断错因</button>
            <button type="button" class="btn" id="pq-fill">填入标准过程</button>
          </div>
          <p class="status-note mt-sm" id="pq-summary"></p>
        </section>

        <section class="surface lab-panel">
          <h2>调参沙盘：直观理解公平与效率</h2>
          <div class="slider-list">
            <div class="slider-row"><label><span>参保年龄</span><strong>${sb.startAge} 岁（缴费 ${sbRes.years} 年）</strong></label><input type="range" id="sb-start" min="20" max="45" step="1" value="${sb.startAge}"></div>
            <div class="slider-row">
              <label><span>退休年龄（计发月数）</span><strong>${sb.retireAge} 岁（${sbRes.divisor} 月）</strong></label>
              <div class="seg" style="width:100%;display:grid;grid-template-columns:repeat(3,1fr)">
                ${[50, 55, 60].map(a => `<button type="button" class="seg-item ${sb.retireAge === a ? 'is-active' : ''}" data-sb-age="${a}">${a}岁 (${DIVISOR_MAP[a]})</button>`).join('')}
              </div>
            </div>
            <div class="slider-row"><label><span>本人月均缴费基数</span><strong>${fmtMoney(sb.baseWage)} 元</strong></label><input type="range" id="sb-base" min="3000" max="30000" step="500" value="${sb.baseWage}"></div>
            <div class="slider-row"><label><span>退休上年度月社平工资</span><strong>${fmtMoney(sb.avgWage)} 元</strong></label><input type="range" id="sb-avg" min="6000" max="30000" step="1000" value="${sb.avgWage}"></div>
            <div class="slider-row"><label><span>模拟个人账户记账利率</span><strong>${sb.rate.toFixed(1)}%</strong></label><input type="range" id="sb-rate" min="0" max="6" step="0.5" value="${sb.rate}"></div>
          </div>
          <dl class="kpi-3">
            <div class="kpi-box"><dt>基础养老金</dt><dd>${fmtMoney(sbRes.basic, 0)}</dd></div>
            <div class="kpi-box"><dt>个人账户</dt><dd>${fmtMoney(sbRes.acctMonthly, 2)}</dd></div>
            <div class="kpi-box is-hi"><dt>月领合计</dt><dd>${fmtMoney(sbRes.total, 2)}</dd></div>
          </dl>
          <div class="bar-stack">
            <div class="bar-seg" style="width:${basicPct}%;background:#1e3a5f">基础 ${basicPct}%</div>
            <div class="bar-seg" style="width:${100 - basicPct}%;background:#9a5b13">个账 ${100 - basicPct}%</div>
          </div>
          <p class="muted" style="font-size:12.5px">自身替代率 <strong>${((sbRes.total / sb.baseWage) * 100).toFixed(1)}%</strong> · 社平替代率 <strong>${((sbRes.total / sb.avgWage) * 100).toFixed(1)}%</strong></p>
        </section>
      </div>
    `;

    container.querySelectorAll('[data-p-lv]').forEach(b => b.addEventListener('click', () => { ui.pensionLv = Number(b.dataset.pLv); ui.pensionProblem = buildPensionVariant(ui.pensionLv); renderLabView(); }));
    container.querySelector('#pq-new').addEventListener('click', () => { ui.pensionProblem = buildPensionVariant(ui.pensionLv); renderLabView(); });

    function diagnose(key, val) {
      if (Number.isNaN(val)) return '请先填入数值。';
      if (key === 'indexedWage') {
        if (p.lv === 3 && Math.abs(val - p.indexVal) < 0.01) return '填的是指数本身，指数化工资 = 退休社平 × 缴费指数。';
        if (p.lv === 4 && Math.abs(val - p.actualWage) < 1) return '低于社平 60%，须按社平 × 60% 核定下限基数。';
      }
      if (key === 'basic') {
        if (Math.abs(val - ans.basic * 2) < 1) return '典型错误：忘了除以 2（需取算术平均值）。';
        if (Math.abs(val - ans.basic * 100) < 10) return '典型错误：忘了乘 1%。';
      }
      if (key === 'acctTotal' && p.givenAcct === null) {
        if (Math.abs(val - p.baseWage * 0.11 * 12 * p.years) < 10) return '典型错误：错用了 1997 年旧比例 11%，应为 8%（国发〔2005〕38 号）。';
        if (Math.abs(val - p.baseWage * 0.08 * p.years) < 10) return '典型错误：漏乘了每年 12 个月。';
      }
      if (key === 'acctMonthly') {
        for (const [age, div] of Object.entries(DIVISOR_MAP)) {
          if (Number(age) !== p.retireAge && Math.abs(val - ans.acctTotal / div) < 1) return `典型错误：错用了 ${age} 岁计发月数（${div}），本题 ${p.retireAge} 岁应除以 ${p.divisor}。`;
        }
      }
      return '';
    }

    function grade(fillOnly = false) {
      const checks = [
        ['indexedWage', ans.indexedWage, 0.5, `${fmtMoney(ans.indexedWage)} 元`],
        ['basic', ans.basic, 0.15, `(${fmtMoney(p.avgWage)} + ${fmtMoney(ans.indexedWage)}) ÷ 2 × ${p.years} × 1% = ${ans.basic.toFixed(2)}`],
        ['acctTotal', ans.acctTotal, 1, p.givenAcct !== null ? `题干给定 ${fmtMoney(ans.acctTotal)}` : `${fmtMoney(p.baseWage)} × 8% × 12 × ${p.years} = ${fmtMoney(ans.acctTotal)}`],
        ['acctMonthly', ans.acctMonthly, 0.15, `${fmtMoney(ans.acctTotal)} ÷ ${p.divisor} ≈ ${ans.acctMonthly.toFixed(2)}`],
        ['total', ans.total, 0.2, `${ans.basic.toFixed(2)} + ${ans.acctMonthly.toFixed(2)} = ${ans.total.toFixed(2)} 元/月`]
      ];
      let allOk = true;
      for (const [k, exp, tol, form] of checks) {
        const inp = container.querySelector(`#in-p-${k}`);
        const fb = container.querySelector(`#fb-p-${k}`);
        const box = container.querySelector(`.quiz-field[data-pf="${k}"]`);
        if (fillOnly) inp.value = Number(exp.toFixed(2));
        const val = parseFloat(inp.value);
        const ok = !Number.isNaN(val) && Math.abs(val - exp) <= tol;
        box.classList.toggle('is-ok', ok);
        box.classList.toggle('is-bad', !ok);
        if (ok) fb.innerHTML = `✓ ${form}`;
        else {
          const d = diagnose(k, val);
          fb.innerHTML = `✗ 应为 ${exp.toFixed(k === 'acctTotal' || k === 'indexedWage' ? 0 : 2)}（${form}）${d ? `<span class="diag-tip">${d}</span>` : ''}`;
          allOk = false;
        }
      }
      const sum = container.querySelector('#pq-summary');
      if (allOk && !fillOnly) {
        if (!state.labs.pensionLevels.includes(p.lv)) { state.labs.pensionLevels.push(p.lv); saveState(); }
        sum.innerHTML = `<strong style="color:var(--ok)">${esc(p.title)} 通关！可切换下一档继续练。</strong>`;
        showToast(`养老金 Lv${p.lv} 通关`);
      } else if (fillOnly) {
        sum.textContent = '已填入标准过程，点「本档换新题」独立重算一遍。';
      } else {
        sum.innerHTML = `<strong style="color:var(--focus)">有步骤算偏，请对照上方错因诊断修正。</strong>`;
      }
      notifyParentHeight();
    }

    container.querySelector('#pq-check').addEventListener('click', () => grade(false));
    container.querySelector('#pq-fill').addEventListener('click', () => grade(true));
    container.querySelector('#sb-start').addEventListener('input', e => { ui.pensionSandbox.startAge = Math.min(Number(e.target.value), ui.pensionSandbox.retireAge - 15); renderPensionClassroom(container); });
    container.querySelectorAll('[data-sb-age]').forEach(b => b.addEventListener('click', () => {
      ui.pensionSandbox.retireAge = Number(b.dataset.sbAge);
      if (ui.pensionSandbox.startAge > ui.pensionSandbox.retireAge - 15) ui.pensionSandbox.startAge = ui.pensionSandbox.retireAge - 15;
      renderPensionClassroom(container);
    }));
    container.querySelector('#sb-base').addEventListener('input', e => { ui.pensionSandbox.baseWage = Number(e.target.value); renderPensionClassroom(container); });
    container.querySelector('#sb-avg').addEventListener('input', e => { ui.pensionSandbox.avgWage = Number(e.target.value); renderPensionClassroom(container); });
    container.querySelector('#sb-rate').addEventListener('input', e => { ui.pensionSandbox.rate = Number(e.target.value); renderPensionClassroom(container); });
  }

  function renderMedicalClassroom(container) {
    const m = ui.medicalProblem;
    const ans = solveMedicalObj(m);
    const isReal = m.capMode === 'real';
    const expOver = isReal ? ans.overSelfReal : ans.overCap;
    const expTotal = isReal ? ans.totalSelfReal : ans.totalSelfTextbook;

    const sb = ui.medicalSandbox;
    const sbRes = solveMedicalObj(sb);
    const isRealSb = sb.mode === 'real';
    const selfFinal = isRealSb ? sbRes.totalSelfReal : sbRes.totalSelfTextbook;
    const poolFinal = isRealSb ? sbRes.totalPoolReal : sbRes.totalPoolTextbook;
    const overSelfSb = isRealSb ? sbRes.overSelfReal : sbRes.overCap;
    const pct = v => (sb.total > 0 ? Math.max(0, (v / sb.total) * 100).toFixed(1) : 0);

    container.innerHTML = `
      <details class="surface guide-box" open>
        <summary>万能「四刀切蛋糕」医保住院自费通法（点击收起 / 展开）</summary>
        <div class="guide-grid">
          <div class="guide-step"><strong>1. 先踢目录外 + 乙类先自付</strong>目录外 100% 自费；有乙类先自付比例先踢掉，<strong>切忌拿总费用直接减封顶线</strong>。</div>
          <div class="guide-step"><strong>2. 目录内切起付线</strong>看清医院等级及是否二次住院减半；减半后第一段宽度同步拉宽为 <code>500~3,000</code>。</div>
          <div class="guide-step"><strong>3. 中间阶梯分段算自付</strong>按目录内实际落入各段金额乘自付比，未触及的段金额为 0。</div>
          <div class="guide-step"><strong>4. 判封顶双口径</strong>教材口径超 4 万目录内全自费；实务口径统筹累计付满 4 万封顶，余下自费。</div>
        </div>
      </details>

      <div class="lab-grid">
        <section class="surface lab-panel">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
            <h2>${esc(m.title)}</h2>
            <button type="button" class="btn" id="mq-new" style="min-height:30px;font-size:12.5px">本档换新题</button>
          </div>
          <div class="lv-row">
            ${[[1, 'Lv1 原题'], [2, 'Lv2 二次住院'], [3, 'Lv3 未达封顶'], [4, 'Lv4 乙类先自付'], [5, 'Lv5 统筹上限']].map(([lv, l]) =>
              `<button type="button" class="lv-pill ${ui.medicalLv === lv ? 'is-active' : ''}" data-m-lv="${lv}">${state.labs.medicalLevels.includes(lv) ? '✓ ' : ''}${l}</button>`
            ).join('')}
          </div>
          <div class="prompt-strip">${m.prompt}</div>
          <div class="quiz-fields">
            <div class="quiz-field" data-mf="inCat">
              <label>1. 目录内合规费用（元）<small>${m.classB ? '总费用 − 目录外 − 乙类先自付' : '总费用 − 目录外全自费'}</small></label>
              <input type="number" class="input" id="in-m-inCat" placeholder="先切第一刀">
              <div class="quiz-fb" id="fb-m-inCat"></div>
            </div>
            <div class="quiz-field" data-mf="ded">
              <label>2. 起付线以下自费（元）<small>${m.isSecond ? '二次住院减半' : `首次标准 ${m.baseDed} 元`}</small></label>
              <input type="number" class="input" id="in-m-ded" placeholder="填起付线">
              <div class="quiz-fb" id="fb-m-ded"></div>
            </div>
            <div class="quiz-field" data-mf="segSelf">
              <label>3. 分段共付个人自费（元）<small>30% / 20% / 10% 三段相加</small></label>
              <input type="number" class="input" id="in-m-segSelf" placeholder="三段小计">
              <div class="quiz-fb" id="fb-m-segSelf"></div>
            </div>
            <div class="quiz-field" data-mf="over">
              <label>4. 超 40,000 封顶段自付（元）<small>${isReal ? '统筹付满 4 万封顶后剩余部分' : '目录内超 4 万部分（未超填 0）'}</small></label>
              <input type="number" class="input" id="in-m-over" placeholder="未超填 0">
              <div class="quiz-fb" id="fb-m-over"></div>
            </div>
            <div class="quiz-field" data-mf="totalSelf">
              <label>5. 个人最终总自费（元）<small>各项自费总和</small></label>
              <input type="number" class="input" id="in-m-totalSelf" placeholder="总自费">
              <div class="quiz-fb" id="fb-m-totalSelf"></div>
            </div>
          </div>
          <div class="row-inline mt-md">
            <button type="button" class="btn btn-primary" id="mq-check">核对并诊断错因</button>
            <button type="button" class="btn" id="mq-fill">填入标准过程</button>
          </div>
          <p class="status-note mt-sm" id="mq-summary"></p>
        </section>

        <section class="surface lab-panel">
          <h2>费用拆解瀑布图与双口径对照</h2>
          <div class="seg mt-sm" style="width:100%;display:grid;grid-template-columns:1fr 1fr">
            <button type="button" class="seg-item ${sb.mode === 'textbook' ? 'is-active' : ''}" data-m-mode="textbook">教材费用封顶（36,000）</button>
            <button type="button" class="seg-item ${sb.mode === 'real' ? 'is-active' : ''}" data-m-mode="real">实务统筹上限（30,000）</button>
          </div>
          <div class="slider-list">
            <div class="slider-row"><label><span>住院总费用</span><strong>${fmtMoney(sb.total)} 元</strong></label><input type="range" id="msb-total" min="15000" max="120000" step="5000" value="${sb.total}"></div>
            <div class="slider-row"><label><span>其中目录外全自费</span><strong>${fmtMoney(sb.outCat)} 元</strong></label><input type="range" id="msb-out" min="0" max="${Math.max(0, sb.total - 5000)}" step="5000" value="${Math.min(sb.outCat, Math.max(0, sb.total - 5000))}"></div>
            <label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;cursor:pointer">
              <input type="checkbox" id="msb-second" ${sb.isSecond ? 'checked' : ''} style="width:15px;height:15px;accent-color:var(--primary)">
              年内第二次住院（起付线减半：1,000 → 500）
            </label>
          </div>
          <dl class="kpi-3">
            <div class="kpi-box is-hi"><dt>个人总自费</dt><dd>${fmtMoney(selfFinal)}</dd></div>
            <div class="kpi-box"><dt>统筹支付</dt><dd>${fmtMoney(poolFinal)}</dd></div>
            <div class="kpi-box"><dt>自费占比</dt><dd>${pct(selfFinal)}%</dd></div>
          </dl>
          <div class="bar-stack">
            <div class="bar-seg" style="width:${pct(sb.outCat)}%;background:#b83227">目录外</div>
            <div class="bar-seg" style="width:${pct(sbRes.ded + sbRes.segSelf)}%;background:#c27803">共付</div>
            <div class="bar-seg" style="width:${pct(overSelfSb)}%;background:#6b46c1">超封顶</div>
            <div class="bar-seg" style="width:${pct(poolFinal)}%;background:#1f6f50">报销 ${pct(poolFinal)}%</div>
          </div>
          <div class="legend-row">
            <span><i class="legend-dot" style="background:#b83227"></i>目录外 ${fmtMoney(sb.outCat)}</span>
            <span><i class="legend-dot" style="background:#c27803"></i>起付 ${fmtMoney(sbRes.ded)} + 分段 ${fmtMoney(sbRes.segSelf)}</span>
            <span><i class="legend-dot" style="background:#6b46c1"></i>超封顶 ${fmtMoney(overSelfSb)}</span>
            <span><i class="legend-dot" style="background:#1f6f50"></i>统筹 ${fmtMoney(poolFinal)}</span>
          </div>
        </section>
      </div>
    `;

    container.querySelectorAll('[data-m-lv]').forEach(b => b.addEventListener('click', () => { ui.medicalLv = Number(b.dataset.mLv); ui.medicalProblem = buildMedicalVariant(ui.medicalLv); renderLabView(); }));
    container.querySelector('#mq-new').addEventListener('click', () => { ui.medicalProblem = buildMedicalVariant(ui.medicalLv); renderLabView(); });

    function diagnose(k, val) {
      if (Number.isNaN(val)) return '请先填入数值。';
      if (k === 'inCat' && m.classB > 0 && Math.abs(val - (m.total - m.outCat)) < 1) return `忘了先扣乙类先行自付 ${fmtMoney(ans.classBSelf)} 元。`;
      if (k === 'ded' && m.isSecond && Math.abs(val - m.baseDed) < 1) return `年内第二次住院起付线减半为 ${m.baseDed / 2} 元。`;
      if (k === 'segSelf' && m.isSecond) {
        const wrong = Math.max(0, Math.min(ans.inCat, 3000) - m.baseDed) * 0.30 + ans.seg2Self + ans.seg3Self;
        if (Math.abs(val - wrong) < 1) return `起付线减半为 ${ans.ded} 后，第一段（30%）同步拉宽为 ${ans.ded}~3,000。`;
      }
      if (k === 'over' && Math.abs(val - Math.max(0, m.total - 40000)) < 1 && m.outCat > 0) return `头号陷阱：你拿总费用 ${fmtMoney(m.total)} 直接减 40,000，重复扣了目录外！必须用目录内 ${fmtMoney(ans.inCat)} 减 40,000。`;
      if (k === 'over' && isReal && Math.abs(val - ans.overCap) < 1) return `本档为实务统筹上限口径：前段统筹仅付 ${fmtMoney(ans.segPool)}，距 4 万上限还有 ${fmtMoney(40000 - ans.segPool)} 额度继续报销。`;
      return '';
    }

    function grade(fillOnly = false) {
      const checks = [
        ['inCat', ans.inCat, `${fmtMoney(ans.inCat)} 元`],
        ['ded', ans.ded, `${ans.ded} 元`],
        ['segSelf', ans.segSelf, `${fmtMoney(ans.seg1Self)} + ${fmtMoney(ans.seg2Self)} + ${fmtMoney(ans.seg3Self)} = ${fmtMoney(ans.segSelf)}`],
        ['over', expOver, isReal ? `补付 ${fmtMoney(ans.extraPoolActual)} 达4万封顶，个人付 ${fmtMoney(ans.overSelfReal)}` : `max(0, ${fmtMoney(ans.inCat)} − 40,000) = ${fmtMoney(ans.overCap)}`],
        ['totalSelf', expTotal, `${fmtMoney(expTotal)} 元`]
      ];
      let allOk = true;
      for (const [k, exp, form] of checks) {
        const inp = container.querySelector(`#in-m-${k}`);
        const fb = container.querySelector(`#fb-m-${k}`);
        const box = container.querySelector(`.quiz-field[data-mf="${k}"]`);
        if (fillOnly) inp.value = exp;
        const val = parseFloat(inp.value);
        const ok = !Number.isNaN(val) && Math.abs(val - exp) < 0.5;
        box.classList.toggle('is-ok', ok);
        box.classList.toggle('is-bad', !ok);
        if (ok) fb.innerHTML = `✓ ${form}`;
        else {
          const d = diagnose(k, val);
          fb.innerHTML = `✗ 应为 ${fmtMoney(exp)}（${form}）${d ? `<span class="diag-tip">${d}</span>` : ''}`;
          allOk = false;
        }
      }
      const sum = container.querySelector('#mq-summary');
      if (allOk && !fillOnly) {
        if (!state.labs.medicalLevels.includes(m.lv)) { state.labs.medicalLevels.push(m.lv); saveState(); }
        sum.innerHTML = `<strong style="color:var(--ok)">${esc(m.title)} 通关！继续冲下一档。</strong>`;
        showToast(`医保计算 Lv${m.lv} 通关`);
      } else if (fillOnly) {
        sum.textContent = '已填入标准过程，点「本档换新题」独立重算一遍。';
      } else {
        sum.innerHTML = `<strong style="color:var(--focus)">有步骤算偏，请查看红字诊断。</strong>`;
      }
      notifyParentHeight();
    }

    container.querySelector('#mq-check').addEventListener('click', () => grade(false));
    container.querySelector('#mq-fill').addEventListener('click', () => grade(true));
    container.querySelectorAll('[data-m-mode]').forEach(b => b.addEventListener('click', () => { ui.medicalSandbox.mode = b.dataset.mMode; renderMedicalClassroom(container); }));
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
    const cls = diff > 0.05 ? 'is-payg' : diff < -0.05 ? 'is-fund' : 'is-tie';
    const title = diff > 0.05
      ? `现收现付制（PAYG）占优：g + n (${gn}%) > r (${a.r.toFixed(1)}%)`
      : diff < -0.05
      ? `完全积累基金制（FDC）占优：g + n (${gn}%) < r (${a.r.toFixed(1)}%)`
      : `两种模式长期效率持平：g + n (${gn}%) = r (${a.r.toFixed(1)}%)`;
    const desc = diff > 0.05
      ? '人口较年轻且实际工资高增长，代际“生物收益率”跑赢资本回报率，采用现收现付可实现帕累托改进。'
      : diff < -0.05
      ? '少子老龄化压低劳动力增速 n，资本市场回报率 r 超过 g+n，成为全球转向多支柱基金积累制的核心经济学依据。'
      : '长期回报率相等，决策更多取决于转轨债务与公平偏好。';

    container.innerHTML = `
      <section class="surface lab-panel" style="max-width:780px">
        <h2>艾伦条件（Aaron Condition, 1966）动态模拟器</h2>
        <div class="row-inline mt-sm">
          <button type="button" class="btn" data-preset="boom">战后年轻高增长</button>
          <button type="button" class="btn" data-preset="aging">当下深度老龄化</button>
          <button type="button" class="btn" data-preset="tie">临界均衡点</button>
        </div>
        <div class="slider-list">
          <div class="slider-row"><label><span>实际工资年增速 <i>g</i></span><strong>${a.g.toFixed(1)}%</strong></label><input type="range" id="aaron-g" min="-2" max="10" step="0.5" value="${a.g}"></div>
          <div class="slider-row"><label><span>人口 / 劳动力增速 <i>n</i></span><strong>${a.n.toFixed(1)}%</strong></label><input type="range" id="aaron-n" min="-3" max="5" step="0.5" value="${a.n}"></div>
          <div class="slider-row"><label><span>资本市场实际回报率 <i>r</i></span><strong>${a.r.toFixed(1)}%</strong></label><input type="range" id="aaron-r" min="0" max="10" step="0.5" value="${a.r}"></div>
        </div>
        <dl class="kpi-3">
          <div class="kpi-box"><dt>现收现付 (g + n)</dt><dd>${gn.toFixed(1)}%</dd></div>
          <div class="kpi-box"><dt>基金制 (r)</dt><dd>${a.r.toFixed(1)}%</dd></div>
          <div class="kpi-box is-hi"><dt>差值</dt><dd>${diff > 0 ? '+' : ''}${diff.toFixed(1)}%</dd></div>
        </dl>
        <div class="verdict-box ${cls}"><strong>${title}</strong><p class="mt-sm" style="font-size:13.8px">${desc}</p></div>
      </section>
    `;
    container.querySelectorAll('[data-preset]').forEach(b => b.addEventListener('click', () => {
      const p = b.dataset.preset;
      ui.aaron = p === 'boom' ? { g: 5.5, n: 2.0, r: 4.0 } : p === 'aging' ? { g: 3.0, n: -1.0, r: 5.5 } : { g: 4.0, n: 1.0, r: 5.0 };
      renderAaronLab(container);
    }));
    container.querySelector('#aaron-g').addEventListener('input', e => { ui.aaron.g = Number(e.target.value); renderAaronLab(container); });
    container.querySelector('#aaron-n').addEventListener('input', e => { ui.aaron.n = Number(e.target.value); renderAaronLab(container); });
    container.querySelector('#aaron-r').addEventListener('input', e => { ui.aaron.r = Number(e.target.value); renderAaronLab(container); });
  }

  // ================= VIEW 4: FLASHCARDS =================
  function initFlashQueue() {
    let pool = [...UNITS];
    if (ui.flashPool === 'due') pool = activePoolUnits().filter(u => getItem(u.id).status !== 'mastered');
    else if (ui.flashPool === 'core') pool = UNITS.filter(u => u.tier === 'core');
    else if (ui.flashPool === 'theory') pool = UNITS.filter(u => u.isTheoryFinance);
    else if (ui.flashPool === 'fuzzy') pool = UNITS.filter(u => getItem(u.id).status === 'fuzzy');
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

    root.innerHTML = `
      <div class="flash-wrap">
        <div class="surface flash-bar">
          <div class="seg" role="group" aria-label="闪卡范围">
            ${[['due', '当前待攻克'], ['theory', '理论财务7'], ['core', '老师重点16'], ['fuzzy', '模糊'], ['all', '全部24']].map(([k, l]) =>
              `<button type="button" class="seg-item ${ui.flashPool === k ? 'is-active' : ''}" data-fpool="${k}">${l}</button>`
            ).join('')}
          </div>
          <div class="row-inline">
            <span class="muted" style="font-family:var(--mono);font-size:12.5px">${curU ? `${ui.flashIndex + 1} / ${ui.flashQueue.length}` : '已完成'}</span>
            <button type="button" class="btn btn-ghost" id="flash-shuffle" style="min-height:30px;font-size:12.5px">洗牌</button>
          </div>
        </div>

        ${!curU ? `
          <div class="surface flash-card" style="align-items:center;justify-content:center;text-align:center">
            <h2>当前闪卡池已清空</h2>
            <p class="muted">可切「全部 24」复盘，或进「计算通法」练变式大题。</p>
            <div class="row-inline">
              <button type="button" class="btn btn-primary" id="flash-all">刷全部 24 单元</button>
              <button type="button" class="btn" id="flash-lab">进入计算通法</button>
            </div>
          </div>
        ` : `
          <div class="surface flash-card">
            <div>
              <div class="row-inline" style="justify-content:space-between">
                <div class="row-inline">
                  <span class="badge badge-code">${esc(curU.code)}</span>
                  ${curU.isTheoryFinance ? '<span class="badge badge-theory">理论/财务</span>' : curU.tier === 'core' ? '<span class="badge badge-focus">老师重点</span>' : ''}
                  <span class="muted" style="font-size:12.5px">覆盖原题 ${curU.covers.join('、')}</span>
                </div>
                <button type="button" class="btn btn-ghost" id="flash-jump" style="min-height:28px;font-size:12.5px">精学页 ↗</button>
              </div>
              <h2 class="flash-title">${esc(curU.title)}</h2>
              <p class="muted mt-sm" style="font-size:13.5px">${curU.subQuestions.map(s => `【题${s.num}】${s.question}`).join(' ')}</p>
            </div>

            ${!ui.flashFlipped ? `
              <div style="display:flex;flex-direction:column;gap:12px">
                ${ui.flashShowHint ? `<div class="pitfall-line" style="margin:0;border-left-color:var(--primary);background:var(--primary-soft)"><strong style="color:var(--primary)">口诀提示：</strong>${esc(curU.mnemonic)}</div>` : ''}
                <div class="row-inline" style="justify-content:space-between">
                  <button type="button" class="btn btn-ghost" id="flash-hint">${ui.flashShowHint ? '隐藏口诀' : '偷看口诀'}</button>
                  <button type="button" class="btn btn-primary" id="flash-flip" style="padding:8px 24px">翻转核对答案（Space）</button>
                </div>
              </div>
            ` : `
              <div class="flash-back">
                <div class="takeaway-strip" style="margin-top:0">
                  <div class="takeaway-col"><h3>一句话本质</h3><p>${esc(curU.tldr)}</p></div>
                  <div class="takeaway-col"><h3>记忆口诀</h3><p><strong>${esc(curU.mnemonic)}</strong></p></div>
                </div>
                <div>
                  <strong style="font-size:13.5px">核心采分骨架</strong>
                  <ul style="margin:6px 0 0;padding-left:20px;font-size:13.8px">${curU.rubric.map(r => `<li style="margin-bottom:4px">${esc(r)}</li>`).join('')}</ul>
                </div>
                <div>
                  <button type="button" class="btn btn-ghost" id="flash-full" style="min-height:28px;font-size:12.5px">${ui.flashShowFull ? '收起完整答案 ▴' : '展开完整答案 ▾'}</button>
                  <div class="answer-body mt-sm" ${ui.flashShowFull ? '' : 'hidden'}>${curU.answerHtml}</div>
                </div>
                <div class="rate-grid">
                  <button type="button" class="rate-btn rate-1" data-rate="again">1 · 忘了<span>3 题后重现</span></button>
                  <button type="button" class="rate-btn rate-2" data-rate="fuzzy">2 · 模糊<span>标模糊二刷</span></button>
                  <button type="button" class="rate-btn rate-3" data-rate="easy">3 · 吃透<span>标记已吃透</span></button>
                </div>
              </div>
            `}
          </div>
        `}
      </div>
    `;

    root.querySelectorAll('[data-fpool]').forEach(b => b.addEventListener('click', () => { ui.flashPool = b.dataset.fpool; initFlashQueue(); renderFlashView(); }));
    root.querySelector('#flash-shuffle').addEventListener('click', () => {
      initFlashQueue();
      for (let i = ui.flashQueue.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [ui.flashQueue[i], ui.flashQueue[j]] = [ui.flashQueue[j], ui.flashQueue[i]]; }
      renderFlashView();
      showToast('已洗牌');
    });
    root.querySelector('#flash-all')?.addEventListener('click', () => { ui.flashPool = 'all'; initFlashQueue(); renderFlashView(); });
    root.querySelector('#flash-lab')?.addEventListener('click', () => switchView('lab', { labTab: 'pension' }));
    root.querySelector('#flash-jump')?.addEventListener('click', () => switchView('study', { studyId: curU.id, studyFilter: 'all' }));
    root.querySelector('#flash-hint')?.addEventListener('click', () => { ui.flashShowHint = !ui.flashShowHint; renderFlashView(); });
    root.querySelector('#flash-flip')?.addEventListener('click', () => { ui.flashFlipped = true; renderFlashView(); });
    root.querySelector('#flash-full')?.addEventListener('click', () => { ui.flashShowFull = !ui.flashShowFull; renderFlashView(); });
    root.querySelectorAll('[data-rate]').forEach(b => b.addEventListener('click', () => handleFlashRate(b.dataset.rate)));
  }

  function handleFlashRate(rating) {
    const curId = ui.flashQueue[ui.flashIndex];
    if (!curId) return;
    if (rating === 'again') {
      updateItem(curId, { status: 'fuzzy' });
      ui.flashQueue.splice(Math.min(ui.flashQueue.length, ui.flashIndex + 4), 0, curId);
    } else if (rating === 'fuzzy') updateItem(curId, { status: 'fuzzy' });
    else updateItem(curId, { status: 'mastered' });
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
    let html = '';
    if (ui.cheatTab === 'matrices') {
      html = ch.matrices.map(m => `
        <section class="surface matrix-card">
          <h3>${esc(m.title)}</h3>
          <table class="mini-table">
            <thead><tr>${m.headers.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead>
            <tbody>${m.rows.map(r => `<tr>${r.map((c, i) => `<td>${i === 0 ? `<strong>${esc(c)}</strong>` : esc(c)}</td>`).join('')}</tr>`).join('')}</tbody>
          </table>
        </section>
      `).join('');
    } else if (ui.cheatTab === 'timeline') {
      html = `<div class="tl-grid">${ch.timeline.map(t => `
        <article class="surface tl-item ${t.tag === '中国' ? 'is-cn' : ''}">
          <div class="row-inline" style="justify-content:space-between;margin-bottom:3px"><span class="tl-year">${esc(t.year)}</span><span class="badge badge-muted">${esc(t.tag)}</span></div>
          <strong style="font-size:14px">${esc(t.title)}</strong>
          <p class="muted" style="font-size:12.8px;margin-top:2px">${esc(t.note)}</p>
        </article>`).join('')}</div>`;
    } else if (ui.cheatTab === 'theorists') {
      html = `<section class="surface matrix-card"><h3>高频经济学理论与大师速查表（本次考试重中之重）</h3><table class="mini-table">
        <thead><tr><th style="width:24%">代表人物 / 学派</th><th style="width:24%">核心理论</th><th>考场金句</th></tr></thead>
        <tbody>${ch.theorists.map(t => `<tr><td><strong>${esc(t.name)}</strong></td><td>${esc(t.theory)}</td><td>${esc(t.core)}</td></tr>`).join('')}</tbody>
      </table></section>`;
    } else {
      html = `<div class="num-grid">${ch.numbers.map(n => `
        <article class="surface num-box"><div class="muted" style="font-size:12px;font-weight:700">${esc(n.label)}</div>
        <div class="num-big">${esc(n.value)}</div><p class="muted" style="font-size:12.5px">${esc(n.detail)}</p></article>`).join('')}</div>`;
    }

    root.innerHTML = `
      <div class="sub-nav">
        <div class="seg" role="tablist">
          ${[['theorists', '经济学理论大师（重点）'], ['matrices', '五大对比矩阵'], ['timeline', '历史时间轴'], ['numbers', '11组必背数字']].map(([k, l]) =>
            `<button type="button" class="seg-item ${ui.cheatTab === k ? 'is-active' : ''}" data-cheat="${k}">${l}</button>`
          ).join('')}
        </div>
        <button type="button" class="btn" id="print-cheat">打印本页</button>
      </div>
      ${html}
    `;
    root.querySelectorAll('[data-cheat]').forEach(b => b.addEventListener('click', () => { ui.cheatTab = b.dataset.cheat; renderCheatView(); }));
    root.querySelector('#print-cheat').addEventListener('click', () => window.print());
  }

  // ---------------- Global Wiring ----------------
  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('shebao-theme', theme); } catch {}
    const lbl = document.getElementById('theme-label');
    if (lbl) lbl.textContent = theme === 'dark' ? '浅色' : '深色';
  }

  function wireGlobalEvents() {
    applyTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
    renderTimer();

    document.getElementById('brand-home').addEventListener('click', e => { e.preventDefault(); switchView('route'); });
    document.querySelectorAll('#mode-tabs .nav-tab').forEach(b => b.addEventListener('click', () => switchView(b.dataset.view)));

    const tBtn = document.getElementById('timer-btn');
    tBtn.addEventListener('click', toggleTimer);
    tBtn.addEventListener('contextmenu', e => { e.preventDefault(); resetTimer(); });
    document.getElementById('theme-btn').addEventListener('click', () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));

    const syncDialog = document.getElementById('sync-dialog');
    const syncInput = document.getElementById('sync-key-input');
    document.getElementById('sync-btn').addEventListener('click', () => {
      syncInput.value = syncKey;
      document.getElementById('sync-dialog-msg').textContent = syncKey ? `已绑定同步码：${syncKey}` : '当前仅保存在本浏览器。';
      syncDialog.showModal();
    });
    document.getElementById('sync-connect-btn').addEventListener('click', () => {
      const k = syncInput.value.trim();
      if (!/^[a-zA-Z0-9_-]{3,48}$/.test(k)) { document.getElementById('sync-dialog-msg').textContent = '同步码须为 3–48 位字母/数字/下划线/短横线。'; return; }
      syncKey = k;
      try { localStorage.setItem(SYNC_KEY_STORAGE, k); } catch {}
      pullCloudSync(false);
    });
    document.getElementById('sync-now-btn').addEventListener('click', () => { if (!syncKey) document.getElementById('sync-dialog-msg').textContent = '请先输入同步码并连接。'; else pullCloudSync(false); });
    document.getElementById('sync-disconnect-btn').addEventListener('click', () => { syncKey = ''; try { localStorage.removeItem(SYNC_KEY_STORAGE); } catch {} setSyncUI('local', '本地'); document.getElementById('sync-dialog-msg').textContent = '已断开云同步。'; });

    const settingsDialog = document.getElementById('settings-dialog');
    const prefSub = document.getElementById('pref-show-subqs');
    const prefClz = document.getElementById('pref-auto-cloze');
    document.getElementById('settings-btn').addEventListener('click', () => {
      prefSub.checked = Boolean(state.prefs.showSubqs);
      prefClz.checked = Boolean(state.prefs.autoCloze);
      document.getElementById('settings-msg').textContent = '';
      settingsDialog.showModal();
    });
    prefSub.addEventListener('change', () => { state.prefs.showSubqs = prefSub.checked; state.prefsAt = Date.now(); saveState(); renderCurrentView(); });
    prefClz.addEventListener('change', () => { state.prefs.autoCloze = prefClz.checked; state.prefsAt = Date.now(); ui.clozeOn = prefClz.checked; saveState(); renderCurrentView(); });
    document.getElementById('export-btn').addEventListener('click', () => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a'); a.href = url; a.download = `shebao-backup-${new Date().toISOString().slice(0, 10)}.json`; a.click(); URL.revokeObjectURL(url);
      document.getElementById('settings-msg').textContent = '已导出进度文件。';
    });
    document.getElementById('import-input').addEventListener('change', async e => {
      const f = e.target.files?.[0]; if (!f) return;
      try { state = mergeStatesClient(state, JSON.parse(await f.text())); saveState(); renderCurrentView(); document.getElementById('settings-msg').textContent = '导入成功。'; }
      catch { document.getElementById('settings-msg').textContent = '文件格式不正确。'; }
      e.target.value = '';
    });
    document.getElementById('reset-btn').addEventListener('click', () => {
      if (!confirm('确定清空本地学习进度？')) return;
      state = defaultState(); saveState(); initFlashQueue(); renderCurrentView(); settingsDialog.close(); showToast('已清空进度');
    });

    document.addEventListener('keydown', e => {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (syncDialog.open || settingsDialog.open) return;
      if (ui.view === 'study') {
        if (e.key === 'c' || e.key === 'C') { e.preventDefault(); ui.clozeOn = !ui.clozeOn; renderStudyView(); }
        else if (e.key === 'f' || e.key === 'F') { e.preventDefault(); ui.focusMode = !ui.focusMode; renderStudyView(); notifyParentHeight(); }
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
    else if (!location.protocol.startsWith('http')) setSyncUI('local', '离线');

    if (IS_EMBEDDED) {
      window.addEventListener('message', e => {
        if (e.data?.type === 'p268-theme' && (e.data.theme === 'dark' || e.data.theme === 'light')) applyTheme(e.data.theme);
        else if (e.data?.type === 'p268-ping-height') notifyParentHeight();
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

  // Default Cheat tab to theorists (teacher spotlight!)
  ui.cheatTab = 'theorists';
  wireGlobalEvents();
  renderRouteView();
  notifyParentHeight();
})();
