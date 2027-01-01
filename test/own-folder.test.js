// The state folder comes with a repository that somebody else may have written: a link in it must not make the monitor delete, empty or
// rewrite another file of the project, and nothing in it may stop the shell hook that runs at every tool call.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { PLUGIN_DIR, makeProject, projectEnv, tmpDir } = require('./helpers');
const { loadConfig } = require('../plugin/monitor/lib/config');
const { pruneBeats, openBeat, addBeat, readBeat } = require('../plugin/monitor/lib/agent-beat');
const { pruneAsked } = require('../plugin/monitor/lib/asked-question');
const { compressOldLogs } = require('../plugin/monitor/lib/archive-state');
const { plainName } = require('../plugin/monitor/lib/plain-name');

const OLD = new Date(Date.now() - 60 * 24 * 3600 * 1000);
const write = (file, text = 'mine\n') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); fs.utimesSync(file, OLD, OLD); };
const link = (project, name, to) => { const at = path.join(project.root, name); fs.rmSync(at, { recursive: true, force: true }); fs.mkdirSync(path.dirname(at), { recursive: true }); fs.symlinkSync(to, at); };
const pruneAll = ({ root, stateDir }) => { pruneBeats(stateDir, () => false, { root }); pruneAsked(stateDir, { root }); compressOldLogs(stateDir, { root }); };

test('a linked folder, or one above it, loses no file, whatever the names in it', () => {
  // the names the monitor itself uses, so that only the folder tells them apart
  const NAMES = ['HEAD', 'config', 'agent1.log', 'agent1.wake', 'session1.json', 'TASK-1.log'];
  for (const [name, to, victims] of [
    ['.monitor/state/run/agents', '../../../src', 'src'], ['.monitor/state/run/asked', '../../../src', 'src'], ['.monitor/state/logs', '../../src', 'src'],
    ['.monitor/state/run', '../../src', 'src/agents'], ['.monitor/state/run', '../../src', 'src/asked'],
    ['.monitor/state', '../src', 'src/run/agents'], ['.monitor/state', '../src', 'src/logs'], ['.monitor', 'src', 'src/state/run/asked'], ['.monitor', 'src', 'src/state/logs'],
  ]) {
    const project = makeProject();
    const dir = path.join(project.root, victims);
    for (const file of NAMES) write(path.join(dir, file), 'gate lane: mine\n');
    link(project, name, to);
    pruneAll(project);
    assert.deepEqual(fs.readdirSync(dir).sort(), [...NAMES].sort(), `${name} -> ${to}: ${victims}`);
  }
});

test('in its own folders the monitor removes only old plain files with names of its own', () => {
  const project = makeProject();
  const at = (...parts) => path.join(project.stateDir, ...parts);
  for (const name of ['a1.log', 'a1.wake', 'a1.unsure', 'a1.listed', 'HEAD', 'notes.md', 'a b.log']) write(at('run', 'agents', name));
  for (const name of ['s1.json', 's1.json.0a1b2c3d.tmp', 'package.lock']) write(at('run', 'asked', name));
  write(path.join(project.root, 'src.js'));
  fs.symlinkSync('../../../../src.js', at('run', 'agents', 'a2.log'));
  write(at('logs', 'app.log'), 'a log of the project itself\n'); write(at('logs', 'TASK-1.log'), 'gate lane: full (npm test)\n');
  pruneAll(project);
  assert.deepEqual(fs.readdirSync(at('run', 'agents')).sort(), ['HEAD', 'a b.log', 'a2.log', 'notes.md']);
  assert.deepEqual(fs.readdirSync(at('run', 'asked')), ['package.lock']);
  assert.deepEqual(fs.readdirSync(at('logs')).sort(), ['TASK-1.log.gz', 'app.log']);
  // the project itself may lie behind a link
  const alias = path.join(tmpDir(), 'alias'); fs.symlinkSync(project.root, alias);
  write(at('run', 'agents', 'a3.log'));
  pruneBeats(path.join(alias, '.monitor', 'state'), () => false, { root: alias });
  assert.ok(!fs.existsSync(at('run', 'agents', 'a3.log')));
});

