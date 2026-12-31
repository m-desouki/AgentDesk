#!/usr/bin/env node
// Claude Code hook (PermissionRequest, "async": true): notes on the monitor that a session or an agent waits for the user's permission
// (lib/permission-wait.js). It prints nothing and always ends with 0: an answer here would answer the prompt, and async keeps Claude
// Code from waiting for it. "dontAsk" refuses without asking, so there is nothing to wait for.
const fs = require('fs');
const { loadConfigIfPresent, otherMonitors } = require('../monitor/lib/config');
const { has } = require('../monitor/lib/agent-beat');
const { noteWait } = require('../monitor/lib/permission-wait');

try {
  const event = JSON.parse(fs.readFileSync(0).toString('utf8') || '{}');
  if (event.hook_event_name === 'PermissionRequest' && event.permission_mode !== 'dontAsk') {
    const options = { cwd: event.cwd || process.cwd(), env: process.env, forHook: true, session: event.session_id };
    let config = loadConfigIfPresent(options);
    // an agent's row may be on another monitor the session is bound to: its trail says which
    if (config && event.agent_id) config = [config, ...otherMonitors(config, options)].find(({ stateDir }) => has(stateDir, event.agent_id)) || config;
    if (config) noteWait(config, { session: event.session_id, agent: event.agent_id, tool: event.tool_name });
  }
} catch { /* a hook must never disturb the session */ }
