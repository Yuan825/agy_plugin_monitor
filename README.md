# Antigravity Observatory (`agy-observatory`)

A **zero-intrusion, strictly read-only** native MCP App plugin for **Google Antigravity** to monitor local agent telemetry without touching the execution loop or consuming extra LLM tokens.

## Features

- **Token Consumption & Estimated API Cost**
  - Breaks down uncached input, prompt cache read, and output tokens per turn, per session, per model, and across daily history.
  - Estimates equivalent API spend and **prompt cache savings** using a local editable pricing table (USD / 1M tokens).
- **Prompt Cache Hit Monitoring**
  - Tracks per-turn and cumulative cache hit rates (`cache_read_tokens / (input_tokens + cache_read_tokens)`).
  - Highlights cache-drop alerts (e.g., after context compaction or idle expiration).
- **Context Window & Compaction Tracking**
  - Displays live context window utilization gauge against model limits.
  - Tracks `CHECKPOINT` compaction events (pre- vs. post-compaction context freed), estimated composition (user vs. tool outputs vs. thinking), and the largest tool payloads.
- **Workflow & Command Execution Audit**
  - Visualizes `update_steps` checklists, `update_focus` milestones, subagent delegations, and per-turn planning (`thinking`) + dispatched tools.
  - Dedicated `run_command` audit log with full command lines, duration, exit codes, failure filtering, and expandable output previews.
- **Swarm Telemetry Integration**
  - Automatically detects `.system_generated/swarm/plan.json` and `swarm` / `post_message` / `read_board` activity.
  - Aggregates Coordinator + linked Worker tokens, cache hit rates, estimated costs, work threads, and board event streams.

## Design Principles

- **Zero Hooks (`hooks.json` omitted)**: Never intercepts or delays Antigravity's agent loop.
- **Strictly Read-Only**: Only reads local `~/.gemini/antigravity*/brain/*/.system_generated/` transcripts and swarm plan files. Never sends chat messages or modifies workspace files.
- **Local-First & Zero Extra LLM Cost**: Polling reads local files with mtime/size incremental caching. Editable pricing rates are stored strictly in `${PLUGIN_DATA}/pricing.json`.
- **Native Antigravity MCP App UI**: Single self-contained CSP-safe HTML bundle (`ui://observatory/app.html`) that automatically inherits Antigravity light/dark theme variables.

## Quick Install (Pre-Built — No Build Step Required)

Requires **Node.js 20+** on your `PATH`.

1. Download or clone this repository into your Antigravity global plugins directory as `agy-observatory`:
   - **Windows (PowerShell)**:
     ```powershell
     # Copy this folder to:
     $env:USERPROFILE\.gemini\config\plugins\agy-observatory
     ```
   - **macOS / Linux**:
     ```bash
     git clone <your-repo-url> ~/.gemini/config/plugins/agy-observatory
     ```
2. Antigravity automatically discovers the plugin (no restart required; refresh MCP servers in settings if needed).
3. Open **Observatory** from:
   - The **side pane `+` menu** (`aux_pane` view)
   - The **left sidebar** (`global` full-page view)
   - Or ask Antigravity in chat: *"Open the Observatory dashboard"*

## Project Structure

```text
agy-observatory/
├── plugin.json                # Antigravity plugin manifest
├── mcp_config.json            # Registers the local Node MCP App server
├── package.json               # Dependencies & build script
├── assets/logo.svg            # Plugin icon
├── skills/observatory/
│   └── SKILL.md               # Skill guidance for opening the dashboard
├── src/
│   ├── server.mjs             # MCP App server (tools + ui:// resource)
│   ├── parser.mjs             # Incremental transcript & Swarm parser
│   ├── pricing.mjs            # Local API cost estimation store
│   └── ui/
│       ├── app.mjs            # Read-only MCP App frontend (@modelcontextprotocol/ext-apps)
│       └── styles.css         # Theme-aware stylesheet
├── scripts/build.mjs          # esbuild bundler for server + single-file HTML
└── dist/
    ├── server.cjs             # Pre-built MCP server bundle
    └── app.html               # Pre-built single-file UI bundle
```

## Building from Source

If you modify anything in `src/`:

```bash
npm install
npm run build
```

This regenerates `dist/server.cjs` and `dist/app.html`.

## License

MIT
