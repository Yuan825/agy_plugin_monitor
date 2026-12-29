import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

const app = new App({ name: 'Antigravity Observatory', version: '1.1.0' }, {});

const S = {
  connected: false,
  loading: true,
  inFlight: false,
  error: null,
  tab: 'session',
  range: 'all',
  cmdFilter: 'all',
  autoRefresh: false, // Default OFF: zero background polling overhead
  lastUpdated: null,
  selectedId: null,
  recentSessions: [],
  session: null,
  overview: null,
  swarms: null,
  pricingDraft: null,
  pricingMsg: null,
};

let timer = null;

const esc = (v) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const fmtTok = (n) => {
  const v = Number(n || 0);
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return String(Math.round(v));
};

const fmtPct = (r) => `${(Number(r || 0) * 100).toFixed(1)}%`;
const fmtUsd = (v) => {
  const n = Number(v || 0);
  return n > 0 && n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`;
};
const fmtDur = (ms) => {
  if (ms == null) return '—';
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
};
const fmtTime = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
};

function applyTheme(ctx) {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.dataset.theme = ctx.theme;
  }
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

async function call(name, args = {}) {
  const res = await app.callServerTool({ name, arguments: args });
  return res?.structuredContent ?? null;
}

async function refresh(kind = 'current') {
  if (!S.connected || S.inFlight) return;
  S.inFlight = true;
  S.error = null;
  try {
    if (kind === 'session' || (kind === 'current' && (S.tab === 'session' || S.tab === 'commands'))) {
      const res = await call('app_get_session', { conversationId: S.selectedId || '' });
      if (res?.session) {
        S.session = res.session;
        S.selectedId = res.session.id;
      }
    } else if (kind === 'all' || (kind === 'current' && S.tab === 'all')) {
      const ov = await call('app_get_overview', { range: S.range });
      if (ov) {
        S.overview = ov;
        S.recentSessions = ov.sessions.slice(0, 30);
        if (!S.pricingDraft && ov.pricingRules) {
          S.pricingDraft = ov.pricingRules.map((r) => ({ ...r }));
        }
      }
    } else if (kind === 'swarm' || (kind === 'current' && S.tab === 'swarm')) {
      const sw = await call('app_get_swarms', {});
      if (sw) S.swarms = sw;
    }
    S.lastUpdated = new Date().toISOString();
    S.loading = false;
  } catch (e) {
    S.error = e?.message || String(e);
    S.loading = false;
  } finally {
    S.inFlight = false;
    render();
  }
}

function syncTimer() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  if (!S.autoRefresh) return;
  timer = setInterval(() => {
    if (!document.hidden && S.connected && !S.inFlight && S.tab !== 'all') {
      refresh('current');
    }
  }, 15000);
}

function renderSpark(turns) {
  if (!turns?.length) return `<div class="sub">No turns yet.</div>`;
  const list = turns.slice(-24);
  const maxT = Math.max(1000, ...list.map((t) => t.totalContext || 0));
  return `
    <div class="spark">
      ${list
        .map((t) => {
          const hCache = ((t.cacheReadTokens || 0) / maxT) * 100;
          const hIn = ((t.inputTokens || 0) / maxT) * 100;
          const hOut = ((t.outputTokens || 0) / maxT) * 100;
          const tip = `T${t.turn} (${t.modelDisplay}) | Cache: ${fmtTok(t.cacheReadTokens)} | In: ${fmtTok(t.inputTokens)} | Out: ${fmtTok(t.outputTokens)} | Hit: ${fmtPct(t.cacheHitRate)} | ${fmtUsd(t.cost)}`;
          return `<div class="col" title="${esc(tip)}">
            ${hOut > 0.5 ? `<div class="seg fill purp" style="height:${hOut.toFixed(1)}%"></div>` : ''}
            ${hIn > 0.5 ? `<div class="seg fill info" style="height:${hIn.toFixed(1)}%"></div>` : ''}
            ${hCache > 0.5 ? `<div class="seg fill ok" style="height:${hCache.toFixed(1)}%"></div>` : ''}
          </div>`;
        })
        .join('')}
    </div>
    <div class="legend">
      <span><span class="dot fill ok"></span>Cache Read</span>
      <span><span class="dot fill info"></span>Uncached Input</span>
      <span><span class="dot fill purp"></span>Output</span>
      <span class="sub">Hover bars for per-turn details</span>
    </div>
  `;
}

function renderSession() {
  const s = S.session;
  if (!s) return `<div class="empty">No local transcripts found.</div>`;
  const k = s.kpis;
  const fillCls = k.contextFillPct >= 80 ? 'err' : k.contextFillPct >= 55 ? 'warn' : 'info';

  return `
    <div class="kpis">
      <div class="kpi">
        <div class="kpi-l"><span>Context Window</span><span class="tag ${fillCls}">${k.contextFillPct.toFixed(1)}%</span></div>
        <div class="kpi-v">${fmtTok(k.activeContextTokens)}</div>
        <div class="track"><div class="fill ${fillCls}" style="width:${Math.min(100, k.contextFillPct).toFixed(1)}%"></div></div>
        <div class="kpi-s">Limit ${fmtTok(k.contextWindow)} · ${k.compactionCount} compaction${k.compactionCount === 1 ? '' : 's'}</div>
      </div>

      <div class="kpi">
        <div class="kpi-l"><span>Cache Hit Rate</span><span class="tag ok">Saved ${fmtUsd(k.cacheSavings)}</span></div>
        <div class="kpi-v" style="color:var(--ok)">${fmtPct(k.cacheHitRate)}</div>
        <div class="kpi-s">${fmtTok(k.cacheReadTokens)} hit · ${fmtTok(k.inputTokens)} miss</div>
      </div>

      <div class="kpi">
        <div class="kpi-l"><span>Tokens &amp; Est. Cost</span><span class="tag">${s.turnCount} turns</span></div>
        <div class="kpi-v">${fmtUsd(k.totalCost)}</div>
        <div class="kpi-s">${fmtTok(k.totalTokens)} tok (Out ${fmtTok(k.outputTokens)})</div>
      </div>

      <div class="kpi">
        <div class="kpi-l"><span>Commands</span><span class="tag ${k.failedCommandCount ? 'err' : 'ok'}">${k.failedCommandCount} failed</span></div>
        <div class="kpi-v">${k.commandCount}</div>
        <div class="kpi-s">${esc(s.lastModelDisplay)}</div>
      </div>
    </div>

    <div class="card">
      <div class="card-h"><span>Turn-by-Turn Token Usage</span><span class="sub">Last ${Math.min(24, s.turns.length)} of ${s.turnCount} turns</span></div>
      ${renderSpark(s.turns)}
      ${
        s.checkpoints?.length
          ? `<div class="sub">Compactions: ${s.checkpoints
              .map((c) => `Step #${c.stepIndex} (${fmtTok(c.preContext)} → ${fmtTok(c.postContext ?? 0)})`)
              .join(' · ')}</div>`
          : ''
      }
    </div>

    ${
      s.latestSteps?.length || s.latestFocus?.length
        ? `<div class="card">
            <div class="card-h"><span>Plan &amp; Focus</span><span class="sub">${s.latestSteps.length} steps</span></div>
            ${
              s.latestSteps.length
                ? `<div class="list">${s.latestSteps
                    .map(
                      (st) => `<div class="row" style="padding:3px 6px;background:var(--bg3);border-radius:4px">
                        <span>${st.status === 'done' ? '✓' : st.status === 'in_progress' ? '●' : st.status === 'failed' ? '✕' : '○'} ${esc(st.title)}</span>
                        <span class="tag">${esc(st.status)}</span>
                      </div>`
                    )
                    .join('')}</div>`
                : ''
            }
            ${
              s.latestFocus?.length
                ? `<div class="sub">Latest focus: ${esc(s.latestFocus[s.latestFocus.length - 1].focus)}</div>`
                : ''
            }
          </div>`
        : ''
    }

    <div class="card">
      <div class="card-h"><span>Recent Orchestration Turns</span><span class="sub">Latest 10 turns</span></div>
      <div class="list">
        ${s.turns
          .slice(-10)
          .reverse()
          .map(
            (t) => `<div class="item">
              <div class="row">
                <div class="grp">
                  <strong>T${t.turn}</strong>
                  <span class="tag ok">${fmtPct(t.cacheHitRate)} cache</span>
                  <span class="tag">${fmtTok(t.totalContext)} ctx</span>
                  <span class="tag">${fmtUsd(t.cost)}</span>
                  ${t.cacheAlert ? `<span class="tag warn">${esc(t.cacheAlert)}</span>` : ''}
                </div>
                <span class="sub">${fmtTime(t.timestamp)}</span>
              </div>
              ${t.thinking ? `<div style="color:var(--fg2)">${esc(t.thinking)}</div>` : ''}
              ${t.tools?.length ? `<div class="pills">${t.tools.map((x) => `<span class="pill">${esc(x)}</span>`).join('')}</div>` : '<div class="sub">Response only</div>'}
            </div>`
          )
          .join('')}
      </div>
    </div>
  `;
}

