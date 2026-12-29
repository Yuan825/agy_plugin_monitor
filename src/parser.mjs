import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { formatModelName } from './pricing.mjs';

const SWARM_TOOLS = new Set(['swarm', 'post_message', 'read_board', 'swarm_wait']);
const SUBAGENT_TOOLS = new Set(['invoke_subagent', 'manage_subagents', 'send_message']);

function decodeArg(val) {
  if (typeof val !== 'string') return val;
  const s = val.trim();
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith('{') && s.endsWith('}')) ||
    (s.startsWith('[') && s.endsWith(']')) ||
    s === 'true' ||
    s === 'false' ||
    /^-?\d+(\.\d+)?$/.test(s)
  ) {
    try {
      return JSON.parse(s);
    } catch {
      return val;
    }
  }
  return val;
}

function decodeArgs(args) {
  if (!args || typeof args !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(args)) out[k] = decodeArg(v);
  return out;
}

function extractTitle(content) {
  if (!content || typeof content !== 'string') return '';
  const m = content.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  let text = m
    ? m[1]
    : content
        .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
        .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, '')
        .replace(/<[^>]+>/g, ' ');
  text = text.replace(/\s+/g, ' ').trim();
  return text.length > 80 ? text.slice(0, 77) + '...' : text;
}

function parseGenericTiming(content) {
  if (!content || typeof content !== 'string') {
    return { startedAt: null, durationMs: null, body: '' };
  }
  const lines = content.split(/\r?\n/, 7);
  let startedAt = null;
  let completedAt = null;
  let skip = 0;

  for (let i = 0; i < Math.min(lines.length, 4); i++) {
    const line = lines[i];
    if (line.startsWith('Created At:')) {
      startedAt = line.slice(11).trim();
      skip = i + 1;
    } else if (line.startsWith('Completed At:')) {
      completedAt = line.slice(13).trim();
      skip = i + 1;
    } else {
      break;
    }
  }

  let durationMs = null;
  if (startedAt && completedAt) {
    const t0 = Date.parse(startedAt);
    const t1 = Date.parse(completedAt);
    if (!Number.isNaN(t0) && !Number.isNaN(t1) && t1 >= t0) durationMs = t1 - t0;
  }

  // Extract only a compact preview without splitting entire large output strings
  let offset = 0;
  for (let i = 0; i < skip; i++) {
    const idx = content.indexOf('\n', offset);
    if (idx === -1) {
      offset = content.length;
      break;
    }
    offset = idx + 1;
  }
  const body = content.slice(offset, offset + 280).trim();
  return { startedAt, durationMs, body };
}

