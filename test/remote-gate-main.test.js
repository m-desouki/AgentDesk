// With gate.remote on, the MAIN gate stays off this computer: `gate MAIN` asks the runner, and a merge that already passed a full gate
// is not offered a MAIN gate again (gate-ledger.jsonl, server.js buildPipeline).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { execFileSync, spawnSync } = require('child_process');
const { git, makeProject, startScript, runScript, waitFor, freshPort, readJson } = require('./helpers');
const { loadConfig } = require('../plugin/monitor/lib/config');
const remote = require('../plugin/monitor/lib/remote-gate');
const { buildSnapshot } = require('../plugin/monitor/lib/scheduler/inputs');

const RUNNER = 'agentdesk-gate@gate.example.invalid';
const LOG = 'TAP version 13\nok 1 - a\n# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n';
const NO_KEYGEN = spawnSync('ssh-keygen', ['-Y', 'help'], { encoding: 'utf8', windowsHide: true }).error ? 'no ssh-keygen here' : false;

// the full lane writes a line to $RAN_FILE, wherever it runs
const remoteProject = () => makeProject({ withGit: true, config: { gate: { lanes: { full: { command: 'echo ran >> "$RAN_FILE"' } }, remote: { enabled: true, host: 'gate.example.invalid', macLane: 'true', recheckOneIn: 0 } } } });

const signedRunner = (project) => {
  const keys = path.join(project.stateDir, 'remote-gate');
  fs.mkdirSync(keys, { recursive: true });
  const key = path.join(keys, 'runner');
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key], { windowsHide: true });
  fs.writeFileSync(path.join(keys, 'allowed_signers'), `${RUNNER} namespaces="agentdesk-gate" ${fs.readFileSync(`${key}.pub`, 'utf8').split(' ').slice(0, 2).join(' ')}\n`);
  return async ({ commit, nonce }) => {
    const record = { v: 1, runner: RUNNER, commit, tree: git(project.root, 'rev-parse', `${commit}^{tree}`), nonce, result: 'pass', exitStatus: 0,
      counts: { tests: 1, pass: 1, fail: 0, cancelled: 0, skipped: 0 }, skipped: [], failed: [],
      logSha256: crypto.createHash('sha256').update(LOG).digest('hex'), imageDigest: `sha256:${'a'.repeat(64)}` };
    const text = `${JSON.stringify(record)}\n`;
    const file = path.join(keys, `record-${nonce}`);
    fs.writeFileSync(file, text);
    execFileSync('ssh-keygen', ['-Y', 'sign', '-q', '-f', key, '-n', 'agentdesk-gate', file], { stdio: 'ignore', windowsHide: true });
    const signature = fs.readFileSync(`${file}.sig`, 'utf8').trimEnd();
    return { status: 0, stderr: '', stdout: `AGENTDESK-GATE-RECORD\n${text.trimEnd()}\nAGENTDESK-GATE-SIGNATURE\n${signature}\nAGENTDESK-GATE-LOG\n${zlib.gzipSync(LOG).toString('base64')}\nAGENTDESK-GATE-END\n` };
  };
};

test('the remote MAIN gate tests the commit at HEAD on the runner and records it as MAIN, without the uncommitted files', { skip: NO_KEYGEN }, async () => {
  const project = remoteProject();
  const config = loadConfig({ cwd: project.root, env: {} });
  const head = git(project.root, 'rev-parse', 'HEAD').trim();
  fs.writeFileSync(path.join(project.root, 'loose.txt'), 'x');
  const lines = [];
  const result = await remote.runRemoteMain({ config, target: project.root, print: (line) => lines.push(line) }, { transport: signedRunner(project) });
  assert.equal(result, 'pass', lines.join('\n'));
  const check = readJson(path.join(project.stateDir, 'checks.json')).MAIN;
  assert.deepEqual([check.result, check.lane, check.commit, check.macLane], ['passed', 'remote', head, 'pass']);
  assert.match(lines.join('\n'), /uncommitted or untracked files are not sent/);
  assert.equal(git(project.root, 'worktree', 'list').trim().split('\n').length, 1, 'the temporary worktree is gone');
});

test('gate MAIN with a runner that gives no answer fails, says so, and runs nothing on this computer', { skip: process.platform === 'win32' && 'a shell script stands in for ssh' }, () => {
  const project = remoteProject();
  const bin = path.join(project.stateDir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'ssh'), '#!/bin/sh\necho "Permission denied (publickey)." >&2\nexit 255\n', { mode: 0o755 });
  const ran = path.join(project.stateDir, 'ran');
  const run = runScript(project, 'verify.js', ['MAIN', '--events-only'], { env: { PATH: `${bin}${path.delimiter}${process.env.PATH}`, RAN_FILE: ran } });
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /nothing was run on this computer in its place/);
  assert.match(run.stdout, /^GATE-STEP started remote gate\nGATE-DONE failed [\d.]+\n$/);
  assert.equal(fs.existsSync(ran), false);
  assert.equal(readJson(path.join(project.stateDir, 'checks.json')).MAIN.result, 'stopped');
});

