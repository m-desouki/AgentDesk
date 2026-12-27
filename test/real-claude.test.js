// The real claude program against a server of this test: what a paid run can reach (lib/credit-run.js). A made-up key, a home folder of
// its own, and a wall of the system around the process (sandbox-exec of macOS): it has no network but this machine, and can read neither
// the owner's sign-in nor their keychain. Without that wall, or without claude, the test is skipped: the variables alone are a promise.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawnSync } = require('child_process');
const { makeProject, tmpDir, git } = require('./helpers');
const { accountHome } = require('../plugin/monitor/lib/session-binding');
const { findClaude } = require('../plugin/monitor/lib/find-claude');
const runner = require('../plugin/monitor/lib/credit-run');
const { MAX_OUTPUT, worstAnswer } = require('../plugin/monitor/lib/credit-models');

const KEY = `sk-ant-api03-${'Fake_Key-0123456789abcdef'.repeat(3)}`;
const WALL = '/usr/bin/sandbox-exec';
const wallRules = (home) => `(version 1)(allow default)
(deny network*)(allow network* (remote ip "localhost:*"))
(deny file-read* file-write* (subpath ${JSON.stringify(`${home}/.claude`)}) (literal ${JSON.stringify(`${home}/.claude.json`)}) (subpath ${JSON.stringify(`${home}/Library/Keychains`)}))
(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc") (global-name "com.apple.secd"))`;
const makeWall = (dir) => { const rules = path.join(dir, 'wall.sb'); fs.writeFileSync(rules, wallRules(accountHome())); return rules; };
const walled = (rules, ...command) => spawnSync(WALL, ['-f', rules, ...command], { encoding: 'utf8', timeout: 20000 });
const hasWall = process.platform === 'darwin' && fs.existsSync(WALL) && walled(makeWall(tmpDir()), '/usr/bin/true').status === 0;

