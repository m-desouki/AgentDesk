#!/usr/bin/env node
// Shim: lets a project keep a short command of its own (`node monitor/watch-buttons.js`) for the AgentDesk script of the same name.
// The project is named explicitly, so this script always acts on THIS project whatever the working directory is.
// Copy it to <project>/monitor/watch-buttons.js and point AGENTDESK_DIR at your copy of the AgentDesk repository.
const path = require('path');
const AGENTDESK_DIR = path.join(__dirname, '..', '..', 'agentdesk');
process.env.MONITOR_CONFIG = path.join(__dirname, '..', '.claude', 'monitor.json');
require(path.join(AGENTDESK_DIR, 'plugin', 'monitor', 'watch-buttons.js'));
