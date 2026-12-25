#!/usr/bin/env node
// Before a release: compares what the monitor page says with git and the backlog files. For maintainers; changes nothing.
//   node scripts/page-truth.js [--state <saved answer of /api/state>]
// One line per contradiction (and one per check that had no data). Exit 1: a contradiction; 0: none; 2: could not look.
// It deliberately imports nothing from plugin/monitor: the same code would repeat the same mistakes.
'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const { execFileSync } = require('child_process');

const PICKED_LIMIT_HOURS = 6;
const RUNNING = ['working', 'silent'];

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const idOf = (value) => {
  const m = /^TASK-(\d+(?:\.\d+)*)$/i.exec(String(value || '').trim());
  return m ? `TASK-${m[1].split('.').map(Number).join('.')}` : '';
};

const findConfig = () => {
  const named = process.env.AGENTDESK_CONFIG || process.env.MONITOR_CONFIG;
  if (named) return path.resolve(named);
  for (let dir = process.cwd(); ; dir = path.dirname(dir)) {
    const file = path.join(dir, '.claude', 'monitor.json');
    if (fs.existsSync(file)) return file;
    if (dir === path.dirname(dir)) throw new Error('no .claude/monitor.json here or above');
  }
};

const fetchState = (port) => new Promise((resolve, reject) => {
  const request = http.get({ host: '127.0.0.1', port, path: '/api/state', timeout: 30000 }, (res) => {
    let body = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => { body += chunk; });
    res.on('end', () => {
      if (res.statusCode !== 200) return reject(new Error(`/api/state answered ${res.statusCode}`));
      try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
    });
  });
  request.on('timeout', () => request.destroy(new Error('/api/state did not answer in time')));
  request.on('error', reject);
});