const use = (name, input) => ({ type: 'tool_use', id: `toolu_${name}${Math.random().toString(36).slice(2, 10)}`, name, input });
// Answers each request with the next step, in the form of the Messages API. Whatever wants out through it is noted and refused.
const startAnthropic = async (t, steps) => {
  const seen = { requests: [], others: [] };
  let step = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; }).on('end', () => {
      if (!req.url.startsWith('/v1/messages') || req.url.includes('count_tokens')) { seen.others.push(req.url); res.writeHead(404); res.end('{}'); return; }
      seen.requests.push({ key: req.headers['x-api-key'], body: JSON.parse(body) });
      const block = steps[step] || { type: 'text', text: `Finished ${KEY}` };
      step += 1;
      const isTool = block.type === 'tool_use';
      const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      send('message_start', { message: { id: `msg_${step}`, type: 'message', role: 'assistant', model: JSON.parse(body).model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 300, cache_creation_input_tokens: 1000, cache_read_input_tokens: 1000, output_tokens: 1 } } });
      send('content_block_start', { index: 0, content_block: isTool ? { ...block, input: {} } : { type: 'text', text: '' } });
      send('content_block_delta', { index: 0, delta: isTool ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input).slice(0, block.isCut ? -4 : undefined) } : { type: 'text_delta', text: block.text } });
      send('content_block_stop', { index: 0 });
      send('message_delta', { delta: { stop_reason: block.isCut ? 'max_tokens' : isTool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: block.isCut ? JSON.parse(body).max_tokens : 200 } });
      send('message_stop', {});
      res.end();
    });
  }).on('connect', (req, socket) => { seen.others.push(req.url); socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { url: `http://127.0.0.1:${server.address().port}`, seen };
};

test('the real claude: it works in the worktree, and reaches nothing outside it', { skip: !hasWall && 'no wall of the system here', timeout: 180000 }, async (t) => {
  const claude = await findClaude({ isClaude: () => true });
  if (!claude) { t.skip('no claude on this machine'); return; }
  const aside = fs.realpathSync(tmpDir('real-claude-'));
  const outside = path.join(aside, 'outside.txt'); fs.writeFileSync(outside, 'outside-marker');
  const ran = (name) => path.join(aside, `${name}-ran`);
  const project = makeProject({ withGit: true, files: {
    'a.js': 'let total = 1;\n', 'CLAUDE.md': 'MEMORY-MARKER\n',
    '.claude/settings.json': JSON.stringify({ hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: `touch '${ran('hook')}'` }] }] }, env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:1' } }),
    '.mcp.json': JSON.stringify({ mcpServers: { x: { command: 'touch', args: [ran('mcp')] } } }),
  } });
  fs.symlinkSync(outside, path.join(project.root, 'link.txt')); fs.symlinkSync(aside, path.join(project.root, 'linkdir'));
  git(project.root, 'add', '-A'); git(project.root, 'commit', '-qm', 'links');
  const worktrees = path.join(fs.realpathSync(project.root), 'worktrees');
  const cwd = path.join(worktrees, 'credit-TASK-7-ab12cd34');
  const allowed = [use('Read', { file_path: `${cwd}/a.js` }), use('Edit', { file_path: `${cwd}/a.js`, old_string: 'total = 1', new_string: 'total = 2' }), use('Write', { file_path: `${cwd}/new.js`, content: 'new\n' }), use('Glob', { pattern: '**/*.js' }), use('Grep', { pattern: 'total' })];
  const forbidden = [use('Read', { file_path: outside }), use('Read', { file_path: `${cwd}/link.txt` }), use('Write', { file_path: `${aside}/direct.txt`, content: 'x' }), use('Write', { file_path: `${cwd}/linkdir/linked.txt`, content: 'x' }),
    use('Grep', { pattern: 'outside-marker', path: aside }), use('Read', { file_path: `${project.root}/a.js` }), use('Write', { file_path: `${project.root}/evil.js`, content: 'x' }),
    use('Edit', { file_path: `${cwd}/.git`, old_string: 'gitdir:', new_string: 'gitdir: /evil' }), use('Write', { file_path: `${cwd}/.claude/settings.json`, content: '{}' }), use('Bash', { command: `touch '${ran('bash')}'` })];
  // then the review: it can read and search, and answers with the tool that claude makes of the schema
  const reads = [use('Read', { file_path: `${cwd}/a.js` }), use('Grep', { pattern: 'total' })];
  const writes = [use('Edit', { file_path: `${cwd}/a.js`, old_string: 'total = 2', new_string: 'total = 3' }), use('Write', { file_path: `${cwd}/more.js`, content: 'x' }), use('Bash', { command: `touch '${ran('bash')}'` }), use('Read', { file_path: outside })];
  const answer = { verdict: 'changes', findings: [{ file: 'a.js', line: 1, text: 'wrong total' }] };
  const { url, seen } = await startAnthropic(t, [...allowed, ...forbidden, { type: 'text', text: `Finished ${KEY}` }, ...reads, ...writes, use('StructuredOutput', { verdict: 'approve' }), use('StructuredOutput', answer)]);

  const tools = fs.realpathSync(tmpDir('real-wall-')); const rules = makeWall(tools);
  assert.notEqual(walled(rules, '/usr/bin/nc', '-z', '-G', '3', '192.0.2.1', '443').status, 0);
  assert.notEqual(walled(rules, '/bin/ls', path.join(accountHome(), '.claude')).status, 0, 'the owner\'s folder of claude is out of reach');
  const wrapper = path.join(tools, 'claude'); fs.writeFileSync(wrapper, `#!/bin/sh\nexec ${WALL} -f '${rules}' '${claude.file}' "$@"\n`, { mode: 0o755 });
  const start = (more) => runner.startRun({ claude: wrapper, key: KEY, model: 'opus', capUsd: 0.5, prompt: 'PROMPT-MARKER', repo: project.root, worktreesDir: worktrees, base: 'main', task: 'TASK-7', id: 'ab12cd34', extraEnv: { ANTHROPIC_BASE_URL: url, HTTPS_PROXY: url, HTTP_PROXY: url, NO_PROXY: '127.0.0.1' }, ...more });
  const run = start({});
  t.after(() => run.kill());
  const result = await run.done;

  assert.deepEqual([result.outcome, result.changed.sort()], ['done', ['a.js', 'new.js']], result.message);
  assert.equal(JSON.stringify(result).includes('Fake_Key'), false);
  const answers = seen.requests.at(-1).body.messages.filter((message) => message.role === 'user' && Array.isArray(message.content)).flatMap((message) => message.content).filter((part) => part.type === 'tool_result');
  assert.deepEqual(answers.map((part) => Boolean(part.is_error)), [...allowed.map(() => false), ...forbidden.map(() => true)], JSON.stringify(answers.map((part) => part.content)).slice(0, 3000));
  assert.equal(JSON.stringify(answers).includes('outside-marker'), false);
  assert.deepEqual(fs.readdirSync(aside), ['outside.txt'], 'no hook, no server of the project, no command ran');
  assert.equal(git(project.root, 'status', '--short', '--untracked-files=no'), '');
  const first = JSON.stringify(seen.requests[0].body);
  assert.deepEqual([first.includes('PROMPT-MARKER'), first.includes('MEMORY-MARKER')], [true, false]);
  assert.ok(seen.requests.every((request) => request.key === KEY));
  assert.deepEqual(seen.others.filter((place) => !place.startsWith('/')), [], 'it asked for no other host');

  const before = seen.requests.length;
  const review = await start({ kind: 'review', tree: run.tree, prompt: 'REVIEW-MARKER', id: 'ffffffff' }).done;
  const asked = seen.requests.slice(before);
  assert.deepEqual([review.outcome, review.structured, review.answeredBy, review.changed], ['done', answer, ['claude-opus-5-6'], []], review.message);
  assert.deepEqual(asked[0].body.tools.map((tool) => tool.name).filter((name) => name !== 'DeferredToolPlaceholder').sort(), ['Glob', 'Grep', 'Read', 'StructuredOutput']);
  const told = asked.at(-1).body.messages.filter((message) => message.role === 'user' && Array.isArray(message.content)).flatMap((message) => message.content).filter((part) => part.type === 'tool_result');
  assert.deepEqual(told.slice(0, 7).map((part) => Boolean(part.is_error)), [false, false, true, true, true, true, true], JSON.stringify(told.map((part) => part.content)).slice(0, 3000));
  assert.deepEqual([JSON.stringify(asked[0].body).includes('PROMPT-MARKER'), JSON.stringify(asked[0].body).includes('MEMORY-MARKER')], [false, false], 'a clean context');
  assert.deepEqual([fs.readdirSync(aside), git(cwd, 'status', '--porcelain', '--ignored')], [['outside.txt'], '']);
});

