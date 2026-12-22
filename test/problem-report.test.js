// A report about AgentDesk itself (0.2.49): the errors the hooks logged, cleaned for a public page (lib/problem-report.js), the
// address the page builds from them, and the way from a logged error to /api/state.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { MONITOR_DIR, makeStartedProject: makeProject, startScript, waitFor } = require('./helpers');
const { readProblems, aboutThisInstall, cleanText, privateWords, parseLine, MAX_MESSAGE } = require('../plugin/monitor/lib/problem-report');

const ROOT_DIR = path.join(__dirname, '..');
const HOME = '/Users/casey';
const PROJECT = { root: `${HOME}/work/secret-shop`, stateDir: `${HOME}/work/secret-shop/.monitor/state`, name: 'Secret Shop' };
const IDENTITY = { home: HOME, user: 'casey', host: 'caseys-laptop.local', pluginRoot: `${HOME}/.claude/plugins/cache/agentdesk/0.2.49` };
const clean = (text, project = PROJECT, identity = IDENTITY) => cleanText(text, privateWords(project, identity));

const writeLog = (stateDir, lines) => {
  fs.mkdirSync(path.join(stateDir, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'logs', 'hooks.log'), `${lines.join('\n')}\n`);
};

test('a report says which AgentDesk file failed and nothing about whose project it is', () => {
  const cases = [
    [`EACCES: permission denied, open '${PROJECT.stateDir}/agents.json'`, "EACCES: permission denied, open '<state>/agents.json'"],
    [`Cannot find module '${IDENTITY.pluginRoot}/hooks/x.js'`, "Cannot find module '<plugin>/hooks/x.js'"],
    [`ENOENT: no such file or directory, open '${PROJECT.root}/src/billing/refunds.ts'`, "ENOENT: no such file or directory, open '<project>/<path>'"],
    [`ENOENT: open '${PROJECT.root}/.claude/monitor.json'`, "ENOENT: open '<project>/.claude/monitor.json'"],
    ["ENOENT: open '/Users/casey/Client Work/big deal/a.txt'", "ENOENT: open '<path>'"],
    ['spawn /Users/casey/Client Work/tool ENOENT', 'spawn <path> ENOENT'],
    [`Command failed: git -C ${PROJECT.root}/apps/pay status`, 'Command failed: git -C <project>/<path> status'],
    ["open 'C:\\Users\\Casey\\deal\\x.txt'", "open '<path>'"],
    ['open ~/deal/x.txt failed', 'open <path> failed'],
    ['fetch https://git.secret-shop.example/x failed', 'fetch <url> failed'],
    ['mail casey@secret-shop.example', 'mail <email>'],
    ['connect ECONNREFUSED 10.1.2.3:5432', 'connect ECONNREFUSED <ip>:5432'],
    ['connect ECONNREFUSED 127.0.0.1:6400', 'connect ECONNREFUSED 127.0.0.1:6400'],
    ['Secret Shop and secret-shop on caseys-laptop.local, casey', '<project> and <project> on <host>, <user>'],
    [`bad token=${'a1B2'.repeat(6)}`, 'bad token=***'],
    [`open '${PROJECT.root}/.claude/worktrees/zeta-invoice/.claude/monitor.json'`, "open '<project>/<path>'"],
    [`Unexpected token 'Z', "Zeta clien"... is not valid JSON`, "Unexpected token 'Z', <text> is not valid JSON"],
    [`Expected ',' in JSON, ..."a": "Zeta"... is not valid JSON`, "Expected ',' in JSON, <text> is not valid JSON"],
    ["open '/Users/casey/it's here/x.js', then", "open '<path>', then"],
    ['path [/Users/other one/Work/zeta/file.js] bad', 'path [<path>] bad'],
    ['a>/srv/zeta/x;b|/srv/zeta/y', 'a><path>'],
    [`HOME is ${HOME}.`, 'HOME is ~.'],
    ["Cannot read properties of undefined (reading 'at')", "Cannot read properties of undefined (reading 'at')"],
    ['Unexpected end of JSON input / retry 3/4', 'Unexpected end of JSON input / retry 3/4'],
  ];
  for (const [text, expected] of cases) assert.equal(clean(text), expected);
  assert.equal([...clean('x'.repeat(2000))].length, MAX_MESSAGE);
});

test('a very long line does not hold the server up, and an unchanged log is cleaned once', () => {
  const project = makeProject();
  const config = { root: project.root, stateDir: project.stateDir, name: 'temp' };
  const at = new Date().toISOString();
  writeLog(project.stateDir, ['token-', 'a.', '/a ', 'a@', '"/', "'~/x' "].map((piece) => `${at} Stop: ${piece.repeat(8000 / piece.length)}`));
  const started = performance.now();
  assert.equal(readProblems(config).length, 5);
  assert.ok(performance.now() - started < 3000, `${Math.round(performance.now() - started)} ms`);
  const again = performance.now();
  for (let i = 0; i < 100; i++) readProblems(config);
  assert.ok(performance.now() - again < 200);
});

