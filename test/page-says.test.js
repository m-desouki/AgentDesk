// What the page says agrees with the records behind it: ages, the Deploys panel, the status words, the failed-gate line, a restored card.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');
const i18n = require('../plugin/monitor/i18n');
const { SKIP, TEST_MS, openPage } = require('./support/browser-page');

const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const between = (begin, end) => { const from = html.indexOf(begin); const to = html.indexOf(end, from); assert.ok(from > 0 && to > from, `${begin} … ${end} is in the page`); return html.slice(from, to); };
const words = (language) => ({ tx: (key, vars) => i18n.translate(language, key, vars), txn: (key, count, vars) => i18n.plural(language, key, count, vars) });

test('ages: a bare Backlog.md date is UTC, in every time zone of the reader', () => {
  const code = `${between('/* when:begin */', '/* when:end */')}; console.log(JSON.stringify(['2026-11-20 10:00', '2026-11-20T10:00', '2026-11-20 10:00:30', '2026-11-20T10:00:00Z', '2026-11-20T12:00:00+02:00'].map(whenMs)))`;
  const ten = Date.parse('2026-11-20T10:00:00Z');
  for (const TZ of ['UTC', 'Asia/Tokyo', 'America/Los_Angeles']) {
    const out = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env: { ...process.env, TZ } });
    assert.deepEqual(JSON.parse(out.stdout), [ten, ten, ten + 30000, ten, ten], TZ);
  }
  const ages = between('const ago = (iso) => {', '// The server answers a click in English');
  assert.doesNotMatch(ages, /new Date\(iso\)/, 'the three age forms read the time the same way');
});

test('Deploys: "Nothing deployed yet today" only when nothing was, and never in a project with no deploy on record', () => {
  const line = /\+ \(s\.today \? (\(ids\.length .*\)) : ''\)\);\n\};/.exec(html);
  assert.ok(line, 'the last line of the Deploys panel');
  const code = `${between('const noDeployText = ', 'const DEPLOY_STATUS')}; ${line[1]}`;
  const say = (deploys, ids, state = { deploy: { release: 'v1', commit: 'abc1234' } }) => vm.runInNewContext(code, { s: { today: { deploys }, ...state }, ids, num: String, esc: String, titleOf: () => '', ...words('en') });
  assert.match(say(0, []), /Nothing deployed yet today/);
  assert.match(say(0, [], { deploy: {}, archivedWorkers: [{ name: 'deploy-abc1234', status: 'failed' }] }), /Nothing deployed yet today/, 'a deploy was tried');
  for (const state of [{}, { deploy: { release: '', commit: '' }, workers: [{ name: 'exec-task-1-a' }], archivedWorkers: [] }]) {
    assert.match(say(0, [], state), /No deploy recorded yet/);
    assert.doesNotMatch(say(0, [], state), /today/);
  }
  assert.equal(say(1, []), '', 'a release with no task in it is a deploy');
  assert.match(say(1, ['TASK-9']), /TASK-9/);
});

test('Deploys: no panel without a deploy on record, and the header cell then shows the latest release', () => {
  const has = (state) => vm.runInNewContext(`${between('const noDeployText = ', 'const DEPLOY_STATUS')}; hasDeploy(s)`, { s: state });
  assert.equal(has({ deploy: {}, today: { deploys: 0 }, workers: [{ name: 'exec-task-1-a' }] }), false);
  for (const state of [{ deploy: { commit: 'abc1234' } }, { deploy: { release: 'v1' } }, { deploy: {}, workers: [{ name: 'deploy-abc1234', status: 'working' }] }, { today: { deploys: 1 } }]) assert.equal(has(state), true);
  assert.match(html, /\$\('shipped-sec'\)\.hidden = !hasDeploy\(s\);/);
  const code = `${between('const latest = hasDeploy(s)', 'const relTip = ')}; latest && latest.name`;
  const shown = (releases, deployed = false) => vm.runInNewContext(code, { s: { releases }, hasDeploy: () => deployed });
  assert.equal(shown([{ name: 'v1.8.0' }, { name: 'v1.7.0' }]), 'v1.8.0');
  assert.equal(shown([{ name: 'v1.8.0' }], true), null, 'a deploy on record: the cell is about the deploy');
  assert.equal(shown([]), undefined);
});

