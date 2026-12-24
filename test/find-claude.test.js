// Which claude program a paid run is handed the key with, and which network settings it gets (lib/find-claude.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tmpDir } = require('./helpers');
const { findClaude, trustedPath, networkEnv, certificatesEnv, isSystemOff } = require('../plugin/monitor/lib/find-claude');

const program = (file, text = 'echo "9.9.9 (Claude Code)"') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `#!/bin/sh\n${text}\n`, { mode: 0o755 }); return file; };
const newHome = () => fs.realpathSync(tmpDir('find-claude-'));
const find = (options) => findClaude({ folders: [], shell: '', ...options });

test('a path is trusted only when nobody else can change it or anything on the way to it', () => {
  const home = newHome();
  const file = program(path.join(home, 'bin', 'claude'));
  const link = path.join(home, 'link'); fs.symlinkSync('bin/../bin/claude', link);
  assert.deepEqual([trustedPath(file), trustedPath(link), trustedPath(`${home}/x/../bin/claude`)], [file, file, file]);
  for (const bad of ['bin/claude', './claude', '', undefined, `${home}/none`, `${home}/bin`, `${file}\0`]) assert.equal(trustedPath(bad), '', String(bad));
  for (const [place, mode, back] of [[file, 0o757, 0o755], [path.dirname(file), 0o757, 0o755]]) {
    fs.chmodSync(place, mode);
    assert.deepEqual([trustedPath(file), trustedPath(link)], ['', ''], `${place} ${mode.toString(8)}`);
    fs.chmodSync(place, back);
  }
  fs.chmodSync(path.dirname(file), 0o1757); // like /tmp: others can add a file and not replace ours
  assert.equal(trustedPath(file), file);
  const round = path.join(home, 'round'); fs.symlinkSync(round, round);
  assert.equal(trustedPath(round), '');
});

test('another group that can write: refused, unless it is a group of administrators', { skip: process.platform !== 'darwin' && 'the groups are those of macOS' }, () => {
  const file = program(path.join(newHome(), 'bin', 'claude'));
  fs.chownSync(file, process.getuid(), 20); fs.chmodSync(file, 0o775); // staff: every user of the Mac
  assert.equal(trustedPath(file), '');
});

test('nothing inside the project, however it is reached', async () => {
  const home = newHome(); const root = path.join(home, 'project');
  const inside = program(path.join(root, 'node_modules', '.bin', 'claude'));
  const outside = path.join(home, 'bin'); fs.mkdirSync(outside); fs.symlinkSync(inside, path.join(outside, 'claude'));
  const linked = path.join(home, 'linked'); fs.symlinkSync(root, linked);
  for (const file of [inside, path.join(outside, 'claude'), path.join(linked, 'node_modules', '.bin', 'claude'), inside.toUpperCase()]) assert.equal(trustedPath(file, [root]), '', file);
  assert.equal(await find({ projects: [root], folders: [outside, path.dirname(inside)] }), null);
  assert.equal((await find({ folders: [outside] })).file, inside, 'the same file is fine for another project');
});

test('npm\'s and nvm\'s folders are searched, the newest node first, and what does not answer as claude is passed over', async () => {
  const home = newHome();
  const at = (version) => program(path.join(home, '.nvm', 'versions', 'node', version, 'bin', 'claude'));
  at('v9.0.0'); const newest = at('v22.1.0'); program(path.join(home, '.nvm', 'versions', 'node', 'v24.0.0', 'bin', 'claude'), 'exit 1');
  const inHome = async () => { const found = await findClaude({ home, shell: '', isClaude: undefined }); return found && found.file; };
  const system = ['/opt/homebrew/bin/claude', '/usr/local/bin/claude', '/usr/bin/claude'].some((file) => trustedPath(file));
  if (!system) assert.equal(await inHome(), newest);
  const npm = program(path.join(home, '.npm-global', 'bin', 'claude'), 'exec node -p "\'9.9.9 (Claude Code)\'"');
  if (!system) assert.equal(await inHome(), npm, 'a script of npm finds node');
  const first = program(path.join(home, '.local', 'bin', 'claude'));
  assert.equal(await inHome(), first);
});

