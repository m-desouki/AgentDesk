// «Send now» in the report window (TASK-692, decision-464): lib/report-send.js runs the owner's gh, and POST /api/report/send is its only
// door. Every test uses a fake gh on PATH: no real issue is ever created from here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { MONITOR_DIR, makeProject, startScript, waitFor, tmpDir, freshPort } = require('./helpers');
const { sendReport, findGh, checkText, REPORT_REPO, ISSUE_URL, REASONS } = require('../plugin/monitor/lib/report-send');

const skipOnWindows = process.platform === 'win32' ? 'a shell script stands in for gh' : false;

// A gh that writes its arguments, its stdin and the variables that keep it quiet to a log, and answers as told:
// auth: 0 signed in, 1 not; create: 'ok' prints an issue address, 'bad' fails with a line on stderr, 'silent' fails with nothing on
// stderr, 'odd' prints another address.
const fakeGh = ({ auth = 0, create = 'ok' } = {}) => {
  const dir = tmpDir('agentdesk-fake-gh-');
  const log = path.join(dir, 'calls.log');
  fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/sh
printf 'ARGS' >> '${log}'; for a in "$@"; do printf ' [%s]' "$a" >> '${log}'; done; printf '\\nENV %s %s host=%s repo=%s\\n' "$GH_PROMPT_DISABLED" "$GH_NO_UPDATE_NOTIFIER" "$GH_HOST" "$GH_REPO" >> '${log}'
if [ "$1" = auth ]; then exit ${auth}; fi
printf 'STDIN ' >> '${log}'; /bin/cat >> '${log}'; printf '\\n' >> '${log}'
case '${create}' in
  ok) echo 'Creating issue in ${REPORT_REPO}'; echo; echo 'https://github.com/${REPORT_REPO}/issues/42' ;;
  odd) echo 'https://github.com/someone/else/issues/1' ;;
  silent) exit 1 ;;
  *) echo 'GraphQL: Could not resolve to a Repository token=ghp_abcdefghijklmnopqrstuvwxyz0123' >&2; exit 1 ;;
esac
`, { mode: 0o755 });
  return { dir, calls: () => { try { return fs.readFileSync(log, 'utf8'); } catch { return ''; } } };
};
const TEXT = { title: 'auto gate failed: ENOSPC', body: '### What happened\n\nPart: monitor server, auto gate failed\nظهر التنبيه' };

test('the repository is the one the page\'s GitHub button opens, and a request cannot choose another', () => {
  const page = fs.readFileSync(path.join(MONITOR_DIR, 'index.html'), 'utf8');
  assert.match(page, new RegExp(`const REPORT_NEW_ISSUE = 'https://github\\.com/${REPORT_REPO}/issues/new';`));
  assert.ok(ISSUE_URL.test(`https://github.com/${REPORT_REPO}/issues/9`));
  assert.ok(!ISSUE_URL.test('https://github.com/someone/else/issues/9'));
  const server = fs.readFileSync(path.join(MONITOR_DIR, 'server.js'), 'utf8');
  assert.match(server, /sendReport\(body && typeof body === 'object' && !Array\.isArray\(body\) \? \{ title: body\.title, body: body\.body \} : \{\}\)/, 'only the title and the body reach the library');
  const lib = fs.readFileSync(path.join(MONITOR_DIR, 'lib', 'report-send.js'), 'utf8');
  assert.ok(!/\bexec\(|spawn\(|shell:\s*true/.test(lib), 'no shell');
});

test('sendReport sends the text with gh: issue create on the fixed repository, the body on stdin, gh never prompting', { skip: skipOnWindows }, async () => {
  const gh = fakeGh();
  const sent = await sendReport(TEXT, { env: { PATH: gh.dir, HOME: gh.dir, GH_HOST: 'ghe.example.com', GH_REPO: 'someone/else' } });
  assert.deepEqual(sent, { ok: true, url: `https://github.com/${REPORT_REPO}/issues/42` });
  const calls = gh.calls();
  assert.match(calls, /^ARGS \[auth\] \[status\] \[--hostname\] \[github\.com\]\nENV 1 1 host=github\.com repo=\n/, 'GH_HOST is github.com and GH_REPO is gone, whatever the owner set');
  assert.match(calls, new RegExp(`ARGS \\[issue\\] \\[create\\] \\[--repo\\] \\[github\\.com/${REPORT_REPO}\\] \\[--title\\] \\[auto gate failed: ENOSPC\\] \\[--body-file\\] \\[-\\]\\nENV 1 1 host=github\\.com repo=\\nSTDIN ### What happened\\n\\nPart: monitor server, auto gate failed\\nظهر التنبيه\\n`));
  assert.ok(!calls.includes('--body '), 'the body is never an argument');
});