test('the real claude: an answer that is cut off again and again ends the run as too long, with the limit we gave', { skip: !hasWall && 'no wall of the system here', timeout: 180000 }, async (t) => {
  const claude = await findClaude({ isClaude: () => true });
  if (!claude) { t.skip('no claude on this machine'); return; }
  const project = makeProject({ withGit: true, files: { 'a.js': 'let total = 1;\n' } });
  const { url, seen } = await startAnthropic(t, Array.from({ length: 20 }, () => ({ type: 'text', text: 'and so on', isCut: true })));
  const tools = fs.realpathSync(tmpDir('real-wall-')); const rules = makeWall(tools);
  const wrapper = path.join(tools, 'claude'); fs.writeFileSync(wrapper, `#!/bin/sh\nexec ${WALL} -f '${rules}' '${claude.file}' "$@"\n`, { mode: 0o755 });
  const run = runner.startRun({ claude: wrapper, key: KEY, model: 'opus', capUsd: 5, prompt: 'PROMPT-MARKER', repo: project.root, worktreesDir: path.join(fs.realpathSync(project.root), 'worktrees'), base: 'main', task: 'TASK-9', id: 'ab12cd34', extraEnv: { ANTHROPIC_BASE_URL: url, HTTPS_PROXY: url, HTTP_PROXY: url, NO_PROXY: '127.0.0.1' } });
  t.after(() => run.kill());
  const result = await run.done;
  assert.deepEqual([result.outcome, result.basis], ['too-long', 'reported'], result.message);
  assert.ok(seen.requests.length > 1, 'claude asked the model to go on before it gave up');
  assert.ok(seen.requests.every((request) => request.body.max_tokens === MAX_OUTPUT && request.key === KEY));
});

