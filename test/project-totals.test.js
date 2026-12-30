'use strict';
// The «Whole project» panel of the Agents tab (TASK-670): the gate counter, the totals, and the panel's own text.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeProject, runScript, startScript, readJson, waitFor, freshPort } = require('./helpers');
const { readGateTally, startGateTally, bumpGateTally, tallyFile } = require('../plugin/monitor/lib/gate-tally');
const { projectTotals, countAgentRows, closedDecisionCount } = require('../plugin/monitor/lib/project-totals');
const i18n = require('../plugin/monitor/i18n');

const tempState = () => fs.mkdtempSync(path.join(require('os').tmpdir(), 'gate-tally-'));
const T0 = Date.parse('2026-12-30T09:00:00Z');

test('gate counter: starts at 0 with the date it started, counts passed and failed only, and keeps its first date', () => {
  const dir = tempState();
  assert.equal(readGateTally(dir), null, 'nothing before it started');
  startGateTally(dir, T0);
  assert.deepEqual(readGateTally(dir), { since: new Date(T0).toISOString(), passed: 0, failed: 0 });
  startGateTally(dir, T0 + 1000);
  assert.equal(readGateTally(dir).since, new Date(T0).toISOString(), 'a second start changes nothing');
  bumpGateTally(dir, 'passed', T0 + 2000);
  bumpGateTally(dir, 'passed', T0 + 3000);
  bumpGateTally(dir, 'failed', T0 + 4000);
  for (const word of ['stopped', 'running', 'interrupted', '', undefined]) assert.equal(bumpGateTally(dir, word), null, `${word} counts nothing`);
  assert.deepEqual(readGateTally(dir), { since: new Date(T0).toISOString(), passed: 2, failed: 1 });
});

test('gate counter: the first bump starts it too; a file that does not parse starts again from 0, never a made-up number', () => {
  const dir = tempState();
  bumpGateTally(dir, 'failed', T0);
  assert.deepEqual(readGateTally(dir), { since: new Date(T0).toISOString(), passed: 0, failed: 1 });
  fs.writeFileSync(tallyFile(dir), '{ broken');
  assert.equal(readGateTally(dir), null);
  bumpGateTally(dir, 'passed', T0 + 5000);
  assert.deepEqual(readGateTally(dir), { since: new Date(T0 + 5000).toISOString(), passed: 1, failed: 0 });
  fs.writeFileSync(tallyFile(dir), JSON.stringify({ since: 'never', passed: 4 }));
  assert.equal(readGateTally(dir), null, 'no date: no counter');
  fs.writeFileSync(tallyFile(dir), JSON.stringify({ since: new Date(T0).toISOString(), passed: -3, failed: 'x' }));
  assert.deepEqual(readGateTally(dir), { since: new Date(T0).toISOString(), passed: 0, failed: 0 });
});

test('totals: agents leave out job rows, decisions count every closed one and every archived file once', () => {
  const agents = {
    'exec-task-1-a': { id: 'exec-task-1-a', role: 'executor' }, 'rev-task-1-b': { role: 'reviewer' },
    'job-gate-main-aaa': { id: 'job-gate-main-aaa' }, 'deploy-abc12345': {}, 'merge-wait': {}, 'side-job': { kind: 'job' }, broken: null,
  };
  assert.equal(countAgentRows(agents), 2);
  assert.equal(countAgentRows(null), 0);
  const decisions = [{ id: 'decision-1', open: false }, { id: 'decision-2', open: true }, { id: 'DECISION-3', open: false }];
  assert.equal(closedDecisionCount(decisions, ['decision-3', 'decision-4', 'decision-4', 'old-note.md']), 4, '1 and 3 live, 4 once, the note');
  const tally = { since: '2026-12-30T09:00:00.000Z', passed: 212, failed: 17 };
  assert.deepEqual(projectTotals({ tally, decisions, archivedDecisions: ['decision-9'], agents, archivedAgents: 94, installedAt: '2026-12-19T10:00:00.000Z' }),
    { since: '2026-12-19T10:00:00.000Z', gatesSince: tally.since, gatesPassed: 212, gatesFailed: 17, decisionsClosed: 3, agents: 96 });
  const before = projectTotals({});
  assert.deepEqual(before, { since: '', gatesSince: '', gatesPassed: null, gatesFailed: null, decisionsClosed: 0, agents: 0 }, 'no counter yet: no gate numbers, not zeros');
  assert.equal(projectTotals({ tally, installedAt: 'garbage' }).since, tally.since, 'no install date: the counter\'s');
});

