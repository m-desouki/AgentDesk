// The cap on open tasks (`agentdesk task new`, hooks/guard-task.js) and the line of the last full gate (lib/phase0-status.js, the page).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');
const { CLI_FILE, MONITOR_DIR, PLUGIN_DIR, makeProject, makeStartedProject, projectEnv, runScript, tmpDir } = require('./helpers');
const { loadConfig } = require('../plugin/monitor/lib/config');
const { LEDGER } = require('../plugin/monitor/lib/merge-guarded');
const { GATE_LEDGER, lastPassOf, phase0Of } = require('../plugin/monitor/lib/phase0-status');
const { createsTask } = require('../plugin/monitor/lib/task-create-guard');
const i18n = require('../plugin/monitor/i18n');

const PASSED = 'a'.repeat(40);
const taskFile = (n, status) => [`backlog/tasks/task-${n} - t.md`, `---\nid: TASK-${n}\ntitle: t\nstatus: ${status}\n---\n`];
// `open` open tasks, and two that are done
const tasksOf = (open) => Object.fromEntries([...Array.from({ length: open }, (_, at) => taskFile(at + 1, at % 2 ? 'To Do' : 'In Progress')), taskFile(901, 'Done'), taskFile(902, 'Done')]);
const configOf = (project) => loadConfig({ cwd: project.root, env: {} });
const writeLedger = (project, lines) => {
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, GATE_LEDGER), lines.map((line) => `${typeof line === 'string' ? line : JSON.stringify(line)}\n`).join(''));
};

// `agentdesk task …` with a stand-in for the backlog CLI that writes down its arguments, one on a line.
const runTask = (project, args) => {
  const bin = tmpDir('phase0-bin-');
  const calls = path.join(bin, 'calls');
  fs.writeFileSync(path.join(bin, 'backlog'), '#!/bin/sh\nprintf \'%s\\n\' "$@" > "$PHASE0_CALLS"\necho "Created task"\n', { mode: 0o755 });
  const out = runScript(project, CLI_FILE, ['task', ...args], { env: { PATH: `${bin}${path.delimiter}${process.env.PATH}`, PHASE0_CALLS: calls } });
  return { ...out, called: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trimEnd().split('\n') : null };
};

const CAPPED = { taskCap: { open: 12 } };

test('task new: with a cap of 12, created at 11 open tasks, refused with the count at 12', () => {
  const below = runTask(makeProject({ config: CAPPED, files: tasksOf(11) }), ['new', 'A title', '-d', 'why']);
  assert.equal(below.status, 0, below.stderr);
  assert.deepEqual(below.called, ['task', 'create', 'A title', '-d', 'why']);
  const full = runTask(makeProject({ config: CAPPED, files: tasksOf(12) }), ['new', 'A title']);
  assert.equal(full.status, 1);
  assert.match(full.stderr, /12 tasks are open and the cap is 12/);
  assert.equal(full.called, null);
});

test('task new: without a cap in the config, nothing is refused', () => {
  for (const config of [{}, { taskCap: { running: 2 } }]) {
    const out = runTask(makeProject({ config, files: tasksOf(40) }), ['new', 'A title']);
    assert.equal(out.status, 0, out.stderr);
    assert.deepEqual(out.called, ['task', 'create', 'A title']);
  }
});

test('task new: the cap comes from the config; wrong arguments end with 2', () => {
  const project = makeProject({ config: { taskCap: { open: 2 } }, files: tasksOf(2) });
  assert.match(runTask(project, ['new', 'x']).stderr, /the cap is 2 /);
  for (const args of [[], ['new'], ['new', ' '], ['new', '-d', 'x'], ['old', 'x']]) {
    const out = runTask(project, args);
    assert.deepEqual([out.status, out.called], [2, null], args.join(' '));
    assert.match(out.stderr, /usage: .* task new "title"/);
  }
});