test('the inner folder wins wherever the plugin and the state folder are, and a folder that only starts like the project is not it', () => {
  const inside = { root: '/srv/app-one', stateDir: '/var/state/app-one', name: 'app-one' };
  const identity = { home: '/root', user: 'root', host: 'box', pluginRoot: '/srv/app-one/plugin' };
  assert.equal(clean("open '/srv/app-one/plugin/monitor/server.js'", inside, identity), "open '<plugin>/monitor/server.js'");
  assert.equal(clean("open '/var/state/app-one/feed.jsonl'", inside, identity), "open '<state>/feed.jsonl'");
  assert.equal(clean("open '/srv/app-one-private/x'", inside, identity), "open '<path>'");
});

test('log lines: which hook, which event, what it said; other lines are not errors', () => {
  const at = '2026-01-02T03:04:05.678Z';
  assert.deepEqual(parseLine(`${at} PreToolUse: boom: twice`), { at, source: 'record-agent', event: 'PreToolUse', message: 'boom: twice' });
  assert.deepEqual(parseLine(`${at} session-guard Stop: boom`), { at, source: 'session-guard', event: 'Stop', message: 'boom' });
  assert.deepEqual(parseLine(`${at} guard-kill: boom`), { at, source: 'guard-kill', event: '', message: 'boom' });
  for (const line of ['', '    at Object.<anonymous> (/x.js:1:1)', 'PreToolUse: no time', at]) assert.equal(parseLine(line), null);
});

test('the same error is one problem with a count, the newest first; old lines and a missing log give nothing', () => {
  const project = makeProject();
  const config = { root: project.root, stateDir: project.stateDir, name: 'temp' };
  assert.deepEqual(readProblems(config), []);
  const now = Date.now();
  const ago = (hours) => new Date(now - hours * 3600000).toISOString();
  writeLog(project.stateDir, [
    `${ago(30)} PreToolUse: yesterday`,
    `${ago(-48)} PreToolUse: a clock that was wrong`,
    `${ago(3)} PreToolUse: lock held by pid 412`,
    `${ago(2)} session-guard Stop: no space left`,
    '    at a stack line',
    `${ago(1)} PreToolUse: lock held by pid 977`,
  ]);
  const problems = readProblems(config, { now });
  assert.deepEqual(problems.map((p) => [p.source, p.event, p.message, p.count, p.at]), [
    ['record-agent', 'PreToolUse', 'lock held by pid 977', 2, ago(1)],
    ['session-guard', 'Stop', 'no space left', 1, ago(2)],
  ]);
  assert.notEqual(problems[0].key, problems[1].key);
});

// ---- the page's side ----
const html = fs.readFileSync(path.join(MONITOR_DIR, 'index.html'), 'utf8');
const block = html.slice(html.indexOf('/* report:begin */'), html.indexOf('/* report:end */'));
const page = vm.runInNewContext(`${block}; ({ buildReport, problemText, openProblems, REPORT_URL_MAX, REPORT_QUIET_MS })`);
const ABOUT = { version: '9.9.9', system: 'macOS (Darwin 1.2), Node 24.0.0' };
const PROBLEM = { key: 'k1', source: 'record-agent', event: 'PreToolUse', message: "open '<state>/agents.json' & more", count: 3 };
// The ids and the required fields of a GitHub form, read from its file.
const formOf = (file) => fs.readFileSync(path.join(ROOT_DIR, '.github', 'ISSUE_TEMPLATE', file), 'utf8').split(/^  - type: /m).slice(1)
  .map((part) => ({ id: /^\s+id: (\S+)/m.exec(part)?.[1], required: /required: true/.test(part) })).filter((field) => field.id);

