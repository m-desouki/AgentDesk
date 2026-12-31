// What the owner sees of the two checks no work may skip: the last commit that passed the full gate (the ledger lib/merge-guarded.js
// writes), and how many tasks are open, and under which cap when "taskCap.open"
// in .claude/monitor.json sets one (else cap is null). The page (server.js), the status command
// (control.js) and `agentdesk task new` (lib/task-new.js) count here, so they never show two numbers.
// An open task: one in the main checkout's tasks folder whose status is not Done.
const fs = require('fs');
const path = require('path');
const { parseFrontmatter } = require('./frontmatter');
const { translate } = require('./i18n-safe');
const { readFolderFile } = require('./project-file');
const { readStateTextOr } = require('./state-file');

const GATE_LEDGER = 'gate-ledger.jsonl'; // the name in lib/merge-guarded.js; test/phase0.test.js compares them
const COMMIT = /^[0-9a-f]{7,64}$/;

// { commit, at, fullGate } of the lines that say pass, newest first, at most `max`. A line that is broken or half written is passed over.
const passesOf = (stateDir, max) => {
  const lines = readStateTextOr(path.join(stateDir, GATE_LEDGER), '').split('\n');
  const found = [];
  for (let at = lines.length - 1; at >= 0 && found.length < max; at--) {
    let entry = null;
    try { entry = JSON.parse(lines[at]); } catch { continue; }
    if (entry && entry.result === 'pass' && COMMIT.test(entry.commit) && !Number.isNaN(Date.parse(entry.at))) found.push({ commit: entry.commit, at: entry.at, fullGate: entry.fullGate || 'pass' });
  }
  return found;
};

// { commit, at } of the newest line that says pass, or null.
const lastPassOf = (stateDir) => {
  const [last] = passesOf(stateDir, 1);
  return last ? { commit: last.commit, at: last.at } : null;
};

const openIn = (tasks) => tasks.filter((task) => task.id && task.status !== 'Done').length;
const readTasks = (dir) => {
  let names = [];
  try { names = fs.readdirSync(dir).filter((name) => name.endsWith('.md')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  return names.map((name) => {
    // a task file that cannot be read counts as open: the cap must not grow because of it
    try {
      const text = readFolderFile(dir, name); // null: not a file to read (too big, a link out of the folder)
      return text === null ? { id: name } : parseFrontmatter(text.replace(/\r\n/g, '\n'));
    } catch (e) { return e.code === 'ENOENT' ? {} : { id: name }; }
  });
};
const openTaskCount = (config) => openIn(readTasks(path.join(config.backlogDir, 'tasks')));

// For the page. tasks: the rows of the main checkout's tasks folder, when the caller has read them already.
const phase0Of = (config, tasks) => ({ gate: lastPassOf(config.stateDir), open: tasks ? openIn(tasks) : openTaskCount(config), cap: config.taskCap.open });

const two = (number) => String(number).padStart(2, '0');
const localTime = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`; };

// For a terminal, in the project's language as on the page.
const phase0Line = (config) => {
  const { gate, open, cap } = phase0Of(config);
  const { language } = config;
  const said = gate ? translate(language, 'phase0.gate', { commit: gate.commit.slice(0, 12), time: localTime(gate.at) }) : translate(language, 'phase0.noGate');
  return `${said} · ${translate(language, cap === null ? 'phase0.tasksNoCap' : 'phase0.tasks', { n: open, cap })}`;
};

module.exports = { GATE_LEDGER, lastPassOf, passesOf, openTaskCount, phase0Of, phase0Line };
