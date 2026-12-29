/*
 * Telemetry Board Frontend — Live read-only local transcript visualizer.
 */
(() => {
  const SESSION_POLL_MS = 2000;
  const OVERVIEW_POLL_MS = 15000;
  const $ = (id) => document.getElementById(id);

  const I18N = {
    zh: {
      title: '遥测看板',
      live: '实时',
      stale: '离线',
      tabSession: '当前会话',
      tabOverview: '全局用量',
      tabSessions: '会话列表',
      backCurrent: '返回当前会话',
      loading: '正在读取本地会话记录…',
      fallbackNotice: '未检测到宿主会话 ID，当前展示最近一次本地会话',
      viewingHistory: '正在查看历史会话',
      contextWindow: '上下文窗口',
      peak: '峰值',
      compactions: '压缩',
      cacheHit: '缓存命中率',
      sessionAvg: '会话均值',
      latestStep: '最新单步',
      speedLatency: '速率 / 耗时',
      avgLat: '均耗时',
      activeTime: '累计用时',
      tokenMix: 'Token 构成',
      freshShort: '新输入',
      cacheShort: '缓存',
      outShort: '输出',
      estCost: '估算费用',
      localEst: '本地估算',
      saved: '缓存已省',
      trendTitle: '上下文与缓存趋势',
      trendEmpty: '暂无模型调用记录',
      stepsUnit: '次调用',
      turnsTitle: '轮次与阶段汇报',
      newestFirst: '最新在前',
      chronoOrder: '时间顺序',
      stepsShort: '步',
      toolsTitle: '工具调用分布',
      noTools: '本会话暂未调用工具',
      errorsTitle: '异常与错误',
      copy: '复制',
      copied: '已复制',
      ovSessions: '会话总数',
      ovTokens: '累计 Token',
      ovCache: '平均缓存命中',
      ovCost: '累计估算费用',
      heatmapTitle: '16 周本地活跃热力图',
      less: '少',
      more: '多',
      modelsTitle: '模型消耗分布',
      topToolsTitle: '高频工具 Top 12',
      searchPlaceholder: '搜索会话标题、模型或 ID…',
      sortRecent: '最近更新',
      sortContext: '上下文最高',
      sortTokens: 'Token 最多',
      currentBadge: '当前',
      turnsUnit: '轮',
      noDataTitle: '暂无可读取的本地会话记录',
      noDataSub: '当产生至少一条对话记录后，本面板会自动从本地 transcript.jsonl 更新数据。',
      noMatches: '没有匹配的会话记录',
      disclaimer: '只读本地 transcript.jsonl 解析 · 费用按公开阶梯价估算，仅作趋势参考',
      weekdays: ['', '一', '', '三', '', '五', ''],
      months: ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'],
      step: '步',
      calls: '次',
    },
    en: {
      title: 'Telemetry',
      live: 'Live',
      stale: 'Offline',
      tabSession: 'Session',
      tabOverview: 'Usage',
      tabSessions: 'Sessions',
      backCurrent: 'Back to current',
      loading: 'Reading local session logs…',
      fallbackNotice: 'No host conversation ID; showing most recent local session',
      viewingHistory: 'Viewing historical session',
      contextWindow: 'Context Window',
      peak: 'Peak',
      compactions: 'Compactions',
      cacheHit: 'Cache Hit Rate',
      sessionAvg: 'Session avg',
      latestStep: 'Latest',
      speedLatency: 'Speed / Latency',
      avgLat: 'Avg lat',
      activeTime: 'Active',
      tokenMix: 'Token Mix',
      freshShort: 'Fresh',
      cacheShort: 'Cache',
      outShort: 'Out',
      estCost: 'Est. Cost',
      localEst: 'Local est.',
      saved: 'Saved',
      trendTitle: 'Context & Cache Trend',
      trendEmpty: 'No planner calls yet',
      stepsUnit: 'calls',
      turnsTitle: 'Turns & Stage Reports',
      newestFirst: 'Newest first',
      chronoOrder: 'Chronological',
      stepsShort: 'steps',
      toolsTitle: 'Tool Breakdown',
      noTools: 'No tool calls in this session',
      errorsTitle: 'Errors',
      copy: 'Copy',
      copied: 'Copied',
      ovSessions: 'Sessions',
      ovTokens: 'Total Tokens',
      ovCache: 'Avg Cache Hit',
      ovCost: 'Est. Total Cost',
      heatmapTitle: '16-Week Activity Heatmap',
      less: 'Less',
      more: 'More',
      modelsTitle: 'Model Distribution',
      topToolsTitle: 'Top Tools Across Sessions',
      searchPlaceholder: 'Search session title, model, or ID…',
      sortRecent: 'Recent',
      sortContext: 'Peak Context',
      sortTokens: 'Total Tokens',
      currentBadge: 'Current',
      turnsUnit: 'turns',
      noDataTitle: 'No readable local transcripts yet',
      noDataSub: 'Once a conversation starts, telemetry updates automatically from local transcript.jsonl.',
      noMatches: 'No matching sessions',
      disclaimer: 'Read-only local transcript.jsonl parser · Cost is a local tier estimate',
      weekdays: ['', 'M', '', 'W', '', 'F', ''],
      months: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
      step: 'Step',
      calls: 'calls',
    },
  };

  const state = {
    lang: 'zh',
    tab: 'session',
    limitOverride: 'auto',
    reverseTurns: true,
    selectedConvId: '',
    sessionEtag: '',
    sessionData: null,
    overviewEtag: '',
    overviewData: null,
    expandedTurns: new Set(),
    searchQuery: '',
    sortBy: 'recent',
    lastOkMs: 0,
    isLive: true,
  };

  const params = new URLSearchParams(location.search);
  const hostConvId = () => window.sidecar?.conversationId || params.get('conversationId') || '';

  function t(key) {
    return I18N[state.lang]?.[key] ?? I18N.zh[key] ?? key;
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[c]));
  }

  async function apiGet(path) {
    const f = window.sidecar?.fetch ? window.sidecar.fetch.bind(window.sidecar) : fetch;
    const res = await f(path, { method: 'GET' });
    if (!res.ok) throw new Error(`${path}: ${res.status}`);
    return res.json();
  }

  // ---------- Host Theme Sync ----------
  function syncScheme() {
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--background, #f7f7f8)';
    document.documentElement.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    const nums = (c.match(/[\d.]+/g) || []).map(Number);
    if (nums.length < 3) return;
    const scale = c.startsWith('color(') ? 1 : 255;
    const [r, g, b] = nums.slice(0, 3).map((v) => v / scale);
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const theme = lum < 0.5 ? 'dark' : 'light';
    if (document.documentElement.dataset.theme !== theme) {
      document.documentElement.dataset.theme = theme;
    }
  }
  syncScheme();
  new MutationObserver(() => syncScheme()).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['style'],
  });

  // ---------- Formatters ----------
  function fmtTokens(n) {
    const v = Number(n) || 0;
    if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(v >= 10_000_000 ? 1 : 2)}M`;
    if (v >= 1_000) return `${(v / 1_000).toFixed(v >= 100_000 ? 0 : 1)}K`;
    return String(Math.round(v));
  }

  function fmtPct(r) {
    const v = Math.max(0, Math.min(1, Number(r) || 0)) * 100;
    return `${v.toFixed(v >= 99.5 || v === 0 ? 0 : 1)}%`;
  }

  function fmtCost(usd) {
    const v = Number(usd) || 0;
    if (v === 0) return '$0.00';
    if (v < 0.01) return `$${v.toFixed(4)}`;
    return `$${v.toFixed(2)}`;
  }

  function fmtDur(ms) {
    if (ms == null || !Number.isFinite(ms)) return '—';
    if (ms < 1000) return `${Math.round(ms)}ms`;
    const s = ms / 1000;
    if (s < 60) return `${s.toFixed(1)}s`;
    const m = Math.floor(s / 60);
    const rem = Math.round(s % 60);
    if (m < 60) return `${m}m${rem > 0 ? ` ${rem}s` : ''}`;
    const h = Math.floor(m / 60);
    return `${h}h ${m % 60}m`;
  }

  function fmtRelTime(ms) {
    if (!ms) return '';
    const diff = Math.max(0, Date.now() - ms);
    const s = Math.floor(diff / 1000);
    if (s < 60) return state.lang === 'zh' ? '刚刚' : 'just now';
    const m = Math.floor(s / 60);
    if (m < 60) return state.lang === 'zh' ? `${m}分钟前` : `${m}m ago`;
    const h = Math.floor(m / 60);
    if (h < 24) return state.lang === 'zh' ? `${h}小时前` : `${h}h ago`;
    const d = Math.floor(h / 24);
    return state.lang === 'zh' ? `${d}天前` : `${d}d ago`;
  }

  function fmtTimeShort(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function activeContextLimit(sess) {
    if (state.limitOverride !== 'auto') {
      const n = Number(state.limitOverride);
      if (Number.isFinite(n) && n > 0) return n;
    }
    return sess?.defaultContextLimit || 1_000_000;
  }

  // ---------- Tooltip ----------
  const tooltipEl = $('tooltip');
  function showTooltip(ev, html) {
    tooltipEl.innerHTML = html;
    tooltipEl.classList.remove('hidden');
    const pad = 10;
    const rect = tooltipEl.getBoundingClientRect();
    let x = ev.clientX + 12;
    let y = ev.clientY + 12;
    if (x + rect.width + pad > window.innerWidth) x = Math.max(pad, ev.clientX - rect.width - 10);
    if (y + rect.height + pad > window.innerHeight) y = Math.max(pad, ev.clientY - rect.height - 10);
    tooltipEl.style.left = `${x}px`;
    tooltipEl.style.top = `${y}px`;
  }

  function hideTooltip() {
    tooltipEl.classList.add('hidden');
  }

  // ---------- Header & Chrome ----------
  function updateChrome() {
    $('ui-title').textContent = t('title');
    $('lang-btn').textContent = state.lang === 'zh' ? 'EN' : '中';

    const pill = $('live-pill');
    pill.classList.toggle('stale', !state.isLive);
    $('live-text').textContent = state.isLive ? t('live') : t('stale');

    document.querySelectorAll('[data-i18n]').forEach((el) => {
      el.textContent = t(el.dataset.i18n);
    });

    const d = state.sessionData;
    const subTitle = $('session-title');
    const modelBadge = $('session-model-badge');
    const backBtn = $('back-current-btn');
    const activeHost = hostConvId();

    if (!d || d.empty) {
      subTitle.textContent = t('loading');
      modelBadge.classList.add('hidden');
      backBtn.classList.add('hidden');
    } else {
      subTitle.textContent = d.title || d.conversationId;
      subTitle.title = d.title || d.conversationId;
      if (d.primaryModel && d.primaryModel !== 'unknown') {
        modelBadge.textContent = d.primaryModel;
        modelBadge.classList.remove('hidden');
      } else {
        modelBadge.classList.add('hidden');
      }

      const viewingOther = Boolean(state.selectedConvId && activeHost && state.selectedConvId !== activeHost) ||
        Boolean(state.selectedConvId && !activeHost && d.conversationId === state.selectedConvId);
      if (viewingOther && activeHost) {
        backBtn.textContent = t('backCurrent');
        backBtn.classList.remove('hidden');
      } else if (state.selectedConvId && !activeHost) {
        backBtn.textContent = t('backCurrent');
        backBtn.classList.remove('hidden');
      } else {
        backBtn.classList.add('hidden');
      }
    }

    if (state.overviewData?.summary) {
      const cnt = state.overviewData.summary.sessions ?? 0;
      const b = $('sessions-count-badge');
      b.textContent = String(cnt);
      b.classList.toggle('hidden', cnt === 0);
    }
  }

  // ---------- Tab 1: Session Telemetry ----------
  function renderStepChart(series) {
    if (!series || series.length === 0) {
      return `<div class="empty-state" style="padding:18px 8px"><div class="empty-sub">${esc(t('trendEmpty'))}</div></div>`;
    }
    const W = 540;
    const H = 136;
    const padL = 34;
    const padR = 8;
    const padT = 10;
    const padB = 20;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const totals = series.map((s) => s.cacheRead + s.freshInput + s.output);
    const maxVal = Math.max(1000, ...totals);
    const barSlot = plotW / Math.max(series.length, 1);
    const barW = Math.max(4, Math.min(24, barSlot * 0.68));

    const yFor = (val) => padT + plotH - (val / maxVal) * plotH;

    // 3 horizontal gridlines (0, 50%, 100%)
    const gridHtml = [0, 0.5, 1]
      .map((f) => {
        const val = maxVal * f;
        const y = yFor(val);
        return `
          <line class="chart-grid-line" x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" />
          <text class="chart-axis-text" x="${padL - 4}" y="${(y + 3).toFixed(1)}" text-anchor="end">${esc(fmtTokens(val))}</text>
        `;
      })
      .join('');

    const peakVal = Math.max(...totals);
    const peakY = yFor(peakVal);

    const barsHtml = series
      .map((s, idx) => {
        const cx = padL + idx * barSlot + barSlot / 2;
        const x = cx - barW / 2;
        const hCache = (s.cacheRead / maxVal) * plotH;
        const hFresh = (s.freshInput / maxVal) * plotH;
        const hOut = (s.output / maxVal) * plotH;

        const yCache = padT + plotH - hCache;
        const yFresh = yCache - hFresh;
        const yOut = yFresh - hOut;

        const xTick =
          series.length <= 12 || idx === 0 || idx === series.length - 1 || idx % Math.ceil(series.length / 6) === 0
            ? `<text class="chart-axis-text" x="${cx.toFixed(1)}" y="${H - 4}" text-anchor="middle">#${s.seq}</text>`
            : '';

        return `
          <g class="chart-col" data-step-idx="${idx}">
            ${hCache > 0 ? `<rect x="${x.toFixed(1)}" y="${yCache.toFixed(1)}" width="${barW.toFixed(1)}" height="${hCache.toFixed(1)}" rx="1" fill="var(--cache-col)" opacity="0.88" />` : ''}
            ${hFresh > 0 ? `<rect x="${x.toFixed(1)}" y="${yFresh.toFixed(1)}" width="${barW.toFixed(1)}" height="${hFresh.toFixed(1)}" rx="1" fill="var(--fresh-col)" opacity="0.9" />` : ''}
            ${hOut > 0 ? `<rect x="${x.toFixed(1)}" y="${yOut.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1.5, hOut).toFixed(1)}" rx="1" fill="var(--out-col)" opacity="0.92" />` : ''}
            ${xTick}
            <rect class="chart-bar-hit" x="${(padL + idx * barSlot).toFixed(1)}" y="${padT}" width="${barSlot.toFixed(1)}" height="${plotH}" data-step-idx="${idx}" />
          </g>
        `;
      })
      .join('');

    return `
      <div class="chart-wrap">
        <svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="Context trend">
          ${gridHtml}
          <line class="chart-peak-line" x1="${padL}" y1="${peakY.toFixed(1)}" x2="${W - padR}" y2="${peakY.toFixed(1)}" />
          ${barsHtml}
        </svg>
      </div>
    `;
  }

  function renderSessionPanel() {
    const root = $('panel-session');
    const d = state.sessionData;

    if (!d) {
      root.innerHTML = `<div class="card empty-state"><div class="empty-title">${esc(t('loading'))}</div></div>`;
      return;
    }

    if (d.empty) {
      root.innerHTML = `
        <div class="card empty-state">
          <div class="empty-title">${esc(t('noDataTitle'))}</div>
          <div class="empty-sub">${esc(t('noDataSub'))}</div>
        </div>
      `;
      return;
    }

    const limit = activeContextLimit(d);
    const ratio = limit > 0 ? Math.min(1, d.currentContext / limit) : 0;
    const radius = 46;
    const circumference = 2 * Math.PI * radius;
    const dashOffset = circumference * (1 - ratio);
    const ringClass = ratio >= 0.88 ? 'danger' : ratio >= 0.7 ? 'warn' : '';

    const totalTok = Math.max(1, d.totalTokens);
    const cacheShare = (d.totalCacheRead / totalTok) * 100;
    const freshShare = (d.totalFreshInput / totalTok) * 100;
    const outShare = (d.totalOutput / totalTok) * 100;

    const banners = [];
    if (d.fallbackUsed) {
      banners.push(`<div class="notice-banner"><span>${esc(t('fallbackNotice'))}</span></div>`);
    } else if (state.selectedConvId && hostConvId() && state.selectedConvId !== hostConvId()) {
      banners.push(`
        <div class="notice-banner">
          <span>${esc(t('viewingHistory'))}: <strong>${esc(d.title)}</strong></span>
          <button type="button" class="toggle-chip" id="banner-back-btn">${esc(t('backCurrent'))}</button>
        </div>
      `);
    }

    const speedPrimary = d.latestTokPerSec != null ? `${d.latestTokPerSec.toFixed(1)} tok/s` : d.avgTokPerSec != null ? `${d.avgTokPerSec.toFixed(1)} tok/s` : '—';
    const latSub = `${t('avgLat')} ${fmtDur(d.avgLatencyMs)} · ${t('activeTime')} ${fmtDur(d.totalActiveMs)}`;

    const turns = [...(d.turns || [])];
    if (state.reverseTurns) turns.reverse();

    const turnsHtml = turns
      .map((turn) => {
        const isOpen = state.expandedTurns.has(turn.turnIndex);
        const chips = (turn.toolSummary || [])
          .slice(0, 6)
          .map((tc) => `<span class="tool-chip">${esc(tc.name)}${tc.count > 1 ? ` ×${tc.count}` : ''}</span>`)
          .join('');
        const moreTools =
          (turn.toolSummary?.length || 0) > 6
            ? `<span class="tool-chip">+${turn.toolSummary.length - 6}</span>`
            : '';
        const errChip = turn.errorCount > 0 ? `<span class="tool-chip err">! ${turn.errorCount}</span>` : '';

        const stepsHtml = isOpen
          ? `<div class="turn-steps">
              ${(turn.steps || [])
                .map((st) => {
                  if (st.type === 'ERROR_MESSAGE') {
                    return `
                      <div class="step-row">
                        <span class="step-badge err">#${st.stepIndex}</span>
                        <div class="step-detail">
                          <div class="step-tools" style="color:var(--danger)">${esc(st.errorSnippet || 'Error')}</div>
                        </div>
                        <div class="step-perf">${esc(fmtTimeShort(st.createdAt))}</div>
                      </div>
                    `;
                  }
                  const toolStr = st.tools?.length ? st.tools.join(', ') : st.status || 'reply';
                  return `
                    <div class="step-row">
                      <span class="step-badge">#${st.stepIndex}</span>
                      <div class="step-detail">
                        <div class="step-tokens">
                          ${esc(fmtTokens(st.freshInput))} + ${esc(fmtTokens(st.cacheRead))} → ${esc(fmtTokens(st.output))}
                          · ${esc(fmtPct(st.cacheHitRate))}
                        </div>
                        <div class="step-tools" title="${esc(toolStr)}">${esc(st.model)} · ${esc(toolStr)}</div>
                      </div>
                      <div class="step-perf">
                        <div>${esc(fmtDur(st.latencyMs))}</div>
                        <div>${st.tokPerSec != null ? `${st.tokPerSec.toFixed(0)} t/s` : ''}</div>
                      </div>
                    </div>
                  `;
                })
                .join('')}
            </div>`
          : '';

        return `
          <div class="turn-item">
            <button type="button" class="turn-header" data-turn-idx="${turn.turnIndex}" aria-expanded="${isOpen}">
              <div class="turn-top">
                <span class="turn-prompt-wrap">
                  <span class="turn-idx">#${turn.turnIndex}</span>
                  <span class="turn-prompt">${esc(turn.prompt)}</span>
                </span>
                <span class="turn-dur">${esc(fmtDur(turn.durationMs))}</span>
              </div>
              <div class="turn-meta-row">
                <div class="chip-group">
                  <span class="tool-chip">${turn.plannerCalls} ${esc(t('stepsShort'))}</span>
                  ${chips}${moreTools}${errChip}
                </div>
                <span class="turn-stats">${esc(fmtTokens(turn.endContext))} · ${esc(fmtPct(turn.cacheHitRate))}</span>
              </div>
            </button>
            ${stepsHtml}
          </div>
        `;
      })
      .join('');

    const maxToolCnt = Math.max(1, ...(d.toolBreakdown || []).map((x) => x.count));
    const toolsHtml =
      d.toolBreakdown && d.toolBreakdown.length > 0
        ? `<div class="bars-list">
            ${d.toolBreakdown
              .slice(0, 10)
              .map((tb) => {
                const pct = (tb.count / maxToolCnt) * 100;
                return `
                  <div class="bar-row">
                    <div class="bar-row-top">
                      <span class="bar-name">${esc(tb.name)}</span>
                      <span class="bar-val">${tb.count} ${esc(t('calls'))}</span>
                    </div>
                    <div class="bar-track"><div class="bar-fill" style="width:${pct.toFixed(1)}%"></div></div>
                  </div>
                `;
              })
              .join('')}
          </div>`
        : `<div class="section-meta">${esc(t('noTools'))}</div>`;

    const errorsSection =
      d.errors && d.errors.length > 0
        ? `<section class="card">
            <div class="section-head">
              <h2 class="section-title">${esc(t('errorsTitle'))} <span class="tab-badge">${d.errors.length}</span></h2>
            </div>
            <div class="bars-list">
              ${d.errors
                .map(
                  (er, i) => `
                  <div class="error-item">
                    <div class="error-head">
                      <span>#${er.stepIndex} · ${esc(fmtTimeShort(er.createdAt))}</span>
                      <button type="button" class="copy-btn" data-copy-err="${i}">${esc(t('copy'))}</button>
                    </div>
                    <div class="error-msg">${esc(er.message)}</div>
                  </div>
                `,
                )
                .join('')}
            </div>
          </section>`
        : '';

    root.innerHTML = `
      ${banners.join('')}
      <section class="card">
        <div class="hero-grid">
          <div class="gauge-box">
            <div class="ring-wrap" title="${esc(t('contextWindow'))}">
              <svg class="ring-svg" viewBox="0 0 118 118">
                <circle class="ring-track" cx="59" cy="59" r="${radius}" />
                <circle class="ring-arc ${ringClass}" cx="59" cy="59" r="${radius}"
                  stroke-dasharray="${circumference.toFixed(2)}"
                  stroke-dashoffset="${dashOffset.toFixed(2)}" />
              </svg>
              <div class="ring-center">
                <div class="ring-pct">${esc(fmtPct(ratio))}</div>
                <div class="ring-cap">${esc(fmtTokens(d.currentContext))} / ${esc(fmtTokens(limit))}</div>
              </div>
            </div>
            <div class="gauge-sub">
              <span class="micro-pill">${esc(t('peak'))} ${esc(fmtTokens(d.peakContext))}</span>
              <span class="micro-pill ${d.compactions > 0 ? 'accent' : ''}">${esc(t('compactions'))} ${d.compactions}</span>
            </div>
          </div>

          <div class="kpi-grid">
            <div class="kpi-cell">
              <div class="kpi-label"><span>${esc(t('cacheHit'))}</span><span>${esc(t('latestStep'))}</span></div>
              <div class="kpi-val">${esc(fmtPct(d.latestCacheHitRate))}</div>
              <div class="slim-bar">
                <div class="slim-bar-seg seg-cache" style="width:${(d.latestCacheHitRate * 100).toFixed(1)}%"></div>
              </div>
              <div class="kpi-sub">${esc(t('sessionAvg'))} ${esc(fmtPct(d.sessionCacheHitRate))}</div>
            </div>

            <div class="kpi-cell">
              <div class="kpi-label"><span>${esc(t('speedLatency'))}</span></div>
              <div class="kpi-val">${esc(speedPrimary)}</div>
              <div class="kpi-sub">${esc(latSub)}</div>
            </div>

            <div class="kpi-cell">
              <div class="kpi-label"><span>${esc(t('tokenMix'))}</span></div>
              <div class="kpi-val">${esc(fmtTokens(d.totalTokens))}</div>
              <div class="slim-bar" title="Cache / Fresh / Output">
                <div class="slim-bar-seg seg-cache" style="width:${cacheShare.toFixed(1)}%"></div>
                <div class="slim-bar-seg seg-fresh" style="width:${freshShare.toFixed(1)}%"></div>
                <div class="slim-bar-seg seg-out" style="width:${outShare.toFixed(1)}%"></div>
              </div>
              <div class="kpi-sub">${esc(t('cacheShort'))} ${esc(fmtTokens(d.totalCacheRead))} · ${esc(t('freshShort'))} ${esc(fmtTokens(d.totalFreshInput))} · ${esc(t('outShort'))} ${esc(fmtTokens(d.totalOutput))}</div>
            </div>

            <div class="kpi-cell">
              <div class="kpi-label"><span>${esc(t('estCost'))}</span><span>${esc(t('localEst'))}</span></div>
              <div class="kpi-val">~${esc(fmtCost(d.estimatedCostUsd))}</div>
              <div class="savings-tag">${esc(t('saved'))} ~${esc(fmtCost(d.cacheSavingsUsd))}</div>
            </div>
          </div>
        </div>
      </section>

      <section class="card">
        <div class="section-head">
          <h2 class="section-title">${esc(t('trendTitle'))} <span class="tab-badge">${d.plannerCalls} ${esc(t('stepsUnit'))}</span></h2>
          <div class="chart-legend">
            <span class="legend-item"><span class="legend-swatch" style="background:var(--cache-col)"></span>${esc(t('cacheShort'))}</span>
            <span class="legend-item"><span class="legend-swatch" style="background:var(--fresh-col)"></span>${esc(t('freshShort'))}</span>
            <span class="legend-item"><span class="legend-swatch" style="background:var(--out-col)"></span>${esc(t('outShort'))}</span>
          </div>
        </div>
        ${renderStepChart(d.stepSeries)}
      </section>

      <section class="card">
        <div class="section-head">
          <h2 class="section-title">${esc(t('turnsTitle'))} <span class="tab-badge">${d.turnCount}</span></h2>
          <button type="button" class="toggle-chip" id="turn-order-btn">
            ${esc(state.reverseTurns ? t('newestFirst') : t('chronoOrder'))}
          </button>
        </div>
        <div class="turns-list">${turnsHtml || `<div class="section-meta">${esc(t('noDataTitle'))}</div>`}</div>
      </section>

      <section class="card">
        <div class="section-head">
          <h2 class="section-title">${esc(t('toolsTitle'))} <span class="tab-badge">${d.toolCallsTotal}</span></h2>
        </div>
        ${toolsHtml}
      </section>

      ${errorsSection}

      <div class="disclaimer">${esc(t('disclaimer'))}</div>
    `;

    // Bind events inside Session Panel
    $('banner-back-btn')?.addEventListener('click', () => selectSession(hostConvId()));
    $('turn-order-btn')?.addEventListener('click', () => {
      state.reverseTurns = !state.reverseTurns;
      renderSessionPanel();
    });

    root.querySelectorAll('.turn-header').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.turnIdx);
        if (state.expandedTurns.has(idx)) state.expandedTurns.delete(idx);
        else state.expandedTurns.add(idx);
        renderSessionPanel();
      });
    });

    root.querySelectorAll('.copy-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const idx = Number(btn.dataset.copyErr);
        const msg = d.errors?.[idx]?.message || '';
        try {
          await navigator.clipboard.writeText(msg);
          btn.textContent = t('copied');
          setTimeout(() => {
            btn.textContent = t('copy');
          }, 1500);
        } catch {
          // Clipboard may be restricted
        }
      });
    });

    root.querySelectorAll('.chart-bar-hit').forEach((rect) => {
      rect.addEventListener('mousemove', (ev) => {
        const idx = Number(rect.dataset.stepIdx);
        const s = d.stepSeries?.[idx];
        if (!s) return;
        showTooltip(
          ev,
          `
            <div class="tooltip-title">#${s.stepIndex} · ${esc(s.model)}</div>
            <div class="tooltip-row"><span>${esc(t('cacheShort'))}</span><span>${esc(fmtTokens(s.cacheRead))} (${esc(fmtPct(s.cacheHitRate))})</span></div>
            <div class="tooltip-row"><span>${esc(t('freshShort'))}</span><span>${esc(fmtTokens(s.freshInput))}</span></div>
            <div class="tooltip-row"><span>${esc(t('outShort'))}</span><span>${esc(fmtTokens(s.output))}</span></div>
            ${s.latencyMs != null ? `<div class="tooltip-row"><span>Latency</span><span>${esc(fmtDur(s.latencyMs))}${s.tokPerSec != null ? ` (${s.tokPerSec.toFixed(0)} t/s)` : ''}</span></div>` : ''}
          `,
        );
      });
      rect.addEventListener('mouseleave', hideTooltip);
    });
  }

  // ---------- Tab 2: Overview & Heatmap ----------
  function renderHeatmap(heatmap) {
    if (!heatmap || heatmap.length === 0) return '';
    // Pad leading days so columns align Sun..Sat (0..6)
    const firstWeekday = heatmap[0].weekday ?? 0;
    const padded = [...Array(firstWeekday).fill(null), ...heatmap];
    const weeks = [];
    for (let i = 0; i < padded.length; i += 7) {
      weeks.push(padded.slice(i, i + 7));
    }

    const monthNames = t('months');
    let lastMonth = -1;
    const monthLabels = [];
    weeks.forEach((wk, wIdx) => {
      const firstReal = wk.find(Boolean);
      if (!firstReal) return;
      const m = Number(firstReal.date.slice(5, 7)) - 1;
      if (m !== lastMonth) {
        lastMonth = m;
        monthLabels.push({ wIdx, label: monthNames[m] || '' });
      }
    });

    const weeksHtml = weeks
      .map(
        (wk) => `
        <div class="hm-week">
          ${wk
            .map((cell) => {
              if (!cell) return `<div class="hm-cell empty"></div>`;
              return `<div class="hm-cell lv-${cell.level}" data-hm-date="${esc(cell.date)}"></div>`;
            })
            .join('')}
        </div>
      `,
      )
      .join('');

    const weekdays = t('weekdays');
    return `
      <div class="hm-outer">
        <div class="hm-scroll">
          <div class="hm-body">
            <div class="hm-weekdays">
              ${weekdays.map((w) => `<span>${esc(w)}</span>`).join('')}
            </div>
            <div class="hm-grid-wrap">
              <div class="hm-months" style="width:${weeks.length * 14}px">
                ${monthLabels
                  .map((ml) => `<span class="hm-month-lbl" style="left:${ml.wIdx * 14}px">${esc(ml.label)}</span>`)
                  .join('')}
              </div>
              <div class="hm-weeks">${weeksHtml}</div>
            </div>
          </div>
        </div>
        <div class="hm-footer">
          <span>${esc(heatmap[0].date)} — ${esc(heatmap[heatmap.length - 1].date)}</span>
          <div class="hm-scale">
            <span>${esc(t('less'))}</span>
            <span class="hm-cell lv-0"></span>
            <span class="hm-cell lv-1"></span>
            <span class="hm-cell lv-2"></span>
            <span class="hm-cell lv-3"></span>
            <span class="hm-cell lv-4"></span>
            <span>${esc(t('more'))}</span>
          </div>
        </div>
      </div>
    `;
  }

  function renderOverviewPanel() {
    const root = $('panel-overview');
    const ov = state.overviewData;

    if (!ov) {
      root.innerHTML = `<div class="card empty-state"><div class="empty-title">${esc(t('loading'))}</div></div>`;
      return;
    }

    const s = ov.summary || {};
    const maxModelTok = Math.max(1, ...(ov.models || []).map((m) => m.totalTokens));
    const maxToolCnt = Math.max(1, ...(ov.tools || []).map((x) => x.count));

    const modelsHtml =
      ov.models && ov.models.length > 0
        ? `<div class="bars-list">
            ${ov.models
              .map((m) => {
                const pct = (m.totalTokens / maxModelTok) * 100;
                return `
                  <div class="bar-row">
                    <div class="bar-row-top">
                      <span class="bar-name">${esc(m.model)}</span>
                      <span class="bar-val">${esc(fmtTokens(m.totalTokens))} · ${m.calls} ${esc(t('calls'))} · ${esc(fmtPct(m.cacheHitRate))} · ~${esc(fmtCost(m.costUsd))}</span>
                    </div>
                    <div class="bar-track"><div class="bar-fill ok" style="width:${pct.toFixed(1)}%"></div></div>
                  </div>
                `;
              })
              .join('')}
          </div>`
        : `<div class="section-meta">${esc(t('noDataTitle'))}</div>`;

    const toolsHtml =
      ov.tools && ov.tools.length > 0
        ? `<div class="bars-list">
            ${ov.tools
              .map((tb) => {
                const pct = (tb.count / maxToolCnt) * 100;
                return `
                  <div class="bar-row">
                    <div class="bar-row-top">
                      <span class="bar-name">${esc(tb.name)}</span>
                      <span class="bar-val">${tb.count} ${esc(t('calls'))}</span>
                    </div>
                    <div class="bar-track"><div class="bar-fill" style="width:${pct.toFixed(1)}%"></div></div>
                  </div>
                `;
              })
              .join('')}
          </div>`
        : `<div class="section-meta">${esc(t('noTools'))}</div>`;

    root.innerHTML = `
      <section class="overview-kpis">
        <div class="kpi-cell">
          <div class="kpi-label"><span>${esc(t('ovSessions'))}</span></div>
          <div class="kpi-val">${s.sessions || 0}</div>
          <div class="kpi-sub">${s.turns || 0} ${esc(t('turnsUnit'))} · ${s.plannerCalls || 0} ${esc(t('calls'))}</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label"><span>${esc(t('ovTokens'))}</span></div>
          <div class="kpi-val">${esc(fmtTokens(s.totalTokens))}</div>
          <div class="kpi-sub">${esc(t('cacheShort'))} ${esc(fmtTokens(s.totalCacheRead))}</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label"><span>${esc(t('ovCache'))}</span></div>
          <div class="kpi-val">${esc(fmtPct(s.avgCacheHitRate))}</div>
          <div class="kpi-sub">${esc(t('freshShort'))} ${esc(fmtTokens(s.totalFreshInput))}</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label"><span>${esc(t('ovCost'))}</span></div>
          <div class="kpi-val">~${esc(fmtCost(s.estimatedCostUsd))}</div>
          <div class="savings-tag">${esc(t('saved'))} ~${esc(fmtCost(s.cacheSavingsUsd))}</div>
        </div>
      </section>

      <section class="card">
        <div class="section-head">
          <h2 class="section-title">${esc(t('heatmapTitle'))}</h2>
          <span class="section-meta">${s.totalToolCalls || 0} ${esc(t('toolsTitle'))}</span>
        </div>
        ${renderHeatmap(ov.heatmap)}
      </section>

      <section class="card">
        <div class="section-head">
          <h2 class="section-title">${esc(t('modelsTitle'))}</h2>
        </div>
        ${modelsHtml}
      </section>

      <section class="card">
        <div class="section-head">
          <h2 class="section-title">${esc(t('topToolsTitle'))}</h2>
        </div>
        ${toolsHtml}
      </section>

      <div class="disclaimer">${esc(t('disclaimer'))}</div>
    `;

    const dayLookup = new Map((ov.heatmap || []).map((c) => [c.date, c]));
    root.querySelectorAll('.hm-cell[data-hm-date]').forEach((cellEl) => {
      cellEl.addEventListener('mousemove', (ev) => {
        const item = dayLookup.get(cellEl.dataset.hmDate);
        if (!item) return;
        showTooltip(
          ev,
          `
            <div class="tooltip-title">${esc(item.date)}</div>
            <div class="tooltip-row"><span>Tokens</span><span>${esc(fmtTokens(item.tokens))}</span></div>
            <div class="tooltip-row"><span>${esc(t('stepsUnit'))}</span><span>${item.calls}</span></div>
            <div class="tooltip-row"><span>${esc(t('ovSessions'))}</span><span>${item.sessions}</span></div>
            <div class="tooltip-row"><span>${esc(t('estCost'))}</span><span>~${esc(fmtCost(item.costUsd))}</span></div>
          `,
        );
      });
      cellEl.addEventListener('mouseleave', hideTooltip);
    });
  }

  // ---------- Tab 3: Sessions Browser ----------
  function renderSessionsPanel() {
    const root = $('panel-sessions');
    const ov = state.overviewData;

    if (!ov) {
      root.innerHTML = `<div class="card empty-state"><div class="empty-title">${esc(t('loading'))}</div></div>`;
      return;
    }

    const q = state.searchQuery.trim().toLowerCase();
    const list = [...(ov.sessions || [])].filter((s) => {
      if (!q) return true;
      return (
        s.title.toLowerCase().includes(q) ||
        s.model.toLowerCase().includes(q) ||
        s.conversationId.toLowerCase().includes(q)
      );
    });

    if (state.sortBy === 'context') {
      list.sort((a, b) => b.currentContext - a.currentContext);
    } else if (state.sortBy === 'tokens') {
      list.sort((a, b) => b.totalTokens - a.totalTokens);
    } else {
      list.sort((a, b) => b.updatedMs - a.updatedMs);
    }

    const currentHost = hostConvId();
    const activeViewed = state.sessionData?.conversationId || currentHost;

    const cardsHtml =
      list.length > 0
        ? list
            .map((s) => {
              const isHost = currentHost && s.conversationId === currentHost;
              const isSelected = activeViewed && s.conversationId === activeViewed;
              return `
                <button type="button" class="session-card ${isSelected ? 'selected' : ''}" data-pick-conv="${esc(s.conversationId)}">
                  <div class="session-card-top">
                    <span class="session-card-title">${esc(s.title)}</span>
                    ${isHost ? `<span class="current-badge">${esc(t('currentBadge'))}</span>` : ''}
                  </div>
                  <div class="session-card-meta">
                    <div class="chip-group">
                      <span class="tool-chip">${esc(s.model)}</span>
                      <span class="tool-chip">${s.turns} ${esc(t('turnsUnit'))}</span>
                      ${s.errorCount > 0 ? `<span class="tool-chip err">! ${s.errorCount}</span>` : ''}
                    </div>
                    <span class="num">${esc(fmtTokens(s.currentContext))} ctx · ${esc(fmtPct(s.cacheHitRate))} · ${esc(fmtTokens(s.totalTokens))} tok · ${esc(fmtRelTime(s.updatedMs))}</span>
                  </div>
                </button>
              `;
            })
            .join('')
        : `<div class="card empty-state"><div class="empty-sub">${esc(t('noMatches'))}</div></div>`;

    root.innerHTML = `
      <div class="search-bar">
        <input id="session-search-input" class="search-input" type="search" value="${esc(state.searchQuery)}" placeholder="${esc(t('searchPlaceholder'))}" />
        <select id="session-sort-select" class="ctrl-select" style="height:28px">
          <option value="recent" ${state.sortBy === 'recent' ? 'selected' : ''}>${esc(t('sortRecent'))}</option>
          <option value="context" ${state.sortBy === 'context' ? 'selected' : ''}>${esc(t('sortContext'))}</option>
          <option value="tokens" ${state.sortBy === 'tokens' ? 'selected' : ''}>${esc(t('sortTokens'))}</option>
        </select>
      </div>
      <div class="session-cards">${cardsHtml}</div>
    `;

    const searchInput = $('session-search-input');
    searchInput?.addEventListener('input', (ev) => {
      state.searchQuery = ev.target.value;
      const pos = ev.target.selectionStart;
      renderSessionsPanel();
      const nextInput = $('session-search-input');
      if (nextInput) {
        nextInput.focus();
        if (pos != null) nextInput.setSelectionRange(pos, pos);
      }
    });

    $('session-sort-select')?.addEventListener('change', (ev) => {
      state.sortBy = ev.target.value;
      renderSessionsPanel();
    });

    root.querySelectorAll('.session-card[data-pick-conv]').forEach((card) => {
      card.addEventListener('click', () => {
        const cid = card.dataset.pickConv;
        selectSession(cid);
      });
    });
  }

  function renderActiveTab() {
    updateChrome();
    if (state.tab === 'session') renderSessionPanel();
    else if (state.tab === 'overview') renderOverviewPanel();
    else if (state.tab === 'sessions') renderSessionsPanel();
  }

  // ---------- Data Fetching & Polling ----------
  async function loadSession(force = false) {
    const conv = state.selectedConvId || hostConvId();
    const qs = new URLSearchParams();
    if (conv) qs.set('conversationId', conv);
    if (!force && state.sessionEtag) qs.set('etag', state.sessionEtag);

    try {
      const res = await apiGet(`/api/session?${qs.toString()}`);
      state.isLive = true;
      state.lastOkMs = Date.now();
      if (res.unchanged) {
        updateChrome();
        return;
      }
      state.sessionEtag = res.etag || '';
      state.sessionData = res;
      if (state.tab === 'session') renderSessionPanel();
      updateChrome();
    } catch {
      state.isLive = false;
      updateChrome();
    }
  }

  async function loadOverview(force = false) {
    const qs = new URLSearchParams({ days: '112' });
    if (!force && state.overviewEtag) qs.set('etag', state.overviewEtag);
    try {
      const res = await apiGet(`/api/overview?${qs.toString()}`);
      state.isLive = true;
      state.lastOkMs = Date.now();
      if (res.unchanged) {
        updateChrome();
        return;
      }
      state.overviewEtag = res.etag || '';
      state.overviewData = res;
      if (state.tab === 'overview') renderOverviewPanel();
      if (state.tab === 'sessions') renderSessionsPanel();
      updateChrome();
    } catch {
      state.isLive = false;
      updateChrome();
    }
  }

  function switchTab(tabName) {
    if (!tabName || state.tab === tabName) return;
    state.tab = tabName;
    hideTooltip();
    document.querySelectorAll('.tab').forEach((btn) => {
      const active = btn.dataset.tab === tabName;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `panel-${tabName}`);
    });

    if (tabName === 'session') {
      renderSessionPanel();
      loadSession(false);
    } else {
      if (!state.overviewData) loadOverview(true);
      else {
        renderActiveTab();
        loadOverview(false);
      }
    }
  }

  function selectSession(convId) {
    state.selectedConvId = convId && convId !== hostConvId() ? convId : '';
    state.sessionEtag = '';
    state.expandedTurns.clear();
    switchTab('session');
    loadSession(true);
  }

  // ---------- Event Wiring ----------
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('ctx-limit-select').addEventListener('change', (ev) => {
    state.limitOverride = ev.target.value;
    if (state.tab === 'session') renderSessionPanel();
  });

  $('lang-btn').addEventListener('click', () => {
    state.lang = state.lang === 'zh' ? 'en' : 'zh';
    renderActiveTab();
  });

  $('back-current-btn').addEventListener('click', () => selectSession(hostConvId()));

  $('refresh-btn').addEventListener('click', async () => {
    const btn = $('refresh-btn');
    btn.classList.add('spinning');
    await Promise.all([loadSession(true), loadOverview(true)]);
    setTimeout(() => btn.classList.remove('spinning'), 300);
  });

  // Boot & Live Poll Timers
  updateChrome();
  loadSession(true);
  loadOverview(true);

  setInterval(() => {
    if (!document.hidden && state.tab === 'session') {
      loadSession(false);
    }
  }, SESSION_POLL_MS);

  setInterval(() => {
    if (!document.hidden && (state.tab === 'overview' || state.tab === 'sessions')) {
      loadOverview(false);
    }
  }, OVERVIEW_POLL_MS);
})();
