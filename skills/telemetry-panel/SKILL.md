---
name: telemetry-panel
description: Surface and explain the local read-only Telemetry & Usage Aux Pane dashboard when the user asks about token usage, context window occupancy, prompt cache hit rate, turn latency, generation speed, or local session statistics.
---

# Telemetry & Usage Panel

When the user asks to open or inspect the local telemetry dashboard, token usage, context window status, cache hit rate, or turn latency:

1. Include the clickable one-click Aux Pane pill link on its own line or inline in your reply:

   [Telemetry](sidecar://agy-telemetry/telemetry_board/)

2. Mention that the dashboard reads local `transcript.jsonl` files strictly read-only and updates automatically every ~2 seconds.
3. If the user wants to manage or toggle the plugin, provide `[Telemetry & Usage](customization://agy-telemetry)`.