const GATE_ENV = { VERIFY_NO_PREFLIGHT: '1', VERIFY_NO_CACHE: '1' };
test('verify.js bumps the counter once per gate that ran: a pass, a failure; a cached pass is not a run', () => {
  const project = makeProject({ withGit: true, config: { gate: { lanes: { full: { command: 'node gate.js' } } } }, files: { 'gate.js': "process.exit(require('fs').existsSync('fail') ? 1 : 0);\n" } });
  assert.equal(runScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV }).status, 0);
  assert.equal(runScript(project, 'verify.js', ['MAIN'], { env: { VERIFY_NO_PREFLIGHT: '1' } }).status, 0); // writes the cache
  const cached = runScript(project, 'verify.js', ['MAIN'], { env: { VERIFY_NO_PREFLIGHT: '1' } });
  assert.match(cached.stdout, /from the gate cache/);
  fs.writeFileSync(path.join(project.root, 'fail'), '');
  assert.equal(runScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV }).status, 1);
  const tally = readJson(path.join(project.stateDir, 'gate-tally.json'));
  assert.equal(tally.passed, 2);
  assert.equal(tally.failed, 1);
  assert.ok(Number.isFinite(Date.parse(tally.since)));
});

const startServer = async ({ extraFiles = {}, beforeStart = () => {} } = {}) => {
  const port = freshPort();
  const project = makeProject({ withGit: true, config: { port }, files: extraFiles });
  beforeStart(project);
  const server = startScript(project, 'server.js', []);
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  return { base, stateDir: project.stateDir, stop: async () => { server.child.kill('SIGTERM'); await server.exited; } };
};

test('verify.js counts nothing for the remote gate\'s recheck (AGENTDESK_GATE_NO_TALLY), which counts the whole gate once itself', () => {
  const project = makeProject({ withGit: true, config: { gate: { lanes: { full: { command: 'node gate.js' } } } }, files: { 'gate.js': 'process.exit(0);\n' } });
  assert.equal(runScript(project, 'verify.js', ['MAIN'], { env: { ...GATE_ENV, AGENTDESK_GATE_NO_TALLY: '1' } }).status, 0);
  assert.equal(fs.existsSync(path.join(project.stateDir, 'gate-tally.json')), false);
  const { runFullGate } = require('../plugin/monitor/lib/merge-guarded');
  assert.match(runFullGate.toString(), /noTally \? \{ AGENTDESK_GATE_NO_TALLY: '1' \}/, 'merge passes it to the recheck\'s verify.js');
});

