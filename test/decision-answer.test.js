// The owner's answer stays in the project: the option they took is written into the decision's status, through the backlog CLI.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');
const { makeProject, pageCookie, projectEnv, runScript, startScript, tmpDir, waitFor, withCardFp, needsBacklogCli, cpuMs } = require('./helpers');
const { answeredStatus, decisionFacts, decisionFiles, isClosedStatus, plainAnswerArgs } = require('../plugin/monitor/lib/decisions');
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

const NEEDS_CLI = needsBacklogCli();
const BACKLOG_MAJOR = Number.parseInt(spawnSync('backlog', ['--version'], { encoding: 'utf8' }).stdout, 10);
// A project with one decision made by the real CLI; start() runs its server.
const setUp = (t) => {
  const project = makeProject({ withGit: true });
  const backlog = (...args) => spawnSync('backlog', args, { cwd: project.root, encoding: 'utf8', env: projectEnv(project) });
  assert.equal(backlog('init', 'demo', '--defaults', '--auto-open-browser', 'false', '--check-branches', 'false', '--include-remote', 'false').status, 0);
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
  // Backlog.md 2 notes the change's time, and takes no words after the status: there the option is the text of the Decision section
  const rest = (text) => text.replace(/^(status|updated_date): .*\n/gm, '').replace('BEGIN -->\nBlue: "dark" #1\n', 'BEGIN -->\n');
  const inStatus = BACKLOG_MAJOR < 2;
  assert.match(after, inStatus ? /^status: .*accepted: Blue: "dark" #1.*$/m : /^status: accepted$/m);
  assert.equal(after.includes('<!-- SECTION:DECISION:BEGIN -->\nBlue: "dark" #1\n<!-- SECTION:DECISION:END -->'), !inStatus);
  assert.equal(rest(after), rest(before));
  const { open, status } = await decision();
  assert.deepEqual([open, status], [false, inStatus ? 'accepted: Blue: "dark" #1' : 'accepted']);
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
  assert.match(fs.readFileSync(file, 'utf8'), /^status: .*accepted/m);
  assert.match(fs.readFileSync(file, 'utf8'), /Blue: "dark" #1/);
});

// ---- Backlog.md 2, without the command: its file names carry no id, and a decision status is one of four words -------------------------
const madeByVersion2 = (id, title, { status = 'proposed', decided = '' } = {}) => `---\nid: ${id}\ntitle: ${title}\ndate: '2026-01-01T10:00:00Z'\nstatus: ${status}\n---\n## Context\n\n<!-- SECTION:CONTEXT:BEGIN -->\n<!-- SECTION:CONTEXT:END -->\n\n## Decision\n\n<!-- SECTION:DECISION:BEGIN -->\n${decided}<!-- SECTION:DECISION:END -->\n`;
const projectVersion2 = (t, files) => {
  const project = makeProject({ files: Object.fromEntries(Object.entries(files).map(([name, text]) => [path.join('backlog', 'decisions', name), text])) });
  const bin = tmpDir('fake-backlog-');
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  fs.writeFileSync(path.join(bin, 'backlog'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(__dirname, 'support', 'fake-backlog.js')}" "$@"\n`, { mode: 0o755 });
  const env = { PATH: `${bin}${path.delimiter}${process.env.PATH}`, FAKE_BACKLOG_DIR: bin, FAKE_BACKLOG_MAJOR: '2' };
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'details.json'), JSON.stringify({ 'decision-1': { summary: 's', options: [{ label: '- Blue: dark' }, { label: 'Green' }] } }));
  return { project, env, textOf: (name) => fs.readFileSync(path.join(project.root, 'backlog', 'decisions', name), 'utf8') };
};
const serveVersion2 = async (t, files) => {
  const { project, env, textOf } = projectVersion2(t, files);
  const base = `http://127.0.0.1:${JSON.parse(fs.readFileSync(project.configFile, 'utf8')).port}`;
  const get = async (where) => (await fetch(`${base}${where}`)).json();
  const server = startScript(project, 'server.js', [], { env });
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  await waitFor(async () => { try { return (await get('/api/state')).decisions.length; } catch { return false; } }, { what: 'the server', timeoutMs: 15000 });
  const click = async (note) => fetch(`${base}/api/action`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'X-AgentDesk': '1', Cookie: await pageCookie(base) }, body: JSON.stringify(await withCardFp(base, { type: 'decide', target: 'decision-1', choice: 'accepted', note })) });
  return { get, click, textOf };
};