test('sendReport refuses cleanly: no gh, gh signed out, gh failing or answering another address, and texts it must not send', { skip: skipOnWindows }, async () => {
  const empty = tmpDir('agentdesk-no-gh-');
  const logged = [];
  const log = (line) => logged.push(line);
  assert.deepEqual(await sendReport(TEXT, { env: { PATH: empty } }), { ok: false, reason: 'no-gh' });
  assert.equal(findGh({ PATH: `relative/bin${path.delimiter}${empty}` }), '', 'a relative PATH entry is never searched');
  const out = fakeGh({ auth: 1 });
  assert.deepEqual(await sendReport(TEXT, { env: { PATH: out.dir } }), { ok: false, reason: 'signed-out' });
  assert.doesNotMatch(out.calls(), /issue/, 'not signed in: nothing is created');
  const bad = fakeGh({ create: 'bad' });
  assert.deepEqual(await sendReport(TEXT, { env: { PATH: bad.dir }, log }), { ok: false, reason: 'failed' });
  assert.deepEqual(logged, ['report send failed: GraphQL: Could not resolve to a Repository token=ghp_***'], 'the reason is logged with its label, masked');
  const silent = fakeGh({ create: 'silent' });
  logged.length = 0;
  assert.deepEqual(await sendReport({ title: 'my private words about the shop', body: 'x' }, { env: { PATH: silent.dir }, log }), { ok: false, reason: 'failed' });
  assert.deepEqual(logged, ['report send failed: exit code 1, nothing on its error output'], 'never the command line Node puts in the error, with the title in it');
  // gh issue create that never ends in time: the issue may exist, so the reason says so
  const slow = fakeGh();
  const killedRun = (file, args, options, done) => { if (args[0] === 'auth') return require('child_process').execFile(file, args, options, done); setImmediate(() => done(Object.assign(new Error(`Command failed: ${file} ${args.join(' ')}`), { killed: true, signal: 'SIGTERM' }), '', '')); return null; };
  logged.length = 0;
  assert.deepEqual(await sendReport(TEXT, { env: { PATH: slow.dir }, log, run: killedRun }), { ok: false, reason: 'timeout' });
  assert.deepEqual(logged, ['report send failed: timed out']);
  const odd = fakeGh({ create: 'odd' });
  assert.deepEqual(await sendReport(TEXT, { env: { PATH: odd.dir }, log }), { ok: false, reason: 'failed' });
  const never = fakeGh();
  for (const [what, text, reason] of [
    ['no title', { title: ' ', body: 'x' }, 'invalid'], ['no body', { title: 't', body: '' }, 'invalid'], ['a title on two lines', { title: 'a\nb', body: 'x' }, 'invalid'],
    ['a long title', { title: 't'.repeat(300), body: 'x' }, 'invalid'], ['a long body', { title: 't', body: 'x'.repeat(30000) }, 'invalid'],
    ['numbers', { title: 1, body: 2 }, 'invalid'], ['nothing', undefined, 'invalid'],
    ['a key', { title: 't', body: 'it failed with token=ghp_abcdefghijklmnopqrstuvwxyz0123' }, 'secret'],
  ]) assert.deepEqual(await sendReport(text, { env: { PATH: never.dir } }), { ok: false, reason }, what);
  assert.equal(never.calls(), '', 'gh never ran for a refused text');
  assert.equal(checkText(TEXT), '');
  for (const reason of ['no-gh', 'signed-out', 'secret', 'invalid', 'busy', 'failed', 'timeout']) assert.ok(REASONS.includes(reason));
  const page = fs.readFileSync(path.join(MONITOR_DIR, 'index.html'), 'utf8');
  assert.match(page, /error\.name === 'TimeoutError' \|\| error\.name === 'AbortError'\) \? 'timeout' : 'offline'/, 'the page says a request with no answer may have been sent');
});

