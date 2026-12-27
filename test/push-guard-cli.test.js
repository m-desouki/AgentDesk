// agentdesk push-guard (monitor/push-guard.js, lib/owner-terminal.js): the owner sets the push guard's mode in a terminal of their own;
// Claude Code and its agents are refused. Every write goes to a home folder of the test (AGENTDESK_HOME), never the account's own.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { CLI_FILE, makeProject, projectEnv, tmpDir } = require('./helpers');
const { agentRunsThis, isClaude, AGENT_VARIABLES } = require('../plugin/monitor/lib/owner-terminal');
const { pushGuard } = require('../plugin/monitor/push-guard');
const { settingsFile, readWorkSettings, changeWorkSettings } = require('../plugin/monitor/lib/work-settings');
const { toolProblem } = require('../plugin/monitor/lib/platform');

const ownerEnv = (extra = {}) => {
  const env = { ...process.env, ...extra };
  for (const name of [...AGENT_VARIABLES, 'CLAUDE_PID']) if (!(name in extra)) delete env[name];
  return env;
};
// A terminal's line of parents: node (this command) <- zsh <- login <- Terminal <- launchd.
const TERMINAL = [
  { pid: 40, ppid: 30, name: 'node', command: 'node /x/cli/agentdesk.js push-guard block' },
  { pid: 30, ppid: 20, name: 'zsh', command: '-zsh' },
  { pid: 20, ppid: 10, name: 'login', command: 'login -pf owner' },
  { pid: 10, ppid: 1, name: 'Terminal', command: '/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal' },
  { pid: 1, ppid: 0, name: 'launchd', command: '/sbin/launchd' },
];
const underClaude = (claude) => [TERMINAL[0], { ...TERMINAL[1], ppid: 25 }, { pid: 25, ppid: 20, ...claude }, ...TERMINAL.slice(2)];

const run = (project, args, options = {}) => {
  const said = [];
  const warned = [];
  const status = pushGuard({ args, config: { root: project.root, name: 'temp' }, env: ownerEnv(), isTTY: true, ppid: 40, listProcesses: () => TERMINAL, say: (line) => said.push(line), warn: (line) => warned.push(line), ...options });
  return { status, out: said.join('\n'), err: warned.join('\n') };
};

test('owner terminal: each variable of Claude Code refuses, and so does a claude process above', () => {
  assert.equal(agentRunsThis({ env: ownerEnv(), ppid: 40, listProcesses: () => TERMINAL }), '');
  for (const name of AGENT_VARIABLES) {
    let asked = false;
    const why = agentRunsThis({ env: ownerEnv({ [name]: 'x' }), ppid: 40, listProcesses: () => { asked = true; return TERMINAL; } });
    assert.match(why, new RegExp(`^${name} is set`), name);
    assert.equal(asked, false, `${name}: no ps when a variable already refuses`);
  }
  const claudes = [
    { name: 'claude', command: '/Users/o/.local/bin/claude --resume' },
    { name: 'claude', command: '/Users/o/Library/Application Support/Claude/claude-code/claude.app/Contents/MacOS/claude --args-from-env' },
    { name: 'node', command: 'node /usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js' },
    { name: '2.1.358', command: 'claude' },
  ];
  for (const claude of claudes) {
    assert.ok(isClaude(claude), claude.command);
    assert.equal(agentRunsThis({ env: ownerEnv(), ppid: 40, listProcesses: () => underClaude(claude) }), 'a claude process (pid 25) runs this', claude.command);
  }
  for (const other of [{ name: 'Claude', command: '/Applications/Claude.app/Contents/MacOS/Claude' }, { name: 'vim', command: 'vim notes/claude.md' }]) assert.equal(isClaude(other), false, other.command);
});