test('a link in the place of a state file is refused although it stays inside the project; a linked folder and a file of the user are not', () => {
  const load = (project) => loadConfig({ cwd: project.root, env: {} });
  for (const name of ['run/server.pid', 'logs/MAIN.log', 'logs/MAIN.log.gz.tmp', 'usage-seen.txt', 'agents.json.prev', 'run/agents/a1.log', 'run/asked/s1.json', 'run/coordinator/s1.now', 'archive/feed-2026-12.jsonl']) {
    for (const to of ['victim.js', 'not-there.js']) {
      const project = makeProject(); write(path.join(project.root, 'victim.js'));
      link(project, `.monitor/state/${name}`, path.join(project.root, to));
      assert.throws(() => load(project), /is a symlink in the place of a file the monitor writes; remove it, and if what it leads to matters/, `${name} -> ${to}`);
    }
  }
  const fine = makeProject(); write(path.join(fine.root, 'victim.md')); fs.mkdirSync(path.join(fine.root, 'data'));
  link(fine, '.monitor/state/latest.md', '../../victim.md'); link(fine, '.monitor/state/archive', '../../data');
  assert.equal(load(fine).stateDir, fine.stateDir);
});

test('the recorder does not write through a link named after an agent', () => {
  const project = makeProject(); const victim = path.join(project.root, 'victim.js'); write(victim);
  for (const name of ['a1.log', 'a1.wake', 'a2.log']) link(project, `.monitor/state/run/agents/${name}`, victim);
  addBeat(project.stateDir, 'a2', '=');
  assert.equal(readBeat(project.stateDir, 'a2'), null);
  openBeat(project.stateDir, 'a1'); addBeat(project.stateDir, 'a1', '=');
  assert.equal(fs.readFileSync(victim, 'utf8'), 'mine\n');
  assert.equal(readBeat(project.stateDir, 'a1').last, '=');
});

