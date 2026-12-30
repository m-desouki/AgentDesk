// The cap on open tasks, for every way AgentDesk itself makes one (lib/task-new.js, card.js suggestion-start). The count and what `work`
// creates happen under one lock, so two sessions cannot both take the last place.
const fs = require('fs');
const path = require('path');
const { withFileLock } = require('./file-lock');
const { openTaskCount } = require('./phase0-status');

const LOCK_WAIT_MS = 30000; // the backlog CLI takes a second or two for each task

// work(full): full says why no place is left, '' while there is one (and where no cap is set).
const underTaskCap = (config, work) => {
  fs.mkdirSync(config.stateDir, { recursive: true });
  return withFileLock(path.join(config.stateDir, 'task-new.lock'), () => {
    const open = openTaskCount(config);
    const cap = config.taskCap.open;
    return work(cap !== null && open >= cap ? `${open} tasks are open and the cap is ${cap} ("taskCap.open" in monitor.json)` : '');
  }, { what: 'the creation of a task', waitMs: LOCK_WAIT_MS });
};

module.exports = { underTaskCap };