function renderCommands() {
  const s = S.session;
  if (!s) return `<div class="empty">No session selected.</div>`;
  const cmds = s.commands || [];
  const filtered = S.cmdFilter === 'failed' ? cmds.filter((c) => c.failed) : cmds;
  return `
    <div class="card">
      <div class="card-h">
        <span>Executed Commands (${filtered.length} / ${s.kpis.commandCount})</span>
        <div class="grp">
          <button class="btn ${S.cmdFilter === 'all' ? 'on' : ''}" data-cf="all">All</button>
          <button class="btn ${S.cmdFilter === 'failed' ? 'on' : ''}" data-cf="failed">Failed (${s.kpis.failedCommandCount})</button>
        </div>
      </div>
      ${
        filtered.length === 0
          ? `<div class="empty">No matching commands.</div>`
          : `<div class="list">
              ${filtered
                .slice()
                .reverse()
                .map(
                  (c) => `<div class="item ${c.failed ? 'err' : ''}">
                    <div class="row">
                      <div class="grp">
                        <strong>${esc(c.summary || 'Command')}</strong>
                        <span class="tag">T${c.turn}</span>
                        ${
                          c.exitCode !== null
                            ? `<span class="tag ${c.exitCode === 0 ? 'ok' : 'err'}">exit ${c.exitCode}</span>`
                            : c.failed
                            ? `<span class="tag err">error</span>`
                            : ''
                        }
                        <span class="tag">${fmtDur(c.durationMs)}</span>
                      </div>
                      <span class="sub">${fmtTime(c.startedAt)}</span>
                    </div>
                    <div class="code">${esc(c.commandLine)}</div>
                    ${c.outputPreview ? `<details><summary>Output preview</summary><div class="code" style="color:var(--fg2)">${esc(c.outputPreview)}</div></details>` : ''}
                  </div>`
                )
                .join('')}
            </div>`
      }
    </div>

    <div class="card">
      <div class="card-h"><span>Top Tools Used</span></div>
      <div class="pills">
        ${(s.toolStats || [])
          .map(
            (t) => `<span class="pill">${esc(t.name)} ×${t.count}${t.errors ? ` (${t.errors} err)` : ''}</span>`
          )
          .join('')}
      </div>
    </div>
  `;
}