test('the server sends the whole project\'s numbers: the counter it started, the decisions and the agents', async (t) => {
  const decision = (n, status) => `---\nid: decision-${n}\ntitle: Pick ${n}\ndate: '2026-12-01 10:00'\nstatus: ${status}\n---\n\n## Context\n\nx\n`;
  const s = await startServer({
    extraFiles: {
      'backlog/decisions/decision-1 - Pick-1.md': decision(1, 'accepted'),
      'backlog/decisions/decision-2 - Pick-2.md': decision(2, 'proposed'),
      'backlog/archive/decisions/decision-1 - Pick-1.md': decision(1, 'accepted'),
      'backlog/archive/decisions/decision-3 - Pick-3.md': decision(3, 'rejected'),
    },
    beforeStart: (project) => {
      fs.mkdirSync(path.join(project.stateDir, 'archive'), { recursive: true });
      const row = (id, extra = {}) => ({ id, role: 'executor', status: 'done', startedAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z', ...extra });
      fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify({ 'exec-a': row('exec-a', { status: 'working', updatedAt: new Date().toISOString() }), 'job-gate-main-x': row('job-gate-main-x', { status: 'working', updatedAt: new Date().toISOString() }) }));
      fs.writeFileSync(path.join(project.stateDir, 'archive', 'agents-before-20261201.json'), JSON.stringify({ 'exec-b': row('exec-b'), 'rev-c': row('rev-c'), 'deploy-abc': row('deploy-abc'), 'x-wait': row('x-wait') }));
    },
  });
  t.after(s.stop);
  const state = await (await fetch(`${s.base}/api/state`)).json();
  assert.equal(state.projectTotals.decisionsClosed, 2, 'decision-1 once, decision-3');
  assert.equal(state.projectTotals.agents, 3, 'exec-a live, exec-b and rev-c archived; no job rows');
  assert.equal(state.projectTotals.gatesPassed, 0);
  assert.equal(state.projectTotals.gatesFailed, 0);
  assert.ok(Number.isFinite(Date.parse(state.projectTotals.gatesSince)), 'the server started the counter');
  assert.equal(state.archivedAgentsCount, 4, 'the archive count of the Archive popup still counts every row');
  // the counter alone wakes a rebuild (the state folder's watch), well before the 30 s safety rebuild
  bumpGateTally(s.stateDir, 'passed');
  await waitFor(async () => (await (await fetch(`${s.base}/api/state`)).json()).projectTotals.gatesPassed === 1, { what: 'the new count on the page', timeoutMs: 8000 });
});

// ---- the page ----
const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const between = (begin, end) => { const from = html.indexOf(begin); const to = html.indexOf(end, from); assert.ok(from > 0 && to > from, begin); return html.slice(from + begin.length, to); };

test('page: the «Today» panel left the Work tab; the «Whole project» panel opens the Agents tab, full width', () => {
  assert.doesNotMatch(html, /id="today-sec"/);
  assert.doesNotMatch(html, /#today-sec/);
  const team = html.indexOf('<div class="view" data-view="team">');
  const panel = html.indexOf('id="project-sec"');
  const workers = html.indexOf('data-fold="workers"');
  assert.ok(team > 0 && panel > team && workers > panel, 'the panel comes first in the Agents tab');
  assert.match(html, /\.view\[data-view="team"\] > #project-sec \{ grid-column: 1 \/ -1;/);
});

test('page: the panel\'s cells and the all-time share bar, in both languages, Western digits', () => {
  const projectCardHtml = vm.runInNewContext(`${between('/* project-card:begin */', '/* project-card:end */')}; projectCardHtml`);
  const text = (language) => (key, vars) => i18n.translate(language, key, vars);
  const date = (iso) => iso.slice(0, 10);
  const project = { since: '2026-12-19T10:00:00.000Z', gatesSince: '2026-12-30T09:00:00.000Z', gatesPassed: 212, gatesFailed: 17, decisionsClosed: 41, agents: 96 };
  const shares = [{ family: 'sonnet', label: 'Sonnet', all: 24100000, share: 0.58, pct: 58 }, { family: 'opus', label: 'Opus', all: 15400000, share: 0.37, pct: 37 }];
  const english = projectCardHtml(project, shares, { text: text('en'), date, tokens: (n) => `${(n / 1e6).toFixed(1)}M` });
  for (const piece of ['>212</b>', '>17</b>', '>41</b>', '>96</b>', 'Gates passed', 'Gates failed', 'Decisions closed', 'Agents worked', 'Whole project', '2026-12-19', '24.1M', '58%', 'class="pbar"']) assert.ok(english.includes(piece), piece);
  assert.match(english, /pc-cell good/);
  assert.match(english, /pc-cell bad/);
  assert.ok(english.includes('2026-12-30'), 'the gate cells say since when the counter counts, when that is another day than the install');
  const sameDay = projectCardHtml({ ...project, gatesSince: '2026-12-19T12:00:00.000Z' }, shares, { text: text('en'), date, tokens: String });
  assert.equal(sameDay.includes('pc-since'), false, 'counted from the install day: nothing more to say');
  const arabic = projectCardHtml(project, shares, { text: text('ar'), date, tokens: String });
  assert.ok(arabic.includes('المشروع كله'));
  assert.ok(arabic.includes('منذ التركيب'));
  assert.equal(/[٠-٩]/.test(arabic), false, 'Western digits');
  const noCounter = projectCardHtml({ ...project, gatesPassed: null, gatesFailed: null, gatesSince: '' }, [], { text: text('en'), date, tokens: String });
  assert.equal(noCounter.includes('Gates passed'), false, 'no counter: no gate cells, not zeros');
  assert.equal(noCounter.includes('class="pbar"'), false, 'no tokens: no bar');
  assert.equal(projectCardHtml(null, [], { text: text('en'), date, tokens: String }), '');
});

test('page: the shares are of the all-time tokens (usage `all`), not of today', () => {
  const pane = vm.runInNewContext(`${between('/* pane-logic:begin */', '/* pane-logic:end */')}; ({ tokenShares })`);
  const parts = [{ family: 'opus', today: 0, all: 300 }, { family: 'sonnet', today: 9, all: 100 }, { family: 'haiku', today: 0, all: 0 }];
  assert.deepEqual(Array.from(pane.tokenShares(parts, 'all'), (part) => [part.family, part.pct]), [['opus', 75], ['sonnet', 25]]);
  assert.match(html, /tokenShares\(tokenFamilies\(s\), 'all'\)/);
});