test('a distrusted runner: gate MAIN runs here once, asks no runner and says where it ran', { skip: process.platform === 'win32' && 'a shell script stands in for ssh' }, () => {
  const project = remoteProject();
  const bin = path.join(project.stateDir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'remote-gate-distrust.json'), JSON.stringify({ why: 'test' }));
  fs.writeFileSync(path.join(bin, 'ssh'), '#!/bin/sh\necho SSH-CALLED >&2\nexit 255\n', { mode: 0o755 });
  const ran = path.join(project.stateDir, 'ran');
  const run = runScript(project, 'verify.js', ['MAIN', '--events-only'], { env: { PATH: `${bin}${path.delimiter}${process.env.PATH}`, RAN_FILE: ran } });
  assert.equal(run.status, 0, run.stderr);
  assert.doesNotMatch(run.stderr, /SSH-CALLED/);
  assert.equal(fs.readFileSync(ran, 'utf8'), 'ran\n');
  assert.match(run.stderr, /passed \(ran on this computer/);
  assert.match(run.stdout, /^GATE-STEP started remote gate\nGATE-DONE passed [\d.]+\n$/);
  assert.equal(git(project.root, 'worktree', 'list').trim().split('\n').length, 1);
});

const taskFile = '---\nid: TASK-7\ntitle: Work 7\nstatus: In Progress\ncreated_date: \'2026-11-19T10:00:00Z\'\nlabels: []\n---\n\n## Description\n\nwork\n';

// The pipeline row of TASK-7, merged into main, once the ledger line of `entryOf` is written.
const rowFor = async (t, entryOf, mainOf) => {
  const port = freshPort();
  const project = makeProject({ withGit: true, config: { port }, files: { 'backlog/tasks/task-7 - Work-7.md': taskFile } });
  git(project.root, 'checkout', '-q', '-b', 'task-7');
  git(project.root, 'commit', '-q', '--allow-empty', '-m', 'TASK-7 work');
  git(project.root, 'checkout', '-q', 'main');
  git(project.root, 'merge', '-q', '--no-ff', '-m', 'Merge TASK-7: branch task-7', 'task-7');
  const merge = git(project.root, 'rev-parse', 'HEAD').trim();
  git(project.root, 'commit', '-q', '--allow-empty', '-m', 'notes after the merge');
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'gate-ledger.jsonl'), `${JSON.stringify({ task: 'TASK-7', at: new Date().toISOString(), ...entryOf(merge) })}\n`);
  fs.writeFileSync(path.join(project.stateDir, 'checks.json'), JSON.stringify({ 'TASK-7': { task: 'TASK-7', result: 'passed', lane: 'remote', finishedAt: new Date().toISOString(), commit: merge }, ...(mainOf ? { MAIN: { task: 'MAIN', commit: git(project.root, 'rev-parse', '--short', 'HEAD').trim(), ...mainOf() } } : {}) }));
  const server = startScript(project, 'server.js', []);
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  let row = null;
  await waitFor(async () => {
    try { row = (await (await fetch(`http://127.0.0.1:${port}/api/state`)).json()).pipeline.rows.find((r) => r.id === 'TASK-7') || null; } catch { return false; }
    return row;
  }, { what: 'the row of the task', timeoutMs: 30000 });
  return { row, merge };
};

test('a merge that passed its full gate is past the MAIN gate, also when main has moved on since', async (t) => {
  const { row, merge } = await rowFor(t, (sha) => ({ commit: sha, result: 'pass', lane: 'remote' }));
  assert.deepEqual([row.step, row.state, row.gatedCommit], [5, 'wait', merge.slice(0, 8)]);
});

test('a failed line, or a pass on the «fails on main too» exception, leaves the MAIN gate to run', async (t) => {
  const failed = await rowFor(t, (sha) => ({ commit: sha, result: 'fail' }));
  assert.deepEqual([failed.row.step, failed.row.state], [4, 'wait']);
  const excepted = await rowFor(t, (sha) => ({ commit: sha, result: 'pass', fullGate: 'fail' }));
  assert.deepEqual([excepted.row.step, excepted.row.state], [4, 'wait']);
});

test('a MAIN gate that failed after the pass is shown as failed, one that failed before it is passed over', async (t) => {
  const passed = (sha) => ({ commit: sha, result: 'pass' });
  const after = await rowFor(t, passed, () => ({ result: 'failed', finishedAt: new Date(Date.now() + 30000).toISOString() }));
  assert.deepEqual([after.row.step, after.row.state, after.row.gatedCommit], [4, 'fail', undefined]);
  const before = await rowFor(t, passed, () => ({ result: 'failed', finishedAt: new Date(Date.now() - 30000).toISOString() }));
  assert.deepEqual([before.row.step, before.row.state], [5, 'wait']);
});

test('the deploy names the commit the merge gate passed, not an older MAIN record', () => {
  const now = Date.now();
  const snapshot = buildSnapshot({
    tasks: [{ id: 'TASK-7', title: 'w', status: 'In Progress', labels: [], dependencies: [] }],
    pipeline: { rows: [{ id: 'TASK-7', step: 5, state: 'wait', since: new Date(now).toISOString(), commit: 'bbbbbbb', gatedCommit: 'cccccccc' }] },
  }, { now, checks: { MAIN: { result: 'passed', commit: 'aaaaaaaa' } } });
  assert.deepEqual(snapshot.items.map((item) => [item.action, item.commit]), [['deploy', 'cccccccc']]);
});
