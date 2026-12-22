// The owner's answer stays in the project: the option they took is written into the decision's status, through the backlog CLI.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');
const { makeProject, pageCookie, projectEnv, runScript, startScript, waitFor, withCardFp } = require('./helpers');
const { answeredStatus, decisionFacts, isClosedStatus } = require('../plugin/monitor/lib/decisions');
const { parseFrontmatter } = require('../plugin/monitor/lib/frontmatter');
const { cardsOf } = require('../plugin/monitor/lib/question-cards');
const { loadConfig } = require('../plugin/monitor/lib/config');
const i18n = require('../plugin/monitor/i18n');

const card = (labels, extra = {}) => ({ options: labels.map((label) => ({ label, effect: '' })), ...extra });

test('answeredStatus: the option of the card, never other text; closed for every reader', () => {
  const colours = card(['Blue', 'Not now']);
  assert.equal(answeredStatus({ choice: 'accepted', note: 'Blue' }, colours), 'accepted: Blue');
  assert.equal(answeredStatus({ choice: 'rejected', note: 'Not now' }, colours), 'rejected: Not now');
  assert.equal(answeredStatus({ choice: 'accepted', note: 'something typed' }, colours), 'accepted');
  assert.equal(answeredStatus({ choice: 'accepted', note: '' }, undefined), 'accepted');
  assert.equal(answeredStatus({ choice: 'accepted', note: 'All: A one, B two' }, card(['A one', 'B two', 'No'], { combinable: true })), 'accepted: A one; B two');
  // "All" takes whole items: a label is not found inside a longer word, and one may hold a comma of its own
  const all = (note, ...labels) => answeredStatus({ choice: 'accepted', note }, card(labels, { combinable: true }));
  assert.equal(all('All: Notify users, Send mail', 'Notify users', 'Send mail', 'No'), 'accepted: Notify users; Send mail');
  assert.equal(all('الكل: إرسال الإشعارات، ملاحظات', 'إرسال الإشعارات', 'ملاحظات', 'لا'), 'accepted: إرسال الإشعارات; ملاحظات');
  assert.equal(all('All: Blue, dark, Green', 'Blue', 'Blue, dark', 'dark', 'Green', 'Not now'), 'accepted: Blue, dark; Green');
  assert.equal(all('All: A: one; two, B', 'A: one; two', 'B', 'two'), 'accepted: A: one; two; B');
  assert.equal(all('Notify users', 'No', 'Send'), 'accepted', 'typed text is no list');
  assert.equal(answeredStatus({ choice: 'accepted', note: 'Use token=abcd1234efgh' }, card(['Use token=abcd1234efgh'])), 'accepted: Use token=***');
  assert.equal(answeredStatus({ choice: 'accepted', note: 'two\nlines' }, card(['two\nlines'])), 'accepted: two lines');
  assert.equal([...answeredStatus({ choice: 'accepted', note: 'x'.repeat(280) }, card(['x'.repeat(280)]))].length, 210);
  assert.ok(isClosedStatus('accepted: Blue') && isClosedStatus('rejected: Not now'));
});

test('the page says the status in its own words, with the option', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
  const code = /const decisionStatusText = [\s\S]*?\n\};/.exec(html)[0];
  const say = vm.runInNewContext(`${code}; decisionStatusText`, { DECISION_STATUS_AR: i18n.translate('en', 'dstatus') });
  assert.deepEqual(['accepted', 'Accepted: Blue: dark', 'proposed', 'accepted in chat', ''].map((status) => say(status)), ['Approved', 'Approved: Blue: dark', 'Waiting for your decision', 'accepted in chat', '']);
  assert.equal(say('accepted in chat', ''), '');
  assert.equal(say('accepted: الإبقاء على «القديم»'), 'Approved: \u2068الإبقاء على «القديم»\u2069', 'an Arabic option is kept apart');
});

// As Backlog.md 1.55 writes them: quoted when the text has ": ", and folded over several lines when it is longer than one.
test('a status or title the CLI quoted or folded reads as it was chosen, for the page, the hooks and card.js', () => {
  const project = makeProject();
  const dir = path.join(project.root, 'backlog', 'decisions');
  fs.mkdirSync(dir, { recursive: true });
  const long = 'word '.repeat(30).trim();
  const cases = [
    ["'accepted: It''s \"dark\": ''yes'''", 'accepted: It\'s "dark": \'yes\''],
    ["'accepted: \u0627\u0644\u0622\u0646: \u0646\u0639\u0645'", 'accepted: \u0627\u0644\u0622\u0646: \u0646\u0639\u0645'],
    [`>-\n  accepted: ${long.slice(0, 74)}\n  ${long.slice(75)}`, `accepted: ${long}`],
    [`>-\n  accepted:\n  ${'x'.repeat(199)}…`, `accepted: ${'x'.repeat(199)}…`],
  ];
  cases.forEach(([written, status], i) => {
    const text = `---\nid: decision-${i + 1}\ntitle: Use "x"\ndate: '2026-01-01T10:00:00Z'\nstatus: ${written}\n---\n\ntext\n`;
    fs.writeFileSync(path.join(dir, `decision-${i + 1} - Use-x.md`), text);
    assert.deepEqual(decisionFacts(path.join(project.root, 'backlog'), `decision-${i + 1}`), { status, date: '2026-01-01T10:00:00Z' });
    const front = parseFrontmatter(text);
    assert.deepEqual([front.status, front.title, isClosedStatus(front.status)], [status, 'Use "x"', true]);
  });
  assert.deepEqual(cardsOf(loadConfig({ cwd: project.root, env: {} })).filter((card) => card.open), [], 'no hook takes one for an open question');
});

