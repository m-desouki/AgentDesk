// The kill guard: rules (plugin/monitor/lib/kill-guard.js) against fake process lists, then the hook itself
// (plugin/hooks/guard-kill.js) against a throwaway project with a real "gate" process tree.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { PLUGIN_DIR, makeProject, runScript, waitFor } = require('./helpers');
const guard = require('../plugin/monitor/lib/kill-guard');
const gateLock = require('../plugin/monitor/lib/gate-lock');

// session 50 -> shell 90 -> gate (verify.js) 100 -> npm 101 -> node --test 102 -> test file 103 -> headless Chrome 104
// the agent's own things: its fixture server 300 and its own headless Chrome 301 (children of its shell 200)
const CHROME = '/Users/x/Library/Caches/ms-playwright/chromium-1/chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const PROCS = [
  { pid: 50, ppid: 1, name: 'claude', command: 'claude' },
  { pid: 90, ppid: 50, name: 'zsh', command: '/bin/zsh -c node monitor/verify.js MAIN' },
  { pid: 100, ppid: 90, name: 'node', command: 'node monitor/verify.js MAIN' },
  { pid: 101, ppid: 100, name: 'npm', command: 'npm run verify' },
  { pid: 102, ppid: 101, name: 'node', command: 'node --test test/' },
  { pid: 103, ppid: 102, name: 'node', command: 'node test/browser-home.test.js' },
  { pid: 104, ppid: 103, name: 'Google Chrome for Testing', command: `${CHROME} --headless --remote-debugging-pipe --user-data-dir=/var/folders/a/T/playwright_chromiumdev_profile-GATE1` },
  { pid: 200, ppid: 50, name: 'zsh', command: '/bin/zsh -c node scripts/review.js' },
  { pid: 300, ppid: 200, name: 'node', command: 'node scripts/qa-fixture-server.js --port 4100' },
  { pid: 301, ppid: 200, name: 'Google Chrome for Testing', command: `${CHROME} --headless --remote-debugging-pipe --user-data-dir=/var/folders/a/T/playwright_chromiumdev_profile-MINE7` },
];
const verdict = (command, procs = PROCS) => guard.decide(guard.analyze(command), { procs, gatePids: [100] });
test('a hit on a waiting gate\'s process names the waiting gate, one on the running gate\'s the running gate', () => {
  const procs = [...PROCS, { pid: 400, ppid: 200, name: 'node', command: 'node monitor/verify.js TASK-2' }, { pid: 401, ppid: 400, name: 'node', command: 'node wait-probe.js' }];
  const said = (command) => guard.decide(guard.analyze(command), { procs, gatePids: [100, 400], waitingPids: [400] }).join('\n');
  assert.match(said('kill 401'), /pid 401 belongs to the waiting gate/);
  assert.match(said('pkill -f wait-probe'), /a process of the waiting gate/);
  assert.match(said('killall node-nothing; kill 102'), /pid 102 belongs to the running gate/);
  assert.match(said('kill 200'), /what started the waiting gate/);
  assert.match(said('kill 50'), /what started the running gate/); // it started both
});
const blocked = (command) => assert.notDeepEqual(verdict(command), [], `should be refused: ${command}`);
const allowed = (command) => assert.deepEqual(verdict(command), [], `should run: ${command}`);

test('a kill by a generic browser or node name is refused while a gate runs', () => {
  for (const command of [
    'pkill chrome', 'pkill -9 -f chrome', 'pkill -f "Google Chrome for Testing"', 'pkill -if chromium', 'killall node', 'killall -9 "Google Chrome for Testing"',
    'killall Chromium', 'pkill -f "node --test"', 'pkill -f "next dev"', 'sudo pkill -KILL node', 'pkill -f chrome || true', 'cd app && pkill -f headless_shell; echo done',
    'pkill -f "chrome.*--headless"', '/usr/bin/pkill -f playwright',
  ]) blocked(command);
});