// The open and finished tasks on disk (archived ones are left out).
const readTasks = (backlogDir) => {
  const tasks = new Map();
  if (!fs.existsSync(path.join(backlogDir, 'tasks'))) throw new Error('no tasks folder in the backlog');
  for (const folder of ['tasks', 'completed']) {
    const dir = path.join(backlogDir, folder);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.md'))) {
      const text = fs.readFileSync(path.join(dir, name), 'utf8').replace(/\r\n/g, '\n');
      const front = (/^---\n([\s\S]*?)\n---/.exec(text) || [])[1] || '';
      const field = (key) => ((new RegExp(`^${key}:[ \\t]*(.*)$`, 'm').exec(front) || [])[1] || '').trim().replace(/^(['"])(.*)\1$/, '$2');
      const id = idOf(field('id'));
      if (!id) continue;
      const criteria = (/<!-- AC:BEGIN -->([\s\S]*?)<!-- AC:END -->/.exec(text) || [])[1] || '';
      tasks.set(id, {
        status: field('status'),
        checked: (criteria.match(/^\s*- \[[xX]\]/gm) || []).length,
        unchecked: (criteria.match(/^\s*- \[ \]/gm) || []).length,
      });
    }
  }
  return tasks;
};

// Without "backlogDir": `backlog` in the repo, or else the other folder Backlog.md uses there, unless it leads out of the project.
const defaultBacklog = (root, repo) => {
  const usual = path.join(repo, 'backlog');
  if (fs.existsSync(usual)) return usual;
  const inside = (base, dir) => { const rel = path.relative(base, dir); return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel); };
  let settings = '';
  try { settings = fs.readFileSync(path.join(repo, 'backlog.config.yml'), 'utf8'); } catch { /* none */ }
  const named = ((/^backlog_directory:[ \t]*(\S[^\n]*)$/m.exec(settings) || [])[1] || '').trim().replace(/^['"]|['"]$/g, '');
  const places = [named, '.backlog'].filter(Boolean).map((name) => path.resolve(repo, name)).filter((dir) => inside(repo, dir));
  const hasTasks = (dir) => { try { return fs.readdirSync(path.join(dir, 'tasks')).some((name) => name.endsWith('.md')); } catch { return false; } };
  const other = places.find(hasTasks) || places.find((dir) => ['tasks', 'config.yml'].some((name) => fs.existsSync(path.join(dir, name))));
  return other && inside(fs.realpathSync(root), fs.realpathSync(other)) ? other : usual;
};

const versionIn =(text) => (/(\d+)\.(\d+)\.(\d+)/.exec(String(text || '')) || [])[0] || '';
const older = (a, b) => a.localeCompare(b, 'en', { numeric: true }) < 0;

const compare = ({ state, tasks, git, mainBranch }) => {
  const lines = [];
  let contradictions = 0;
  const say = (check, text) => { contradictions += 1; lines.push(`${check}: ${text}`); };
  const noData = (check, what) => lines.push(`${check}: no data (${what}), not checked`);

  const answerTasks = Array.isArray(state.tasks) ? state.tasks : null;
  const pipeline = state.pipeline && Array.isArray(state.pipeline.rows) ? state.pipeline.rows : null;
  const remaining = state.remaining && Array.isArray(state.remaining.rows) ? state.remaining.rows : null;
  const workers = [...(state.workers || []), ...(state.archivedWorkers || [])];
  // An agent on several tasks names the others in alsoTasks.
  const workerTasks = (w) => [w.ref || w.taskId || (w.task && w.task.id) || w.task, ...(w.alsoTasks || [])].map(idOf);
  // A worktree with no recorded agent is not an agent run.
  const runs = new Set(workers.filter((w) => !w.fromWorktree).flatMap(workerTasks));
  const busy = new Set(workers.filter((w) => RUNNING.includes(w.status)).flatMap(workerTasks));
  for (const row of pipeline || []) {
    const agents = [row.agent, ...(row.also || [])].filter(Boolean);
    if (agents.length) runs.add(idOf(row.id));
    if (agents.some((a) => RUNNING.includes(a.status))) busy.add(idOf(row.id));
  }

  // 1: shown as live or deployed, but its branch is not in the main branch
  if (answerTasks || pipeline) {
    const shown = new Map();
    for (const t of answerTasks || []) if (t.deployState === 'deployed') shown.set(idOf(t.id), t.branch);
    for (const row of pipeline || []) if (row.step === 6 && !row.local && !row.ready) shown.set(idOf(row.id), row.branch || shown.get(idOf(row.id)));
    const branches = git('for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(Boolean);
    const inMain = new Set(git('for-each-ref', `--merged=refs/heads/${mainBranch}`, '--format=%(refname:short)', 'refs/heads').split('\n'));
    for (const [id, branch] of shown) {
      if (!id) continue;
      const own = new RegExp(`(^|[/_-])${id.replace(/\./g, '\\.')}(?!\\.?\\d)`, 'i');
      const candidates = branches.includes(branch) ? [branch] : branches.filter((b) => own.test(b));
      if (candidates.length && !candidates.some((b) => inMain.has(b))) say(1, `${id} is shown as deployed, but branch ${candidates.join(', ')} is not in ${mainBranch}`);
    }
  } else noData(1, 'tasks, pipeline');

  // 2: shown as not started, but something of it is done
  if (remaining) {
    for (const row of remaining.filter((r) => r.group === 'notStarted')) {
      const id = idOf(row.id);
      const why = [];
      if (runs.has(id)) why.push('it has agent runs');
      if (tasks.get(id)?.checked) why.push('it has checked criteria');
      if ([...tasks].some(([sub, t]) => sub.startsWith(`${id}.`) && t.status === 'Done')) why.push('some of its sub-tasks are done');
      if (why.length) say(2, `${id} is shown as not started, but ${why.join(' and ')}`);
    }
  } else noData(2, 'remaining');

  // 3: In Progress, nobody on it, and the page gives no reason
  if (remaining && pipeline) {
    for (const [id, task] of tasks) {
      if (task.status !== 'In Progress' || busy.has(id)) continue;
      const left = remaining.find((r) => idOf(r.id) === id);
      const row = pipeline.find((r) => idOf(r.id) === id);
      const silent = row
        ? row.state === 'wait' && row.step === 0 && !['waitingOn', 'stopped', 'asks', 'fix', 'staleGate'].some((key) => row[key])
        : !left || (left.reason === 'idle' && !left.waitingOn && !left.checkFailed);
      if (silent) say(3, `${id} is In Progress with no running agent, and the page shows no reason`);
    }
  } else noData(3, 'remaining, pipeline');

  const tags = git('tag', '--merged', `refs/heads/${mainBranch}`, '--list', 'v*').split('\n').filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag));
  const newest = tags.map(versionIn).sort((a, b) => (older(a, b) ? 1 : -1))[0];

  // 4: a release tag newer than the release on the page
  const release = versionIn(state.deploy && state.deploy.release);
  if (!newest) noData(4, `no v* tag on ${mainBranch}`);
  else if (!release) noData(4, 'deploy.release');
  else if (older(release, newest)) say(4, `tag v${newest} is on ${mainBranch}, but the newest release on the page is v${release}`);

  // 5: a click still picked up long after, for a task that is Done
  if (Array.isArray(state.requests)) {
    const now = Date.parse(state.generatedAt) || Date.now();
    const cards = [...(state.userActions || []), ...(state.suggestions || [])];
    // A decision names its tasks in `about`; without it, they are the ones its title names.
    const tasksOf = (target) => {
      if (idOf(target)) return [idOf(target)];
      const decision = (state.decisions || []).find((d) => d.id === target);
      if (decision) return (decision.about || String(decision.title || '').match(/\bTASK-\d+(?:\.\d+)*/gi) || []).map(idOf);
      return [idOf((cards.find((c) => c.id === target) || {}).task)].filter(Boolean);
    };
    for (const r of state.requests) {
      const ids = tasksOf(r.target);
      const hours = (now - Date.parse(r.updatedAt || r.createdAt)) / 3600000;
      const done = ids.length && ids.every((id) => tasks.get(id)?.status === 'Done');
      if (r.status === 'picked' && hours > PICKED_LIMIT_HOURS && done) say(5, `${r.target} has a request picked up ${Math.floor(hours)} hours ago, but ${ids.join(', ')} ${ids.length > 1 ? 'are' : 'is'} Done`);
    }
  } else noData(5, 'requests');

  // 6: an open card that names an older version
  const lists = ['decisions', 'userActions', 'suggestions'];
  if (!newest) noData(6, `no v* tag on ${mainBranch}`);
  else if (!lists.every((key) => Array.isArray(state[key]))) noData(6, lists.join(', '));
  else {
    const isOpen = (card) => !card.ownerSettled && card.open !== false && !['done', 'skipped', 'rejected', 'dismissed', 'accepted'].includes(card.status);
    for (const card of lists.flatMap((key) => state[key]).filter(isOpen)) {
      // decision options are plain labels, the others are { label, effect }
      const options = (card.options || []).flatMap((o) => (typeof o === 'string' ? [o] : [o.label, o.effect]));
      const text = [card.title, card.detail, card.about, card.text, card.why, card.summary, ...options].filter(Boolean).join('\n');
      const named = [...text.matchAll(/(?:\bv|\bversion |\brelease )(\d+\.\d+\.\d+)\b/gi)].map((m) => m[1]).find((v) => older(v, newest));
      if (named) say(6, `${card.id} is open and names v${named}, but the newest tag is v${newest}`);
    }
  }

  // 7: Done with an unchecked criterion
  if (answerTasks) {
    for (const shown of [...answerTasks, ...(state.archivedTasks || [])]) {
      const id = idOf(shown.id);
      const task = tasks.get(id);
      if (shown.status === 'Done' && task?.unchecked) say(7, `${id} is shown as Done, but ${task.unchecked} of its criteria are unchecked`);
    }
  } else noData(7, 'tasks');

  return { lines, contradictions };
};

const main = async (args) => {
  if (args.length && !(args.length === 2 && args[0] === '--state')) throw new Error('usage: page-truth.js [--state <file>]');
  const file = findConfig();
  const config = readJson(file);
  const root = config.root ? path.resolve(config.root) : path.dirname(path.dirname(file));
  const repo = path.resolve(root, config.repo || '.');
  const backlogDir = config.backlogDir ? path.resolve(repo, config.backlogDir) : defaultBacklog(root, repo);
  const git = (...command) => execFileSync('git', ['--no-optional-locks', '-C', repo, ...command], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 }).trim();
  const mainBranch = config.mainBranch || (git('for-each-ref', 'refs/heads/main') ? 'main' : 'master');
  git('rev-parse', '--verify', `refs/heads/${mainBranch}`);

  let state;
  if (args.length) state = readJson(args[1]);
  else if (config.port) state = await fetchState(config.port);
  else throw new Error('no port in monitor.json: use --state <file>');
  if (!state || !Array.isArray(state.tasks) && !state.pipeline) throw new Error(`not an answer of /api/state${state && state.error ? `: ${state.error}` : ''}`);

  const { lines, contradictions } = compare({ state, tasks: readTasks(backlogDir), git, mainBranch });
  for (const line of lines) console.log(line);
  return contradictions ? 1 : 0;
};

main(process.argv.slice(2))
  .then((code) => { process.exitCode = code; })
  .catch((e) => { console.error(`page-truth: could not look: ${e.message}`); process.exitCode = 2; });
