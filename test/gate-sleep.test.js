// A gate the computer slept through (lib/gate-safety.js sleepWatch, verify.js): not a pass, not a code failure.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeProject, runScript, readJson } = require('./helpers');
const safety = require('../plugin/monitor/lib/gate-safety');

test('sleepWatch: only a jump of more than 20 s beyond the sample interval is a sleep, and sleeps add up', () => {
  let clock = 1000;
  const watch = safety.sleepWatch({ now: () => clock, sampleMs: 3000 });
  for (const step of [3000, 3100, 22000, 500]) { clock += step; watch.sample(); }
  assert.equal(watch.sleptMs(), 0, 'timer jitter and a busy machine are no sleep');
  clock += 451000; watch.sample();
  clock += 3000; watch.sample();
  clock += 138000; watch.sample();
  assert.equal(watch.sleptMs(), 448000 + 135000);
});

test('batteryWarning: only a Mac on battery, and a pmset that cannot run says nothing', () => {
  const power = (source) => () => ({ stdout: `Now drawing from '${source}'\n` });
  assert.match(safety.batteryWarning({ platform: 'darwin', spawnSync: power('Battery Power') }), /closing the lid/);
  assert.equal(safety.batteryWarning({ platform: 'darwin', spawnSync: power('AC Power') }), '');
  assert.equal(safety.batteryWarning({ platform: 'linux', spawnSync: power('Battery Power') }), '');
  assert.equal(safety.batteryWarning({ platform: 'darwin', spawnSync: () => { throw new Error('ENOENT'); } }), '');
});

// A frozen gate process sees what a sleeping one sees: its wall clock jumps between two samples.
const FREEZE = "process.kill(process.ppid, 'SIGSTOP'); setTimeout(() => { process.kill(process.ppid, 'SIGCONT'); process.exit(Number(process.argv[2])); }, 6000);\n";
// A jump of 4 s instead of the real 20 (the unit test above holds that number), so that 6 s of freezing are a sleep.
const QUICK_WATCH = { MONITOR_SLEEP_SAMPLE_MS: '500', MONITOR_SLEEP_JUMP_MS: '4000' };
const skip = process.platform === 'win32' && 'needs SIGSTOP';

for (const [exit, expected] of [[1, 'interrupted'], [0, 'passed']]) {
  test(`a gate that slept and whose tests exit ${exit} ends as ${expected}`, { skip }, () => {
    const project = makeProject({ withGit: true, config: { gate: { lanes: { full: { command: `node freeze.js ${exit}` } } } }, files: { 'freeze.js': FREEZE } });
    const run = runScript(project, 'verify.js', ['MAIN'], { env: { VERIFY_NO_PREFLIGHT: '1', ...QUICK_WATCH } });
    const check = readJson(path.join(project.stateDir, 'checks.json')).MAIN;
    const feed = (() => { try { return fs.readFileSync(path.join(project.stateDir, 'feed.jsonl'), 'utf8'); } catch { return ''; } })();
    assert.match(run.stdout, new RegExp(`GATE-DONE ${expected} `));
    if (expected === 'passed') {
      assert.equal(run.status, 0, run.stderr + run.stdout);
      assert.equal(check.result, 'passed');
      assert.equal(check.interrupted, undefined);
      return;
    }
    assert.equal(run.status, 5, run.stderr + run.stdout);
    assert.deepEqual([check.result, check.interrupted, check.exitCode], ['stopped', 'sleep', 5]);
    assert.match(check.note, /^interrupted: the Mac slept/);
    assert.match(fs.readFileSync(path.join(project.stateDir, 'logs', 'MAIN.log'), 'utf8'), /interrupted: the Mac slept/);
    assert.match(feed, /MAIN gate interrupted|انقطع فحص MAIN/);
  });
}

test('page and live view: an interrupted gate keeps its neutral row even with failing tests, and says that the Mac slept', () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', file), 'utf8');
  assert.match(read('lib/gate-live.js'), /st\.summary\.fail > 0\)\) && !c\.interrupted/);
  assert.match(read('index.html'), /gate\?\.interrupted \? \(gate\.interrupted === 'killed' \? tx\('recent\.killed'\) : tx\('recent\.slept'\)\) : tx\('recent\.stopped'\)/);
});
