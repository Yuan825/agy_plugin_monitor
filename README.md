# Telemetry & Usage (`agy-telemetry`)

A **read-only, zero-injection** Antigravity Sidecar UI plugin that visualizes local session telemetry in the right-hand Aux Pane, styled with native Antigravity theme tokens and Codex-inspired compact precision.

## Features

- **Context Window Ring Gauge**: Live prompt context occupancy (`freshInput + cacheRead`), peak context tracking, context compaction detection, and selectable window limits (`200K` / `256K` / `500K` / `1M`).
- **Prompt Cache Efficiency**: Latest step & session-average cache hit rate (`cacheRead / (freshInput + cacheRead)`), plus estimated cost savings from prompt caching.
- **Latency & Generation Rate**: Per-step response latency, `tok/s` throughput, active turn duration, and P95 latency.
- **Interactive Context Trend Chart**: SVG stacked step chart showing Cache Read, Fresh Input, and Output per LLM call with hover inspection.
- **Codex-Style Turn & Stage Timeline**: Compact turn rows with duration badges, grouped tool-call chips (`read_file ×3`), cache hit %, and click-to-expand per-step drilldown.
- **Multi-Session Usage Overview**: 16-week (112-day) activity heatmap, model usage breakdown, top tools across sessions, and searchable session switcher.

## Data Source & Privacy

- Reads **only** local files under `<appData>/brain/<conversationId>/.system_generated/logs/transcript.jsonl`.
- Strictly **read-only**: never modifies host binaries, DOM, settings, or credentials, and makes zero outbound network requests.

## How to Open

- Click the **[Telemetry](sidecar://agy-telemetry/telemetry_board/)** pill in chat, or
- Open the right-hand **Aux Pane `+` menu** and select **Telemetry**.
