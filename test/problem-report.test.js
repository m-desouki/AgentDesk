// A report about AgentDesk itself (0.2.49): the errors the hooks logged, cleaned for a public page (lib/problem-report.js), the
// address the page builds from them, and the way from a logged error to /api/state.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { MONITOR_DIR, makeStartedProject: makeProject, startScript, waitFor, cpuMs, freshPort } = require('./helpers');
const { execFileSync } = require('child_process');
const { readProblems, readOwnProblems, aboutThisInstall, cleanText, privateWords, parseLine, HOOK_SOURCES, MAX_MESSAGE } = require('../plugin/monitor/lib/problem-report');
const i18n = require('../plugin/monitor/i18n');

const ROOT_DIR = path.join(__dirname, '..');
const HOME = '/Users/casey';
const PROJECT = { root: `${HOME}/work/secret-shop`, stateDir: `${HOME}/work/secret-shop/.monitor/state`, name: 'Secret Shop' };
const IDENTITY = { home: HOME, user: 'casey', fullName: '', host: 'caseys-laptop.local', pluginRoot: `${HOME}/.claude/plugins/cache/agentdesk/0.2.49` };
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
  const ms = cpuMs(() => assert.equal(readProblems(config).length, 5));
  writeLog(project.stateDir, ['a/', '1:', 'a::', 'x.local', 'a-b.corp ', 'Casey ', 'ENOTFOUND '].map((piece) => `${at} Stop: ${piece.repeat(8000 / piece.length)}`));
  const more = cpuMs(() => assert.equal(readProblems({ ...config, names: ['feature/zeta-billing'] }).length, 5));
  assert.ok(more < 3000, `${more} ms`);
  assert.ok(ms < 3000, `${ms} ms`);
  const again = cpuMs(() => { for (let i = 0; i < 100; i++) readProblems(config); });
  assert.ok(again < 200, `${again} ms`);
});

test('the inner folder wins wherever the plugin and the state folder are, and a folder that only starts like the project is not it', () => {
  const inside = { root: '/srv/app-one', stateDir: '/var/state/app-one', name: 'app-one' };
  const identity = { home: '/root', user: 'root', host: 'box', pluginRoot: '/srv/app-one/plugin' };
  assert.equal(clean("open '/srv/app-one/plugin/monitor/server.js'", inside, identity), "open '<plugin>/monitor/server.js'");
  assert.equal(clean("open '/var/state/app-one/feed.jsonl'", inside, identity), "open '<state>/feed.jsonl'");
  assert.equal(clean("open '/srv/app-one-private/x'", inside, identity), "open '<path>'");
});

test('relative paths, branch names, internal hosts, IPv6 addresses and a full name are hidden too; ordinary words stay', () => {
  const project = { ...PROJECT, names: ['feature/zeta-billing', 'zeta-hotfix', 'gate1.acme.net', 'main', 'task-12'] };
  const identity = { ...IDENTITY, user: 'jane', fullName: 'Jane Doe' };
  const cases = [
    ['git: pathspec feature/zeta-billing did not match', 'git: pathspec <name> did not match'],
    ["checkout 'zeta-hotfix' failed", "checkout '<name>' failed"],
    ['ssh gate1.acme.net refused', 'ssh <name> refused'],
    ['main and task-12 stay', 'main and task-12 stay'],
    ['refs/heads/other-branch missing', '<path> missing'],
    ['ENOENT: src/billing/refunds.ts', 'ENOENT: <path>'],
    ["Cannot find module './lib/x.js'", "Cannot find module '<path>'"],
    ['and/or 3/4 retry', 'and/or 3/4 retry'],
    ["open '<state>/agents.json'", "open '<state>/agents.json'"],
    ['getaddrinfo ENOTFOUND db.prod.acme.io', 'getaddrinfo ENOTFOUND <host>'],
    ['connect to build.corp failed', 'connect to <host> failed'],
    ['connect ECONNREFUSED [fe80::1ab:3]:22', 'connect ECONNREFUSED [<ip>]:22'],
    ['from 2001:db8:0:0:0:0:2:1 now', 'from <ip> now'],
    ['::1 at 12:30:45 a::b', '::1 at 12:30:45 a::b'],
    ['Jane Doe cannot write', '<user> cannot write'],
    ['Doe, Jane: no', '<user>, <user>: no'],
    ['rows.map is not a function', 'rows.map is not a function'],
    [`key sk-proj-${'a1B2'.repeat(8)} and xoxb-12345-${'a1B2'.repeat(4)}`, 'key sk-proj-*** and xoxb-***'],
  ];
  for (const [text, expected] of cases) assert.equal(clean(text, project, identity), expected);
  // only the user's own name parts go: another capitalised word after the login stays, or the meaning would change
  assert.equal(clean('user casey Cannot write'), 'user <user> Cannot write');
});