const hasBacklogCli = spawnSync('backlog', ['--version'], { encoding: 'utf8' }).status === 0;
const NEEDS_CLI = { skip: hasBacklogCli ? false : 'the backlog CLI is not installed' };
// A project with one decision made by the real CLI; start() runs its server.
const setUp = (t) => {
  const project = makeProject({ withGit: true });
  const backlog = (...args) => spawnSync('backlog', args, { cwd: project.root, encoding: 'utf8', env: projectEnv(project) });
  assert.equal(backlog('init', 'demo', '--defaults', '--integration-mode', 'none', '--auto-open-browser', 'false', '--check-branches', 'false', '--include-remote', 'false').status, 0);
  const created = runScript(project, 'card.js', ['decision', JSON.stringify({ title: 'Which colour', summary: 's', options: [{ label: 'Blue: "dark" #1' }, { label: 'Green' }] })]);
  assert.equal(created.status, 0, created.stderr);
  const dir = path.join(project.root, 'backlog', 'decisions');
  const file = path.join(dir, fs.readdirSync(dir)[0]);
  const base = `http://127.0.0.1:${JSON.parse(fs.readFileSync(project.configFile, 'utf8')).port}`;
  const decision = async () => (await (await fetch(`${base}/api/state`)).json()).decisions[0];
  const start = async () => {
    const server = startScript(project, 'server.js');
    t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
    await waitFor(async () => { try { return Boolean(await decision()); } catch { return false; } }, { what: 'the server', timeoutMs: 15000 });
  };
  const click = async () => {
    const body = await withCardFp(base, { type: 'decide', target: 'decision-1', choice: 'accepted', note: 'Blue: "dark" #1' });
    const response = await fetch(`${base}/api/action`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'X-AgentDesk': '1', Cookie: await pageCookie(base) }, body: JSON.stringify(body) });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  return { project, file, decision, start, click };
};

test('a click writes the option into the decision, and nothing else in its file changes', NEEDS_CLI, async (t) => {
  const { file, decision, start, click } = setUp(t);
  fs.appendFileSync(file, '\nWritten by hand.\n');
  const before = fs.readFileSync(file, 'utf8');
  await start();
  await click();
  const after = fs.readFileSync(file, 'utf8');
  assert.match(after, /^status: .*accepted: Blue: "dark" #1.*$/m);
  assert.equal(after.replace(/^status: .*$/m, ''), before.replace(/^status: .*$/m, ''));
  const { open, status } = await decision();
  assert.deepEqual([open, status], [false, 'accepted: Blue: "dark" #1']);
});

test('an old click never answers a new decision with the same id, and a real click on it does, whatever its date says', NEEDS_CLI, async (t) => {
  const { project, file, decision, start, click } = setUp(t);
  const old = { id: 'aaaaaaaaaaaaaaaa', type: 'decide', target: 'decision-1', choice: 'accepted', note: 'Green', status: 'done', createdAt: '2026-01-01T10:00:00.000Z' };
  fs.writeFileSync(path.join(project.stateDir, 'requests.jsonl'), `${JSON.stringify(old)}\n`);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^date: .*$/m, "date: '2099-01-01 10:00'")); // by hand: later than any click
  const before = fs.readFileSync(file, 'utf8');
  await start();
  assert.equal((await decision()).open, true);
  await new Promise((resolve) => setTimeout(resolve, 1500)); // time for the write that must not come
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.match(runScript(project, 'card.js', ['request-close', JSON.stringify({ id: old.id, status: 'done' })]).stdout, /decision-1 is a newer decision than this click and stays "proposed"/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.equal((await click()).decisionDate, '2099-01-01 10:00');
  assert.equal((await decision()).open, false);
  assert.match(fs.readFileSync(file, 'utf8'), /^status: .*accepted: Blue/m);
});

test('a quoted value folded over several lines loses both quotes; one that never closes stays as written', () => {
  const front = (lines) => parseFrontmatter(`---\n${lines}\n---\n`);
  assert.deepEqual(front('title: "Which colour\n  for the header?"\nstatus: proposed'), { title: 'Which colour for the header?', status: 'proposed' });
  assert.equal(front("title: 'It''s two\n  lines'").title, "It's two lines");
  assert.equal(front('title: "a\\\n  b\n\n  c \\"d\\""').title, 'ab\nc "d"');
  assert.deepEqual(front('labels:\n  - "a\n    b"\n  - c').labels, ['a b', 'c']);
  assert.deepEqual(front('title: "never closed\n  x\nid: x'), { title: '"never closed', id: 'x' });
});