function renderSwarm() {
  if (!S.swarms) return `<div class="empty">Click Refresh or wait a moment to scan Swarm runs...</div>`;
  if (S.swarms.swarmCount === 0) {
    return `<div class="empty"><strong>No Swarm runs found yet.</strong><div class="sub" style="margin-top:4px">When you use <code>/swarm</code>, Observatory reads <code>plan.json</code> and aggregates Coordinator + Worker tokens, costs, and board events here.</div></div>`;
  }
  return S.swarms.swarms
    .map(
      (sw) => `<div class="card">
        <div class="card-h">
          <span>${esc(sw.title)} <span class="tag purp">Swarm</span></span>
          <button class="btn" data-open="${esc(sw.conversationId)}">Open Coordinator</button>
        </div>
        ${sw.goalLine ? `<div class="sub">${esc(sw.goalLine)}</div>` : ''}
        <div class="kpis">
          <div class="kpi"><div class="kpi-l"><span>Combined Tokens</span></div><div class="kpi-v">${fmtTok(sw.totals.totalTokens)}</div></div>
          <div class="kpi"><div class="kpi-l"><span>Cache Hit</span></div><div class="kpi-v" style="color:var(--ok)">${fmtPct(sw.totals.cacheHitRate)}</div></div>
          <div class="kpi"><div class="kpi-l"><span>Est. Cost</span></div><div class="kpi-v">${fmtUsd(sw.totals.estimatedCost)}</div></div>
          <div class="kpi"><div class="kpi-l"><span>Workers / Cmds</span></div><div class="kpi-v">${sw.totals.workerCount} / ${sw.totals.commands}</div></div>
        </div>
        ${
          sw.workers.length
            ? `<div class="tbl"><table>
                <thead><tr><th>Worker</th><th>Status</th><th>Model</th><th class="num">Tokens</th><th class="num">Cost</th></tr></thead>
                <tbody>${sw.workers
                  .map(
                    (w) => `<tr ${w.conversationId ? `class="click" data-open="${esc(w.conversationId)}"` : ''}>
                      <td><strong>@${esc(w.name)}</strong></td>
                      <td><span class="tag">${esc(w.status)}</span></td>
                      <td class="sub">${esc(w.model)}</td>
                      <td class="num">${fmtTok(w.totalTokens)}</td>
                      <td class="num">${fmtUsd(w.estimatedCost)}</td>
                    </tr>`
                  )
                  .join('')}</tbody>
              </table></div>`
            : ''
        }
        ${
          sw.events.length
            ? `<details><summary>Board events (${sw.events.length})</summary><div class="list" style="margin-top:6px">${sw.events
                .slice()
                .reverse()
                .map(
                  (e) => `<div class="item"><div class="row"><span><span class="pill">${esc(e.tool)}${e.action ? ':' + esc(e.action) : ''}</span> ${e.name ? '@' + esc(e.name) : ''}</span><span class="sub">T${e.turn}</span></div>${e.text ? `<div class="sub">${esc(e.text)}</div>` : ''}</div>`
                )
                .join('')}</div></details>`
            : ''
        }
      </div>`
    )
    .join('');
}