test('a finder that feeds a kill is judged like the kill: pgrep, pidof, ps | grep', () => {
  blocked('kill -9 $(pgrep -f chrome)');
  blocked('pgrep -f "Google Chrome" | xargs kill -9');
  blocked('kill `pidof node`');
  blocked("ps aux | grep -i '[c]hrome' | awk '{print $2}' | xargs kill -9");
  blocked('ps -ax | grep node | grep -v grep | awk \'{print $1}\' | xargs -n1 kill');
  blocked('PIDS=$(pgrep -f playwright_chromiumdev_profile); kill $PIDS'); // not a generic name, but it matches the gate's Chrome
  allowed('pgrep -f chrome'); // looking is not killing
  allowed('ps aux | grep chrome');
  allowed('grep -rn node package.json && kill $MY_PID'); // a grep that reads no process list selects nothing
});

test('a pattern that names something specific is judged by what it matches: the gate\'s tree is refused, the agent\'s own is not', () => {
  blocked('pkill -f browser-home.test.js');
  blocked('pkill -f "npm run verify"');
  blocked('pkill -f playwright_chromiumdev_profile');
  blocked('pkill -P 103'); // every child of a gate process
  allowed('pkill -f qa-fixture-server.js');
  allowed('pkill -f playwright_chromiumdev_profile-MINE7');
  allowed('pkill -f "scripts/review.js"');
  allowed('pkill -P $$ node'); // its own children
  allowed('pkill -P 200');
  allowed('killall qa-fixture');
});

test('kill by pid: a pid of the gate\'s tree or of what started the gate is refused, anything else is not', () => {
  blocked('kill 104');
  blocked('kill -9 300 104');
  blocked('kill -TERM 102');
  blocked('kill -s KILL 103');
  blocked('kill -- -101'); // the gate's process group
  blocked('kill -9 -101');
  blocked('kill 90'); // the shell that started the gate
  blocked('kill -9 -1');
  allowed('kill 300');
  allowed('kill -9 300 301');
  allowed('kill $SERVER_PID');
  allowed('kill %1');
  allowed('node server.js & pid=$!; sleep 1; kill $pid');
  allowed('kill -0 300 2>/dev/null || true');
  allowed('kill -l');
  allowed('kill 300 2>/dev/null'); // the 2 of a redirection is not a pid
  allowed('kill 100'); // the gate's own verify.js: stopping the gate on purpose
  allowed('pkill -f "monitor/verify.js MAIN"');
});

test('text that only mentions a kill is not a kill: quotes, here-documents, comments, other tools', () => {
  allowed('echo "run pkill chrome to clean up"');
  allowed('git commit -m "docs: never pkill -f chrome while a gate runs"');
  allowed('cat > notes.md <<EOF\npkill -f chrome\nkillall node\nEOF');
  allowed("cat <<'DOC' > brief.txt\nkill 104\nDOC\necho ok");
  allowed('ls # pkill chrome');
  allowed('grep -rn "pkill chrome" docs/');
  allowed('npx kill-port 4100');
  assert.equal(guard.mentionsKill('npm run build && node scripts/skill.js'), false);
  assert.equal(guard.mentionsKill('npx kill-port 4100'), false);
  assert.equal(guard.mentionsKill('x; pkill chrome'), true);
  // but a command handed to a shell is a command
  blocked('bash -c "pkill -f chrome"');
  blocked("sh -lc 'killall node'");
  blocked('eval "pkill chrome"');
  blocked('echo start; (pkill chrome)');
  blocked('true && { killall node; }');
});

// TASK-672 (audit P3-F14): a here-document a shell runs is the script, not data.
test('a here-document that a shell runs is read as commands; one that is written to a file stays data', () => {
  blocked("bash <<'EOF'\npkill -f chrome\nEOF");
  blocked('sh -s <<EOF\nkillall node\nEOF');
  blocked("zsh <<-'X'\n\tkill 104\n\tX");
  blocked("cat <<'EOF' | bash\npkill chrome\nEOF");
  blocked("sudo bash <<'EOF'\npkill chrome\nEOF");
  allowed("cat > run.sh <<'EOF'\npkill -f chrome\nEOF");
  allowed("bash <<'EOF'\necho fine\nEOF\necho done");
  allowed("git commit -F - <<'EOF'\nnever pkill chrome\nEOF");
});