test('the address opens this project\'s form with every required field filled, under the ids the form has', () => {
  const bug = page.buildReport({ kind: 'bug', what: page.problemText(PROBLEM), steps: '' }, ABOUT, PROBLEM);
  const idea = page.buildReport({ kind: 'idea', idea: 'Sort the list\nplease', why: 'أريد الأهم في الأعلى' }, ABOUT);
  for (const [report, file] of [[bug, 'bug_report.yml'], [idea, 'feature_request.yml']]) {
    const url = new URL(report.url);
    assert.equal(url.origin + url.pathname, 'https://github.com/m-desouki/AgentDesk/issues/new');
    const params = Object.fromEntries(url.searchParams);
    assert.equal(params.template, file);
    const form = formOf(file);
    assert.ok(form.length >= 3);
    for (const { id, required } of form) if (required) assert.ok(params[id], `${file}: ${id} is filled`);
    for (const key of Object.keys(params)) assert.ok(['template', 'title'].includes(key) || form.some((field) => field.id === key), `${file} has a field ${key}`);
    assert.deepEqual([report.missing, report.long], ['', false]);
    assert.equal(params.version, '9.9.9');
  }
  assert.equal(new URL(bug.url).searchParams.get('what'), page.problemText(PROBLEM), 'the text arrives as it was shown');
  assert.equal(new URL(bug.url).searchParams.get('title'), `record-agent: ${PROBLEM.message}`);
  assert.equal(new URL(idea.url).searchParams.get('title'), 'Sort the list');
  assert.equal(new URL(idea.url).searchParams.get('problem'), 'أريد الأهم في الأعلى');
});

test('what the owner takes out of the text is gone from the title too; a broken character does not stop the page', () => {
  const text = page.problemText(PROBLEM).replace('agents.json', 'REMOVED');
  const url = page.buildReport({ kind: 'bug', what: text }, ABOUT, PROBLEM).url;
  assert.doesNotMatch(decodeURIComponent(url), /agents\.json/);
  assert.equal(new URL(url).searchParams.get('title'), "record-agent: open '<state>/REMOVED' & more");
  assert.equal(new URL(page.buildReport({ kind: 'bug', what: 'only this' }, ABOUT, PROBLEM).url).searchParams.get('title'), 'only this');
  assert.doesNotThrow(() => page.buildReport({ kind: 'bug', what: 'x\ud83d' }, ABOUT));
});

test('an empty report is not sent; a text too long for an address opens the form without it and is there to paste', () => {
  assert.equal(page.buildReport({ kind: 'bug', what: '  ' }, ABOUT).missing, 'what');
  assert.equal(page.buildReport({ kind: 'idea', idea: '' }, ABOUT).missing, 'idea');
  assert.equal(page.buildReport({ kind: 'idea', idea: 'x', why: ' ' }, ABOUT).missing, 'why');
  const long = page.buildReport({ kind: 'bug', what: 'ش'.repeat(1500), steps: 'first' }, ABOUT);
  assert.equal(long.long, true);
  assert.ok(long.url.length < page.REPORT_URL_MAX);
  assert.equal(new URL(long.url).searchParams.get('what'), null);
  assert.ok(long.text.includes('ش'.repeat(1500)) && long.text.includes('first') && long.text.includes('9.9.9'));
});

test('an error the owner ignored or reported stays quiet for a week; another one still shows', () => {
  const now = 1e12;
  const other = { ...PROBLEM, key: 'k2' };
  const keys = (quiet) => Array.from(page.openProblems([PROBLEM, other], quiet, now), (problem) => problem.key);
  assert.deepEqual(keys({}), ['k1', 'k2']);
  assert.deepEqual(keys({ k1: now - 1000 }), ['k2']);
  assert.deepEqual(keys({ k1: now - page.REPORT_QUIET_MS }), ['k1', 'k2']);
  assert.equal(page.openProblems(undefined, {}, now).length, 0);
});

test('a logged hook error reaches /api/state cleaned, with the version and the system beside it', async (t) => {
  const port = await new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port: free } = s.address(); s.close(() => resolve(free)); }); });
  const project = makeProject({ withGit: true, config: { port } });
  writeLog(project.stateDir, [`${new Date().toISOString()} PreToolUse: EACCES: permission denied, open '${project.stateDir}/agents.json' in ${os.homedir()}/private`]);
  const server = startScript(project, 'server.js');
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const state = await waitFor(async () => { const res = await fetch(`http://127.0.0.1:${port}/api/state`).catch(() => null); return res && res.ok ? res.json() : null; }, { what: 'the state' });
  assert.equal(state.problems.length, 1);
  assert.equal(state.problems[0].message, "EACCES: permission denied, open '<state>/agents.json' in <path>");
  assert.deepEqual(state.about, aboutThisInstall());
  assert.equal(state.about.version, JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')).version);
});

test('the report buttons are not card buttons: the page posts only what carries a data-type', () => {
  assert.match(html, /const b = e\.target\.closest\('\.act\[data-type\]'\); if \(b && !b\.disabled/);
  const drawer = html.slice(html.indexOf('id="report-drawer"'), html.indexOf('<div class="help" id="help"'));
  const line = html.slice(html.indexOf('const problemLineHtml'), html.indexOf('const alertLineHtml'));
  for (const part of [drawer, line]) { assert.match(part, /class="act/); assert.doesNotMatch(part, /data-type=/); }
});
