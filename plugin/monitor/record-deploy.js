#!/usr/bin/env node
// Records a finished deploy for the monitor's deployed / not deployed yet chips.
// usage: record-deploy.js <release> <commit> [backupStamp]
//   All of release and commit are required: a record without them hides every deploy chip.
//   backupStamp fills the project's deploy.backupPattern ("{stamp}"); projects without a pattern leave it out.
const path = require('path');
const { updateJson } = require('./lib/safe-write');
require('./lib/state-file').endOnRefusal('deploy');
const { cliCommand } = require('./lib/cli-command');
const config = require('./lib/config').loadConfigOrExit('deploy');

const HISTORY_LIMIT = 30;
const COMMIT = /^[0-9a-f]{4,40}$/i;

const fail = (message) => { console.error(`deploy: ${message}\nusage: ${cliCommand('deploy <release> <commit> [backupStamp]')}`); process.exit(2); };

const [release, commit, backupStamp = ''] = process.argv.slice(2);
if (!release) fail('release is required');
if (!COMMIT.test(commit || '')) fail(`commit must be a git sha, got ${JSON.stringify(commit || '')}`);
const { backupPattern } = config.deploy;
if (backupPattern && !backupStamp) fail('this project records a backup with every deploy: backupStamp is required');

const backup = backupPattern && backupStamp ? { backup: backupPattern.replace('{stamp}', () => backupStamp) } : {};
updateJson(path.join(config.stateDir, 'deploy.json'), (previous) => {
  const { history = [], ...lastDeploy } = previous;
  const olderDeploys = lastDeploy.release ? [lastDeploy, ...history] : history;
  return { release, commit, deployedAt: new Date().toISOString(), ...backup, history: olderDeploys.slice(0, HISTORY_LIMIT) };
});
console.log('recorded', release);