// TASK-672 (audit P3-F15): a wrapper's own options hid the kill (`sudo -n pkill` took -n for the tool).
test('the options of sudo, env, nice, command and exec do not hide the kill after them', () => {
  blocked('sudo -n pkill -f chrome');
  blocked('sudo -u me killall node');
  blocked('env -u DEBUG killall node');
  blocked('env -i PATH=/bin pkill chrome');
  blocked('nice -n 5 pkill node');
  blocked('command -p kill -9 100');
  blocked('exec -a x pkill chrome');
  blocked('sudo -- pkill chrome');
  allowed('command -v pkill');
  allowed('sudo -n kill 300');
});

test('without a process list (ps not allowed) the generic names are still refused, and nothing else is', () => {
  assert.notDeepEqual(verdict('pkill -f chrome', []), []);
  assert.deepEqual(verdict('pkill -f qa-fixture-server.js', []), []);
  assert.deepEqual(verdict('kill 104', []), []);
});

test('the message tells the agent what to do instead', () => {
  const message = guard.blockMessage(verdict('pkill -f chrome'), ['MAIN']);
  assert.match(message, /gate MAIN is running/);
  assert.match(message, /Close only what you started/);
  assert.match(message, /pkill -f `chrome`/);
});

// --- the hook, end to end ---
const HOOK = path.join(PLUGIN_DIR, 'hooks', 'guard-kill.js');
const fire = (project, command, { tool = 'Bash' } = {}) => {
  const result = runScript(project, HOOK, [], { input: JSON.stringify({ session_id: 's1', cwd: project.root, hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command } }), env: { CLAUDE_PROJECT_DIR: project.root } });
  assert.equal(result.status, 0, 'a hook always exits 0');
  return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput : null;
};

// A stand-in gate: a node process holding the project's MAIN id lock, with one child (its "Chrome").
const startGate = async (project) => {
  const marker = `gate-child-${process.pid}-${Date.now()}`;
  const gate = spawn(process.execPath, ['-e', `const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', process.env.GATE_CHILD_MARKER], { stdio: 'ignore' }); console.log(c.pid); setInterval(() => {}, 1000);`], { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, GATE_CHILD_MARKER: marker } });
  let out = '';
  gate.stdout.on('data', (chunk) => { out += chunk; });
  const childPid = await waitFor(() => Number.parseInt(out, 10) || 0, { what: 'the gate child pid' });
  const locksDir = path.join(project.stateDir, 'locks');
  assert.equal(gateLock.acquire('id-MAIN', { dir: locksDir, pid: gate.pid, info: { task: 'MAIN', target: project.root } }).ok, true);
  const closed = new Promise((resolve) => gate.once('close', resolve));
  const stop = async () => { try { process.kill(childPid, 'SIGKILL'); } catch { /* already gone */ } gate.kill('SIGKILL'); await closed; }; // safe to call twice
  return { gate, childPid, marker, stop };
};

test('the hook refuses a kill of the running gate\'s processes, lets everything else through, and does nothing when no gate runs', async (t) => {
  const project = makeProject();
  assert.equal(fire(project, 'pkill -f chrome'), null, 'no gate is running: not this guard\'s business');
  const running = await startGate(project);
  t.after(running.stop);
  const bystander = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  t.after(() => bystander.kill('SIGKILL'));

  const byName = fire(project, 'pkill -9 -f chrome');
  assert.equal(byName.permissionDecision, 'deny');
  assert.match(byName.permissionDecisionReason, /gate MAIN is running/);
  const byPid = fire(project, `kill -9 ${running.childPid}`);
  assert.equal(byPid.permissionDecision, 'deny');
  assert.match(byPid.permissionDecisionReason, new RegExp(`pid ${running.childPid} belongs to the running gate`));
  assert.equal(fire(project, `pkill -f ${running.marker}`).permissionDecision, 'deny', 'a specific pattern that matches the gate\'s tree');

  assert.equal(fire(project, `kill ${bystander.pid}`), null, 'a pid outside the gate');
  assert.equal(fire(project, 'pkill -f my-own-fixture-server.js'), null);
  assert.equal(fire(project, 'kill $SERVER_PID'), null);
  assert.equal(fire(project, `kill ${running.gate.pid}`), null, 'stopping the gate itself');
  assert.equal(fire(project, 'echo "pkill chrome"'), null);
  assert.equal(fire(project, 'npm test'), null);
  assert.equal(fire(project, 'pkill -f chrome', { tool: 'Read' }), null, 'only Bash');

  const log = fs.readFileSync(path.join(project.stateDir, 'logs', 'kill-guard.log'), 'utf8');
  assert.equal(log.trim().split('\n').length, 3, 'every refusal is logged');
  assert.equal(fs.existsSync(path.join(project.stateDir, 'logs', 'hooks.log')), false, 'no hook error');

  // another project on the same machine has no gate of its own: its sessions are not refused
  assert.equal(fire(makeProject({ config: { port: 6598 } }), 'pkill -f chrome'), null);

  await running.stop();
  assert.equal(fire(project, 'pkill -f chrome'), null, 'the gate ended: the lock is stale');
});

