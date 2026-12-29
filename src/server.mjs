import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { PricingStore } from './pricing.mjs';
import { TranscriptStore } from './parser.mjs';

const APP_URI = 'ui://observatory/app.html';
const APP_MIME = 'text/html;profile=mcp-app';

function parseCliArgs(argv) {
  let dataDir = process.env.PLUGIN_DATA || null;
  let htmlPath = process.env.OBSERVATORY_APP_HTML || null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--data-dir' && argv[i + 1]) dataDir = argv[++i];
    else if (arg.startsWith('--data-dir=')) dataDir = arg.slice(11);
    else if (arg === '--html' && argv[i + 1]) htmlPath = argv[++i];
    else if (arg.startsWith('--html=')) htmlPath = arg.slice(7);
  }
  if (!dataDir) {
    dataDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'agy-observatory', 'data');
  }
  return { dataDir, htmlPath };
}

function resolveHtmlPath(explicitPath) {
  if (explicitPath && fs.existsSync(explicitPath)) return explicitPath;
  for (const p of [
    path.resolve(__dirname, 'app.html'),
    path.resolve(__dirname, '..', 'dist', 'app.html'),
    path.resolve(process.cwd(), 'dist', 'app.html'),
  ]) {
    if (fs.existsSync(p)) return p;
  }
  return path.resolve(__dirname, 'app.html');
}

function fmtNum(n) {
  const v = Number(n || 0);
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(Math.round(v));
}

function fmtUsd(n) {
  const v = Number(n || 0);
  return v > 0 && v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(2)}`;
}

async function main() {
  const { dataDir, htmlPath } = parseCliArgs(process.argv.slice(2));
  const pricingStore = new PricingStore(dataDir);
  const store = new TranscriptStore(pricingStore);

  const server = new McpServer(
    { name: 'agy-observatory', version: '1.1.0' },
    { capabilities: { resources: {}, tools: {} } }
  );

  server.registerResource(
    'Observatory Dashboard',
    APP_URI,
    {
      description: 'Lightweight read-only Antigravity Observatory dashboard.',
      mimeType: APP_MIME,
      _meta: { ui: { prefersBorder: false } },
    },
    async (uri) => {
      const html = fs.readFileSync(resolveHtmlPath(htmlPath), 'utf8');
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: APP_MIME,
            text: html,
            _meta: { ui: { prefersBorder: false } },
          },
        ],
      };
    }
  );

  server.registerTool(
    'open_observatory',
    {
      title: 'Observatory',
      description:
        'Open the lightweight read-only Antigravity Observatory dashboard (tokens, prompt cache hits, context fill, estimated API cost, workflow, commands, and Swarm).',
      inputSchema: {
        conversationId: z.string().optional(),
        tab: z.enum(['session', 'commands', 'swarm', 'all']).optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        ui: { resourceUri: APP_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Observatory' },
            { type: 'global', title: 'Observatory' },
          ],
        },
      },
    },
    async (args = {}) => {
      const boot = store.getBootstrap(args.conversationId || '');
      const s = boot.session;
      const text = s
        ? `Observatory (Read-Only): "${s.title}" — ${s.turnCount} turns, ctx ${fmtNum(s.kpis.activeContextTokens)}/${fmtNum(s.kpis.contextWindow)} (${s.kpis.contextFillPct.toFixed(1)}%), cache ${(s.kpis.cacheHitRate * 100).toFixed(1)}%, ${s.kpis.commandCount} cmds, est. ${fmtUsd(s.kpis.totalCost)}.`
        : 'Observatory (Read-Only): No transcripts found.';

      return {
        content: [{ type: 'text', text }],
        structuredContent: {
          initialTab: args.tab || 'session',
          selectedConversationId: s ? s.id : null,
          ...boot,
        },
      };
    }
  );

  server.registerTool(
    'app_get_session',
    {
      title: 'Get Session',
      description: 'Read-only single-session telemetry.',
      inputSchema: { conversationId: z.string().optional() },
      annotations: { readOnlyHint: true },
      _meta: { ui: { visibility: ['app'] } },
    },
    async (args = {}) => {
      const session = store.getSessionDetail(args.conversationId || '');
      return {
        content: [{ type: 'text', text: session ? session.id : 'none' }],
        structuredContent: { session },
      };
    }
  );

  server.registerTool(
    'app_get_overview',
    {
      title: 'Get Overview',
      description: 'Read-only multi-session overview and model breakdown.',
      inputSchema: {
        range: z.enum(['today', '7d', '30d', 'all']).optional(),
        search: z.string().optional(),
      },
      annotations: { readOnlyHint: true },
      _meta: { ui: { visibility: ['app'] } },
    },
    async (args = {}) => {
      const overview = store.getOverview({
        range: args.range || 'all',
        search: args.search || '',
      });
      return {
        content: [{ type: 'text', text: `${overview.sessions.length} sessions` }],
        structuredContent: overview,
      };
    }
  );

  server.registerTool(
    'app_get_swarms',
    {
      title: 'Get Swarms',
      description: 'Read-only Swarm telemetry.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
      _meta: { ui: { visibility: ['app'] } },
    },
    async () => {
      const swarms = store.getSwarms();
      return {
        content: [{ type: 'text', text: `${swarms.swarmCount} swarms` }],
        structuredContent: swarms,
      };
    }
  );

  server.registerTool(
    'app_save_pricing',
    {
      title: 'Save Pricing',
      description: 'Save local API pricing estimation rates.',
      inputSchema: {
        reset: z.boolean().optional(),
        rules: z
          .array(
            z.object({
              id: z.string(),
              label: z.string(),
              pattern: z.string(),
              contextWindow: z.number(),
              inputPer1M: z.number(),
              cacheReadPer1M: z.number(),
              outputPer1M: z.number(),
            })
          )
          .optional(),
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    async (args = {}) => {
      const rules = args.reset ? pricingStore.reset() : pricingStore.saveRules(args.rules);
      return {
        content: [{ type: 'text', text: `Saved ${rules.length} rules` }],
        structuredContent: { rules },
      };
    }
  );

  await server.connect(new StdioServerTransport());
}

main().catch((err) => {
  console.error('[agy-observatory] fatal:', err);
  process.exit(1);
});
