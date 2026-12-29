/**
 * Antigravity Read-Only Local Telemetry Sidecar Backend.
 *
 * Reads ONLY local transcript logs under:
 *   <appData>/brain/<conversationId>/.system_generated/logs/transcript.jsonl
 * Strictly read-only: never writes host files, modifies DOM, or makes network requests.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { URL } from 'node:url';

const ID_RE = /^[0-9a-f-]{8,}$/i;
const DEFAULT_PORT = 8765;
const MAX_PAYLOAD_BYTES = 1024 * 1024;
const MAX_TURN_DURATION_MS = 3600 * 1000;
const MAX_STEP_LATENCY_MS = 600 * 1000;
const COMPACTION_PREV_MIN = 15000;
const COMPACTION_DROP_RATIO = 0.72;

// ---------------------------------------------------------------------------
// CLI Arguments & App Data Discovery
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const out = {};
  for (const arg of argv) {
    if (arg.startsWith('--port=')) {
      const n = Number.parseInt(arg.slice(7), 10);
      if (Number.isFinite(n) && n > 0 && n < 65536) out.port = n;
    } else if (arg.startsWith('--app-data=')) {
      const v = arg.slice(11).trim();
      if (v) out.appData = v;
    }
  }
  return out;
}

const CLI = parseArgs(process.argv.slice(2));

function safeIsDir(p) {
  try {
    return statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;
  } catch {
    return false;
  }
}

function safeIsFile(p) {
  try {
    return statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;
  } catch {
    return false;
  }
}

function findAppDataDir() {
  if (CLI.appData) return CLI.appData;

  const execData = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR?.trim();
  if (execData) {
    for (let d = execData; d !== dirname(d); d = dirname(d)) {
      if (basename(d) === 'sidecar_data') {
        const parent = dirname(d);
        if (safeIsDir(parent)) return parent;
      }
    }
  }

  const envAppData = process.env.ANTIGRAVITY_APP_DATA_DIR?.trim();
  if (envAppData && safeIsDir(envAppData)) return envAppData;

  return join(homedir(), '.gemini', 'antigravity');
}

const APP_DATA_DIR = findAppDataDir();

// ---------------------------------------------------------------------------
// Embedded Zero-Dep Fallback SidecarApp (mirrors official sidecar_sdk API)
// ---------------------------------------------------------------------------

class MiniResponse {
  constructor(body, opts = {}) {
    if (typeof body === 'string' || Buffer.isBuffer(body)) {
      this.body = body;
      this.contentType = opts.contentType ?? 'text/plain; charset=utf-8';
    } else {
      this.body = JSON.stringify(body);
      this.contentType = opts.contentType ?? 'application/json; charset=utf-8';
    }
    this.status = opts.status ?? 200;
    this.headers = opts.headers ?? {};
  }
}

function rewriteHtmlRefs(html, token, convId = '') {
  if (!token) return html;
  const suffix = `token=${encodeURIComponent(token)}` + (convId ? `&conversationId=${encodeURIComponent(convId)}` : '');
  return html.replace(/\b(href|src)=(["'])(\/[^"'\s>]*)\2/g, (full, attr, quote, val) => {
    if (val.startsWith('//')) return full;
    const hashIdx = val.indexOf('#');
    const pathPart = hashIdx >= 0 ? val.slice(0, hashIdx) : val;
    const hashPart = hashIdx >= 0 ? val.slice(hashIdx) : '';
    const sep = pathPart.includes('?') ? '&' : '?';
    return `${attr}=${quote}${pathPart}${sep}${suffix}${hashPart}${quote}`;
  });
}

function readPreloadStub(appDataDir) {
  const candidates = [
    join(dirname(appDataDir), 'config', 'node_modules', 'sidecar_sdk', 'preload.js'),
    join(appDataDir, 'lib', 'node_modules', 'sidecar_sdk', 'preload.js'),
  ];
  if (process.env.NODE_PATH) {
    for (const p of process.env.NODE_PATH.split(/[;:]/)) {
      if (p && p.length > 2) candidates.push(join(p, 'sidecar_sdk', 'preload.js'));
    }
  }
  for (const candidate of candidates) {
    try {
      if (safeIsFile(candidate)) {
        const content = readFileSync(candidate, 'utf-8');
        if (content) return content;
      }
    } catch {
      // Ignore unreadable path
    }
  }
  return '// Preload bridge\n';
}

class MiniSidecarApp {
  constructor(opts = {}) {
    const envPort = Number.parseInt(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT ?? '', 10);
    this.port = opts.port ?? (Number.isFinite(envPort) ? envPort : DEFAULT_PORT);
    this.token =
      opts.token ??
      process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN ??
      process.env.ANTIGRAVITY_SIDECAR_AUTH_TOKEN ??
      process.env.ANTIGRAVITY_SIDECAR_WEB_TOKEN ??
      '';
    this.config = {
      projectId: opts.projectId ?? process.env.ANTIGRAVITY_PROJECT_ID ?? '',
      conversationId: opts.conversationId ?? process.env.ANTIGRAVITY_CONVERSATION_ID ?? '',
    };
    this.pages = new Map();
    this.apis = new Map();
    this.server = null;
    this.preloadCache = null;

    this.page('/preload.js', () => {
      if (this.preloadCache === null) this.preloadCache = readPreloadStub(APP_DATA_DIR);
      return {
        body: this.preloadCache,
        contentType: 'application/javascript; charset=utf-8',
        status: 200,
      };
    });
  }

  page(route, handler) {
    const norm = route.startsWith('/') ? route : `/${route}`;
    this.pages.set(norm, handler);
  }

  api(route, handler, method = 'POST') {
    const norm = route.startsWith('/') ? route : `/${route}`;
    const m = typeof method === 'string' ? method.toUpperCase() : 'POST';
    if (!this.apis.has(norm)) this.apis.set(norm, new Map());
    this.apis.get(norm).set(m, handler);
  }

  validateAuthToken(req, parsedUrl) {
    if (parsedUrl.pathname === '/preload.js' || !this.token) return true;
    const hdr = req.headers['x-sidecar-token'];
    const q = parsedUrl.searchParams.get('token');
    return hdr === this.token || q === this.token;
  }

  readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      let aborted = false;
      req.on('data', (chunk) => {
        if (aborted) return;
        size += chunk.length;
        if (size > MAX_PAYLOAD_BYTES) {
          aborted = true;
          req.pause();
          reject(new Error('Payload Too Large'));
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (aborted) return;
        const raw = Buffer.concat(chunks).toString('utf-8').trim();
        if (!raw) return resolve({});
        try {
          resolve(JSON.parse(raw));
        } catch {
          resolve(raw);
        }
      });
      req.on('error', (err) => {
        if (!aborted) reject(err);
      });
    });
  }

  sendResponse(res, payload) {
    const status = typeof payload.status === 'number' ? payload.status : 200;
    const contentType = payload.contentType ?? 'application/json; charset=utf-8';
    const headers = { ...(payload.headers ?? {}) };
    if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
      headers['Content-Type'] = contentType;
    }
    res.writeHead(status, headers);
    if (payload.body == null) return res.end();
    if (typeof payload.body === 'string' || Buffer.isBuffer(payload.body)) {
      return res.end(payload.body);
    }
    return res.end(JSON.stringify(payload.body));
  }

  async handleRequest(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Sidecar-Token');

    const method = (req.method || 'GET').toUpperCase();
    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const parsedUrl = new URL(req.url || '/', `http://127.0.0.1:${this.port}`);
    const pathname = parsedUrl.pathname || '/';

    if (method === 'GET' && this.pages.has(pathname)) {
      const result = await Promise.resolve(this.pages.get(pathname)());
      const hdrToken = typeof req.headers['x-sidecar-token'] === 'string' ? req.headers['x-sidecar-token'].trim() : '';
      const token = parsedUrl.searchParams.get('token')?.trim() || hdrToken;
      const convId = parsedUrl.searchParams.get('conversationId')?.trim() || '';
      const resp =
        result && typeof result === 'object' && 'body' in result
          ? result
          : {
              body: String(result ?? ''),
              contentType: pathname.endsWith('.js')
                ? 'application/javascript; charset=utf-8'
                : pathname.endsWith('.css')
                  ? 'text/css; charset=utf-8'
                  : 'text/html; charset=utf-8',
              status: 200,
            };
      if ((resp.contentType ?? '').startsWith('text/html') && typeof resp.body === 'string' && token) {
        this.sendResponse(res, { ...resp, body: rewriteHtmlRefs(resp.body, token, convId) });
      } else {
        this.sendResponse(res, resp);
      }
      return;
    }

    if (method !== 'GET' && !this.validateAuthToken(req, parsedUrl)) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }

    if (this.apis.has(pathname)) {
      const handler = this.apis.get(pathname).get(method);
      if (!handler) {
        res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: `Method ${method} Not Allowed` }));
        return;
      }

      const query = {};
      for (const [k, v] of parsedUrl.searchParams.entries()) {
        if (k.toLowerCase() !== 'token') query[k] = v;
      }

      let body;
      if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
        body = await this.readBody(req);
      }

      const payload = { ...query };
      if (body && typeof body === 'object' && !Array.isArray(body)) {
        Object.assign(payload, body);
      } else if (body !== undefined) {
        payload.data = body;
      }
      if (!('query' in payload)) payload.query = query;
      if (!('params' in payload)) payload.params = query;
      if (!('body' in payload) && body !== undefined) payload.body = body;

      const result = await Promise.resolve(handler(payload, { req, res, query, body, pathname }));
      if (res.writableEnded || res.headersSent) return;

      if (result instanceof MiniResponse || (result && typeof result === 'object' && 'body' in result)) {
        this.sendResponse(res, result);
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(result ?? { status: 'success' }));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  }

  run(port = this.port, host = '127.0.0.1') {
    if (this.server) return Promise.resolve(this.server);
    return new Promise((resolve, reject) => {
      const server = createServer(async (req, res) => {
        try {
          await this.handleRequest(req, res);
        } catch (err) {
          if (!res.headersSent) {
            const tooLarge = err?.message === 'Payload Too Large';
            res.writeHead(tooLarge ? 413 : 500, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
          }
        }
      });
      server.on('error', reject);
      server.listen(port, host, () => {
        this.server = server;
        const addr = server.address();
        if (addr && typeof addr === 'object') this.port = addr.port;
        resolve(server);
      });
    });
  }

  async close() {
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    srv.closeAllConnections?.();
    await new Promise((resolve) => srv.close(() => resolve()));
  }
}

// ---------------------------------------------------------------------------
// Pricing & Model Helpers (local estimate only)
// ---------------------------------------------------------------------------

function modelRates(model) {
  const m = String(model || '').toLowerCase();
  if (m.includes('flash-lite') || m.includes('flash_lite')) {
    return { freshPer1M: 0.075, cachePer1M: 0.01875, outPer1M: 0.30 };
  }
  if (m.includes('flash')) {
    return { freshPer1M: 0.15, cachePer1M: 0.0375, outPer1M: 0.60 };
  }
  if (m.includes('opus')) {
    return { freshPer1M: 15.0, cachePer1M: 1.5, outPer1M: 75.0 };
  }
  if (m.includes('sonnet')) {
    return { freshPer1M: 3.0, cachePer1M: 0.30, outPer1M: 15.0 };
  }
  if (m.includes('haiku')) {
    return { freshPer1M: 0.80, cachePer1M: 0.08, outPer1M: 4.0 };
  }
  if (m.includes('gpt') || m.includes('codex') || m.includes('o3') || m.includes('o4')) {
    return { freshPer1M: 2.0, cachePer1M: 0.50, outPer1M: 8.0 };
  }
  // Default: Gemini Pro / Neon tier estimate
  return { freshPer1M: 1.25, cachePer1M: 0.125, outPer1M: 10.0 };
}

function estimateCostUsd(model, freshInput, cacheRead, output) {
  const { freshPer1M, cachePer1M, outPer1M } = modelRates(model);
  const freshCost = (freshInput / 1e6) * freshPer1M;
  const cacheCost = (cacheRead / 1e6) * cachePer1M;
  const outCost = (output / 1e6) * outPer1M;
  const cacheSavingsUsd = (cacheRead / 1e6) * Math.max(0, freshPer1M - cachePer1M);
  return {
    costUsd: freshCost + cacheCost + outCost,
    cacheSavingsUsd,
  };
}

function defaultContextLimitForModel(model) {
  const m = String(model || '').toLowerCase();
  if (m.includes('claude') || m.includes('sonnet') || m.includes('opus') || m.includes('haiku')) {
    return 200_000;
  }
  if (m.includes('gpt') || m.includes('codex') || m.includes('o1') || m.includes('o3') || m.includes('o4')) {
    return 256_000;
  }
  return 1_000_000;
}

// ---------------------------------------------------------------------------
// Read-Only Transcript Parsing & Caching
// ---------------------------------------------------------------------------

const transcriptCache = new Map(); // convId -> { mtimeMs, size, etag, data }

function extractUserText(rawContent, maxLen = 280) {
  let text = String(rawContent || '');
  const reqMatch = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(text);
  if (reqMatch) {
    text = reqMatch[1];
  } else {
    text = text.replace(/<ADDITIONAL_METADATA>[\s\S]*$/i, '').replace(/<USER_SETTINGS_CHANGE>[\s\S]*$/i, '');
  }
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length > maxLen) {
    return `${text.slice(0, maxLen - 1)}…`;
  }
  return text;
}

function localDayKey(isoOrMs) {
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseTranscriptText(convId, text, statMtimeMs) {
  const rawLines = text.split('\n');
  const records = [];
  for (const line of rawLines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (obj && typeof obj === 'object') records.push(obj);
    } catch {
      // Skip incomplete trailing line during concurrent writes
    }
  }

  let title = '';
  let prevPromptContext = 0;
  let compactions = 0;
  let totalFreshInput = 0;
  let totalCacheRead = 0;
  let totalOutput = 0;
  let totalEstimatedCostUsd = 0;
  let totalCacheSavingsUsd = 0;
  let plannerCalls = 0;
  let toolCallsTotal = 0;
  let currentContext = 0;
  let currentPromptContext = 0;
  let peakContext = 0;
  let latestCacheHitRate = 0;
  let latestTokPerSec = null;
  let latestModel = '';
  let createdAt = null;
  let updatedAt = null;

  const toolBreakdownMap = new Map();
  const modelMap = new Map();
  const errors = [];
  const stepSeries = [];
  const latencies = [];
  const tokPerSecList = [];
  const dailyMap = new Map(); // YYYY-MM-DD -> { tokens, calls, costUsd }

  // Group into turns
  const turns = [];
  let currentTurn = null;

  const ensureTurn = (seedStep) => {
    if (!currentTurn) {
      currentTurn = {
        turnIndex: turns.length + 1,
        prompt: '',
        startedAt: seedStep?.created_at || null,
        endedAt: seedStep?.created_at || null,
        durationMs: 0,
        plannerCalls: 0,
        toolCallsCount: 0,
        _toolCounts: new Map(),
        toolSummary: [],
        freshInput: 0,
        cacheRead: 0,
        output: 0,
        endContext: 0,
        cacheHitRate: 0,
        errorCount: 0,
        hasAnswer: false,
        steps: [],
      };
      turns.push(currentTurn);
    }
    return currentTurn;
  };

  for (let i = 0; i < records.length; i++) {
    const o = records[i];
    const stepTs = Date.parse(o.created_at || '');
    if (Number.isFinite(stepTs)) {
      if (createdAt === null || o.created_at < createdAt) createdAt = o.created_at;
      if (updatedAt === null || o.created_at > updatedAt) updatedAt = o.created_at;
    }

    if (o.type === 'USER_INPUT') {
      const cleanPrompt = extractUserText(o.content, 280);
      if (!title && cleanPrompt) {
        title = cleanPrompt.length > 80 ? `${cleanPrompt.slice(0, 79)}…` : cleanPrompt;
      }
      currentTurn = {
        turnIndex: turns.length + 1,
        prompt: cleanPrompt || '(empty prompt)',
        startedAt: o.created_at || null,
        endedAt: o.created_at || null,
        durationMs: 0,
        plannerCalls: 0,
        toolCallsCount: 0,
        _toolCounts: new Map(),
        toolSummary: [],
        freshInput: 0,
        cacheRead: 0,
        output: 0,
        endContext: 0,
        cacheHitRate: 0,
        errorCount: 0,
        hasAnswer: false,
        steps: [],
      };
      turns.push(currentTurn);
      continue;
    }

    const turn = ensureTurn(o);
    if (o.created_at) turn.endedAt = o.created_at;

    if (o.type === 'PLANNER_RESPONSE') {
      plannerCalls += 1;
      turn.plannerCalls += 1;

      const model = String(o.model || latestModel || 'unknown');
      if (o.model) latestModel = String(o.model);

      const freshInput = Math.max(0, Number(o.input_tokens) || 0);
      const cacheRead = Math.max(0, Number(o.cache_read_tokens) || 0);
      const output = Math.max(0, Number(o.output_tokens) || 0);
      const promptContext = freshInput + cacheRead;
      const postContext = promptContext + output;
      const cacheHitRate = promptContext > 0 ? cacheRead / promptContext : 0;

      if (prevPromptContext > COMPACTION_PREV_MIN && promptContext > 0 && promptContext < prevPromptContext * COMPACTION_DROP_RATIO) {
        compactions += 1;
      }
      if (promptContext > 0) prevPromptContext = promptContext;

      totalFreshInput += freshInput;
      totalCacheRead += cacheRead;
      totalOutput += output;
      currentPromptContext = promptContext;
      currentContext = postContext;
      if (postContext > peakContext) peakContext = postContext;
      latestCacheHitRate = cacheHitRate;

      turn.freshInput += freshInput;
      turn.cacheRead += cacheRead;
      turn.output += output;
      turn.endContext = postContext;

      // Latency & throughput from next step in same turn
      let latencyMs = null;
      let tokPerSec = null;
      const next = records[i + 1];
      if (next && next.type !== 'USER_INPUT' && o.created_at && next.created_at) {
        const t0 = Date.parse(o.created_at);
        const t1 = Date.parse(next.created_at);
        if (Number.isFinite(t0) && Number.isFinite(t1)) {
          const dt = t1 - t0;
          if (dt > 0 && dt <= MAX_STEP_LATENCY_MS) {
            latencyMs = dt;
            latencies.push(dt);
            if (output > 0) {
              tokPerSec = output / (dt / 1000);
              tokPerSecList.push(tokPerSec);
              latestTokPerSec = tokPerSec;
            }
          }
        }
      }

      const tools = Array.isArray(o.tool_calls)
        ? o.tool_calls.map((t) => String(t?.name || 'unknown')).filter(Boolean)
        : [];
      for (const toolName of tools) {
        toolCallsTotal += 1;
        turn.toolCallsCount += 1;
        toolBreakdownMap.set(toolName, (toolBreakdownMap.get(toolName) || 0) + 1);
        turn._toolCounts.set(toolName, (turn._toolCounts.get(toolName) || 0) + 1);
      }

      if (tools.length === 0 && typeof o.content === 'string' && o.content.trim().length > 0) {
        turn.hasAnswer = true;
      }

      const { costUsd, cacheSavingsUsd } = estimateCostUsd(model, freshInput, cacheRead, output);
      totalEstimatedCostUsd += costUsd;
      totalCacheSavingsUsd += cacheSavingsUsd;

      if (!modelMap.has(model)) {
        modelMap.set(model, {
          model,
          calls: 0,
          freshInput: 0,
          cacheRead: 0,
          output: 0,
          totalTokens: 0,
          costUsd: 0,
          cacheSavingsUsd: 0,
        });
      }
      const mStat = modelMap.get(model);
      mStat.calls += 1;
      mStat.freshInput += freshInput;
      mStat.cacheRead += cacheRead;
      mStat.output += output;
      mStat.totalTokens += freshInput + cacheRead + output;
      mStat.costUsd += costUsd;
      mStat.cacheSavingsUsd += cacheSavingsUsd;

      const dayKey = localDayKey(o.created_at || statMtimeMs);
      if (dayKey) {
        const dStat = dailyMap.get(dayKey) || { tokens: 0, calls: 0, costUsd: 0 };
        dStat.tokens += freshInput + cacheRead + output;
        dStat.calls += 1;
        dStat.costUsd += costUsd;
        dailyMap.set(dayKey, dStat);
      }

      stepSeries.push({
        seq: stepSeries.length + 1,
        stepIndex: o.step_index ?? i,
        turnIndex: turn.turnIndex,
        createdAt: o.created_at || null,
        model,
        freshInput,
        cacheRead,
        output,
        promptContext,
        postContext,
        cacheHitRate,
        latencyMs,
        tokPerSec,
        toolsCount: tools.length,
      });

      turn.steps.push({
        stepIndex: o.step_index ?? i,
        type: 'PLANNER_RESPONSE',
        createdAt: o.created_at || null,
        model,
        freshInput,
        cacheRead,
        output,
        promptContext,
        postContext,
        cacheHitRate,
        latencyMs,
        tokPerSec,
        tools,
        status: o.status || 'DONE',
      });
    }

    if (o.type === 'ERROR_MESSAGE' || o.status === 'ERROR') {
      const msg = String(o.error || o.content || 'Unknown error').replace(/\s+/g, ' ').trim().slice(0, 360);
      turn.errorCount += 1;
      errors.push({
        stepIndex: o.step_index ?? i,
        turnIndex: turn.turnIndex,
        createdAt: o.created_at || null,
        message: msg,
      });
      if (o.type === 'ERROR_MESSAGE') {
        turn.steps.push({
          stepIndex: o.step_index ?? i,
          type: 'ERROR_MESSAGE',
          createdAt: o.created_at || null,
          status: o.status || 'ERROR',
          errorSnippet: msg,
        });
      }
    }
  }

  let totalActiveMs = 0;
  for (const turn of turns) {
    if (turn.startedAt && turn.endedAt) {
      const t0 = Date.parse(turn.startedAt);
      const t1 = Date.parse(turn.endedAt);
      if (Number.isFinite(t0) && Number.isFinite(t1)) {
        const dt = t1 - t0;
        turn.durationMs = dt >= 0 && dt <= MAX_TURN_DURATION_MS ? dt : 0;
      }
    }
    totalActiveMs += turn.durationMs;
    const turnPromptTokens = turn.freshInput + turn.cacheRead;
    turn.cacheHitRate = turnPromptTokens > 0 ? turn.cacheRead / turnPromptTokens : 0;
    turn.toolSummary = [...turn._toolCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([name, count]) => ({ name, count }));
    delete turn._toolCounts;
  }

  const totalPromptInput = totalFreshInput + totalCacheRead;
  const totalTokens = totalPromptInput + totalOutput;
  const sessionCacheHitRate = totalPromptInput > 0 ? totalCacheRead / totalPromptInput : 0;

  let avgLatencyMs = null;
  let p95LatencyMs = null;
  if (latencies.length > 0) {
    avgLatencyMs = latencies.reduce((a, b) => a + b, 0) / latencies.length;
    const sorted = [...latencies].sort((a, b) => a - b);
    const p95Idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
    p95LatencyMs = sorted[p95Idx];
  }

  let avgTokPerSec = null;
  if (tokPerSecList.length > 0) {
    avgTokPerSec = tokPerSecList.reduce((a, b) => a + b, 0) / tokPerSecList.length;
  }

  const toolBreakdown = [...toolBreakdownMap.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, count]) => ({ name, count }));

  const modelsUsed = [...modelMap.values()].sort((a, b) => b.totalTokens - a.totalTokens);
  const primaryModel = modelsUsed[0]?.model || latestModel || 'unknown';
  const defaultContextLimit = defaultContextLimitForModel(primaryModel);
  const fallbackUpdatedAt = updatedAt || new Date(statMtimeMs || Date.now()).toISOString();

  return {
    conversationId: convId,
    title: title || `Session ${convId.slice(0, 8)}`,
    primaryModel,
    modelsUsed,
    defaultContextLimit,
    createdAt: createdAt || fallbackUpdatedAt,
    updatedAt: fallbackUpdatedAt,
    updatedMs: Date.parse(fallbackUpdatedAt) || statMtimeMs || 0,
    currentContext,
    currentPromptContext,
    peakContext,
    totalFreshInput,
    totalCacheRead,
    totalOutput,
    totalTokens,
    sessionCacheHitRate,
    latestCacheHitRate,
    compactions,
    plannerCalls,
    turnCount: turns.length,
    toolCallsTotal,
    toolBreakdown,
    errors,
    errorCount: errors.length,
    avgLatencyMs,
    p95LatencyMs,
    avgTokPerSec,
    latestTokPerSec,
    totalActiveMs,
    estimatedCostUsd: totalEstimatedCostUsd,
    cacheSavingsUsd: totalCacheSavingsUsd,
    stepSeries,
    turns,
    _dailyMap: dailyMap,
  };
}

function getParsedTranscript(appDataDir, convId) {
  if (!convId || !ID_RE.test(convId)) return null;
  const logPath = join(appDataDir, 'brain', convId, '.system_generated', 'logs', 'transcript.jsonl');
  let st;
  try {
    st = statSync(logPath, { throwIfNoEntry: false });
  } catch {
    return null;
  }
  if (!st || !st.isFile()) return null;

  const etag = `${convId}:${st.mtimeMs}:${st.size}`;
  const cached = transcriptCache.get(convId);
  if (cached && cached.etag === etag) {
    return cached;
  }

  let text;
  try {
    text = readFileSync(logPath, 'utf-8');
  } catch {
    return null;
  }

  const data = parseTranscriptText(convId, text, st.mtimeMs);
  const entry = { mtimeMs: st.mtimeMs, size: st.size, etag, data };
  transcriptCache.set(convId, entry);
  return entry;
}

function listReadableSessions(appDataDir) {
  const brainDir = join(appDataDir, 'brain');
  let entries;
  try {
    entries = readdirSync(brainDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const out = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    if (!ID_RE.test(ent.name)) continue;
    const parsed = getParsedTranscript(appDataDir, ent.name);
    if (parsed) out.push(parsed);
  }
  out.sort((a, b) => b.data.updatedMs - a.data.updatedMs);
  return out;
}

function publicSessionPayload(entry, extra = {}) {
  const { _dailyMap, ...clean } = entry.data;
  return {
    ...clean,
    etag: entry.etag,
    ...extra,
  };
}

function buildOverview(appDataDir, daysRaw, requestedEtag) {
  const days = Math.max(7, Math.min(365, Number.parseInt(daysRaw ?? '112', 10) || 112));
  const entries = listReadableSessions(appDataDir);
  const etag = `${days}|${entries.map((e) => e.etag).join(',')}`;
  if (requestedEtag && requestedEtag === etag) {
    return { unchanged: true, etag };
  }

  const summary = {
    sessions: entries.length,
    turns: 0,
    plannerCalls: 0,
    totalFreshInput: 0,
    totalCacheRead: 0,
    totalOutput: 0,
    totalTokens: 0,
    avgCacheHitRate: 0,
    totalToolCalls: 0,
    totalErrors: 0,
    estimatedCostUsd: 0,
    cacheSavingsUsd: 0,
  };

  const dayAgg = new Map(); // YYYY-MM-DD -> { tokens, calls, sessionsSet, costUsd }
  const modelAgg = new Map();
  const toolAgg = new Map();
  const sessions = [];

  for (const entry of entries) {
    const d = entry.data;
    summary.turns += d.turnCount;
    summary.plannerCalls += d.plannerCalls;
    summary.totalFreshInput += d.totalFreshInput;
    summary.totalCacheRead += d.totalCacheRead;
    summary.totalOutput += d.totalOutput;
    summary.totalTokens += d.totalTokens;
    summary.totalToolCalls += d.toolCallsTotal;
    summary.totalErrors += d.errorCount;
    summary.estimatedCostUsd += d.estimatedCostUsd;
    summary.cacheSavingsUsd += d.cacheSavingsUsd;

    for (const [dayKey, stats] of d._dailyMap.entries()) {
      if (!dayAgg.has(dayKey)) {
        dayAgg.set(dayKey, { tokens: 0, calls: 0, sessionsSet: new Set(), costUsd: 0 });
      }
      const bucket = dayAgg.get(dayKey);
      bucket.tokens += stats.tokens;
      bucket.calls += stats.calls;
      bucket.costUsd += stats.costUsd;
      bucket.sessionsSet.add(d.conversationId);
    }

    for (const m of d.modelsUsed) {
      if (!modelAgg.has(m.model)) {
        modelAgg.set(m.model, {
          model: m.model,
          calls: 0,
          freshInput: 0,
          cacheRead: 0,
          output: 0,
          totalTokens: 0,
          costUsd: 0,
          cacheSavingsUsd: 0,
        });
      }
      const bucket = modelAgg.get(m.model);
      bucket.calls += m.calls;
      bucket.freshInput += m.freshInput;
      bucket.cacheRead += m.cacheRead;
      bucket.output += m.output;
      bucket.totalTokens += m.totalTokens;
      bucket.costUsd += m.costUsd;
      bucket.cacheSavingsUsd += m.cacheSavingsUsd;
    }

    for (const t of d.toolBreakdown) {
      toolAgg.set(t.name, (toolAgg.get(t.name) || 0) + t.count);
    }

    sessions.push({
      conversationId: d.conversationId,
      title: d.title,
      model: d.primaryModel,
      updatedAt: d.updatedAt,
      updatedMs: d.updatedMs,
      turns: d.turnCount,
      plannerCalls: d.plannerCalls,
      currentContext: d.currentContext,
      defaultContextLimit: d.defaultContextLimit,
      totalTokens: d.totalTokens,
      cacheHitRate: d.sessionCacheHitRate,
      estimatedCostUsd: d.estimatedCostUsd,
      errorCount: d.errorCount,
    });
  }

  const totalPrompt = summary.totalFreshInput + summary.totalCacheRead;
  summary.avgCacheHitRate = totalPrompt > 0 ? summary.totalCacheRead / totalPrompt : 0;

  // Build contiguous local-calendar heatmap for last `days` days
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const rawDays = [];
  let maxDayTokens = 0;
  for (let offset = days - 1; offset >= 0; offset--) {
    const dt = new Date(today.getTime());
    dt.setDate(today.getDate() - offset);
    const key = localDayKey(dt.getTime());
    const b = dayAgg.get(key);
    const tokens = b ? b.tokens : 0;
    if (tokens > maxDayTokens) maxDayTokens = tokens;
    rawDays.push({
      date: key,
      weekday: dt.getDay(), // 0 Sun .. 6 Sat
      tokens,
      calls: b ? b.calls : 0,
      sessions: b ? b.sessionsSet.size : 0,
      costUsd: b ? b.costUsd : 0,
    });
  }

  const heatmap = rawDays.map((item) => {
    let level = 0;
    if (item.tokens > 0 && maxDayTokens > 0) {
      const r = item.tokens / maxDayTokens;
      if (r <= 0.2) level = 1;
      else if (r <= 0.45) level = 2;
      else if (r <= 0.75) level = 3;
      else level = 4;
    }
    return { ...item, level };
  });

  const models = [...modelAgg.values()]
    .map((m) => {
      const p = m.freshInput + m.cacheRead;
      return { ...m, cacheHitRate: p > 0 ? m.cacheRead / p : 0 };
    })
    .sort((a, b) => b.totalTokens - a.totalTokens);

  const tools = [...toolAgg.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 12)
    .map(([name, count]) => ({ name, count }));

  return {
    etag,
    days,
    summary,
    heatmap,
    models,
    tools,
    sessions: sessions.slice(0, 60),
  };
}

// ---------------------------------------------------------------------------
// Server Bootstrap
// ---------------------------------------------------------------------------

const __dirname = dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const STATIC = {
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8'],
};

let app = null;
let RespClass = MiniResponse;
let sdkMode = 'builtin_fallback';

if (!CLI.port) {
  const sdk = await import('sidecar_sdk').catch(() => null);
  if (sdk?.SidecarApp) {
    try {
      app = new sdk.SidecarApp();
      RespClass = sdk.Response ?? MiniResponse;
      sdkMode = 'sidecar_sdk';
    } catch {
      app = null;
    }
  }
}
if (!app) {
  app = new MiniSidecarApp();
}

app.page('/', () => readFileSync(join(__dirname, 'index.html'), 'utf-8'));

for (const [route, [file, contentType]] of Object.entries(STATIC)) {
  app.api(
    route,
    () =>
      new RespClass(readFileSync(join(__dirname, file), 'utf-8'), {
        contentType,
        headers: { 'Cache-Control': 'no-cache' },
      }),
    'GET',
  );
}

app.api(
  '/api/health',
  () => ({
    ok: true,
    appData: APP_DATA_DIR,
    brainExists: safeIsDir(join(APP_DATA_DIR, 'brain')),
    version: '1.0.0',
    hostConversationId: app.config?.conversationId || null,
    sdkMode,
  }),
  'GET',
);

app.api(
  '/api/session',
  (data) => {
    const requested = typeof data?.conversationId === 'string' ? data.conversationId.trim() : '';
    const hostConv = typeof app.config?.conversationId === 'string' ? app.config.conversationId.trim() : '';
    const target = requested || hostConv;

    let entry = target && ID_RE.test(target) ? getParsedTranscript(APP_DATA_DIR, target) : null;
    let fallbackUsed = false;

    if (!entry) {
      const all = listReadableSessions(APP_DATA_DIR);
      if (all.length > 0) {
        entry = all[0];
        fallbackUsed = true;
      }
    }

    if (!entry) {
      return {
        empty: true,
        conversationId: target || null,
        hostConversationId: hostConv || null,
        reason: 'no_readable_transcript',
      };
    }

    if (data?.etag && data.etag === entry.etag) {
      return {
        unchanged: true,
        etag: entry.etag,
        conversationId: entry.data.conversationId,
        fallbackUsed,
      };
    }

    return publicSessionPayload(entry, {
      fallbackUsed,
      requestedConversationId: target || null,
      hostConversationId: hostConv || null,
    });
  },
  'GET',
);

app.api(
  '/api/overview',
  (data) => {
    return buildOverview(APP_DATA_DIR, data?.days, data?.etag);
  },
  'GET',
);

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  if (typeof app.close === 'function') {
    await app.close().catch(() => {});
  }
  process.exit(0);
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);

if (CLI.port) {
  await app.run(CLI.port, '127.0.0.1');
} else {
  await app.run();
}