test('the command in hooks.json: no node process for a Bash call without "kill" in it, the same refusal for one with', async (t) => {
  const { spawnSync } = require('child_process');
  const { projectEnv, filterOnlyRoot } = require('./helpers');
  const hooks = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'hooks', 'hooks.json'), 'utf8')).hooks;
  const entry = hooks.PreToolUse.find((hook) => hook.matcher === 'Bash');
  assert.ok(entry, 'PreToolUse has a Bash matcher');
  const project = makeProject();
  const running = await startGate(project);
  t.after(running.stop);
  const viaShell = (command, env = {}, cwd = project.root) => spawnSync('sh', ['-c', entry.hooks[0].command], { cwd: project.root, encoding: 'utf8', timeout: 30000, input: JSON.stringify({ cwd, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }), env: projectEnv(project, { CLAUDE_PLUGIN_ROOT: PLUGIN_DIR, CLAUDE_PROJECT_DIR: project.root, ...env }) });
  const refused = viaShell('pkill -f "chrome" && echo \'it\\\'s done\'');
  assert.equal(refused.status, 0, refused.stderr);
  assert.equal(JSON.parse(refused.stdout).hookSpecificOutput.permissionDecision, 'deny');
  // `fuser -k` has no "kill" in it: the shell filter lets it through to the hook too (0.2.42)
  const byPort = viaShell('fuser -k 3000/tcp');
  assert.equal(JSON.parse(byPort.stdout || '{}').hookSpecificOutput?.permissionDecision, 'deny', byPort.stderr);
  // a plugin root with only the shell filter would make node fail loudly: an ordinary command never gets that far
  const filterOnly = filterOnlyRoot(t);
  assert.match(JSON.parse(viaShell('pkill -f chrome', { CLAUDE_PLUGIN_ROOT: filterOnly }).stdout).hookSpecificOutput.permissionDecisionReason, /could not check this command/);
  // no word of any check of the entry (`npm` is one of the push guard's; a temp folder in the event, the temp warning's)
  const ordinary = viaShell('ls -la', { CLAUDE_PLUGIN_ROOT: filterOnly }, '/project');
  assert.deepEqual([ordinary.status, ordinary.stdout, ordinary.stderr], [0, '', '']);
});

test('a gate that waits for its turn is guarded all the same, and is not called running', async (t) => {
  const project = makeProject();
  const gate = await startGate(project);
  t.after(gate.stop);
  const said = () => fire(project, 'kill -9 -1').permissionDecisionReason;
  assert.match(said(), /gate MAIN is running in this project[^]*the running gate included/);
  fs.writeFileSync(path.join(project.stateDir, 'checks.json'), JSON.stringify({ MAIN: { task: 'MAIN', result: 'running', phase: 'queued' } }));
  assert.match(said(), /gate MAIN is waiting for its turn in this project[^]*the waiting gate included/);
  assert.match(guard.blockMessage(['x'], ['TASK-1', 'MAIN'], ['MAIN']), /: gate TASK-1 is running and gate MAIN is waiting for its turn in this project/);
});