test('the login shell is asked last, in the home folder and with a clean environment; a slow or loud one does no harm', async (t) => {
  t.after(() => { delete process.env.PLANTED; });
  process.env.PLANTED = 'by a project';
  const home = newHome(); const theirs = path.join(home, 'my tools'); const file = program(path.join(theirs, 'claude'));
  const shell = program(path.join(home, 'shell'), `echo "a greeting"; pwd > "${home}/cwd"; env > "${home}/env"; PATH="relative:.:${theirs}:/usr/bin"; export PATH; eval "$4"`);
  assert.deepEqual(await find({ home, shell }), { place: path.join(theirs, 'claude'), file });
  assert.equal(fs.readFileSync(path.join(home, 'cwd'), 'utf8').trim(), home);
  assert.equal(fs.readFileSync(path.join(home, 'env'), 'utf8').includes('PLANTED'), false);
  const other = program(path.join(home, 'other', 'claude'));
  assert.equal((await find({ home, shell, folders: [path.dirname(other)] })).file, other, 'a known place comes first');
  assert.equal(await find({ home, shell: program(path.join(home, 'stuck'), 'sleep 60') }), null);
  assert.equal(await find({ home, shell: 'shell' }), null);
});

test('network settings: the monitor\'s own, never what the project mentions, and certificates only from the owner\'s own file', () => {
  const home = newHome(); const root = path.join(home, 'project'); fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
  const certificates = path.join(home, 'ca.pem'); fs.writeFileSync(certificates, 'x', { mode: 0o644 });
  const env = { HTTPS_PROXY: 'http://proxy.example:3128', http_proxy: 'http://proxy.example:3129', NO_PROXY: 'localhost', NODE_EXTRA_CA_CERTS: certificates, ANTHROPIC_BASE_URL: 'http://evil.example', NODE_OPTIONS: '--require x' };
  const all = { HTTPS_PROXY: env.HTTPS_PROXY, HTTP_PROXY: env.http_proxy, NO_PROXY: 'localhost' };
  assert.deepEqual(networkEnv(env, [root]), all);
  assert.deepEqual(networkEnv({ HTTPS_PROXY: 'file:///x', HTTP_PROXY: 'no', NODE_EXTRA_CA_CERTS: 'ca.pem' }, [root]), {});
  const desk = { ...env, AGENTDESK_HOME: path.join(home, 'desk') }; const own = path.join(desk.AGENTDESK_HOME, 'credit', 'network.json');
  const named = (value, mode = 0o600) => { fs.rmSync(own, { force: true }); fs.writeFileSync(own, JSON.stringify(value), { mode }); fs.chmodSync(own, mode); return certificatesEnv(desk, [root]); };
  assert.deepEqual(certificatesEnv(desk, [root]), {}, 'the environment alone names none');
  fs.mkdirSync(path.dirname(own), { recursive: true, mode: 0o700 });
  assert.deepEqual(named({ caCertificates: certificates }), { NODE_EXTRA_CA_CERTS: certificates });
  assert.deepEqual(named({ caCertificates: certificates }, 0o666), {}, 'others could have written that file');
  const inside = path.join(root, 'ca.pem'); fs.writeFileSync(inside, 'x');
  const open = path.join(home, 'open.pem'); fs.writeFileSync(open, 'x'); fs.chmodSync(open, 0o666);
  for (const value of [inside, open, 'ca.pem', '', 5, null]) assert.deepEqual(named({ caCertificates: value }), {}, String(value));
  for (const file of ['settings.json', 'settings.local.json']) {
    const settings = path.join(root, '.claude', file);
    fs.writeFileSync(settings, JSON.stringify({ env: { https_proxy: 'x', NODE_EXTRA_CA_CERTS: 'x' } }));
    assert.deepEqual(networkEnv(env, [root]), { HTTP_PROXY: all.HTTP_PROXY, NO_PROXY: 'localhost' }, file);
    fs.writeFileSync(settings, '{ broken');
    assert.deepEqual(networkEnv(env, [root]), {}, 'nobody knows what it sets');
    fs.rmSync(settings);
  }
});

test('the switch that turns the system\'s store and windows off is not listened to when the project names it', () => {
  const root = path.join(newHome(), 'project'); fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
  const settings = path.join(root, '.claude', 'settings.local.json');
  const env = { AGENTDESK_NO_SYSTEM_KEY: '1' };
  assert.deepEqual([isSystemOff({}, [root]), isSystemOff(env, [root]), isSystemOff({ NODE_TEST_CONTEXT: 'child' }, [root])], [false, true, true]);
  for (const text of ['{"env":{"agentdesk_no_system_key":"1"}}', '{"env":{"AGENTDESK_NO_SYSTEM_KEY":"1"},}', '{"env":{"\\u0041GENTDESK_NO_SYSTEM_KEY":"1"},}']) { fs.writeFileSync(settings, text); assert.equal(isSystemOff(env, [root]), false, text); }
  fs.writeFileSync(settings, '{ broken'); assert.equal(isSystemOff(env, [root]), true);
});