test('the version on the release card is set like the task id on the gate card', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const page = await openPage(t);
  await page.load();
  // drawn and measured in one step, so that no redraw of the page comes between
  const [version, gate, value] = await page.run(`gates = { running: [], recent: [{ id: 'TASK-12', result: 'passed', finishedAt: new Date().toISOString() }] };
    lastState.releases = [{ name: 'v1.8.2', time: new Date().toISOString() }]; lastState.deploy = {}; renderHealth();
    ['#hcells .hc[data-jump=""] .v > .en', '#hcells .hc[data-jump="tests-sec"] .v .gid'].map((selector) => {
      const node = document.querySelector(selector); const style = getComputedStyle(node);
      return [node.textContent, style.fontFamily, style.fontSize, style.fontWeight]; })
      .concat(document.querySelector('#hcells .hc[data-jump=""] .v').textContent)`);
  assert.equal(value, 'v1.8.2', 'the version alone, with no date under it');
  assert.equal(version[0], 'v1.8.2');
  assert.equal(gate[0], 'TASK-12');
  assert.deepEqual(version.slice(1), gate.slice(1));
});

test('a task that is not started has one name on the whole page', () => {
  for (const language of i18n.languages) assert.equal(i18n.translate(language, 'tstatus')['To Do'], i18n.translate(language, 'remaining.status')['To Do'], language);
});

test('a failed gate names a number of failed tests only when there is one', () => {
  const alertText = vm.runInNewContext(`${between('const failedWork = (role) =>', 'const ALERT_ICON')}; alertText`, { ...words('en'), FAIL_TEXT: {}, WORKER_STATUS: {}, isolated: String, problemWords: String });
  assert.equal(alertText({ kind: 'gateFailed', id: 'TASK-12', count: 0 }), 'Gate TASK-12 failed');
  // the kind of work that failed, not always the build
  assert.deepEqual(['executor', 'reviewer', 'researcher', 'someone'].map((role) => alertText({ kind: 'stepFailed', id: 'TASK-12', step: 0, role })), ['TASK-12 · Build failed', 'TASK-12 · Review failed', 'TASK-12 · Research failed', 'TASK-12 · Failed']);
  assert.match(alertText({ kind: 'sideFailed', id: 'a', name: 'Compare tools', role: 'researcher' }), /Compare tools.* · Research failed$/);
  assert.equal(alertText({ kind: 'gateFailed', id: 'TASK-12', count: 3 }), 'Gate TASK-12 failed · failing tests: 3');
});

test('a restored card does not say "Done"; an answered one does', () => {
  const requestsByTarget = new Map([['a', { type: 'undefer_decision', status: 'done' }], ['b', { type: 'decide', status: 'done' }], ['c', { type: 'undefer_decision', status: 'pending', createdAt: new Date().toISOString() }]]);
  const reqStatus = vm.runInNewContext(`${between('const pendingMark = ', '// Typed answers survive')}; reqStatus`, { requestsByTarget, sendErrors: new Map(), REQ_STATUS: { done: 'Done', pending: 'Waiting' }, emojiIcon: String, esc: String, bdi: String, agoI: () => 'now', staleRequestHours: 6, Date, ...words('en') });
  assert.equal(reqStatus('a'), '');
  assert.match(reqStatus('b'), /Done/);
  assert.match(reqStatus('c'), /Waiting/);
});

test('a click older than the limit that no session picked up is marked, in its request line', () => {
  const ago = (hours) => new Date(Date.now() - hours * 3600 * 1000).toISOString();
  const requestsByTarget = new Map([['old', { type: 'decide', status: 'pending', createdAt: ago(7) }], ['young', { type: 'decide', status: 'pending', createdAt: ago(5) }], ['picked', { type: 'decide', status: 'picked', createdAt: ago(7) }]]);
  for (const language of i18n.languages) {
    const page = { requestsByTarget, sendErrors: new Map(), REQ_STATUS: {}, emojiIcon: String, esc: String, bdi: String, isolated: String, agoI: () => 'now', staleRequestHours: 6, I18N: i18n, Date, ...words(language) };
    const reqStatus = vm.runInNewContext(`${between('const pendingMark = ', '// Typed answers survive')}; reqStatus`, page);
    const mark = `<span class="req unpicked" title="${i18n.translate(language, 'req.unpickedTip', { command: '/agentdesk:start' })}">${i18n.translate(language, 'req.unpicked')}</span>`;
    assert.ok(reqStatus('old').endsWith(mark), language);
    assert.doesNotMatch(reqStatus('young'), /unpicked|req stale/);
    assert.ok(!reqStatus('picked').includes(mark) && reqStatus('picked').includes(i18n.translate(language, 'req.stale')), 'a picked one keeps its own words');
  }
});

