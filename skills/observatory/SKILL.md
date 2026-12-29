---
name: observatory
description: Open the read-only Antigravity Observatory dashboard to inspect token consumption, cache hit rates, context window usage, estimated API costs, workflow orchestration, executed commands, and Swarm activity.
---

# Antigravity Observatory (Read-Only)

Use the `open_observatory` tool on the `agy-observatory_observatory` MCP server when the user asks to view token usage, cache hit rate, context window usage, estimated API cost, executed commands, agent workflow steps, or Swarm telemetry.

- Always pass optional `conversationId` if the user refers to a specific session, or omit it to inspect the most recently active conversation.
- Optionally pass `tab` (`"session"`, `"overview"`, `"commands"`, `"swarm"`, or `"pricing"`) matching what the user asked to see.
- The dashboard is strictly read-only and has zero impact on agent execution.
