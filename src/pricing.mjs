import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_PRICING_RULES = [
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon / Pro',
    pattern: 'neon|gemini-pro|gemini-3-pro|gemini-2.5-pro|orchestrator',
    contextWindow: 1000000,
    inputPer1M: 2.0,
    cacheReadPer1M: 0.2,
    outputPer1M: 12.0,
  },
  {
    id: 'gemini-4-fast',
    label: 'Gemini 4 Hydrogen / Argon / Flash',
    pattern: 'hydrogen|argon|helium|carbon|flash',
    contextWindow: 1000000,
    inputPer1M: 0.5,
    cacheReadPer1M: 0.05,
    outputPer1M: 3.0,
  },
  {
    id: 'claude-opus',
    label: 'Claude Opus',
    pattern: 'claude-opus|opus',
    contextWindow: 200000,
    inputPer1M: 15.0,
    cacheReadPer1M: 1.5,
    outputPer1M: 75.0,
  },
  {
    id: 'claude-sonnet',
    label: 'Claude Sonnet',
    pattern: 'claude-sonnet|sonnet',
    contextWindow: 200000,
    inputPer1M: 3.0,
    cacheReadPer1M: 0.3,
    outputPer1M: 15.0,
  },
  {
    id: 'claude-haiku',
    label: 'Claude Haiku',
    pattern: 'claude-haiku|haiku',
    contextWindow: 200000,
    inputPer1M: 0.8,
    cacheReadPer1M: 0.08,
    outputPer1M: 4.0,
  },
  {
    id: 'default',
    label: 'Default Fallback',
    pattern: '.*',
    contextWindow: 1000000,
    inputPer1M: 1.25,
    cacheReadPer1M: 0.125,
    outputPer1M: 10.0,
  },
];

function sanitizeRule(r, idx) {
  return {
    id: String(r.id || `rule-${idx + 1}`).slice(0, 64),
    label: String(r.label || r.id || `Rule ${idx + 1}`).slice(0, 80),
    pattern: String(r.pattern || '.*').slice(0, 160),
    contextWindow: Math.max(4096, Number(r.contextWindow) || 1000000),
    inputPer1M: Math.max(0, Number(r.inputPer1M) || 0),
    cacheReadPer1M: Math.max(0, Number(r.cacheReadPer1M) || 0),
    outputPer1M: Math.max(0, Number(r.outputPer1M) || 0),
  };
}

export class PricingStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.filePath = dataDir ? path.join(dataDir, 'pricing.json') : null;
    this.rules = this.load();
  }

  load() {
    if (!this.filePath) {
      return DEFAULT_PRICING_RULES.map((r) => ({ ...r }));
    }
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        if (Array.isArray(parsed?.rules) && parsed.rules.length > 0) {
          return parsed.rules.map(sanitizeRule);
        }
      }
    } catch {
      // Fall back to defaults on invalid config
    }
    return DEFAULT_PRICING_RULES.map((r) => ({ ...r }));
  }

  getRules() {
    return this.rules.map((r) => ({ ...r }));
  }

  saveRules(rules) {
    const cleaned =
      Array.isArray(rules) && rules.length > 0
        ? rules.map(sanitizeRule)
        : DEFAULT_PRICING_RULES.map((r) => ({ ...r }));
    this.rules = cleaned;
    if (this.filePath) {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(
        this.filePath,
        JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), rules: cleaned }, null, 2),
        'utf8'
      );
    }
    return this.getRules();
  }

  reset() {
    return this.saveRules(DEFAULT_PRICING_RULES);
  }

  matchModel(modelName) {
    const target = String(modelName || '').toLowerCase();
    for (const rule of this.rules) {
      if (rule.id === 'default') continue;
      try {
        if (new RegExp(rule.pattern, 'i').test(target)) {
          return rule;
        }
      } catch {
        if (target.includes(rule.pattern.toLowerCase())) {
          return rule;
        }
      }
    }
    return (
      this.rules.find((r) => r.id === 'default') ||
      DEFAULT_PRICING_RULES[DEFAULT_PRICING_RULES.length - 1]
    );
  }

  estimateCost(modelName, inputTokens, cacheReadTokens, outputTokens) {
    const rule = this.matchModel(modelName);
    const inp = Math.max(0, Number(inputTokens) || 0);
    const cache = Math.max(0, Number(cacheReadTokens) || 0);
    const out = Math.max(0, Number(outputTokens) || 0);

    const inputCost = (inp / 1_000_000) * rule.inputPer1M;
    const cacheCost = (cache / 1_000_000) * rule.cacheReadPer1M;
    const outputCost = (out / 1_000_000) * rule.outputPer1M;
    const totalCost = inputCost + cacheCost + outputCost;
    const cacheSavings = Math.max(0, (cache / 1_000_000) * (rule.inputPer1M - rule.cacheReadPer1M));

    return {
      ruleId: rule.id,
      ruleLabel: rule.label,
      contextWindow: rule.contextWindow,
      inputCost,
      cacheCost,
      outputCost,
      totalCost,
      cacheSavings,
    };
  }
}

export function formatModelName(raw) {
  if (!raw) return 'Unknown';
  return String(raw)
    .replace(/^MODEL_PLACEHOLDER_/, 'Model ')
    .replace(/-/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}