test('every hook that writes hooks.log under its own name is read as that hook, and the page has words for it', () => {
  const hooksDir = path.join(ROOT_DIR, 'plugin', 'hooks');
  const named = new Set();
  for (const file of fs.readdirSync(hooksDir).filter((name) => name.endsWith('.js'))) {
    const code = fs.readFileSync(path.join(hooksDir, file), 'utf8');
    if (!code.includes("'hooks.log'")) continue;
    for (const [, name] of code.matchAll(/[`'](?:\$\{[^}]+\} )?([a-z][a-z0-9]*(?:-[a-z0-9]+)+)(?: \$\{eventName\})?: \$\{/g)) named.add(name);
  }
  assert.ok(['guard-push', 'guard-temp', 'guard-task', 'guard-kill'].every((name) => named.has(name)), [...named].join(' '));
  assert.deepEqual([...named].filter((name) => !HOOK_SOURCES.includes(name)), [], 'a hook that writes hooks.log is missing from HOOK_SOURCES');
  const at = '2026-01-02T03:04:05.678Z';
  for (const name of HOOK_SOURCES.filter((source) => source !== 'record-agent')) assert.deepEqual(parseLine(`${at} ${name}: boom`), { at, source: name, event: '', message: 'boom' });
  assert.equal(parseLine(`${at} guard-future: boom`).source, 'other', 'a new hook still reaches the page, under other');
  assert.deepEqual(parseLine(`${at} Zeta_private: boom`), { at, source: 'record-agent', event: 'other', message: 'boom' }, 'an event not in the list never reaches the report as text');
  assert.deepEqual(parseLine(`${at} session-guard zetaThing: boom`), { at, source: 'session-guard', event: 'other', message: 'boom' });
  for (const language of i18n.languages) {
    const words = i18n.strings[language]['report.sources'];
    for (const source of HOOK_SOURCES) assert.ok(words[source], `${language}: words for ${source}`);
    assert.ok(words.other);
  }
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
const page = vm.runInNewContext(`${block}; ({ buildReport, problemText, openProblems, problemAct, reportTitle, markCounts, markedHtml, shortAbout, maskTyped, pageProblemOf, withoutOwnAlerts, allProblems, sendSize, REPORT_URL_MAX, REPORT_QUIET_MS, REPORT_SEND_MAX })`);
const ABOUT = { version: '9.9.9', system: 'macOS (Darwin 1.2), Node 24.0.0' };
const PROBLEM = { key: 'k1', source: 'record-agent', event: 'PreToolUse', message: "open '<state>/agents.json' & more", count: 3 };
// The ids and the required fields of a GitHub form, read from its file.
const formOf = (file) => fs.readFileSync(path.join(ROOT_DIR, '.github', 'ISSUE_TEMPLATE', file), 'utf8').split(/^  - type: /m).slice(1)
  .map((part) => ({ id: /^\s+id: (\S+)/m.exec(part)?.[1], required: /required: true/.test(part) })).filter((field) => field.id);

test('the address opens this project\'s form with every required field filled, under the ids the form has', () => {
  const found = page.buildReport({ kind: 'bug', what: page.problemText(PROBLEM), note: 'pushing a branch' }, ABOUT, PROBLEM, 'Diag line 1\nDiag line 2');
  const mine = page.buildReport({ kind: 'bug', note: 'No row showed\nfor TASK-4' }, ABOUT);
  const idea = page.buildReport({ kind: 'idea', idea: 'Sort the list\nplease', why: 'أريد الأهم في الأعلى' }, ABOUT);
  for (const [report, file] of [[found, 'monitor_report.yml'], [mine, 'monitor_report.yml'], [idea, 'feature_request.yml']]) {
    const url = new URL(report.url);
    assert.equal(url.origin + url.pathname, 'https://github.com/m-desouki/AgentDesk/issues/new');
    const params = Object.fromEntries(url.searchParams);
    assert.equal(params.template, file);
    const form = formOf(file);
    for (const { id, required } of form) if (required) assert.ok(params[id], `${file}: ${id} is filled`);
    for (const key of Object.keys(params)) assert.ok(['template', 'title'].includes(key) || form.some((field) => field.id === key), `${file} has a field ${key}`);
    assert.deepEqual([report.missing, report.long, report.trimmed], ['', false, false]);
  }
  assert.deepEqual(formOf('monitor_report.yml'), [{ id: 'what', required: true }, { id: 'details', required: false }], 'two boxes');
  const params = Object.fromEntries(new URL(found.url).searchParams);
  assert.equal(params.what, `${page.problemText(PROBLEM)}\n\npushing a branch`, 'the text as shown, then the note');
  assert.equal(params.details, 'AgentDesk 9.9.9 · macOS (Darwin 1.2), Node 24.0.0\n\nDiag line 1\nDiag line 2', 'the diagnostics travel in the link');
  assert.equal(params.title, "record-agent: open '<state>/agents.json' & more");
  assert.equal(new URL(mine.url).searchParams.get('title'), 'No row showed');
  assert.equal(new URL(mine.url).searchParams.get('details'), 'AgentDesk 9.9.9 · macOS (Darwin 1.2), Node 24.0.0', 'none chosen, none sent');
  assert.equal(new URL(idea.url).searchParams.get('title'), 'Sort the list');
  assert.equal(new URL(idea.url).searchParams.get('problem'), 'أريد الأهم في الأعلى');
  assert.equal(new URL(idea.url).searchParams.get('version'), '9.9.9');
});

test('the title never carries a masked value or a key=value piece, nor the whole error line', () => {
  const at = (message) => page.reportTitle({ source: 'guard-push' }, page.problemText({ ...PROBLEM, source: 'guard-push', message }));
  assert.equal(at('Cannot read <project>/<path> on branch <path>: ENOENT, token=ghp_***'), 'guard-push: Cannot read <project>/<path> on branch <path>: ENOENT');
  assert.equal(at('token=ghp_*** expired; try again'), 'guard-push: expired');
  assert.equal(at('Bearer *** refused'), 'guard-push: Bearer refused');
  assert.equal(at('api_key=***'), 'guard-push: error');
  assert.ok([...at('x'.repeat(300))].length <= 80);
  // what the owner takes out of the text is gone from the title too
  const text = page.problemText(PROBLEM).replace('agents.json', 'REMOVED');
  assert.doesNotMatch(decodeURIComponent(page.buildReport({ kind: 'bug', what: text }, ABOUT, PROBLEM).url), /agents\.json/);
  assert.equal(page.reportTitle(PROBLEM, 'only this'), 'only this');
  assert.doesNotThrow(() => page.buildReport({ kind: 'bug', note: 'x\ud83d' }, ABOUT));
});

test('what the owner types is masked like an error before it reaches the title or the link', () => {
  const typed = 'push failed token=abc123secret ghp_ABCDEFGHIJKLMNOPQRSTuv in /Users/jane/acme-shop/src at jane@acme.com via https://intranet.acme/x';
  const report = page.buildReport({ kind: 'bug', note: typed }, ABOUT);
  const url = decodeURIComponent(report.url);
  for (const secret of ['abc123secret', 'ABCDEFGHIJKLMNOPQRST', '/Users/jane', 'acme-shop', 'jane@acme.com', 'intranet.acme']) assert.ok(!url.includes(secret), secret);
  assert.equal(new URL(report.url).searchParams.get('what'), 'push failed token=*** ghp_*** in <path> at <email> via <url>');
  assert.equal(new URL(report.url).searchParams.get('title'), 'push failed ghp_*** in <path> at <email> via <url>'.replace(' ghp_***', ''));
  const idea = page.buildReport({ kind: 'idea', idea: 'Read C:\\Users\\jane\\notes.txt', why: 'sk-ant-api03-abcdefghijkl' }, ABOUT);
  assert.equal(new URL(idea.url).searchParams.get('title'), 'Read <path>');
  assert.equal(new URL(idea.url).searchParams.get('problem'), 'sk-ant-***');
  // plain words, commands and fractions stay
  assert.equal(page.maskTyped('I typed /agentdesk:status and and/or 3/4 at 10:30'), 'I typed /agentdesk:status and and/or 3/4 at 10:30');
  const note = page.buildReport({ kind: 'bug', what: page.problemText(PROBLEM), note: 'see ~/work/x' }, ABOUT, PROBLEM);
  assert.match(new URL(note.url).searchParams.get('what'), /\n\nsee <path>$/, 'the note under a found error too');
});

test('typed masking: prose stays readable, and the secrets people paste are masked', () => {
  // plain prose that looks a little like a secret stays as written
  for (const prose of ['cookie: the banner is gone', 'basic settings page', 'Basic understanding of it', 'author: Jane', 'tokens: 1200 used', 'secret: the plan', 'key: the cache', 'pass: 3 tests',
    'branch sk-refactor-payment-flow-2', 'installed agentdesk@1.8.0', 'version 1.8.0.1 is out', 'v1.2.3.4 and 10.30', 'Bearer of bad news', 'I typed /agentdesk:status and and/or 3/4 at 10:30']) assert.equal(page.maskTyped(prose), prose, prose);
  const masked = {
    '--token abc123def456': '--token ***',
    '--password hunter22secret': '--password ***',
    'curl -u jane:hunter22secret https://x': 'curl -u jane:*** <url>',
    'key=abc123def456': 'key=***',
    '"token": "abc123def456"': '"token": "***"',
    '{"password":"hunter22secret"}': '{"password":"***"}',
    'pass: hunter22secret': 'pass: ***',
    'password: hunter': 'password: ***',
    'Authorization: token abcdef123456': 'Authorization: ***',
    'Authorization: Bearer abcdef123456': 'Authorization: ***',
    'header Bearer abcdef123456': 'header Bearer ***',
    'see /Users/jane/My Projects/acme/src/a.js now': 'see <path> now',
    'open \\\\server\\share\\notes.txt': 'open <path>',
    'mail jane@acme.com today': 'mail <email> today',
    'host 192.168.1.20 down': 'host <ip> down',
    'key sk-proj-abcDEF1234567890ghijKL': 'key sk-proj-***',
    'open "C:\\Users\\Jane Doe" failed': 'open "<path>" failed',
    'in "/Users/jane/My Documents", then': 'in "<path>", then',
    "copied '\\\\server\\share\\Jane Doe\\a.txt'": "copied '<path>'",
    'كلمة السر: abc123def456': 'كلمة السر: ***',
    'Cookie: session=abc123; theme=dark': 'Cookie: ***',
  };
  for (const [typed, want] of Object.entries(masked)) assert.equal(page.maskTyped(typed), want, typed);
  // a mark the server wrote keeps its path
  assert.equal(page.maskTyped('Cannot read <project>/a/b/c here'), 'Cannot read <project>/a/b/c here');
  // whatever lib/redact.js masks in prose is masked here too
  const { redact } = require('../plugin/monitor/lib/redact');
  for (const text of ['token=abc123secret', 'api_key: AbC123dEf456', '--password=hunter22', 'Bearer abcDEF123456789', 'sk-ant-api03-abcdefghijkl', 'ghp_ABCDEFGHIJKLMNOPQRSTuv', 'AKIAABCDEFGHIJKLMNOP', 'https://jane:hunter22@host/x', '-u jane:hunter22']) {
    assert.notEqual(redact(text, { prose: true }), text, `redact masks ${text}`);
    assert.notEqual(page.maskTyped(text), text, text);
  }
});

test('a found error the owner edited is masked too, in the text and the title', () => {
  const edited = 'Hook failed token=abc123secret in /Users/jane/x/y for jane@acme.com';
  const report = page.buildReport({ kind: 'bug', what: edited, note: '' }, ABOUT, PROBLEM);
  const params = new URL(report.url).searchParams;
  assert.equal(params.get('what'), 'Hook failed token=*** in <path> for <email>');
  for (const secret of ['abc123secret', '/Users/jane', 'jane@acme.com']) { assert.ok(!params.get('title').includes(secret), secret); assert.ok(!report.text.includes(secret), secret); }
  const marks = page.buildReport({ kind: 'bug', what: page.problemText({ ...PROBLEM, message: 'open <project>/a/b/c failed' }), note: '' }, ABOUT, PROBLEM);
  assert.match(new URL(marks.url).searchParams.get('what'), /<project>\/a\/b\/c/);
});

test('marks: counted by kind for the green line, and wrapped for the full text without letting HTML in', () => {
  assert.deepEqual({ ...page.markCounts('<project>/<path> at <path>, <user>@<host> <url> <ip> <email> <text> token=ghp_*** <state>') }, { folders: 2, paths: 2, names: 2, addresses: 3, other: 1, keys: 1 });
  assert.deepEqual({ ...page.markCounts('nothing here <b>') }, {});
  assert.equal(page.markedHtml('<b>x</b> <path> a=***'), '&lt;b&gt;x&lt;/b&gt; <mark>&lt;path&gt;</mark> a=<mark>***</mark>');
  assert.equal(page.shortAbout(ABOUT), 'AgentDesk 9.9.9 · macOS · Node 24');
});

test('an empty report is not sent; a text too long for an address opens the form without it, and the diagnostics give way first', () => {
  assert.equal(page.buildReport({ kind: 'bug', note: '  ' }, ABOUT).missing, 'note');
  assert.equal(page.buildReport({ kind: 'bug', what: ' ', note: 'only a note' }, ABOUT, PROBLEM).missing, 'what');
  assert.equal(page.buildReport({ kind: 'idea', idea: '' }, ABOUT).missing, 'idea');
  assert.equal(page.buildReport({ kind: 'idea', idea: 'x', why: ' ' }, ABOUT).missing, 'why');
  const diagnostics = Array.from({ length: 300 }, (_, i) => `line ${i} with some words in it`).join('\n');
  const trimmed = page.buildReport({ kind: 'bug', what: page.problemText(PROBLEM) }, ABOUT, PROBLEM, diagnostics);
  assert.deepEqual([trimmed.trimmed, trimmed.long], [true, false]);
  assert.ok(trimmed.url.length <= page.REPORT_URL_MAX);
  const details = new URL(trimmed.url).searchParams.get('details');
  assert.match(details, /^AgentDesk 9\.9\.9[\s\S]*\nline 0 with[\s\S]*\n… \(\d+ more lines left out to fit in the link\)$/);
  assert.ok(trimmed.text.includes('line 299 with'), 'the copy holds them all');
  const long = page.buildReport({ kind: 'bug', note: 'ش'.repeat(1500) }, ABOUT, null, diagnostics);
  assert.deepEqual([long.long, long.trimmed], [true, false]);
  assert.ok(long.url.length < page.REPORT_URL_MAX);
  assert.equal(new URL(long.url).searchParams.get('what'), null);
  assert.equal(new URL(long.url).searchParams.get('template'), 'monitor_report.yml');
  assert.ok(long.text.includes('ش'.repeat(1500)) && long.text.includes('9.9.9') && long.text.includes('line 299'));
  const longIdea = page.buildReport({ kind: 'idea', idea: 'Sort', why: 'ش'.repeat(1500) }, ABOUT);
  assert.deepEqual([longIdea.long, longIdea.idea], [true, true]);
  assert.equal(new URL(longIdea.url).searchParams.get('problem'), null);
  assert.equal(new URL(longIdea.url).searchParams.get('template'), 'feature_request.yml');
  assert.ok(longIdea.text.includes('ش'.repeat(1500)));
});

test('Review report and Ignore act on the same error, the newest one the line names; opening GitHub quiets nothing, «I sent it» does', () => {
  const older = { ...PROBLEM, key: 'k0' };
  const plain = (value) => JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(page.problemAct('review', [PROBLEM, older])), { open: PROBLEM, quiet: [] });
  assert.deepEqual(plain(page.problemAct('ignore', [PROBLEM, older])), { open: null, quiet: ['k1'] });
  for (const act of ['review', 'ignore']) assert.deepEqual(plain(page.problemAct(act, [])), { open: null, quiet: [] });
  const line = html.slice(html.indexOf('const problemLineHtml'), html.indexOf('const alertLineHtml'));
  assert.match(line, /problemWords\(alert\)/, 'the line names the newest error');
  const send = html.slice(html.indexOf("$('report-send').addEventListener('click'"), html.indexOf('// The sound.'));
  const opened = send.slice(0, send.indexOf("$('report-sent-yes')"));
  assert.ok(opened.length > 0 && !opened.includes('quietProblems'), 'opening GitHub does not hide the error');
  assert.match(send.slice(send.indexOf("$('report-sent-yes')")), /^\$\('report-sent-yes'\)\.onclick = \(\) => \{\n  if \(reportProblem\) quietProblems\(\[reportProblem\.key\]\);/, '«I sent it» hides the error the window was opened for');
  const clicks = html.slice(html.indexOf("const act = e.target.closest('[data-problem-act]')"));
  assert.match(clicks.slice(0, 300), /problemAct\(act, problemsNow\(\)\)/);
});

test('an error the owner ignored stays quiet for a week; another one still shows', () => {
  const now = 1e12;
  const other = { ...PROBLEM, key: 'k2' };
  const keys = (quiet) => Array.from(page.openProblems([PROBLEM, other], quiet, now), (problem) => problem.key);
  assert.deepEqual(keys({}), ['k1', 'k2']);
  assert.deepEqual(keys({ k1: now - 1000 }), ['k2']);
  assert.deepEqual(keys({ k1: now - page.REPORT_QUIET_MS }), ['k1', 'k2']);
  assert.equal(page.openProblems(undefined, {}, now).length, 0);
});

test('a logged hook error reaches /api/state cleaned, with the version and the system beside it', async (t) => {
  const port = freshPort();
  const project = makeProject({ withGit: true, config: { port } });
  execFileSync('git', ['-C', project.root, 'branch', 'feature/zeta-billing']);
  writeLog(project.stateDir, [
    `${new Date(Date.now() - 1000).toISOString()} guard-push: no ref named feature/zeta-billing`,
    `${new Date().toISOString()} PreToolUse: EACCES: permission denied, open '${project.stateDir}/agents.json' in ${os.homedir()}/private`,
  ]);
  const server = startScript(project, 'server.js');
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const state = await waitFor(async () => { const res = await fetch(`http://127.0.0.1:${port}/api/state`).catch(() => null); return res && res.ok ? res.json() : null; }, { what: 'the state' });
  assert.equal(state.problems.length, 2);
  assert.equal(state.problems[0].message, "EACCES: permission denied, open '<state>/agents.json' in <path>");
  assert.deepEqual([state.problems[1].source, state.problems[1].message], ['guard-push', 'no ref named <name>'], 'the branch the server knows is hidden');
  assert.deepEqual(state.about, aboutThisInstall());
  assert.equal(state.about.version, JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')).version);
});

test('the report buttons are not card buttons: the page posts only what carries a data-type', () => {
  assert.match(html, /const b = e\.target\.closest\('\.act\[data-type\]'\); if \(b && !b\.disabled/);
  const drawer = html.slice(html.indexOf('id="report-drawer"'), html.indexOf('<div class="help" id="help"'));
  const line = html.slice(html.indexOf('const problemLineHtml'), html.indexOf('const alertLineHtml'));
  for (const part of [drawer, line]) { assert.match(part, /class="act/); assert.doesNotMatch(part, /data-type=/); }
});

// ---- TASK-692: the server's own errors and the page's raise the same alert ----
const writeServerLog = (stateDir, lines) => {
  fs.mkdirSync(path.join(stateDir, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'logs', 'server.log'), `${lines.join('\n')}\n`);
};

test('labelled server errors join the hooks\' in the alert list, the newest first; unlabelled and informational lines never do', () => {
  const project = makeProject();
  const config = { root: project.root, stateDir: project.stateDir, name: 'temp', names: [] };
  const now = Date.now();
  const ago = (minutes) => new Date(now - minutes * 60000).toISOString();
  writeLog(project.stateDir, [`${ago(30)} guard-push: no space left`]);
  writeServerLog(project.stateDir, [
    `${ago(50)} janitor run failed: failed: stopped after 300s`,
    `${ago(40)} janitor run failed: failed: stopped after 300s`,
    `${ago(20)} load guard: started TASK-646 again (full lane)`,
    `${ago(19)} load guard: TASK-9 not started again: its folder ${project.root}/x is gone`,
    `${ago(18)} credit host: a restart of the monitor was announced; the yes waits for the next server if this one ends within 10 seconds`,
    `${ago(17)} removed 3 old folders of credit runs from the temp folder`,
    `${ago(16)} asked to stop, with this project's token`,
    `${ago(15)} closed background job rows whose shell has ended: job-gate-b1wxelssi`,
    `${ago(14)} something nobody listed went wrong`,
    `${ago(13)} monitor for temp on http://127.0.0.1:6400 (state: "${project.stateDir}")`,
    `${ago(10)} auto gate failed: ENOSPC: no space left on device, write`,
    `${ago(10)} | a stack line under it`,
  ]);
  const problems = readOwnProblems(config, { now });
  assert.deepEqual(problems.map((p) => [p.origin, p.source, p.message, p.count]), [
    ['server', 'auto gate failed', 'ENOSPC: no space left on device, write', 1],
    ['hook', 'guard-push', 'no space left', 1],
    ['server', 'janitor run failed', 'failed: stopped after 300s', 2],
  ]);
  // five unlabelled kinds newer than a labelled one do not push it out of the list
  writeServerLog(project.stateDir, [`${ago(60)} state build failed: rows.map is not a function`, ...[1, 2, 3, 4, 5, 6].map((n) => `${ago(n)} unknown thing ${'x'.repeat(n)}`)]);
  assert.deepEqual(readOwnProblems(config, { now }).map((p) => p.source), ['guard-push', 'state build failed']);
});

test('a server message that quotes a card is cleaned as hard as the diagnostics: no title, no branch, no command line', () => {
  const project = makeProject();
  const config = { root: project.root, stateDir: project.stateDir, name: 'temp', names: ['feature/zeta-billing'] };
  const card = JSON.stringify({ title: '🧹 المنظف: هل نحذف credit-TASK-624-b47d12bf؟', summary: 'الفرع feature/zeta-billing' });
  writeServerLog(project.stateDir, [
    `${new Date().toISOString()} janitor card failed: Command failed: /opt/homebrew/bin/node ${project.root}/plugin/card.js decision ${card}`,
    `${new Date().toISOString()} gates failed: no ref named feature/zeta-billing in credit-TASK-624-b47d12bf`,
  ]);
  const problems = readOwnProblems(config);
  assert.equal(problems.length, 2);
  for (const { message } of problems) {
    assert.doesNotMatch(message, /المنظف|credit-TASK-624|zeta|homebrew|card\.js|\p{Script=Arabic}/u, message);
  }
  assert.deepEqual(problems.map((p) => p.source).sort(), ['gates failed', 'janitor card failed']);
});

test('every label of the server log has words on the page: its own, or the server\'s plain one', () => {
  const labels = fs.readFileSync(path.join(MONITOR_DIR, 'lib', 'server-errors.js'), 'utf8');
  for (const language of i18n.languages) {
    const words = i18n.strings[language]['report.sources'];
    assert.ok(words.server && words.page, `${language}: words for the server and the page`);
    for (const label of ['janitor run failed', 'janitor card failed', 'state build failed', 'gates failed', 'auto gate failed', 'report send failed']) {
      assert.ok(labels.includes(`'${label}'`), `${label} is a label`);
      assert.ok(words[label], `${language}: words for ${label}`);
    }
  }
  const problemWords = html.slice(html.indexOf('const problemWords'), html.indexOf('\n', html.indexOf('const problemWords')));
  assert.match(problemWords, /alert\.origin === 'server' \? tx\('report\.sources'\)\.server : tx\('report\.sources'\)\.other/);
});

test('the report names the part: Hook for a hook, Part for the server and the page; a page error is kind, function and line:col', () => {
  assert.equal(page.problemText({ ...PROBLEM, origin: 'hook' }), page.problemText(PROBLEM));
  assert.match(page.problemText(PROBLEM), /^Hook: record-agent \(PreToolUse\)\n/);
  const server = { key: 's', origin: 'server', source: 'janitor run failed', event: '', message: 'failed: stopped after 300s', count: 9, at: '2026-12-30T07:55:51Z' };
  assert.equal(page.problemText(server), 'Part: monitor server, janitor run failed\nError: failed: stopped after 300s\nSeen: 9 times in the last 24 hours');
  const fromPage = page.pageProblemOf({ kind: 'TypeError', place: 'drawRows 4211:17', count: 2, at: Date.parse('2026-12-31T10:00:00Z') });
  assert.deepEqual(JSON.parse(JSON.stringify(fromPage)), { key: 'page:TypeError:drawRows 4211:17', origin: 'page', source: 'page', event: '', message: 'TypeError in drawRows 4211:17', count: 2, at: '2026-12-31T10:00:00.000Z' });
  assert.equal(page.problemText(fromPage), 'Part: page\nError: TypeError in drawRows 4211:17\nSeen: 2 times in this page');
  assert.equal(page.reportTitle(server, page.problemText(server)), 'janitor run failed: failed: stopped after 300s');
  const merged = page.allProblems([server], [{ kind: 'TypeError', place: 'a 1:2', count: 1, at: Date.parse('2026-12-31T00:00:00Z') }]);
  assert.deepEqual(Array.from(merged, (p) => p.origin), ['page', 'server'], 'the newest first');
});

test('no second alert for an error that has its own: a janitor failure the health list shows, a state file the stateFile alert shows', () => {
  const janitor = { key: 'j', source: 'janitor run failed' };
  const stateFile = { key: 'f', source: 'state file' };
  const other = { key: 'o', source: 'gates failed' };
  const keys = (list) => Array.from(list, (p) => p.key);
  assert.deepEqual(keys(page.withoutOwnAlerts([janitor, stateFile, other])), ['j', 'f', 'o']);
  assert.deepEqual(keys(page.withoutOwnAlerts([janitor, stateFile, other], { health: [{ kind: 'janitorFailed' }], stateWarnings: [{ kind: 'stateFile', name: 'agents.json' }] })), ['o']);
  assert.deepEqual(keys(page.withoutOwnAlerts([janitor], { health: [{ kind: 'janitorLate' }] })), ['j'], 'late is not failed');
  const problemsNow = html.slice(html.indexOf('const problemsNow'), html.indexOf('\n', html.indexOf('const problemsNow')));
  assert.match(problemsNow, /withoutOwnAlerts\(allProblems\(lastState\?\.problems, storedPageProblems\(\)\)/, 'the alert and its buttons read the same filtered list');
});

test('Send now gets the form\'s two boxes as GitHub writes them, and the diagnostics give way when the request would be too big', () => {
  const found = page.buildReport({ kind: 'bug', what: page.problemText(PROBLEM), note: 'pushing' }, ABOUT, PROBLEM, 'Diag line 1\nDiag line 2');
  assert.equal(found.issue.title, found.issue.title.trim());
  assert.equal(found.issue.title, new URL(found.url).searchParams.get('title'));
  assert.equal(found.issue.body, `### What happened\n\n${found.what}\n\n### Details from the monitor\n\n\`\`\`text\n${found.details}\n\`\`\`\n\n_Sent from the AgentDesk monitor._`);
  assert.equal(found.issue.long, false);
  const many = Array.from({ length: 2000 }, (_, i) => `TASK-${i} doing | needs none`).join('\n');
  const big = page.buildReport({ kind: 'bug', what: page.problemText(PROBLEM) }, ABOUT, PROBLEM, many);
  assert.ok(page.sendSize(big.issue) <= page.REPORT_SEND_MAX, 'fits in a request');
  assert.match(big.issue.body, /more lines left out to fit in the link\)\n```/);
  const idea = page.buildReport({ kind: 'idea', idea: 'A dark map', why: 'I work at night' }, ABOUT);
  assert.deepEqual(JSON.parse(JSON.stringify(idea.issue)), { title: 'A dark map', body: '### What are you trying to do, and what gets in the way?\n\nI work at night\n\n### What would you like to see?\n\nA dark map\n\n### AgentDesk version\n\n9.9.9\n\n_Sent from the AgentDesk monitor._', long: false });
  assert.equal(page.buildReport({ kind: 'bug', note: 'ش'.repeat(20000) }, ABOUT).issue.long, true);
});

test('a labelled server error reaches /api/state as a problem, cleaned, beside the hook errors', async (t) => {
  const port = freshPort();
  const project = makeProject({ withGit: true, config: { port } });
  writeServerLog(project.stateDir, [
    `${new Date(Date.now() - 2000).toISOString()} auto gate failed: EACCES: permission denied, open '${project.stateDir}/gate-runs.json'`,
    `${new Date(Date.now() - 1000).toISOString()} load guard: started TASK-646 again (full lane)`,
  ]);
  const server = startScript(project, 'server.js');
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const state = await waitFor(async () => { const res = await fetch(`http://127.0.0.1:${port}/api/state`).catch(() => null); return res && res.ok ? res.json() : null; }, { what: 'the state' });
  assert.deepEqual(state.problems.map((p) => [p.origin, p.source, p.message]), [['server', 'auto gate failed', 'EACCES: permission denied, open <state>/gate-runs.json']]);
});

test('the coordinator\'s prompt line also counts new labelled server errors, once per kind, from a read position of their own', () => {
  const { newHookErrors, hookErrorsText } = require('../plugin/monitor/lib/hooks-log-health');
  const project = makeProject();
  const config = { root: project.root, stateDir: project.stateDir, name: 'temp' };
  const nudgesFile = path.join(project.stateDir, 'hook-nudges.json');
  const now = Date.now();
  const at = (minutes) => new Date(now - minutes * 60000).toISOString();
  writeServerLog(project.stateDir, [`${at(2)} load guard: started TASK-1 again`, `${at(1)} janitor run failed: failed: stopped after 300s`, `${at(1)} something nobody listed`]);
  let found = newHookErrors(config, 's1', { now, nudgesFile });
  assert.deepEqual([found.count, found.hooks.count, found.server.count, found.server.newest], [1, 0, 1, 'janitor run failed: failed: stopped after 300s']);
  const text = hookErrorsText(config, found);
  assert.match(text, /^AgentDesk: 1 new error line in the monitor server's log \(.*server\.log"?\) since the last prompt; the newest: "janitor run failed: failed: stopped after 300s"\. If it keeps failing, tell the owner/);
  assert.doesNotMatch(text, /hooks log/);
  assert.equal(newHookErrors(config, 's1', { now, nudgesFile }).count, 0, 'told once');
  fs.appendFileSync(path.join(project.stateDir, 'logs', 'server.log'), `${at(0)} janitor run failed: failed: stopped after 300s\n${at(0)} auto gate failed: ENOSPC\n`);
  writeLog(project.stateDir, [`${at(0)} guard-push: no space left`]);
  found = newHookErrors(config, 's1', { now, nudgesFile });
  assert.deepEqual([found.hooks.count, found.server.count, found.server.newest], [1, 1, 'auto gate failed: ENOSPC'], 'the same kind is not told again');
  assert.match(hookErrorsText(config, found), /1 new error line in the hooks log .*; and 1 new error line in the monitor server's log/);
  assert.equal(newHookErrors(config, 's2', { now, nudgesFile }).server.count, 3, 'another session is told on its own: every labelled line of the last minutes');
});

test('a failed card.js run is logged with its reason, never with its command line and the card in it', () => {
  const code = fs.readFileSync(path.join(MONITOR_DIR, 'lib', 'janitor-runs.js'), 'utf8');
  assert.match(code, /console\.error\(`janitor card failed: \$\{failureOf\(made\)\}`\)/);
  assert.doesNotMatch(code, /made\.error\.message/);
  const failureOf = vm.runInNewContext(`${code.slice(code.indexOf('const failureOf'), code.indexOf('// timeout counts'))}; failureOf`, { redact: (text) => text.replace(/token=\S+/, 'token=***') });
  const command = Object.assign(new Error('Command failed: /bin/node card.js decision {"title":"secret title"}'), { code: 1 });
  assert.equal(failureOf({ error: command, stderr: '\n  card.js: backlog is locked token=abc\nmore' }), 'card.js: backlog is locked token=***');
  assert.equal(failureOf({ error: command, stderr: '' }), 'exit code 1, nothing on its error output');
  assert.equal(failureOf({ error: Object.assign(new Error('x'), { killed: true }), stderr: '' }), 'stopped: it took too long');
  assert.equal(failureOf({ error: Object.assign(new Error('x'), { signal: 'SIGKILL' }), stderr: '' }), 'ended by SIGKILL');
  assert.equal(failureOf({ error: Object.assign(new Error('spawn x ENOENT'), { code: 'ENOENT' }), stderr: '' }), 'ENOENT');
});

test('an error of the page\'s own code raises the alert and is kept in sessionStorage across a reload; an extension\'s does not', () => {
  const pageErrorsCode = html.slice(html.indexOf('/* page-errors:begin */'), html.indexOf('/* page-errors:end */'));
  const origin = 'http://127.0.0.1:6400';
  const saved = new Map();
  const sessionStorage = { getItem: (key) => (saved.has(key) ? saved.get(key) : null), setItem: (key, value) => saved.set(key, String(value)) };
  const load = () => {
    const listeners = {};
    const sandbox = { location: { origin }, sessionStorage, window: { addEventListener: (name, run) => { listeners[name] = run; } }, console: { error() {} } };
    vm.runInNewContext(`${pageErrorsCode}; this.read = () => storedPageProblems();`, sandbox);
    return { listeners, read: sandbox.read };
  };
  const first = load();
  const own = Object.assign(new TypeError('Cannot read properties of undefined (reading \'title\') of «سري»'), { stack: `TypeError: x\n    at drawRows (${origin}/:4211:17)\n    at render (${origin}/:5000:3)` });
  const extension = Object.assign(new Error('x'), { stack: 'Error: x\n    at chrome-extension://abc/content.js:1:1' });
  first.listeners.error({ error: own });
  first.listeners.error({ error: extension });
  first.listeners.unhandledrejection({ reason: own });
  const kept = JSON.parse(JSON.stringify(first.read()));
  assert.deepEqual(kept.map(({ kind, place, count }) => [kind, place, count]), [['TypeError', 'drawRows 4211:17', 2]], 'only the page\'s own, counted, with no message');
  assert.doesNotMatch(saved.get('monitor-page-problems'), /سري|title|Cannot read/);
  const again = load(); // a reload: the same tab's sessionStorage
  assert.equal(again.read().length, 1);
  const problems = page.allProblems([], again.read());
  assert.equal(problems[0].key, 'page:TypeError:drawRows 4211:17');
  const alerts = vm.runInNewContext(`${html.slice(html.indexOf('const HEALTH_KINDS'), html.indexOf('const failedRows'))} return alerts; }; computeAlerts`, {});
  const [alert] = Array.from(alerts({ problems }));
  assert.deepEqual(JSON.parse(JSON.stringify(alert)), { level: 'warn', kind: 'problem', id: 'page:TypeError:drawRows 4211:17', source: 'page', origin: 'page', at: problems[0].at, since: problems[0].at });
});

test('what the report window shows, masked by maskTyped, is what the server sends: its last net never refuses it', () => {
  const { checkText } = require('../plugin/monitor/lib/report-send');
  const { redact } = require('../plugin/monitor/lib/redact');
  const { strictClean } = require('../plugin/monitor/lib/strict-clean');
  const typed = ['basic authentication', 'basic configuration', 'Bearer authentication fails', 'bearer certificate', '{"password":"hunter2"}', '"token": "abc123def456"', 'Bearer of bad news',
    'cookie: the banner is gone', 'basic settings page', 'tokens: 1200 used', 'secret: the plan', 'key: the cache', 'pass: 3 tests', 'password: hunter', '--token abc123def456', 'curl -u jane:hunter22secret https://x',
    'key=abc123def456', 'Authorization: Bearer abcdef123456', 'header Bearer abcdef123456', 'key sk-proj-abcDEF1234567890ghijKL', 'كلمة السر: abc123def456', 'Cookie: session=abc123; theme=dark', 'Bearer abcDEF123456789'];
  for (const text of typed) {
    const shown = page.maskTyped(text);
    assert.equal(checkText({ title: 'a report', body: `### What happened\n\n${shown}` }), '', `${text} -> ${shown}`);
  }
  for (const masked of ['{"password":"***"}', '"token": "***"', "'api_key': '***'", 'password=***']) {
    assert.equal(redact(masked, { prose: true }), masked, `${masked} stays as it is`);
    assert.equal(redact(masked), masked, `${masked} stays as it is, not in prose either`);
  }
  // the lib and the page read bearer and basic by the same rule
  for (const text of ['Bearer authentication fails', 'basic configuration', 'Bearer abcDEF123456789', 'basic abcdefgh1']) assert.equal(redact(text, { prose: true }) === text, page.maskTyped(text) === text, text);
  // a command line in an error never reaches a report: only a known command's name stays
  assert.equal(strictClean('Command failed: <path> issue create --repo x --title my private words'), 'Command failed: other');
  assert.equal(strictClean('Command failed: /opt/homebrew/bin/gh issue create --title my private words'), 'Command failed: gh');
  assert.equal(strictClean('Command failed: <path>/node <path> decision {"title":"x"}'), 'Command failed: node');
  assert.equal(strictClean('Command failed: git status'), 'Command failed: git');
});

test('(TASK-692) the window masks a credential after bearer or basic as redact does, and the server still takes what it shows', () => {
  const { redact } = require('../plugin/monitor/lib/redact');
  const { checkText } = require('../plugin/monitor/lib/report-send');
  for (const text of ['Basic dXNlcjpwYXNz', 'Authorization: Basic dXNlcjpwYXNz', 'Bearer abcdefghijklmnopqrstuvwxyzABCDEF', 'Bearer 1234567890', 'Bearer abc.def-ghi_jkl~mno', 'basic authentication', 'bearer certificate', 'Basic knowledge of it']) {
    const shown = page.maskTyped(text);
    assert.equal(shown === text, redact(text, { prose: true }) === text, `${text}: the page and redact agree`);
    assert.equal(checkText({ title: 't', body: shown }), '', `${text} -> ${shown}`);
  }
  assert.equal(page.maskTyped('Bearer 1234567890'), 'Bearer ***');
  assert.equal(page.maskTyped('basic authentication'), 'basic authentication');
});
