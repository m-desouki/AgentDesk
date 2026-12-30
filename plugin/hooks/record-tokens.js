#!/usr/bin/env node
// Adds token counts to the totals of the session's project (lib/usage.js). Started by on-tokens.sh with what record-tokens.mjs collected:
// a JSON list of { id, at, model, counts: [input, output, cache write, cache read] }. A project without a monitor, or with
// "usage.enabled": false, gets nothing written. Exit 1: not written, the module sends them again.
const fs = require('fs');
const { versionOf } = require('../monitor/lib/claude-code');
const { loadConfigIfPresent } = require('../monitor/lib/config');
const { isBrokenConfig } = require('../monitor/lib/config-broken');
const { appendStateText } = require('../monitor/lib/state-file');
const { recordUsage } = require('../monitor/lib/usage');
const path = require('path');

const logFailure = (config, error) => {
  try {
    fs.mkdirSync(path.join(config.stateDir, 'logs'), { recursive: true });
    appendStateText(path.join(config.stateDir, 'logs', 'hooks.log'), `${new Date().toISOString()} record-tokens: ${error && error.message}\n`);
  } catch { /* nowhere left to say it */ }
};

const main = () => {
  let config = null;
  try {
    const answers = JSON.parse(fs.readFileSync(0).toString('utf8'));
    config = loadConfigIfPresent({ cwd: process.cwd(), env: process.env, forHook: true, ignoreBinding: true });
    if (config && config.usage.enabled) recordUsage(config, answers, { version: versionOf(process.env) });
  } catch (error) {
    // a broken config: not written, so the module keeps the counts; the start of the session says it (record-agent.js)
    if (config && !isBrokenConfig(error)) logFailure(config, error);
    process.exitCode = 1;
  }
};

if (require.main === module) main();