test('Backlog.md 2: a click on an option closes the decision and writes the option into its Decision section', async (t) => {
  const other = madeByVersion2('decision-2', 'Another');
  const { get, click, textOf } = await serveVersion2(t, { 'decision-2-follow-up.md': madeByVersion2('decision-1', 'decision-2 follow up'), 'Another.md': other });
  const item = await get('/api/item/decision-1');
  assert.equal(item.title, 'decision-2 follow up', 'the card opens: its file is found by the id inside it');
  assert.doesNotMatch(item.body, /SECTION/, 'the markers are not text');
  const answer = await click('- Blue: dark');
  assert.equal(answer.status, 200, await answer.clone().text());
  assert.equal((await answer.json()).decisionDate, '2026-01-01T10:00:00Z');
  assert.match(textOf('decision-2-follow-up.md'), /^status: accepted$[\s\S]*DECISION:BEGIN -->\n- Blue: dark\n<!--/m);
  assert.equal(textOf('Another.md'), other);
  const state = await get('/api/state');
  assert.deepEqual(state.decisions.map((d) => [d.id, d.open]).sort(), [['decision-1', false], ['decision-2', true]]);
});

test('Backlog.md 2: closing the request writes the answer the click could not', (t) => {
  const { project, env, textOf } = projectVersion2(t, { 'Pick.md': madeByVersion2('decision-1', 'Pick', { decided: 'Agreed before.\n' }) });
  const id = 'aaaaaaaaaaaaaaaa';
  fs.writeFileSync(path.join(project.stateDir, 'requests.jsonl'), `${JSON.stringify({ id, type: 'decide', target: 'decision-1', choice: 'accepted', note: 'Green', status: 'pending', createdAt: '2026-01-02T10:00:00.000Z' })}\n`);
  const closed = runScript(project, 'card.js', ['request-close', JSON.stringify({ id, status: 'done' })], { env });
  assert.equal(closed.status, 0, closed.stderr);
  assert.match(closed.stdout, /decision-1 was still "proposed" and is now accepted/);
  assert.match(textOf('Pick.md'), /^status: accepted$[\s\S]*DECISION:BEGIN -->\nAgreed before\.\n\nGreen\n<!--/m);
});

test('Backlog.md 2: the option never replaces text that is already in the decision', () => {
  const project = makeProject();
  const backlogDir = path.join(project.root, 'backlog');
  fs.mkdirSync(path.join(backlogDir, 'decisions'), { recursive: true });
  const argsFor = (body, status = 'accepted: Blue: dark') => {
    fs.writeFileSync(path.join(backlogDir, 'decisions', 'Pick.md'), `---\nid: decision-1\ntitle: Pick\nstatus: proposed\n---\n${body}`);
    return plainAnswerArgs(backlogDir, 'decision-1', status).slice(3);
  };
  const marked = (text) => `## Decision\n\n<!-- SECTION:DECISION:BEGIN -->\n${text}<!-- SECTION:DECISION:END -->\n`;
  const write = (text) => ['-s', 'accepted', `--decision=${text}`];
  assert.deepEqual(argsFor(marked('')), write('Blue: dark'));
  assert.deepEqual(argsFor(marked('By hand.\n')), write('By hand.\n\nBlue: dark'));
  assert.deepEqual(argsFor(marked('By hand.\n\nBlue: dark\n')), ['-s', 'accepted'], 'said once');
  assert.deepEqual(argsFor('## Context\n\n## Decision\n\n## Consequences\n'), write('Blue: dark'), 'an empty section of version 1');
  assert.deepEqual(argsFor('## Context\n'), write('Blue: dark'));
  assert.deepEqual(argsFor('## Decision\n\nBy hand.\n\n## Consequences\n'), ['-s', 'accepted'], 'nothing says where this text ends');
  assert.deepEqual(argsFor('## Decision\n\n## Decision\n'), ['-s', 'accepted']);
  assert.deepEqual(argsFor(marked(''), 'accepted'), ['-s', 'accepted']);
});

test('Backlog.md 2: a decision saved with CRLF line ends keeps the text already in its Decision section', () => {
  const project = makeProject();
  const backlogDir = path.join(project.root, 'backlog');
  fs.mkdirSync(path.join(backlogDir, 'decisions'), { recursive: true });
  const file = '---\nid: decision-1\ntitle: Pick\nstatus: proposed\n---\n## Decision\n\nBy hand.\n\n## Consequences\n';
  fs.writeFileSync(path.join(backlogDir, 'decisions', 'Pick.md'), file.replace(/\n/g, '\r\n'));
  assert.deepEqual(plainAnswerArgs(backlogDir, 'decision-1', 'accepted: Blue').slice(3), ['-s', 'accepted'], 'nothing says where the text ends: only the status');
});