// ---- the shell hook, in every shell that can be `sh` here ----
const SHELLS = ['/bin/dash', '/bin/bash'].filter((file) => fs.existsSync(file));
const HOOK = path.join(PLUGIN_DIR, 'hooks', 'on-agent-tool.sh');
const runShell = (shell, args, project, event, env = {}) => {
  const result = spawnSync(shell, args, { cwd: project.root, encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL', input: typeof event === 'string' ? event : JSON.stringify(event), env: projectEnv(project, { CLAUDE_PROJECT_DIR: project.root, CLAUDE_PLUGIN_ROOT: PLUGIN_DIR, ...env }) });
  assert.deepEqual([result.status, result.stderr], [0, '']);
  return result.stdout;
};
// The hook's path goes through the environment, so that no path is part of the command. "exec" starts the same shell (the $0 of the
// command) on the hook, which so has its own path as $0, "start" as $1, and its exit status is the one seen here.
const toolHook = (shell, project, event, env) => runShell(shell, ['-c', 'exec "$0" "$HOOK_FILE" start', shell], project, event, { ...env, HOOK_FILE: HOOK });
// The processor time a script took in this shell, with the programs it started, in ms. Not the time on the clock: that one counts
// the wait for a free processor too, so on a loaded machine it says nothing about the script.
const cpuOf = (shell, script, project, event) => {
  // the hook's path goes through the environment, so that no path is part of the command; "sh" is $0 and "start" the first argument
  const said = runShell(shell, ['-c', `trap times EXIT; ${script}`, 'sh', 'start'], project, event, { HOOK_FILE: HOOK });
  const times = [...said.matchAll(/(\d+)m([\d.]+)s/g)];
  assert.equal(times.length, 4, said);
  return times.reduce((sum, [, minutes, seconds]) => sum + (Number(minutes) * 60 + Number(seconds)) * 1000, 0);
};
const eventOf = (rest = {}) => ({ session_id: 's1', agent_id: 'a1', agent_type: 'general-purpose', hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { content: 'x' }, ...rest });
const BIG = 5 * 1024 * 1024;
// Every tool call waits for the hook, which has 10 seconds. Reading a large event and searching it once for a
// fixed text is the measure, taken in the same run. The hook takes 6 times as much at most; a search that starts again at every place,
// which it must not do, several hundred times.
const ONE_SEARCH = `event=$(cat); case "$event" in *'--row r-'*) ;; esac`;
const MOST_TIMES = 30;

for (const shell of SHELLS) {
  test(`${path.basename(shell)}: a large event, settings file or .git file does not hold a tool call`, () => {
    const project = makeProject(); const trail = path.join(project.stateDir, 'run', 'agents', 'a1.log');
    write(trail, ''); write(trail.replace('.log', '.unsure'), '');
    const most = MOST_TIMES * cpuOf(shell, ONE_SEARCH, project, eventOf({ tool_input: { content: '--row '.repeat(BIG / 6) } }));
    const isQuick = (event, what) => { const took = cpuOf(shell, '. "$HOOK_FILE"', project, event); assert.ok(took < most, `${what}: ${took} ms of processor time, at most ${most}`); };
    const quick = (event, lines, what) => { fs.writeFileSync(trail, ''); isQuick(event, what); assert.equal(fs.readFileSync(trail, 'utf8'), '+ Write \n'.repeat(lines), what); };
    quick(eventOf({ tool_input: { content: '--row '.repeat(BIG / 6) } }), 1, 'a large input');
    quick(eventOf({ tool_input: { content: 'x'.repeat(BIG) } }), 1, 'one long word');
    quick({ session_id: 's1', prompt: '"agent_id":"a1"'.repeat(BIG / 20), ...eventOf() }, 0, 'a large field first'); // no sign, and no other agent's
    quick({ ...eventOf(), agent_id: undefined, tool_input: { content: 'x'.repeat(BIG) } }, 0, 'the main session');
    fs.rmSync(trail);
    fs.writeFileSync(project.configFile, `${'\n'.repeat(BIG)}{}`);
    isQuick(eventOf(), 'a large settings file');
    fs.writeFileSync(path.join(project.root, '.git'), `gitdir: ${'x'.repeat(BIG)}`);
    isQuick(eventOf(), 'a large .git file');
  });

  test(`${path.basename(shell)}: the trail is found where "stateDir" says, "root" counts in the user's own file only, and no link is followed`, () => {
    const project = makeProject({ config: { stateDir: 'data/state' } }); const other = tmpDir();
    const own = path.join(project.root, 'data', 'state', 'run', 'agents', 'a1.log'); const elsewhere = path.join(other, 'data', 'state', 'run', 'agents', 'a1.log');
    write(own, ''); write(elsewhere, '');
    toolHook(shell, project, eventOf(), { AGENTDESK_CONFIG: '', MONITOR_CONFIG: '' });
    assert.equal(fs.readFileSync(own, 'utf8'), '+ Write \n');
    fs.writeFileSync(project.configFile, JSON.stringify({ name: 'x', port: 6999, root: other, stateDir: 'data/state' }, null, 2));
    toolHook(shell, project, eventOf(), { AGENTDESK_CONFIG: '', MONITOR_CONFIG: '' });
    assert.equal(fs.readFileSync(elsewhere, 'utf8'), '');
    toolHook(shell, project, eventOf(), { AGENTDESK_CONFIG: project.configFile });
    assert.equal(fs.readFileSync(elsewhere, 'utf8'), '+ Write \n');
    const victim = path.join(project.root, 'victim.js'); write(victim); fs.rmSync(own); fs.symlinkSync(victim, own);
    toolHook(shell, project, eventOf(), { AGENTDESK_CONFIG: '', MONITOR_CONFIG: '' });
    assert.equal(fs.readFileSync(victim, 'utf8'), 'mine\n');
  });

  test(`${path.basename(shell)}: the trail of an agent in a linked worktree is found from its .git file`, () => {
    const project = makeProject(); const trail = path.join(project.stateDir, 'run', 'agents', 'a1.log'); write(trail, '');
    const worktree = tmpDir(); fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${project.root}/.git/worktrees/w\n`);
    toolHook(shell, { ...project, root: worktree }, eventOf(), { AGENTDESK_CONFIG: '', MONITOR_CONFIG: '' });
    assert.equal(fs.readFileSync(trail, 'utf8'), '+ Write \n');
  });
}

test('the name of a project holds no mark that cannot be seen', () => {
  assert.equal(plainName('a\u202eb\u200b\u2066c\ufeff "d"'), 'a b c d');
});