test('owner terminal: processes that cannot be seen, or a line of parents that breaks, refuse', () => {
  assert.match(agentRunsThis({ env: ownerEnv(), ppid: 40, listProcesses: () => [] }), /could not be read \(a command sandbox hides them, or the computer is too busy .*\. Run it again$/);
  assert.match(agentRunsThis({ env: ownerEnv(), ppid: 40, listProcesses: () => TERMINAL.filter((one) => one.pid !== 20) }), /cannot all be seen/);
  const loop = TERMINAL.map((one) => (one.pid === 10 ? { ...one, ppid: 30 } : one));
  assert.match(agentRunsThis({ env: ownerEnv(), ppid: 40, listProcesses: () => loop }), /cannot all be seen/);
});

test('push-guard: prints the mode, sets block through the page\'s file, and leaves the other settings as they were', () => {
  const project = makeProject();
  const env = ownerEnv();
  assert.match(run(project, []).out, /^Push guard of "temp": warn \(the default\)\. The push guard warns/);
  assert.equal(fs.existsSync(settingsFile(project.root, env)), false, 'printing writes nothing');
  changeWorkSettings(project.root, { parallel: true }, env);
  changeWorkSettings(project.root, { agents: 7 }, env);
  changeWorkSettings(project.root, { paused: true }, env);
  const file = settingsFile(project.root, env);
  const before = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.match(run(project, []).out, /^Push guard of "temp": warn \(the default\)\./, 'other settings saved: the guard is still the default');

  const set = run(project, ['block']);
  assert.equal(set.status, 0, set.err);
  assert.equal(set.out, 'Push guard of "temp": warn -> block. The push guard blocks: a push or publish without the owner\'s typed word in that turn is refused. The page shows it.');
  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual({ ...after, at: '' }, { ...before, pushGuard: 'block', at: '' });
  assert.equal(after.isLimit, true);
  assert.deepEqual(readWorkSettings(project.root, env), { parallel: true, agents: 7, paused: true, pushGuard: 'block', isSet: true });
  assert.match(run(project, []).out, /^Push guard of "temp": block \(set on the page or with this command\)\./);

  assert.deepEqual(run(project, ['block']), { status: 0, out: 'Push guard of "temp" is already block. Nothing was changed.', err: '' });
  assert.equal(run(project, ['off']).status, 0);
  assert.equal(readWorkSettings(project.root, env).pushGuard, 'off');
  assert.match(run(project, []).out, /: off \(set on the page or with this command\)\./);
  assert.equal(run(project, ['warn']).status, 0);
  assert.match(run(project, []).out, /: warn \(the default\)\./);
  assert.deepEqual(readWorkSettings(project.root, env), { parallel: true, agents: 7, paused: true, pushGuard: 'warn', isSet: true });
});

test('push-guard: a wrong value, an agent, or an input that is not a terminal changes nothing', () => {
  const project = makeProject();
  const file = settingsFile(project.root, ownerEnv());
  for (const args of [['BLOCK'], ['on'], ['block', 'now'], ['']]) {
    const wrong = run(project, args);
    assert.equal(wrong.status, 2, args.join(' '));
    assert.match(wrong.err, /^usage: node ".*agentdesk\.js" push-guard \[warn\|block\|off\]/);
  }
  for (const name of AGENT_VARIABLES) {
    const refused = run(project, ['block'], { env: ownerEnv({ [name]: '1' }) });
    assert.equal(refused.status, 1, name);
    assert.match(refused.err, new RegExp(`^push-guard: refused, ${name} is set: Claude Code or one of its agents runs this\\. Nothing was changed\\.\\nOnly the owner chooses the push guard\\. Run it in your own terminal, not in Claude Code:\\n  node ".*agentdesk\\.js" push-guard block$`));
  }
  assert.match(run(project, ['block'], { listProcesses: () => underClaude({ name: 'claude', command: 'claude' }) }).err, /refused, a claude process \(pid 25\) runs this/);
  assert.match(run(project, ['block'], { listProcesses: () => [] }).err, /refused, the processes above this one could not be read/);
  const piped = run(project, ['block'], { isTTY: false });
  assert.equal(piped.status, 1);
  assert.match(piped.err, /^push-guard: refused, its input is not a terminal\. Nothing was changed\./);
  assert.equal(fs.existsSync(file), false);
  assert.equal(run(project, [], { env: ownerEnv({ CLAUDECODE: '1' }), isTTY: false }).status, 0, 'anyone may print the mode');
});

test('push-guard through the CLI: refused under each variable of Claude Code and under a claude process, nothing written', async () => {
  const project = makeProject();
  const env = (extra = {}) => {
    const clean = projectEnv(project);
    for (const name of [...AGENT_VARIABLES, 'CLAUDE_PID']) delete clean[name];
    return { ...clean, ...extra };
  };
  const cli = (args, extra) => spawnSync(process.execPath, [CLI_FILE, 'push-guard', ...args], { cwd: project.root, env: env(extra), encoding: 'utf8', input: '', timeout: 30000 });
  for (const name of AGENT_VARIABLES) {
    const refused = cli(['block'], { [name]: 'x' });
    assert.equal(refused.status, 1, `${name}: ${refused.stderr}`);
    assert.match(refused.stderr, new RegExp(`refused, ${name} is set`));
  }
  assert.equal(cli(['loud']).status, 2);
  const printed = cli([], { CLAUDECODE: '1' });
  assert.equal(printed.status, 0, printed.stderr);
  assert.match(printed.stdout, /^Push guard of "temp": warn \(the default\)/);

  // A program named claude above the command, without any of the variables.
  const claude = path.join(tmpDir(), 'claude');
  fs.symlinkSync(process.execPath, claude);
  const child = spawn(claude, [CLI_FILE, 'push-guard', 'block'], { cwd: project.root, env: env(), stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const status = await new Promise((resolve) => child.on('close', resolve));
  assert.equal(status, 1, stderr);
  if (toolProblem('ps')) assert.match(stderr, /refused, the processes above this one could not be read/);
  else assert.match(stderr, new RegExp(`refused, a claude process \\(pid ${child.pid}\\) runs this`));
  assert.equal(fs.existsSync(settingsFile(project.root, env())), false);
});