function safeReadJson(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function getBrainRoots() {
  const roots = [];
  if (process.env.ANTIGRAVITY_BRAIN_DIR) {
    roots.push({ surface: 'custom', dir: process.env.ANTIGRAVITY_BRAIN_DIR });
  }
  const home = os.homedir();
  for (const [surface, folder] of [
    ['antigravity', 'antigravity'],
    ['ide', 'antigravity-ide'],
    ['cli', 'antigravity-cli'],
  ]) {
    const dir = path.join(home, '.gemini', folder, 'brain');
    if (fs.existsSync(dir)) roots.push({ surface, dir });
  }
  return roots;
}

function listTranscriptMeta() {
  const list = [];
  for (const root of getBrainRoots()) {
    let entries;
    try {
      entries = fs.readdirSync(root.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const convId = entry.name;
      const convDir = path.join(root.dir, convId);
      const transcriptPath = path.join(convDir, '.system_generated', 'logs', 'transcript.jsonl');
      try {
        const st = fs.statSync(transcriptPath);
        const swarmPlanPath = path.join(convDir, '.system_generated', 'swarm', 'plan.json');
        let swarmMtimeMs = 0;
        try {
          swarmMtimeMs = fs.statSync(swarmPlanPath).mtimeMs;
        } catch {
          // no swarm plan
        }
        list.push({
          id: convId,
          surface: root.surface,
          convDir,
          transcriptPath,
          swarmPlanPath,
          mtimeMs: st.mtimeMs,
          size: st.size,
          swarmMtimeMs,
        });
      } catch {
        // missing transcript
      }
    }
  }
  list.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return list;
}

function parseTranscript(meta) {
  const raw = fs.readFileSync(meta.transcriptPath, 'utf8');
  const lines = raw.split(/\r?\n/);

  let title = '';
  let createdAt = null;
  let updatedAt = new Date(meta.mtimeMs).toISOString();
  let lastModel = 'unknown';
  let turnNum = 0;
  let errorCount = 0;
  let isSwarmWorker = false;

  let totalInputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalOutputTokens = 0;

  const modelUsage = new Map();
  const toolStats = new Map();
  const turns = [];
  const checkpoints = [];
  const commands = [];
  const subagents = [];
  const swarmEvents = [];
  const swarmWorkers = new Map();
  const linkedWorkerIds = new Set();
  let latestSteps = [];
  let latestFocus = [];
  let swarmTitle = null;

  let pendingCalls = [];
  let pendingIdx = 0;
  let lastTurnContext = 0;
  let lastTurnCacheRate = null;
  let lastWasCheckpoint = false;

  const bumpTool = (name) => {
    let s = toolStats.get(name);
    if (!s) {
      s = { name, count: 0, errors: 0 };
      toolStats.set(name, s);
    }
    return s;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    let step;
    try {
      step = JSON.parse(line);
    } catch {
      continue;
    }

    const type = step.type;
    const stepIndex = Number(step.step_index ?? i);
    const ts = step.created_at || null;
    if (ts && !createdAt) createdAt = ts;
    if (ts) updatedAt = ts;

    if (type === 'USER_INPUT') {
      const content = String(step.content || '');
      if (!title) title = extractTitle(content);
      if (content.includes('<swarm_worker')) isSwarmWorker = true;
      pendingCalls = [];
      pendingIdx = 0;
      continue;
    }

    if (type === 'ERROR_MESSAGE') {
      errorCount += 1;
      continue;
    }

    if (type === 'CHECKPOINT') {
      const inp = Number(step.input_tokens || 0);
      const cache = Number(step.cache_read_tokens || 0);
      const out = Number(step.output_tokens || 0);
      totalInputTokens += inp;
      totalCacheReadTokens += cache;
      totalOutputTokens += out;
      checkpoints.push({
        stepIndex,
        timestamp: ts,
        preContext: lastTurnContext,
        postContext: null,
        freed: 0,
      });
      lastWasCheckpoint = true;
      continue;
    }

    if (type === 'PLANNER_RESPONSE') {
      turnNum += 1;
      const model = step.model || lastModel || 'unknown';
      lastModel = model;

      const inp = Number(step.input_tokens || 0);
      const cache = Number(step.cache_read_tokens || 0);
      const out = Number(step.output_tokens || 0);
      const totalInput = inp + cache;
      const totalContext = totalInput + out;
      const cacheHitRate = totalInput > 0 ? cache / totalInput : 0;

      totalInputTokens += inp;
      totalCacheReadTokens += cache;
      totalOutputTokens += out;

      let mu = modelUsage.get(model);
      if (!mu) {
        mu = {
          model,
          displayName: formatModelName(model),
          turns: 0,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
        };
        modelUsage.set(model, mu);
      }
      mu.turns += 1;
      mu.inputTokens += inp;
      mu.cacheReadTokens += cache;
      mu.outputTokens += out;

      if (lastWasCheckpoint && checkpoints.length > 0) {
        const cp = checkpoints[checkpoints.length - 1];
        if (cp.postContext === null) {
          cp.postContext = totalInput;
          cp.freed = Math.max(0, (cp.preContext || 0) - totalInput);
        }
      }

      let cacheAlert = null;
      if (turnNum > 1 && totalInput >= 5000) {
        if (lastWasCheckpoint) cacheAlert = 'Post-compaction reset';
        else if (lastTurnCacheRate !== null && lastTurnCacheRate >= 0.5 && cacheHitRate < 0.25) {
          cacheAlert = 'Cache hit drop';
        }
      }

      const rawCalls = Array.isArray(step.tool_calls) ? step.tool_calls : [];
      const calls = rawCalls.map((tc) => {
        const name = String(tc.name || 'unknown');
        const args = decodeArgs(tc.args);
        bumpTool(name).count += 1;
        return { turn: turnNum, plannerStep: stepIndex, timestamp: ts, name, args };
      });

      for (const c of calls) {
        if (c.name === 'update_steps' && Array.isArray(c.args.steps)) {
          latestSteps = c.args.steps.map((s) => ({
            title: String(s?.title || ''),
            status: String(s?.status || 'pending'),
          }));
        } else if (c.name === 'update_focus' && c.args.focus) {
          latestFocus.push({ turn: turnNum, timestamp: ts, focus: String(c.args.focus) });
          if (latestFocus.length > 8) latestFocus.shift();
        } else if (SWARM_TOOLS.has(c.name)) {
          swarmEvents.push({
            turn: turnNum,
            timestamp: ts,
            tool: c.name,
            action: c.args.action || null,
            name: c.args.name || null,
            channel: c.args.channel || 'main',
            text: String(c.args.text || c.args.brief || c.args.title || '').slice(0, 200),
          });
          if (c.name === 'swarm') {
            const act = String(c.args.action || '');
            if (act === 'title' && c.args.title) swarmTitle = String(c.args.title);
            else if (act === 'add' && c.args.name) {
              const wName = String(c.args.name);
              swarmWorkers.set(wName, {
                name: wName,
                model: c.args.model ? String(c.args.model) : model,
                workspace: c.args.workspace ? String(c.args.workspace) : 'inherit',
                brief: String(c.args.brief || '').slice(0, 180),
                status: 'active',
                conversationId: null,
              });
            } else if (act === 'kill' && c.args.name) {
              const w = swarmWorkers.get(String(c.args.name));
              if (w) w.status = 'killed';
            } else if (act === 'model' && c.args.name && c.args.model) {
              const w = swarmWorkers.get(String(c.args.name));
              if (w) w.model = String(c.args.model);
            }
          }
        }
      }

      turns.push({
        turn: turnNum,
        stepIndex,
        timestamp: ts,
        model,
        modelDisplay: formatModelName(model),
        inputTokens: inp,
        cacheReadTokens: cache,
        outputTokens: out,
        totalContext,
        cacheHitRate,
        cacheAlert,
        thinking: String(step.thinking || '').trim().slice(0, 220),
        tools: calls.map((c) => c.name),
      });

      pendingCalls = calls;
      pendingIdx = 0;
      lastTurnContext = totalContext;
      lastTurnCacheRate = cacheHitRate;
      lastWasCheckpoint = false;
      continue;
    }

    if (type === 'GENERIC') {
      const call = pendingIdx < pendingCalls.length ? pendingCalls[pendingIdx++] : null;
      const content = String(step.content || '');
      const exitCode =
        step.exit_code !== undefined && step.exit_code !== null ? Number(step.exit_code) : null;
      const errText = step.error ? String(step.error) : null;
      const failed =
        Boolean(errText) ||
        (exitCode !== null && exitCode !== 0) ||
        String(step.status || '').toUpperCase() === 'ERROR';

      if (failed) errorCount += 1;
      if (!call) continue;
      if (failed) bumpTool(call.name).errors += 1;

      if (call.name === 'run_command') {
        const { startedAt, durationMs, body } = parseGenericTiming(content);
        commands.push({
          stepIndex,
          turn: call.turn,
          summary: String(call.args.toolSummary || ''),
          commandLine: String(call.args.CommandLine || '').slice(0, 400),
          startedAt: startedAt || call.timestamp || ts,
          durationMs,
          exitCode,
          error: errText ? errText.slice(0, 160) : null,
          failed,
          outputPreview: body,
        });
      } else if (SUBAGENT_TOOLS.has(call.name)) {
        subagents.push({
          turn: call.turn,
          tool: call.name,
          role: String(call.args.Role || call.args.TypeName || call.args.Recipient || 'subagent'),
          prompt: String(call.args.Prompt || call.args.Message || '').slice(0, 140),
          failed,
        });
      } else if (SWARM_TOOLS.has(call.name)) {
        const ids = content.match(
          /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
        );
        if (ids) {
          for (const uid of ids) {
            if (uid.toLowerCase() !== meta.id.toLowerCase()) {
              linkedWorkerIds.add(uid);
              if (call.name === 'swarm' && call.args.action === 'add' && call.args.name) {
                const w = swarmWorkers.get(String(call.args.name));
                if (w && !w.conversationId) w.conversationId = uid;
              }
            }
          }
        }
      }
    }
  }

  const swarmPlan = meta.swarmMtimeMs > 0 ? safeReadJson(meta.swarmPlanPath) : null;
  if (swarmPlan?.tasks) {
    for (const [wName, desc] of Object.entries(swarmPlan.tasks)) {
      if (!swarmWorkers.has(wName)) {
        swarmWorkers.set(wName, {
          name: wName,
          model: lastModel,
          workspace: 'inherit',
          brief: String(desc || '').slice(0, 180),
          status: 'active',
          conversationId: null,
        });
      }
    }
  }

  const hasSwarm = Boolean(swarmPlan) || swarmEvents.length > 0 || swarmWorkers.size > 0;
  const totalInAll = totalInputTokens + totalCacheReadTokens;
  const latestTurn = turns.length > 0 ? turns[turns.length - 1] : null;

  return {
    id: meta.id,
    surface: meta.surface,
    title: title || `Session ${meta.id.slice(0, 8)}`,
    updatedAt,
    mtimeMs: meta.mtimeMs,
    lastModel,
    lastModelDisplay: formatModelName(lastModel),
    turnCount: turns.length,
    errorCount,
    totalInputTokens,
    totalCacheReadTokens,
    totalOutputTokens,
    totalTokens: totalInAll + totalOutputTokens,
    cacheHitRate: totalInAll > 0 ? totalCacheReadTokens / totalInAll : 0,
    activeContextTokens: latestTurn ? latestTurn.totalContext : 0,
    activeModel: latestTurn ? latestTurn.model : lastModel,
    compactionCount: checkpoints.length,
    commandCount: commands.length,
    failedCommandCount: commands.filter((c) => c.failed).length,
    subagentCount: subagents.length,
    isSwarmCoordinator: hasSwarm,
    isSwarmWorker,
    modelUsage: Array.from(modelUsage.values()),
    toolStats: Array.from(toolStats.values()).sort((a, b) => b.count - a.count),
    turns,
    checkpoints,
    commands,
    latestSteps,
    latestFocus,
    subagents,
    swarm: hasSwarm
      ? {
          title: swarmPlan?.goal?.title || swarmTitle || title || `Swarm ${meta.id.slice(0, 8)}`,
          goalLine: swarmPlan?.goal?.line || '',
          threads: swarmPlan?.threads || [],
          workers: Array.from(swarmWorkers.values()),
          linkedWorkerIds: Array.from(linkedWorkerIds),
          events: swarmEvents.slice(-50),
        }
      : null,
  };
}

export class TranscriptStore {
  constructor(pricingStore) {
    this.pricingStore = pricingStore;
    this.cache = new Map();
  }

  getOrParse(meta) {
    const key = `${meta.surface}:${meta.id}`;
    const hit = this.cache.get(key);
    if (
      hit &&
      hit.mtimeMs === meta.mtimeMs &&
      hit.size === meta.size &&
      hit.swarmMtimeMs === meta.swarmMtimeMs
    ) {
      return hit.record;
    }
    const record = parseTranscript(meta);
    this.cache.set(key, {
      mtimeMs: meta.mtimeMs,
      size: meta.size,
      swarmMtimeMs: meta.swarmMtimeMs,
      record,
    });
    return record;
  }

  computeCost(record) {
    let inputCost = 0;
    let cacheCost = 0;
    let outputCost = 0;
    let cacheSavings = 0;
    for (const mu of record.modelUsage) {
      const e = this.pricingStore.estimateCost(
        mu.model,
        mu.inputTokens,
        mu.cacheReadTokens,
        mu.outputTokens
      );
      inputCost += e.inputCost;
      cacheCost += e.cacheCost;
      outputCost += e.outputCost;
      cacheSavings += e.cacheSavings;
    }
    return {
      inputCost,
      cacheCost,
      outputCost,
      totalCost: inputCost + cacheCost + outputCost,
      cacheSavings,
    };
  }

  // Fast startup: only parses the requested session + recent session headers (max 20)
  getBootstrap(conversationId) {
    const metas = listTranscriptMeta();
    const recentMetas = metas.slice(0, 20);
    const sessions = [];

    for (const m of recentMetas) {
      try {
        const r = this.getOrParse(m);
        const c = this.computeCost(r);
        sessions.push({
          id: r.id,
          title: r.title,
          turnCount: r.turnCount,
          estimatedCost: c.totalCost,
          isSwarmCoordinator: r.isSwarmCoordinator,
          updatedAt: r.updatedAt,
        });
      } catch {
        // skip
      }
    }

    const targetMeta =
      (conversationId
        ? metas.find((m) => m.id === conversationId || m.id.startsWith(conversationId))
        : null) ||
      metas[0] ||
      null;

    const session = targetMeta ? this.buildSessionView(this.getOrParse(targetMeta)) : null;

    return {
      totalSessionCount: metas.length,
      sessions,
      session,
      pricingRules: this.pricingStore.getRules(),
    };
  }

  // Single-session fast path: NEVER scans/parses other conversations!
  getSessionDetail(conversationId) {
    const metas = listTranscriptMeta();
    const targetMeta =
      (conversationId
        ? metas.find((m) => m.id === conversationId || m.id.startsWith(conversationId))
        : null) ||
      metas[0] ||
      null;
    if (!targetMeta) return null;
    return this.buildSessionView(this.getOrParse(targetMeta));
  }

  buildSessionView(r) {
    const cost = this.computeCost(r);
    const rule = this.pricingStore.matchModel(r.activeModel);
    const contextWindow = rule.contextWindow;
    const contextFillPct =
      contextWindow > 0 ? Math.min(100, (r.activeContextTokens / contextWindow) * 100) : 0;

    // Keep payload compact: last 30 turns, last 40 commands
    const recentTurns = r.turns.slice(-30).map((t) => {
      const est = this.pricingStore.estimateCost(
        t.model,
        t.inputTokens,
        t.cacheReadTokens,
        t.outputTokens
      );
      return { ...t, cost: est.totalCost };
    });

    return {
      generatedAt: new Date().toISOString(),
      id: r.id,
      surface: r.surface,
      title: r.title,
      updatedAt: r.updatedAt,
      lastModelDisplay: r.lastModelDisplay,
      turnCount: r.turnCount,
      errorCount: r.errorCount,
      kpis: {
        inputTokens: r.totalInputTokens,
        cacheReadTokens: r.totalCacheReadTokens,
        outputTokens: r.totalOutputTokens,
        totalTokens: r.totalTokens,
        cacheHitRate: r.cacheHitRate,
        activeContextTokens: r.activeContextTokens,
        contextWindow,
        contextFillPct,
        compactionCount: r.compactionCount,
        commandCount: r.commandCount,
        failedCommandCount: r.failedCommandCount,
        subagentCount: r.subagentCount,
        ...cost,
      },
      turns: recentTurns,
      checkpoints: r.checkpoints.slice(-10),
      latestSteps: r.latestSteps,
      latestFocus: r.latestFocus,
      subagents: r.subagents.slice(-15),
      commands: r.commands.slice(-40),
      toolStats: r.toolStats.slice(0, 15),
      isSwarmCoordinator: r.isSwarmCoordinator,
    };
  }

  getOverview({ range = 'all', search = '' } = {}) {
    const metas = listTranscriptMeta();
    const now = Date.now();
    let cutoff = 0;
    if (range === 'today') {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      cutoff = d.getTime();
    } else if (range === '7d') {
      cutoff = now - 7 * 86400_000;
    } else if (range === '30d') {
      cutoff = now - 30 * 86400_000;
    }

    const q = String(search || '').trim().toLowerCase();
    const modelAgg = new Map();
    const sessions = [];

    let totalInput = 0;
    let totalCache = 0;
    let totalOutput = 0;
    let totalCost = 0;
    let totalSavings = 0;
    let totalCommands = 0;
    let totalFailed = 0;
    let totalTurns = 0;
    let swarmCount = 0;

    for (const m of metas) {
      if (cutoff && m.mtimeMs < cutoff) continue;
      let r;
      try {
        r = this.getOrParse(m);
      } catch {
        continue;
      }
      if (q && !`${r.title} ${r.id} ${r.lastModel}`.toLowerCase().includes(q)) continue;

      const c = this.computeCost(r);
      const cw = this.pricingStore.matchModel(r.activeModel).contextWindow;
      const fill = cw > 0 ? Math.min(100, (r.activeContextTokens / cw) * 100) : 0;

      totalInput += r.totalInputTokens;
      totalCache += r.totalCacheReadTokens;
      totalOutput += r.totalOutputTokens;
      totalCost += c.totalCost;
      totalSavings += c.cacheSavings;
      totalCommands += r.commandCount;
      totalFailed += r.failedCommandCount;
      totalTurns += r.turnCount;
      if (r.isSwarmCoordinator) swarmCount += 1;

      for (const mu of r.modelUsage) {
        const est = this.pricingStore.estimateCost(
          mu.model,
          mu.inputTokens,
          mu.cacheReadTokens,
          mu.outputTokens
        );
        let agg = modelAgg.get(mu.model);
        if (!agg) {
          agg = {
            model: mu.model,
            displayName: mu.displayName,
            turns: 0,
            inputTokens: 0,
            cacheReadTokens: 0,
            outputTokens: 0,
            totalCost: 0,
            cacheSavings: 0,
          };
          modelAgg.set(mu.model, agg);
        }
        agg.turns += mu.turns;
        agg.inputTokens += mu.inputTokens;
        agg.cacheReadTokens += mu.cacheReadTokens;
        agg.outputTokens += mu.outputTokens;
        agg.totalCost += est.totalCost;
        agg.cacheSavings += est.cacheSavings;
      }

      sessions.push({
        id: r.id,
        title: r.title,
        lastModelDisplay: r.lastModelDisplay,
        turnCount: r.turnCount,
        contextFillPct: fill,
        cacheHitRate: r.cacheHitRate,
        commandCount: r.commandCount,
        failedCommandCount: r.failedCommandCount,
        isSwarmCoordinator: r.isSwarmCoordinator,
        estimatedCost: c.totalCost,
        updatedAt: r.updatedAt,
      });
    }

    const totalInAll = totalInput + totalCache;
    const models = Array.from(modelAgg.values())
      .map((m) => ({
        ...m,
        cacheHitRate:
          m.inputTokens + m.cacheReadTokens > 0
            ? m.cacheReadTokens / (m.inputTokens + m.cacheReadTokens)
            : 0,
      }))
      .sort((a, b) => b.totalCost - a.totalCost);

    return {
      generatedAt: new Date().toISOString(),
      range,
      summary: {
        sessionCount: sessions.length,
        totalTurns,
        totalInputTokens: totalInput,
        totalCacheReadTokens: totalCache,
        totalOutputTokens: totalOutput,
        totalTokens: totalInAll + totalOutput,
        cacheHitRate: totalInAll > 0 ? totalCache / totalInAll : 0,
        estimatedCost: totalCost,
        cacheSavings: totalSavings,
        totalCommands,
        totalFailedCommands: totalFailed,
        swarmCount,
      },
      models,
      sessions: sessions.slice(0, 60),
      pricingRules: this.pricingStore.getRules(),
    };
  }

  getSwarms() {
    const metas = listTranscriptMeta();
    const all = [];
    for (const m of metas) {
      try {
        all.push(this.getOrParse(m));
      } catch {
        // skip
      }
    }
    const byId = new Map(all.map((r) => [r.id, r]));
    const coordinators = all.filter((r) => r.isSwarmCoordinator);

    const swarms = coordinators.map((coord) => {
      const coordCost = this.computeCost(coord);
      const sw = coord.swarm;
      let inputTokens = coord.totalInputTokens;
      let cacheReadTokens = coord.totalCacheReadTokens;
      let outputTokens = coord.totalOutputTokens;
      let estimatedCost = coordCost.totalCost;
      let cacheSavings = coordCost.cacheSavings;
      let commands = coord.commandCount;

      const workers = [];
      const seen = new Set();

      for (const w of sw.workers) {
        const linked = w.conversationId ? byId.get(w.conversationId) : null;
        if (linked && !seen.has(linked.id)) {
          seen.add(linked.id);
          const wc = this.computeCost(linked);
          inputTokens += linked.totalInputTokens;
          cacheReadTokens += linked.totalCacheReadTokens;
          outputTokens += linked.totalOutputTokens;
          estimatedCost += wc.totalCost;
          cacheSavings += wc.cacheSavings;
          commands += linked.commandCount;
          workers.push({
            ...w,
            turnCount: linked.turnCount,
            totalTokens: linked.totalTokens,
            cacheHitRate: linked.cacheHitRate,
            estimatedCost: wc.totalCost,
          });
        } else {
          workers.push({
            ...w,
            turnCount: 0,
            totalTokens: 0,
            cacheHitRate: 0,
            estimatedCost: 0,
          });
        }
      }

      const inAll = inputTokens + cacheReadTokens;
      return {
        conversationId: coord.id,
        title: sw.title,
        goalLine: sw.goalLine,
        updatedAt: coord.updatedAt,
        coordinatorModel: coord.lastModelDisplay,
        threads: sw.threads,
        workers,
        events: sw.events.slice(-25),
        totals: {
          totalTokens: inAll + outputTokens,
          cacheHitRate: inAll > 0 ? cacheReadTokens / inAll : 0,
          estimatedCost,
          cacheSavings,
          commands,
          workerCount: workers.length,
        },
      };
    });

    return {
      generatedAt: new Date().toISOString(),
      swarmCount: swarms.length,
      swarms,
    };
  }
}
