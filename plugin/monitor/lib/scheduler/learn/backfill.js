// One-shot backfill of learning data from the history the monitor already has (shadow mode lasts 24 h by default, so the learner must
// not start from zero). Pure: sources in, one record set out; `sched-backfill.js` reads the files and writes the result.
// Every record carries source: 'backfill' so the learner can weight it below live data. A class that is not a backlog label is
// inferred from the model and the words of the agent note / task title, and says so (classSource: 'inferred').
// Load samples cannot be backfilled: sched-samples.jsonl only exists from the day the scheduler started.
const { shortModel, classOf } = require('../rules');

const SOURCE = 'backfill';
const MIN_MINUTES = 0.2; // shorter rows are hook noise (a merger note, a restarted row), not work
const MAX_MINUTES = 600;
const ms = (iso) => Date.parse(String(iso || '')) || 0;
const round1 = (n) => Math.round(n * 10) / 10;
const KIND = { executor: 'build', reviewer: 'review', planner: 'plan' };

// Words that mark a class (Arabic and English), checked in this order; the first hit wins.
const CLASS_WORDS = [
  ['security', /security|permission|auth|admin\b|\u0623\u0645\u0627\u0646|\u0635\u0644\u0627\u062d\u064a\u0627\u062a|\u0627\u0644\u0623\u062f\u0645\u0646|\u0644\u0648\u062d\u0629 \u0627\u0644\u062a\u062d\u0643\u0645 \u0627\u0644\u0625\u062f\u0627\u0631\u064a\u0629|\u062b\u063a\u0631\u0629/i],
  ['design', /design|mockup|brand|logo|mascot|illustration|visual|\u062a\u0635\u0648\u0631|\u062a\u0635\u0645\u064a\u0645|\u0645\u062c\u0633\u0645|\u0634\u0639\u0627\u0631|\u062a\u0645\u064a\u0645\u0629|\u0647\u0648\u064a\u0629/i],
  ['mechanical', /rename|typo|format|lint|mechanical|\u0625\u0639\u0627\u062f\u0629 \u062a\u0633\u0645\u064a\u0629|\u062a\u0646\u0633\u064a\u0642|\u0645\u064a\u0643\u0627\u0646\u064a\u0643\u064a/i],
  ['tweak', /tweak|small|minor|polish|fix[- ]?up|\u062a\u0639\u062f\u064a\u0644 \u0628\u0633\u064a\u0637|\u062a\u0639\u062f\u064a\u0644 \u0635\u063a\u064a\u0631|\u062a\u062d\u0633\u064a\u0646 \u0628\u0633\u064a\u0637|\u0636\u0628\u0637/i],
  ['big', /rebuild|refactor|migration|overhaul|big|\u0625\u0639\u0627\u062f\u0629 \u0628\u0646\u0627\u0621|\u0647\u064a\u0643\u0644\u0629|\u062a\u0631\u062d\u064a\u0644|\u0643\u0628\u064a\u0631/i],
];
const MODEL_CLASS = { haiku: 'mechanical', sonnet: 'normal', opus: 'big', fable: 'design' };

// { value, source: 'label' | 'inferred' }
const classFor = ({ task, model, note }) => {
  if (task && Array.isArray(task.labels)) { const c = classOf(task); if (c.source === 'label') return { value: c.value, source: 'label' }; }
  const text = `${(task && task.title) || ''} ${note || ''}`;
  for (const [cls, re] of CLASS_WORDS) if (re.test(text)) return { value: cls, source: 'inferred' };
  return { value: MODEL_CLASS[model] || 'normal', source: 'inferred' };
};