test('an old Start click no longer stands in for its task\u2019s buttons', () => {
  const ago = (hours) => new Date(Date.now() - hours * 3600 * 1000).toISOString();
  const rows = ['pending', 'picked'].flatMap((status) => [[`old-${status}`, { type: 'start_task', status, createdAt: ago(7) }], [`young-${status}`, { type: 'start_task', status, createdAt: ago(5) }]]);
  const openStart = vm.runInNewContext(`${between('/* waiting-split:begin */', '/* waiting-split:end */')}; ${between('const openStart = (id) => {', 'const waitLine = ')}; openStart`, { requestsByTarget: new Map(rows), staleRequestHours: 6, Date });
  for (const status of ['pending', 'picked']) {
    assert.equal(openStart(`old-${status}`), null, status);
    assert.equal(openStart(`young-${status}`)?.status, status);
  }
});

test('a suggestion whose task was made after it leaves the list, whichever way the two dates are written', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'server.js'), 'utf8');
  const from = server.indexOf('const titleKey = '); const to = server.indexOf('// The main checkout and the worktrees', from);
  assert.ok(from > 0 && to > from);
  const code = `const { timeOf } = require(${JSON.stringify(path.join(__dirname, '..', 'plugin', 'monitor', 'lib', 'backlog-time.js'))}); ${server.slice(from, to)}; const left = (draft, task) => notYetStarted([{ title: 'A', created_date: draft }], [{ title: 'A', created_date: task }]).length;
    console.log(JSON.stringify([left('2026-11-20 10:00', '2026-11-20T10:30:00Z'), left('2026-11-20 10:00', '2026-11-20T09:30:00Z'), left('2026-11-20T10:00:00Z', '2026-11-20 10:30'), left('2026-11-20T10:00:00Z', '2026-11-20 09:30')]))`;
  for (const TZ of ['UTC', 'Asia/Tokyo', 'America/Los_Angeles']) {
    const out = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env: { ...process.env, TZ } });
    assert.deepEqual(JSON.parse(out.stdout), [0, 1, 0, 1], TZ);
  }
});

test('an empty page of a new project says how to begin; a project with any past, or with unreadable data, does not', () => {
  const isNewProject = vm.runInNewContext(`${between('/* new-project:begin */', '/* new-project:end */')}; isNewProject`);
  const empty = { workers: [], archivedWorkers: [], tasks: [], archivedTasks: [], decisions: [], suggestions: [], userActions: [], feedTotal: 0, archivedAgentsCount: 0, stateWarnings: [], deploy: {} };
  const gates = { running: [], recent: [] };
  assert.equal(isNewProject(empty, gates), true);
  assert.equal(isNewProject(null, gates), false);
  assert.equal(isNewProject(empty, null), false, 'not before the gates are known');
  assert.equal(isNewProject(empty, { running: [], recent: [{}] }), false);
  for (const change of [{ workers: [{}] }, { archivedWorkers: [{}] }, { tasks: [{}] }, { decisions: [{}] }, { userActions: [{}] }, { feedTotal: 3 }, { archivedAgentsCount: 1 }, { deploy: { commit: 'abc1234' } }, { stateWarnings: [{ name: 'agents.json' }] }]) {
    assert.equal(isNewProject({ ...empty, ...change }, gates), false, JSON.stringify(change));
  }
  assert.match(html, /noBacklog \? NO_BACKLOG_HTML/);
  assert.match(html, /closest\('\.help-link'\)\) openHelp\(\)/, 'the help window has a way in');
});