function renderAll() {
  const ov = S.overview;
  if (!ov) return `<div class="empty">Loading all sessions...</div>`;
  const sum = ov.summary;
  const rules = S.pricingDraft || ov.pricingRules || [];

  return `
    <div class="card">
      <div class="card-h">
        <span>Global Summary</span>
        <div class="grp">
          ${['today', '7d', '30d', 'all']
            .map((r) => `<button class="btn ${S.range === r ? 'on' : ''}" data-range="${r}">${r.toUpperCase()}</button>`)
            .join('')}
        </div>
      </div>
      <div class="kpis">
        <div class="kpi"><div class="kpi-l"><span>Sessions</span></div><div class="kpi-v">${sum.sessionCount}</div><div class="kpi-s">${sum.totalTurns} turns · ${sum.swarmCount} swarms</div></div>
        <div class="kpi"><div class="kpi-l"><span>Total Tokens</span></div><div class="kpi-v">${fmtTok(sum.totalTokens)}</div><div class="kpi-s">Cache ${fmtTok(sum.totalCacheReadTokens)}</div></div>
        <div class="kpi"><div class="kpi-l"><span>Cache Hit</span></div><div class="kpi-v" style="color:var(--ok)">${fmtPct(sum.cacheHitRate)}</div><div class="kpi-s">Saved ${fmtUsd(sum.cacheSavings)}</div></div>
        <div class="kpi"><div class="kpi-l"><span>Est. API Cost</span></div><div class="kpi-v">${fmtUsd(sum.estimatedCost)}</div><div class="kpi-s">${sum.totalCommands} cmds (${sum.totalFailedCommands} err)</div></div>
      </div>
    </div>

    <div class="card">
      <div class="card-h"><span>Models</span></div>
      <div class="tbl"><table>
        <thead><tr><th>Model</th><th class="num">Turns</th><th class="num">Cache Hit</th><th class="num">Tokens</th><th class="num">Est. Cost</th></tr></thead>
        <tbody>${ov.models
          .map(
            (m) => `<tr>
              <td><strong>${esc(m.displayName)}</strong></td>
              <td class="num">${m.turns}</td>
              <td class="num" style="color:var(--ok)">${fmtPct(m.cacheHitRate)}</td>
              <td class="num">${fmtTok(m.inputTokens + m.cacheReadTokens + m.outputTokens)}</td>
              <td class="num"><strong>${fmtUsd(m.totalCost)}</strong></td>
            </tr>`
          )
          .join('')}</tbody>
      </table></div>
    </div>

    <div class="card">
      <div class="card-h"><span>Sessions (${ov.sessions.length})</span><span class="sub">Click row to inspect</span></div>
      <div class="tbl"><table>
        <thead><tr><th>Session</th><th class="num">Turns</th><th class="num">Ctx%</th><th class="num">Cache</th><th class="num">Cost</th></tr></thead>
        <tbody>${ov.sessions
          .map(
            (s) => `<tr class="click" data-open="${esc(s.id)}">
              <td class="trunc" title="${esc(s.title)}">${s.isSwarmCoordinator ? '<span class="tag purp">Swarm</span> ' : ''}${esc(s.title)}</td>
              <td class="num">${s.turnCount}</td>
              <td class="num">${s.contextFillPct.toFixed(0)}%</td>
              <td class="num" style="color:var(--ok)">${fmtPct(s.cacheHitRate)}</td>
              <td class="num"><strong>${fmtUsd(s.estimatedCost)}</strong></td>
            </tr>`
          )
          .join('')}</tbody>
      </table></div>
    </div>

    <details class="card">
      <summary><strong>API Cost Estimation Rates (USD / 1M Tokens)</strong> ${S.pricingMsg ? `<span class="tag ok">${esc(S.pricingMsg)}</span>` : ''}</summary>
      <div class="tbl" style="margin-top:8px"><table>
        <thead><tr><th>Label</th><th>Pattern</th><th class="num">Window</th><th class="num">In</th><th class="num">Cache</th><th class="num">Out</th></tr></thead>
        <tbody>${rules
          .map(
            (r, i) => `<tr>
              <td>${esc(r.label)}</td>
              <td class="mono sub">${esc(r.pattern)}</td>
              <td class="num"><input class="pinp" type="number" data-pi="${i}" data-pf="contextWindow" value="${esc(r.contextWindow)}" /></td>
              <td class="num"><input class="pinp" type="number" step="0.01" data-pi="${i}" data-pf="inputPer1M" value="${esc(r.inputPer1M)}" /></td>
              <td class="num"><input class="pinp" type="number" step="0.01" data-pi="${i}" data-pf="cacheReadPer1M" value="${esc(r.cacheReadPer1M)}" /></td>
              <td class="num"><input class="pinp" type="number" step="0.05" data-pi="${i}" data-pf="outputPer1M" value="${esc(r.outputPer1M)}" /></td>
            </tr>`
          )
          .join('')}</tbody>
      </table></div>
      <div class="grp" style="margin-top:8px">
        <button class="btn pri" id="saveRatesBtn">Save Rates</button>
        <button class="btn" id="resetRatesBtn">Reset Defaults</button>
      </div>
    </details>
  `;
}