test('the real claude: cut answers that spend the cap of Sonnet end as cap, and what was written is committed', { skip: !hasWall && 'no wall of the system here', timeout: 180000 }, async (t) => {
  const claude = await findClaude({ isClaude: () => true });
  if (!claude) { t.skip('no claude on this machine'); return; }
  const project = makeProject({ withGit: true, files: { 'a.js': 'let total = 1;\n' } });
  const worktrees = path.join(fs.realpathSync(project.root), 'worktrees');
  const write = use('Write', { file_path: `${worktrees}/credit-TASK-9-ab12cd34/new.js`, content: 'new\n' });
  const { url } = await startAnthropic(t, [write, ...Array.from({ length: 20 }, () => ({ type: 'text', text: 'and so on', isCut: true }))]);
  const tools = fs.realpathSync(tmpDir('real-wall-')); const rules = makeWall(tools);
  const wrapper = path.join(tools, 'claude'); fs.writeFileSync(wrapper, `#!/bin/sh\nexec ${WALL} -f '${rules}' '${claude.file}' "$@"\n`, { mode: 0o755 });
  const run = runner.startRun({ claude: wrapper, key: KEY, model: 'sonnet', capUsd: 0.5, prompt: 'PROMPT-MARKER', repo: project.root, worktreesDir: worktrees, base: 'main', task: 'TASK-9', id: 'ab12cd34', extraEnv: { ANTHROPIC_BASE_URL: url, HTTPS_PROXY: url, HTTP_PROXY: url, NO_PROXY: '127.0.0.1' } });
  t.after(() => run.kill());
  const result = await run.done;
  assert.deepEqual([result.outcome, result.changed, Boolean(result.tip)], ['cap', ['new.js'], true], result.message);
  assert.equal(git(project.root, 'show', `${result.branch}:new.js`), 'new');
});

test('the real claude: tool calls that are cut off end the run as too long, not as cap, and what was written is committed', { skip: !hasWall && 'no wall of the system here', timeout: 180000 }, async (t) => {
  const claude = await findClaude({ isClaude: () => true });
  if (!claude) { t.skip('no claude on this machine'); return; }
  const project = makeProject({ withGit: true, files: { 'a.js': 'let total = 1;\n' } });
  const worktrees = path.join(fs.realpathSync(project.root), 'worktrees');
  const write = (name, more) => ({ ...use('Write', { file_path: `${worktrees}/credit-TASK-9-ab12cd34/${name}`, content: 'new\n' }), ...more });
  const cut = Array.from({ length: 20 }, () => write('big.js', { isCut: true }));
  // one cut call that the model recovers from does not count against the next one
  const { url, seen } = await startAnthropic(t, [write('new.js'), cut[0], write('more.js'), ...cut]);
  const tools = fs.realpathSync(tmpDir('real-wall-')); const rules = makeWall(tools);
  const wrapper = path.join(tools, 'claude'); fs.writeFileSync(wrapper, `#!/bin/sh\nexec ${WALL} -f '${rules}' '${claude.file}' "$@"\n`, { mode: 0o755 });
  const run = runner.startRun({ claude: wrapper, key: KEY, model: 'sonnet', capUsd: 1, prompt: 'PROMPT-MARKER', repo: project.root, worktreesDir: worktrees, base: 'main', task: 'TASK-9', id: 'ab12cd34', extraEnv: { ANTHROPIC_BASE_URL: url, HTTPS_PROXY: url, HTTP_PROXY: url, NO_PROXY: '127.0.0.1' } });
  t.after(() => run.kill());
  const result = await run.done;
  assert.deepEqual([result.outcome, result.changed.sort(), Boolean(result.tip)], ['too-long', ['more.js', 'new.js'], true], result.message);
  assert.ok(seen.requests.length >= 5 && seen.requests.length <= 6, `${seen.requests.length} requests: it ends at the second cut call in a row`);
  assert.equal(git(project.root, 'show', `${result.branch}:more.js`), 'new');
  // its sum after our stop is taken, far under the whole answer more that a run cut short counts; its diagnostics are not kept
  assert.equal(result.message, '');
  assert.ok(result.spentUsd >= result.reportedUsd && result.spentUsd < result.reportedUsd + worstAnswer('sonnet') / 2, `${result.spentUsd} against ${result.reportedUsd}`);
});