test('gate.killGuard: warn lets the command run with a warning, off does nothing, anything else is a config error', async (t) => {
  const warn = makeProject({ config: { gate: { killGuard: 'warn' } } });
  const warnGate = await startGate(warn);
  t.after(warnGate.stop);
  const warned = fire(warn, 'killall node');
  assert.equal(warned.permissionDecision, undefined);
  assert.match(warned.additionalContext, /^Warning from the AgentDesk kill guard/);

  const off = makeProject({ config: { gate: { killGuard: 'off' } } });
  const offGate = await startGate(off);
  t.after(offGate.stop);
  assert.equal(fire(off, 'killall node'), null);

  const broken = makeProject({ config: { gate: { killGuard: 'maybe' } } });
  assert.equal(fire(broken, 'killall node'), null, 'a broken config never blocks a command');
  const { loadConfig } = require('../plugin/monitor/lib/config');
  assert.throws(() => loadConfig({ cwd: broken.root, env: {} }), /gate\.killGuard/);
});

test('a project without a monitor is left alone', () => {
  const { tmpDir } = require('./helpers');
  const plain = { root: tmpDir('agentdesk-plain-') };
  assert.equal(fire(plain, 'pkill -f chrome'), null);
});

test('the gate itself: a plain kill of verify.js stops it cleanly, SIGKILL is refused because it orphans the test tree (0.2.41)', () => {
  allowed('kill 100');
  allowed('kill -TERM 100');
  for (const command of ['kill -9 100', 'kill -KILL 100', 'kill -SIGKILL 100', 'kill -s KILL 100', 'kill -n 9 100', 'kill -sKILL 100', 'kill -n9 100', 'kill -sigkill 100', 'kill --signal KILL 100', 'kill --signal=9 100', 'bash -c "kill -9 100"']) {
    assert.match(verdict(command).join('\n'), /SIGKILL\) of the gate's verify\.js pid 100/, command);
  }
});

test('(0.2.42) SIGKILL of the gate\'s verify.js by pattern, by group or through a finder is refused; a plain kill of it is not', () => {
  for (const command of [
    'pkill -9 -f verify.js', 'pkill -KILL -f "monitor/verify.js"', 'pkill -SIGKILL -f verify.js', 'pkill --signal KILL -f verify.js', 'pkill --signal=9 -f verify.js',
    'kill -9 -100', 'kill -KILL -- -100', 'kill -9 $(pgrep -f verify.js)', 'pgrep -f verify.js | xargs kill -9', 'kill -s KILL `pgrep -f "monitor/verify"`',
  ]) assert.match(verdict(command).join('\n'), /SIGKILL.*(?:verify\.js|process group 100)/, command);
  // without a process list the pattern is tried against what a gate's command line looks like
  assert.notDeepEqual(verdict('pkill -9 -f verify.js', []), []);
  allowed('pkill -f verify.js');
  allowed('pkill -TERM -f verify.js');
  allowed('kill $(pgrep -f verify.js)');
  allowed('pgrep -f verify.js | xargs kill');
  allowed('kill -- -100'); // SIGTERM to the gate's group: verify.js takes its tree down
  allowed('pkill -9 -f qa-fixture-server.js'); // SIGKILL of the agent's own process
});

test('(0.2.42) a kill by port is refused while a gate runs: the guard cannot see whose port it is', () => {
  for (const command of ['lsof -ti:3000 | xargs kill', 'lsof -t -i :4100 | xargs kill -9', 'kill $(lsof -ti tcp:3000)', 'kill -9 `lsof -t -i:3000`', 'fuser -k 3000/tcp', 'fuser -kn tcp 3000', 'bash -c "lsof -ti:3000 | xargs kill"']) {
    assert.match(verdict(command).join('\n'), /kills by port/, command);
  }
  assert.match(verdict('fuser -k 3000/tcp', []).join('\n'), /kills by port/, 'also without a process list');
  assert.equal(guard.mentionsKill('fuser -k 3000/tcp'), true);
  allowed('lsof -ti:3000'); // looking is not killing
  allowed('fuser 3000/tcp');
  allowed('lsof -p 300 | grep cwd && kill 300');
});

test('(0.2.42) lsof only counts as a kill by port when it prints bare pids (-t): looking at a port and then killing your own pid is allowed', () => {
  allowed('lsof -i :3000; kill 500');
  allowed('lsof -nP -iTCP:3000 -sTCP:LISTEN; kill $PID');
  blocked('lsof -ti:3000 | xargs kill');
  blocked('kill $(lsof -t -i :3000)');
});