// tasks: [{ id, title, labels, status, created, updated }]  agents: agent rows (current + archived)
const backfillFrom = ({ agents = [], checks = {}, gateRuns = {}, gateLogs = [], merges = [], deploys = [], tasks = [], now = Date.now(), since = 0 } = {}) => {
  const taskById = new Map(tasks.map((t) => [String(t.id).toUpperCase(), t]));
  const seen = new Set();
  const stats = { agentRows: 0, durations: 0, censored: 0, noise: 0, unknownModel: 0 };
  const durations = [];
  for (const a of agents) {
    if (!a || !a.startedAt || !KIND[a.role]) continue;
    const key = `${a.id}|${a.startedAt}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (ms(a.startedAt) < since) continue;
    stats.agentRows++;
    if (a.status !== 'done') { stats.censored++; continue; } // stopped / failed / still working: not a duration
    const minutes = (ms(a.endedAt) || ms(a.updatedAt)) - ms(a.startedAt);
    const min = minutes / 60000;
    if (!(min >= MIN_MINUTES && min <= MAX_MINUTES)) { stats.noise++; continue; }
    const model = shortModel(a.model);
    if (!model) stats.unknownModel++;
    const taskId = String(a.task || '').toUpperCase();
    const cls = classFor({ task: taskById.get(taskId), model, note: a.note });
    durations.push({ source: SOURCE, id: a.id || null, kind: KIND[a.role], model: model || 'unknown', class: cls.value, classSource: cls.source, task: /^TASK-\d+$/.test(taskId) ? taskId : null, minutes: round1(min), at: a.endedAt || a.updatedAt || a.startedAt });
  }
  stats.durations = durations.length;

  // Gates: checks.json (latest per id), gate-runs.json (passed runs) and the gate logs, one record per task and finish minute.
  const gates = [];
  const gateSeen = new Set();
  const addGate = (g) => {
    if (!g.task || !g.at || ms(g.at) < since) return;
    const key = `${g.task}|${Math.round(ms(g.at) / 60000)}`;
    if (gateSeen.has(key)) return;
    gateSeen.add(key);
    gates.push({ source: SOURCE, ...g });
  };
  for (const c of Object.values(checks || {})) if (c && ['passed', 'failed'].includes(c.result)) addGate({ task: c.task, lane: c.lane || (c.task === 'MAIN' ? 'full' : 'fast'), result: c.result, seconds: Number(c.seconds) || null, at: c.finishedAt, via: 'checks' });
  for (const lane of ['fast', 'full']) for (const r of (gateRuns && gateRuns[lane]) || []) addGate({ task: String(r.task || ''), lane, result: 'passed', seconds: Number(r.seconds) || null, at: r.at, via: 'gate-runs' });
  for (const l of gateLogs) addGate({ task: l.task, lane: l.lane, result: l.result, seconds: l.seconds, at: l.at, via: 'log' });
  gates.sort((a, b) => ms(a.at) - ms(b.at));

  // Merges into main and deploys, as events.
  const mergeRows = merges.filter((m) => m && m.backlogId && ms(m.date) >= since).map((m) => ({ source: SOURCE, item: m.backlogId, at: m.date }));
  const deployRows = deploys.filter((d) => d && d.deployedAt && ms(d.deployedAt) >= since).map((d) => ({ source: SOURCE, item: 'DEPLOY', at: d.deployedAt, release: d.release || d.commit || null }));

  // Lead time of finished tasks, from the backlog dates (created -> last update of a Done task).
  const lead = tasks.filter((t) => t && String(t.status).toLowerCase() === 'done' && ms(t.created) && ms(t.updated) > ms(t.created) && ms(t.updated) >= since)
    .map((t) => ({ source: SOURCE, task: String(t.id).toUpperCase(), hours: round1((ms(t.updated) - ms(t.created)) / 3600000), at: t.updated }));

  // samples per model x class (the answer to "how much does the learner start with")
  const cell = {};
  let inferred = 0;
  for (const d of durations) {
    const k = `${d.kind}|${d.model}|${d.class}`;
    cell[k] = (cell[k] || 0) + 1;
    if (d.classSource === 'inferred') inferred++;
  }
  const perModel = {};
  for (const d of durations) { const k = `${d.kind}|${d.model}`; perModel[k] = (perModel[k] || 0) + 1; }
  const gateLanes = {};
  for (const g of gates) { const k = `${g.lane}|${g.result}`; gateLanes[k] = (gateLanes[k] || 0) + 1; }
  return {
    version: 1, source: SOURCE, generatedAt: new Date(now).toISOString(),
    range: { from: durations.concat(gates).map((r) => r.at).filter(Boolean).sort()[0] || null, to: new Date(now).toISOString() },
    loadSamples: 'not backfillable: sched-samples.jsonl only exists from the day the scheduler started',
    durations, gates, merges: mergeRows, deploys: deployRows, lead,
    counts: { ...stats, gates: gates.length, merges: mergeRows.length, deploys: deployRows.length, lead: lead.length, classInferred: inferred, classLabelled: durations.length - inferred, perModelClass: cell, perModel, gateLanes },
  };
};

// ---- reading the sources (I/O) ----
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const EXIT_LINE = /gate lane: (\w+) \([^)]*\): exit (-?\d+|null) in ([\d.]+)s/;
const tailOf = (file, bytes = 4096) => {
  const fd = fs.openSync(file, 'r');
  try { const size = fs.fstatSync(fd).size; const len = Math.min(size, bytes); const buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, size - len); return buf.toString('utf8'); } finally { fs.closeSync(fd); }
};
// One record per gate log: its last "gate lane: <lane> (...): exit N in Ss" line, finished at the file's mtime.
const gateLogsIn = (dir) => {
  const out = [];
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => /\.log$/.test(n)); } catch { return out; }
  for (const n of names) {
    try {
      const m = tailOf(path.join(dir, n)).match(EXIT_LINE);
      if (!m) continue;
      out.push({ task: n.replace(/\.log$/, ''), lane: m[1] === 'full' ? 'full' : 'fast', result: m[2] === '0' ? 'passed' : 'failed', seconds: Number(m[3]), at: fs.statSync(path.join(dir, n)).mtime.toISOString() });
    } catch { /* unreadable log */ }
  }
  return out;
};
// Older gate logs sit in archive/gate-logs-before-*.tgz; they are unpacked into a temp folder, read and removed.
const archivedGateLogs = (archiveDir) => {
  const out = [];
  let tars = [];
  try { tars = fs.readdirSync(archiveDir).filter((n) => /^gate-logs-before-\d+\.tgz$/.test(n)); } catch { return out; }
  for (const t of tars) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sched-backfill-'));
    try {
      if (spawnSync('tar', ['-xzf', path.join(archiveDir, t), '-C', tmp], { timeout: 60000 }).status !== 0) continue;
      out.push(...gateLogsIn(path.join(tmp, 'logs')));
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
  return out;
};
// Backlog task files: front matter only (id, title, status, created_date, updated_date, labels).
const readBacklogTasks = (backlogDir) => {
  const out = [];
  for (const sub of ['tasks', 'completed', path.join('archive', 'tasks')]) {
    let names = [];
    try { names = fs.readdirSync(path.join(backlogDir, sub)).filter((n) => n.endsWith('.md')); } catch { continue; }
    for (const n of names) {
      let head = '';
      try { head = tailHead(path.join(backlogDir, sub, n)); } catch { continue; }
      const field = (k) => { const m = head.match(new RegExp(`^${k}:\\s*(.*)$`, 'm')); return m ? m[1].trim().replace(/^['"]|['"]$/g, '') : ''; };
      const id = field('id');
      if (!/^TASK-\d+$/i.test(id)) continue;
      const labels = (head.match(/^labels:\s*\[(.*)\]\s*$/m) || [])[1];
      out.push({ id: id.toUpperCase(), title: field('title'), status: field('status'), created: field('created_date'), updated: field('updated_date'), labels: labels ? labels.split(',').map((l) => l.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean) : [] });
    }
  }
  return out;
};
const tailHead = (file) => { const fd = fs.openSync(file, 'r'); try { const buf = Buffer.alloc(2048); const n = fs.readSync(fd, buf, 0, 2048, 0); return buf.toString('utf8', 0, n).split('\n---')[0]; } finally { fs.closeSync(fd); } };

const archivedAgents = (stateDir) => {
  const dir = path.join(stateDir, 'archive');
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => /^agents-before-\d{8}\.json$/.test(n)).sort(); } catch { return []; }
  return names.flatMap((n) => Object.values(readJson(path.join(dir, n), {})));
};

// deps: { stateDir, backlogDir, mainMerges (async), deployRecords (fn), since, now }
const collectAndBuild = async ({ stateDir, backlogDir, mainMerges, deployRecords, since = 0, now = Date.now() }) => {
  let merges = [];
  try { merges = mainMerges ? await mainMerges() : []; } catch { /* no git: no merges */ }
  return backfillFrom({
    agents: [...archivedAgents(stateDir), ...Object.values(readJson(path.join(stateDir, 'agents.json'), {}))],
    checks: readJson(path.join(stateDir, 'checks.json'), {}),
    gateRuns: readJson(path.join(stateDir, 'gate-runs.json'), {}),
    gateLogs: [...archivedGateLogs(path.join(stateDir, 'archive')), ...gateLogsIn(path.join(stateDir, 'logs'))],
    merges,
    deploys: deployRecords ? deployRecords(readJson(path.join(stateDir, 'deploy.json'), {})) : [],
    tasks: backlogDir ? readBacklogTasks(backlogDir) : [],
    since, now,
  });
};

module.exports = { SOURCE, backfillFrom, classFor, collectAndBuild, gateLogsIn, readBacklogTasks, EXIT_LINE };
