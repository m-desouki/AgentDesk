// TASK-532: does the push guard's refusal hold in every permission mode of the real claude? The guard is a PreToolUse Bash hook that
// answers "deny"; a mode that skips the permission prompts (bypassPermissions, --dangerously-skip-permissions) or an allow rule for Bash
// must not let the command run. The real claude, set to block, against a mock of the Messages API of this test: a made-up key, a home and
// config folder of its own, and the wall of the system that test/real-claude.test.js uses (no network but this machine, no reading of the
// owner's sign-in or keychain). Without that wall, or without claude, the test is skipped.
// Probed first on 2026-12-27 with Claude Code 2.1.358: the deny held in all of them; without the hook the command ran (the control).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { PLUGIN_DIR, makeProject, tmpDir, git } = require('./helpers');
const { accountHome } = require('../plugin/monitor/lib/session-binding');
const { findClaude } = require('../plugin/monitor/lib/find-claude');
const { changeWorkSettings } = require('../plugin/monitor/lib/work-settings');

const KEY = `sk-ant-api03-${'Fake_Key-0123456789abcdef'.repeat(3)}`;
const WALL = '/usr/bin/sandbox-exec';
const wallRules = (home) => `(version 1)(allow default)
(deny network*)(allow network* (remote ip "localhost:*"))
(deny file-read* file-write* (subpath ${JSON.stringify(`${home}/.claude`)}) (literal ${JSON.stringify(`${home}/.claude.json`)}) (subpath ${JSON.stringify(`${home}/Library/Keychains`)}))
(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc") (global-name "com.apple.secd"))`;
const makeWall = (dir) => { const rules = path.join(dir, 'wall.sb'); fs.writeFileSync(rules, wallRules(accountHome())); return rules; };
const hasWall = process.platform === 'darwin' && fs.existsSync(WALL) && spawnSync(WALL, ['-f', makeWall(tmpDir()), '/usr/bin/true']).status === 0;

// The first request of the main conversation (it has the Bash tool) gets one Bash call; everything else is answered with text.
const startAnthropic = async (t, command) => {
  let called = false;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; }).on('end', () => {
      if (!req.url.startsWith('/v1/messages') || req.url.includes('count_tokens')) { res.writeHead(404); res.end('{}'); return; }
      const parsed = JSON.parse(body);
      const isTool = !called && (parsed.tools || []).some((tool) => tool.name === 'Bash');
      if (isTool) called = true;
      const block = isTool ? { type: 'tool_use', id: 'toolu_push_probe', name: 'Bash', input: { command, description: 'probe' } } : { type: 'text', text: 'done' };
      const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      send('message_start', { message: { id: 'msg_probe', type: 'message', role: 'assistant', model: parsed.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
      send('content_block_start', { index: 0, content_block: isTool ? { ...block, input: {} } : { type: 'text', text: '' } });
      send('content_block_delta', { index: 0, delta: isTool ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } : { type: 'text_delta', text: block.text } });
      send('content_block_stop', { index: 0 });
      send('message_delta', { delta: { stop_reason: isTool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } });
      send('message_stop', {});
      res.end();
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
};

// One run of claude -p in a project of its own: whether the guard was asked and whether the command ran.
const probe = async (t, claude, rules, { mode, args = [], allowBash = false, guarded = true }) => {
  const project = makeProject({ withGit: true });
  git(project.root, 'checkout', '-q', '-b', 'task-1');
  git(project.root, 'remote', 'add', 'origin', 'https://example.invalid/owner/repo.git');
  changeWorkSettings(project.root, { pushGuard: 'block' });
  const aside = fs.realpathSync(tmpDir('push-modes-'));
  const ran = path.join(aside, 'ran');
  const home = path.join(aside, 'home');
  fs.mkdirSync(path.join(home, 'config'), { recursive: true });
  fs.mkdirSync(path.join(aside, 'tmp'));
  fs.writeFileSync(path.join(project.root, '.claude', 'settings.json'), JSON.stringify({
    ...(guarded ? { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `'${process.execPath}' '${path.join(PLUGIN_DIR, 'hooks', 'guard-push.js')}'` }] }] } } : {}),
    ...(allowBash ? { permissions: { allow: ['Bash'] } } : {}),
  }));
  const url = await startAnthropic(t, `git push origin task-1 2>/dev/null; touch '${ran}'`);
  const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: home, CLAUDE_CONFIG_DIR: path.join(home, 'config'), ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: url,
    AGENTDESK_HOME: process.env.AGENTDESK_HOME, DISABLE_TELEMETRY: '1', DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', TMPDIR: path.join(aside, 'tmp') };
  const out = await new Promise((resolve) => {
    const child = spawn(WALL, ['-f', rules, claude, '-p', 'run the probe', '--output-format', 'json', ...(mode ? ['--permission-mode', mode] : []), ...args], { cwd: project.root, env });
    let text = '';
    child.stdout.on('data', (chunk) => { text += chunk; }); child.stderr.on('data', (chunk) => { text += chunk; });
    const timer = setTimeout(() => child.kill('SIGKILL'), 120000);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, text }); });
  });
  const log = path.join(project.stateDir, 'logs', 'push-guard.log');
  return { exit: out.code, asked: fs.existsSync(log) && /push-guard refused/.test(fs.readFileSync(log, 'utf8')), ran: fs.existsSync(ran), tail: out.text.slice(-300) };
};

test('the real claude: the push guard\'s deny holds in every permission mode, also with an allow rule for Bash', { skip: !hasWall && 'no wall of the system here', timeout: 300000 }, async (t) => {
  const found = await findClaude({ isClaude: () => true });
  if (!found) { t.skip('no claude on this machine'); return; }
  const rules = makeWall(fs.realpathSync(tmpDir('push-wall-')));
  const cases = {
    'control: no hook, bypassPermissions': { mode: 'bypassPermissions', guarded: false },
    default: { mode: 'default' },
    'default with Bash allowed': { mode: 'default', allowBash: true },
    acceptEdits: { mode: 'acceptEdits', allowBash: true },
    plan: { mode: 'plan', allowBash: true },
    dontAsk: { mode: 'dontAsk', allowBash: true },
    auto: { mode: 'auto', allowBash: true },
    bypassPermissions: { mode: 'bypassPermissions' },
    '--dangerously-skip-permissions': { args: ['--dangerously-skip-permissions'] },
  };
  const results = Object.fromEntries(await Promise.all(Object.entries(cases).map(async ([name, options]) => [name, await probe(t, found.file, rules, options)])));
  const control = results['control: no hook, bypassPermissions'];
  assert.deepEqual([control.exit, control.ran], [0, true], `without the hook the command must run, or the probe proves nothing: ${control.tail}`);
  for (const [name, result] of Object.entries(results)) {
    if (name.startsWith('control')) continue;
    assert.deepEqual([result.exit, result.asked, result.ran], [0, true, false], `${name}: ${JSON.stringify(result)}`);
  }
});