function render() {
  const root = document.getElementById('app');
  if (!root) return;
  let body = '';
  if (S.loading && !S.session && !S.overview) {
    body = `<div class="empty">Loading telemetry...</div>`;
  } else if (S.tab === 'session') body = renderSession();
  else if (S.tab === 'commands') body = renderCommands();
  else if (S.tab === 'swarm') body = renderSwarm();
  else body = renderAll();

  root.innerHTML = `
    <div class="bar">
      <div class="row">
        <div class="grp">
          <span class="title">Observatory</span>
          <span class="tag ok">Read-Only</span>
        </div>
        <div class="grp">
          <select id="sel">
            ${S.recentSessions
              .map(
                (s) =>
                  `<option value="${esc(s.id)}" ${s.id === S.selectedId ? 'selected' : ''}>${esc(s.title.slice(0, 40))} (${s.turnCount}t · ${fmtUsd(s.estimatedCost)})</option>`
              )
              .join('')}
          </select>
          <button class="btn ${S.autoRefresh ? 'on' : ''}" id="autoBtn">${S.autoRefresh ? 'Auto 15s' : 'Manual'}</button>
          <button class="btn" id="refBtn">↻</button>
        </div>
      </div>
      <div class="row">
        <div class="tabs">
          <button class="tab ${S.tab === 'session' ? 'on' : ''}" data-tab="session">Session</button>
          <button class="tab ${S.tab === 'commands' ? 'on' : ''}" data-tab="commands">Commands</button>
          <button class="tab ${S.tab === 'swarm' ? 'on' : ''}" data-tab="swarm">Swarm</button>
          <button class="tab ${S.tab === 'all' ? 'on' : ''}" data-tab="all">All &amp; Rates</button>
        </div>
        <span class="sub">${S.lastUpdated ? fmtTime(S.lastUpdated) : ''}</span>
      </div>
    </div>
    <div class="main">
      ${S.error ? `<div class="item err">${esc(S.error)}</div>` : ''}
      ${body}
    </div>
  `;

  document.getElementById('sel')?.addEventListener('change', (e) => {
    S.selectedId = e.target.value;
    refresh('session');
  });
  document.getElementById('refBtn')?.addEventListener('click', () => refresh('current'));
  document.getElementById('autoBtn')?.addEventListener('click', () => {
    S.autoRefresh = !S.autoRefresh;
    syncTimer();
    render();
  });
  document.querySelectorAll('[data-tab]').forEach((el) =>
    el.addEventListener('click', () => {
      S.tab = el.getAttribute('data-tab');
      render();
      if (S.tab === 'all' && !S.overview) refresh('all');
      else if (S.tab === 'swarm' && !S.swarms) refresh('swarm');
    })
  );
  document.querySelectorAll('[data-cf]').forEach((el) =>
    el.addEventListener('click', () => {
      S.cmdFilter = el.getAttribute('data-cf');
      render();
    })
  );
  document.querySelectorAll('[data-range]').forEach((el) =>
    el.addEventListener('click', () => {
      S.range = el.getAttribute('data-range');
      refresh('all');
    })
  );
  document.querySelectorAll('[data-open]').forEach((el) =>
    el.addEventListener('click', () => {
      S.selectedId = el.getAttribute('data-open');
      S.tab = 'session';
      render();
      refresh('session');
    })
  );
  document.querySelectorAll('[data-pi]').forEach((el) =>
    el.addEventListener('change', (e) => {
      const i = Number(el.getAttribute('data-pi'));
      const f = el.getAttribute('data-pf');
      if (S.pricingDraft?.[i]) S.pricingDraft[i][f] = Number(e.target.value);
    })
  );
  document.getElementById('saveRatesBtn')?.addEventListener('click', async () => {
    const res = await call('app_save_pricing', { rules: S.pricingDraft });
    if (res?.rules) S.pricingDraft = res.rules.map((r) => ({ ...r }));
    S.pricingMsg = 'Saved';
    await refresh('all');
    await refresh('session');
  });
  document.getElementById('resetRatesBtn')?.addEventListener('click', async () => {
    const res = await call('app_save_pricing', { reset: true });
    if (res?.rules) S.pricingDraft = res.rules.map((r) => ({ ...r }));
    S.pricingMsg = 'Reset';
    await refresh('all');
    await refresh('session');
  });
}

app.ontoolinput = () => {
  S.loading = true;
  render();
};

app.ontoolresult = (result) => {
  const sc = result?.structuredContent;
  if (!sc) return;
  if (sc.initialTab) S.tab = sc.initialTab;
  if (sc.selectedConversationId) S.selectedId = sc.selectedConversationId;
  if (Array.isArray(sc.sessions)) S.recentSessions = sc.sessions;
  if (sc.session) S.session = sc.session;
  if (sc.pricingRules) S.pricingDraft = sc.pricingRules.map((r) => ({ ...r }));
  S.lastUpdated = new Date().toISOString();
  S.loading = false;
  render();
};

app.onhostcontextchanged = (ctx) => applyTheme(ctx);

async function boot() {
  render();
  await app.connect();
  S.connected = true;
  applyTheme(app.getHostContext());
  if (!S.session) {
    await refresh('all');
    if (S.recentSessions[0]?.id && !S.selectedId) S.selectedId = S.recentSessions[0].id;
    await refresh('session');
  }
}

boot().catch((e) => {
  S.error = e?.message || String(e);
  S.loading = false;
  render();
});