const [BEGIN, END] = ['<!-- SECTION:DECISION:BEGIN -->', '<!-- SECTION:DECISION:END -->'];
const markerArgs = () => {
  const project = makeProject();
  const backlogDir = path.join(project.root, 'backlog');
  fs.mkdirSync(path.join(backlogDir, 'decisions'), { recursive: true });
  return (title, body, status = 'accepted: Blue') => {
    fs.writeFileSync(path.join(backlogDir, 'decisions', 'Pick.md'), `---\nid: decision-1\ntitle: ${title}\nstatus: proposed\n---\n${body}`);
    return plainAnswerArgs(backlogDir, 'decision-1', status).slice(3);
  };
};
test('Backlog.md 2: a section marker counts only as a whole line of the body', async (t) => {
  const argsFor = markerArgs();
  const section = (text) => `## Decision\n\n${BEGIN}\n${text}${END}\n`;
  await t.test('in the title it is text', () => assert.deepEqual(argsFor(`About ${BEGIN} here`, section('')), ['-s', 'accepted', '--decision=Blue']));
  await t.test('an option with a marker in it keeps its tail', () => assert.deepEqual(argsFor('Pick', section(`Keep ${END} whole\n`)), ['-s', 'accepted', `--decision=Keep ${END} whole\n\nBlue`]));
  await t.test('the command refuses a text that is a marker line: only the status is written', () => assert.deepEqual(argsFor('Pick', section(''), `accepted: ${END}`), ['-s', 'accepted']));
});

test('Backlog.md 2: many markers with no end take no time', () => {
  const argsFor = markerArgs();
  assert.ok(cpuMs(() => { argsFor('Pick', `${BEGIN}`.repeat(30000)); argsFor('Pick', `${BEGIN}\n`.repeat(30000)); }) < 1000);
});

test('only a plain file of up to 1 MB that is in the folder is read for a decision, and only when it changed', (t) => {
  const outside = tmpDir('outside-');
  const dir = path.join(tmpDir('decisions-'), 'decisions');
  t.after(() => { for (const each of [outside, path.dirname(dir)]) fs.rmSync(each, { recursive: true, force: true }); });
  fs.mkdirSync(dir);
  const decision = (id, more = '') => `---\nid: ${id}\nstatus: proposed\n---\n${more}`;
  const put = (name, text) => fs.writeFileSync(path.join(dir, name), text);
  fs.writeFileSync(path.join(outside, 'secret.md'), decision('decision-2'));
  fs.symlinkSync(path.join(outside, 'secret.md'), path.join(dir, 'decision-2 - Out.md'));
  put('decision-3 - Big.md', decision('decision-3', 'x'.repeat(1024 * 1024)));
  put('Largest.md', decision('decision-4').padEnd(1024 * 1024, 'x'));
  put('Plain.md', decision('decision-1'));
  fs.symlinkSync('Plain.md', path.join(dir, 'decision-1 - Link inside.md'));
  assert.deepEqual([...decisionFiles(dir).keys()].sort(), ['decision-1', 'decision-4']);
  assert.equal(decisionFacts(path.dirname(dir), 'decision-2'), null);
  const read = t.mock.method(fs, 'readFileSync');
  put('New.md', decision('decision-5'));
  assert.equal(decisionFiles(dir).get('decision-5'), 'New.md');
  assert.deepEqual(read.mock.calls.map((call) => path.basename(call.arguments[0])), ['New.md'], 'the others did not change');
});

test('the server answers with a device, a pipe, a huge file and a link out of the project in its backlog folders', { skip: process.platform === 'win32' }, async (t) => {
  const project = makeProject({ files: { 'backlog/decisions/Pick.md': madeByVersion2('decision-1', 'Pick'), 'backlog/completed/task-1 - Done.md': '---\nid: TASK-1\ntitle: Finished\nstatus: Done\n---\n' } });
  const outside = path.join(tmpDir('outside-'), 'secret.md');
  fs.writeFileSync(outside, '---\nid: TASK-9\ntitle: Not of this project\nstatus: Done\n---\n');
  const at = (name) => { const file = path.join(project.root, 'backlog', name); fs.mkdirSync(path.dirname(file), { recursive: true }); return file; };
  fs.symlinkSync('/dev/zero', at('archive/decisions/x.md'));
  for (const folder of ['decisions', 'archive/decisions', 'completed', 'tasks', 'archive/tasks', 'drafts']) assert.equal(spawnSync('mkfifo', [at(`${folder}/pipe.md`)]).status, 0);
  fs.symlinkSync(outside, at('completed/task-9 - Out.md'));
  fs.writeFileSync(at('completed/task-8 - Big.md'), `---\nid: TASK-8\ntitle: Big\nstatus: Done\n---\n${'x'.repeat(1024 * 1024)}`);
  const base = `http://127.0.0.1:${JSON.parse(fs.readFileSync(project.configFile, 'utf8')).port}`;
  const get = async (where) => (await fetch(`${base}${where}`, { signal: AbortSignal.timeout(2000) })).json();
  const server = startScript(project, 'server.js');
  t.after(async () => { server.child.kill('SIGKILL'); await server.exited; fs.rmSync(path.dirname(outside), { recursive: true, force: true }); }); // a frozen server hears no SIGTERM
  const answered = (id) => waitFor(async () => { try { const state = await get('/api/state'); return state.decisions.some((each) => each.id === id) && state; } catch { return null; } }, { what: `the server to show ${id}`, timeoutMs: 10000 });
  const state = await answered('decision-1');
  assert.deepEqual(state.archivedTasks.map((task) => task.id), ['TASK-1']);
  const warned = Object.fromEntries(state.stateWarnings.filter((warning) => warning.kind === 'backlogRead').map((warning) => [warning.name.split(path.sep).join('/'), warning.files]));
  assert.deepEqual(warned, { 'backlog/completed': 3, 'backlog/decisions': 1, 'backlog/tasks': 1, 'backlog/archive/tasks': 1, 'backlog/drafts': 1 });
  assert.equal((await get('/api/item/decision-1')).title, 'Pick');
  fs.writeFileSync(at('decisions/Next.md'), madeByVersion2('decision-2', 'Next'));
  await answered('decision-2');
});

