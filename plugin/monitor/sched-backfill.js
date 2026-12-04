// One-shot backfill of the scheduler's learning data from history (agents and their archive, gate records and logs, merges,
// deploys, backlog dates). Writes sched-backfill.json (every record source: "backfill") and adds the first-pass outcomes of old
// tasks to sched-outcomes.json. Safe to run again: it rewrites its own file and never touches live records.
// Usage: node monitor/sched-backfill.js [--since 2026-11-10] [--backlog <dir>] [--dry-run]
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { loadConfigOrExit } = require('./lib/config');
const { writeJsonAtomic } = require('./lib/safe-write');
const { deployRecords } = require('./lib/today');
const { collectAndBuild } = require('./lib/scheduler/learn/backfill');
const { outcomesOf } = require('./lib/scheduler/learn/outcomes');

const config = loadConfigOrExit('sched-backfill.js');
const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(`--${name}`); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, 2); return v; };
const since = Date.parse(flag('since') || '') || 0;
const backlogDir = path.resolve(flag('backlog') || path.join(config.repo, 'backlog'));
const dryRun = args.includes('--dry-run');

const git = (...a) => { try { return execFileSync('git', a, { cwd: config.repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; } };
const mainMerges = async () => git('log', config.mainBranch, '--first-parent', '--merges', '--format=%H%x1f%s%x1f%cI').split('\n').filter(Boolean).map((l) => {
  const [sha, subject, date] = l.split('\x1f');
  const id = (subject.match(/backlog id (TASK-\d+)/i) || subject.match(/^Merge (?:branch '?)?(?:task\/)?(TASK-\d+)/i) || [])[1] || '';
  return { sha, subject, date, backlogId: id.toUpperCase() };
});

(async () => {
  const result = await collectAndBuild({ stateDir: config.stateDir, backlogDir, mainMerges, deployRecords, since });
  if (!dryRun) {
    writeJsonAtomic(path.join(config.stateDir, 'sched-backfill.json'), result);
    const read = (n, f) => { try { return JSON.parse(fs.readFileSync(path.join(config.stateDir, n), 'utf8')); } catch { return f; } };
    const archived = (() => { const d = path.join(config.stateDir, 'archive'); try { return fs.readdirSync(d).filter((n) => /^agents-before-\d{8}\.json$/.test(n)).flatMap((n) => Object.values(read(path.join('archive', n), {}))); } catch { return []; } })();
    const outcomes = outcomesOf({ agents: [...archived, ...Object.values(read('agents.json', {}))], checks: read('checks.json', {}), previous: read('sched-outcomes.json', {}), source: 'backfill' });
    writeJsonAtomic(path.join(config.stateDir, 'sched-outcomes.json'), outcomes);
  }
  console.log(JSON.stringify({ dryRun, from: result.range.from, loadSamples: result.loadSamples, counts: result.counts }, null, 2));
})();