test('taskCap: the defaults, one key alone, and what is refused', () => {
  const capOf = (taskCap) => configOf(makeProject({ config: { taskCap } })).taskCap;
  assert.deepEqual(capOf(undefined), { open: null, running: 3 });
  assert.deepEqual(capOf({ running: 2 }), { open: null, running: 2 });
  assert.deepEqual(capOf({ open: 5 }), { open: 5, running: 3 });
  for (const wrong of [7, null, [], { open: 0 }, { open: '12' }, { running: 1.5 }]) assert.throws(() => capOf(wrong), /"taskCap/, JSON.stringify(wrong));
});

test('which commands create a task directly', () => {
  for (const command of ['backlog task create "x"', 'cd a && backlog task create x -d y', 'FOO=1 backlog tasks create x', 'npx -y backlog.md task create x', 'sh -c "backlog task create x"', 'echo "$(backlog task create x)"']) assert.equal(createsTask(command), true, command);
  for (const command of ['backlog task edit 3 -s Done', 'backlog task create x --draft', 'backlog draft create x', 'backlog task create --help', 'echo "backlog task create x"', 'git commit -m "backlog task create"', 'node cli/agentdesk.js task new "backlog task create"']) assert.equal(createsTask(command), false, command);
});

test('the hook refuses a direct create from the coordinator session and from a subagent, and names the command', () => {
  const fire = (project, more = {}, command = 'backlog task create "x"') => {
    const out = spawnSync('sh', [path.join(PLUGIN_DIR, 'hooks', 'on-bash.sh'), 'task'], {
      cwd: project.root, encoding: 'utf8', timeout: 30000, env: projectEnv(project, { CLAUDE_PROJECT_DIR: project.root, CLAUDE_PLUGIN_ROOT: PLUGIN_DIR }),
      input: JSON.stringify({ session_id: 's1', cwd: project.root, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, ...more }),
    });
    assert.equal(out.status, 0, out.stderr);
    return out.stdout ? JSON.parse(out.stdout).hookSpecificOutput : null;
  };
  const project = makeStartedProject({ config: CAPPED });
  for (const more of [{}, { agent_id: 'a1' }]) {
    const said = fire(project, more);
    assert.equal(said?.permissionDecision, 'deny');
    assert.match(said.permissionDecisionReason, /task new "title"/);
  }
  assert.equal(fire(project, {}, 'backlog task list'), null);
  assert.equal(fire(makeProject({ config: CAPPED })), null, 'the monitor was never started here');
  for (const more of [{}, { agent_id: 'a1' }]) assert.equal(fire(makeStartedProject(), more), null, 'no cap is set');
});

test('the last pass is read from the ledger: not a failure, not a broken line', () => {
  assert.equal(GATE_LEDGER, LEDGER, 'the file lib/merge-guarded.js writes');
  const project = makeProject({ files: tasksOf(3) });
  assert.equal(lastPassOf(project.stateDir), null);
  const at = '2026-01-02T03:04:05.000Z';
  writeLedger(project, [{ commit: 'b'.repeat(40), result: 'pass', at: '2026-01-01T00:00:00.000Z' }, { commit: PASSED, result: 'pass', at }, { commit: 'c'.repeat(40), result: 'fail', at }, '{"commit":"dd']);
  assert.deepEqual(phase0Of(configOf(project)), { gate: { commit: PASSED, at }, open: 3, cap: null });
});

test('status prints the line, in both languages, also before the first pass', () => {
  for (const [language, cap] of [['ar', 12], ['en', 12], ['ar', null], ['en', null]]) {
    const project = makeProject({ config: cap ? { language, taskCap: { open: cap } } : { language }, files: tasksOf(3) });
    const status = () => runScript(project, 'control.js', ['status']).stdout;
    const tasks = i18n.translate(language, cap ? 'phase0.tasks' : 'phase0.tasksNoCap', { n: 3, cap });
    assert.ok(status().includes(`${i18n.translate(language, 'phase0.noGate')} · ${tasks}`));
    writeLedger(project, [{ commit: PASSED, result: 'pass', at: new Date(2026, 0, 2, 3, 4).toISOString() }]);
    assert.ok(status().includes(`${i18n.translate(language, 'phase0.gate', { commit: PASSED.slice(0, 12), time: '2026-01-02 03:04' })} · ${tasks}`));
  }
});

test('the page script adds the line once; a second run changes nothing', () => {
  const copy = path.join(tmpDir('phase0-page-'), 'index.html');
  fs.copyFileSync(path.join(MONITOR_DIR, 'index.html'), copy);
  const run = () => spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'phase0-status-line.js'), copy], { encoding: 'utf8' });
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  const page = fs.readFileSync(copy, 'utf8');
  for (const part of ['<div id="phase0line" hidden></div>', '  renderPhase0(s.phase0);\n', 'const renderPhase0 = (line) => {']) assert.equal(page.split(part).length, 2, part);
  const second = run();
  assert.deepEqual([second.status, second.stdout], [0, 'already there\n']);
  assert.equal(fs.readFileSync(copy, 'utf8'), page);

  // the added code, run with stand-ins for what the page gives it
  const code = page.slice(page.indexOf("let phase0Painted = '';"), page.indexOf('const renderState = (s) => {'));
  const box = { hidden: true, innerHTML: '' };
  const context = { $: () => box, tx: (key, vars) => i18n.translate('en', key, vars), esc: String, num: String, ico: () => '', clockOf: () => '03:04' };
  vm.runInNewContext(`${code}\nthis.draw = renderPhase0;`, context);
  context.draw({ gate: { commit: PASSED, at: new Date(2026, 0, 2, 3, 4).toISOString() }, open: 5, cap: 12 });
  assert.equal(box.hidden, false);
  assert.equal(box.innerHTML.replace(/<[^>]*>/g, ''), `${i18n.translate('en', 'phase0.gate', { commit: PASSED.slice(0, 12), time: '2026-01-02 03:04' })}·${i18n.translate('en', 'phase0.tasks', { n: 5, cap: 12 })}`);
  context.draw({ gate: null, open: 5, cap: null });
  assert.equal(box.innerHTML.replace(/<[^>]*>/g, ''), `${i18n.translate('en', 'phase0.noGate')}·${i18n.translate('en', 'phase0.tasksNoCap', { n: 5 })}`);
  context.draw(undefined);
  assert.equal(box.hidden, true);
});