test('one send at a time: a second click while gh runs is told busy', { skip: skipOnWindows }, async () => {
  const gh = fakeGh();
  const first = sendReport(TEXT, { env: { PATH: gh.dir } });
  assert.deepEqual(await sendReport(TEXT, { env: { PATH: gh.dir } }), { ok: false, reason: 'busy' });
  assert.equal((await first).ok, true);
  assert.equal((await sendReport(TEXT, { env: { PATH: gh.dir } })).ok, true, 'free again after it ended');
});

test('every word the page can say for a refusal exists in both languages', () => {
  const { strings } = require('../plugin/monitor/i18n.js');
  for (const language of ['ar', 'en']) {
    const why = strings[language]['report.now.why'];
    for (const reason of [...REASONS, 'offline']) assert.ok(typeof why[reason] === 'string' && why[reason], `${language} ${reason}`);
    for (const key of ['report.sendNow', 'report.now.title', 'report.now.to', 'report.now.go', 'report.now.sending', 'report.now.back', 'report.now.useGithub', 'report.done.title', 'report.done.body', 'report.done.open']) assert.ok(strings[language][key], `${language} ${key}`);
    assert.match(strings[language]['report.now.to'], /\{repo\}/);
  }
});

// ---- the door: POST /api/report/send ----
const serve = async (t, env = {}) => {
  const port = freshPort();
  const project = makeProject({ config: { port } });
  fs.mkdirSync(project.stateDir, { recursive: true });
  const server = startScript(project, 'server.js', [], { env });
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  const cookie = (await fetch(`${base}/`)).headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const post = async (body, { headers = {}, method = 'POST', raw } = {}) => {
    const res = await fetch(`${base}/api/report/send`, { method, headers: { 'Content-Type': 'application/json', Origin: base, 'X-AgentDesk': '1', Cookie: cookie, ...headers }, ...(method === 'GET' ? {} : { body: raw ?? JSON.stringify(body) }) });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  return { post, port };
};

test('POST /api/report/send sends with the page proofs only, and answers the reason when gh cannot', { skip: skipOnWindows }, async (t) => {
  const gh = fakeGh();
  const { post, port } = await serve(t, { PATH: `${gh.dir}${path.delimiter}${process.env.PATH}` });
  for (const [what, options, status] of [
    ['another origin', { headers: { Origin: 'http://evil.example' } }, 403], ['no header', { headers: { 'X-AgentDesk': '' } }, 403],
    ['no token', { headers: { Cookie: '' } }, 403], ['another token', { headers: { Cookie: `agentdesk_token_${port}=${'0'.repeat(32)}` } }, 403],
    ['not JSON', { headers: { 'Content-Type': 'text/plain' } }, 415], ['GET', { method: 'GET' }, 405], ['broken JSON', { raw: '{"title":' }, 400],
  ]) assert.equal((await post(TEXT, options)).status, status, what);
  assert.equal(gh.calls(), '', 'nothing ran for a refused request');
  assert.deepEqual(await post({ title: '', body: 'x' }), { status: 400, body: { reason: 'invalid' } });
  assert.deepEqual(await post([TEXT]), { status: 400, body: { reason: 'invalid' } });
  assert.deepEqual(await post({ ...TEXT, repo: 'someone/else' }), { status: 200, body: { url: `https://github.com/${REPORT_REPO}/issues/42` } });
  assert.match(gh.calls(), new RegExp(`\\[--repo\\] \\[github\\.com/${REPORT_REPO}\\]`), 'a repo in the request is ignored');
  assert.doesNotMatch(gh.calls(), /someone/);
});

test('POST /api/report/send: gh signed out is a 409 with its reason; a replay instance refuses', { skip: skipOnWindows }, async (t) => {
  const out = fakeGh({ auth: 1 });
  const { post } = await serve(t, { PATH: `${out.dir}${path.delimiter}${process.env.PATH}` });
  assert.deepEqual(await post(TEXT), { status: 409, body: { reason: 'signed-out' } });
  const never = fakeGh();
  const replay = await serve(t, { PATH: `${never.dir}${path.delimiter}${process.env.PATH}`, MONITOR_REPLAY: '{}' });
  assert.equal((await replay.post(TEXT)).status, 403);
  assert.equal(never.calls(), '');
});