test('a decision is found by the id in its file; its name counts only when the file says none', () => {
  const dir = tmpDir('decisions-');
  const put = (name, text) => fs.writeFileSync(path.join(dir, name), text);
  assert.deepEqual([...decisionFiles(path.join(dir, 'none'))], []);
  put('decision-1 - Old.md', '---\nid: decision-1\n---\n');
  put('decision-3 - Damaged.md', 'no front matter');
  put('decision-10-ways.md', '---\nid: decision-2\n---\n');
  put('README.md', 'words');
  assert.deepEqual([...decisionFiles(dir)].sort(), [['decision-1', 'decision-1 - Old.md'], ['decision-2', 'decision-10-ways.md'], ['decision-3', 'decision-3 - Damaged.md']]);
  put('New.md', '---\nid: decision-10\n---\n');
  assert.equal(decisionFiles(dir).get('decision-10'), 'New.md', 'a new file is seen at once');
});

test('a quoted value folded over several lines loses both quotes; one that never closes stays as written', () => {
  const front = (lines) => parseFrontmatter(`---\n${lines}\n---\n`);
  assert.deepEqual(front('title: "Which colour\n  for the header?"\nstatus: proposed'), { title: 'Which colour for the header?', status: 'proposed' });
  assert.equal(front("title: 'It''s two\n  lines'").title, "It's two lines");
  assert.equal(front('title: "a\\\n  b\n\n  c \\"d\\""').title, 'ab\nc "d"');
  assert.deepEqual(front('labels:\n  - "a\n    b"\n  - c').labels, ['a b', 'c']);
  assert.deepEqual(front('title: "never closed\n  x\nid: x'), { title: '"never closed', id: 'x' });
});

test('a section of a decision with no text does not show its heading: marker lines and blank lines are not text', async (t) => {
  const head = (id) => `---\nid: ${id}\ntitle: ${id}\nstatus: accepted\n---\n`;
  const marks = (name, text = '') => `## ${name[0]}${name.slice(1).toLowerCase()}\n\n<!-- SECTION:${name}:BEGIN -->\n${text}<!-- SECTION:${name}:END -->\n\n`;
  const { get } = await serveVersion2(t, {
    'One.md': head('decision-1') + marks('CONTEXT') + marks('DECISION', 'Blue\n') + marks('CONSEQUENCES'), // Backlog.md 2, answered
    'Two.md': head('decision-2') + '## Context\n\n\n\n## Decision\n\nBy hand.\n\n## Consequences\n\n', // version 1
    'Three.md': head('decision-3') + marks('CONTEXT', '\n  \n') + marks('DECISION') + marks('CONSEQUENCES'),
    'Four.md': head('decision-4') + '## Context\r\n \r\n## Decision\r\n\r\n### Part\r\n\r\n## Consequences\r\n\r\n## Other\r\nkept\r\n',
  });
  const bodyOf = async (id) => (await get(`/api/item/${id}`)).body.replace(/\r/g, '').replace(/\n{2,}/g, '\n');
  assert.equal(await bodyOf('decision-1'), '## Decision\nBlue');
  assert.equal(await bodyOf('decision-2'), '## Decision\nBy hand.');
  assert.equal(await bodyOf('decision-3'), '');
  assert.equal(await bodyOf('decision-4'), '## Decision\n### Part\n## Other\nkept');
});

test('a front-matter list written at the column of its key is read, as YAML allows', () => {
  const read = parseFrontmatter('---\nid: TASK-1\ndependencies:\n- TASK-9\n- task-3\nlabels:\n- hold\n- needs-decision\ntitle: After\n---\n');
  assert.deepEqual([read.dependencies, read.labels, read.title], [['TASK-9', 'TASK-3'], ['hold', 'needs-decision'], 'After']);
});
