// The workflow that reruns test jobs which got no machine: its shell part against a fake gh, and what keeps it harmless.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmpDir } = require('./helpers');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', file), 'utf8');
const retry = read('retry-mac.yml');
const script = retry.split('        run: |\n')[1].replace(/^ {10}/gm, '');
const noJq = spawnSync('jq', ['--version']).status !== 0 && 'no jq here';

const job = (conclusion, steps) => ({ conclusion, steps: Array.from({ length: steps }, (_, n) => ({ number: n + 1 })) });
const passed = job('success', 8);
const neverRan = job('cancelled', 0);
const failed = job('failure', 8);
const WINDOWS = 'windows-latest, Node lts/*';
const onWindows = (one) => ({ ...one, name: WINDOWS });

// gh answers the two `api` calls from files, with the script's own filters, and writes down each call and a rerun
function run(jobs, { apiError = false, rerunError = false, now = { run_attempt: 1, status: 'completed' } } = {}) {
  const dir = tmpDir('agentdesk-retry-');
  const fake = (name, body) => fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'jobs.json'), JSON.stringify({ jobs }));
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify(now));
  fake('gh', `if [ "$1" = api ]; then
  echo "$2" >> '${dir}/calls'
  ${apiError ? 'echo "gh: HTTP 502" >&2; exit 1' : ':'}
  case "$2" in
    'repos/o/r/actions/runs/7/attempts/1/jobs?per_page=100') file=jobs.json ;;
    repos/o/r/actions/runs/7) file=run.json ;;
    *) exit 2 ;;
  esac
  [ "$3" = --jq ] && exec jq -r "$4" '${dir}'/$file
  exit 2
fi
echo "$*" >> '${dir}/reruns'
${rerunError ? 'echo "gh: HTTP 403" >&2; exit 1' : ''}`);
  fake('sleep', ':');
  // -e is what GitHub gives a run step
  const out = spawnSync('bash', ['-e', '-c', script], { encoding: 'utf8', env: { PATH: `${dir}:${process.env.PATH}`, GH_REPO: 'o/r', RUN_ID: '7', ATTEMPT: '1' } });
  const log = path.join(dir, 'reruns');
  return { status: out.status, stderr: out.stderr, reruns: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim() : '' };
}

test('jobs that never ran are rerun', { skip: noJq }, () => {
  for (const jobs of [[neverRan], [passed, neverRan, neverRan, job('skipped', 0)]]) {
    const out = run(jobs);
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.reruns, 'run rerun 7 --failed');
  }
});

test('a job that ran and did not succeed means no rerun, also beside one that never ran', { skip: noJq }, () => {
  for (const jobs of [[passed, failed], [failed, neverRan], [neverRan, job('cancelled', 3)], [neverRan, job(null, 0)], [job(null, 0)], [neverRan, job('failure', 0)], [passed], []]) {
    const out = run(jobs);
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.reruns, '', JSON.stringify(jobs.map((j) => [j.conclusion, j.steps.length])));
  }
});

test('the optional Windows job is not looked at: red, it does not stop a rerun; alone, it causes none', { skip: noJq }, () => {
  for (const windows of [failed, neverRan, job(null, 3)].map(onWindows)) {
    assert.equal(run([passed, neverRan, windows]).reruns, 'run rerun 7 --failed');
    assert.equal(run([passed, windows]).reruns, '');
    assert.equal(run([failed, neverRan, windows]).reruns, '');
  }
  assert.equal(run([neverRan, { ...failed, name: 'macos-latest, Node lts/*' }]).reruns, '', 'another job that failed still stops it');
});

test('the name the retry leaves out is the name of the optional job in the Tests workflow', () => {
  assert.ok(script.includes(`select(.name != "${WINDOWS}")`));
  assert.match(read('test.yml'), /\n  windows:\n    name: windows-latest, Node lts\/\*\n(?:    .*\n)*?    continue-on-error: true\n/);
});

test('a run that was rerun or is running again after the wait is left alone', { skip: noJq }, () => {
  for (const now of [{ run_attempt: 2, status: 'completed' }, { run_attempt: 1, status: 'in_progress' }, { run_attempt: 2, status: 'queued' }]) {
    const out = run([neverRan], { now });
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.reruns, '', JSON.stringify(now));
  }
});

test('an error of gh fails the step', { skip: noJq }, () => {
  const api = run([neverRan], { apiError: true });
  assert.notEqual(api.status, 0);
  assert.equal(api.reruns, '');
  assert.match(api.stderr, /HTTP 502/);
  assert.notEqual(run([neverRan], { rerunError: true }).status, 0);
});

test('the retry workflow starts only for a failed push run on main, at most twice, and may write to Actions only', () => {
  assert.ok(retry.includes("\n    if: github.event.workflow_run.event == 'push' && github.event.workflow_run.conclusion == 'failure' && github.event.workflow_run.run_attempt < 3\n"));
  assert.ok(retry.includes('\non:\n  workflow_run:\n    workflows: [Tests]\n    types: [completed]\n    branches: [main]\n\npermissions:\n  actions: write\n\njobs:\n'));
  assert.equal(retry.match(/permissions:/g).length, 1);
  assert.ok(retry.includes('ATTEMPT: ${{ github.event.workflow_run.run_attempt }}\n'));
});

test('the retry workflow runs no code of the repository or of others, and its script takes values through env only', () => {
  assert.doesNotMatch(retry, /uses:|pull_request:|secrets\.|continue-on-error/);
  assert.doesNotMatch(script, /\$\{\{/);
});

test('each push to main has a concurrency group of its own, so a rerun cannot cancel a newer run; a pull request keeps one group', () => {
  assert.ok(read('test.yml').includes("\nconcurrency:\n  group: tests-${{ github.event_name == 'push' && github.sha || github.ref }}\n  cancel-in-progress: true\n"));
});
