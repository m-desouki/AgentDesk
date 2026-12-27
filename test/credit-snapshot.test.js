// One answer of state() (lib/credit-service.js) agrees with itself, also when what it awaits is slow and a run ends meanwhile: a run that waits
// for the service has nothing set aside.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { waitFor, tmpDir } = require('./helpers');
// The real way of the key asks `ps` and `lsof` who is calling, within 10 s (lib/key-channel.js, which has its own tests). A loaded Mac can
// take longer: then the run ends as 'no-key-given' and never pauses. This test is about state() alone, so the stand-in claude gets the key
// from a command. In place before lib/credit-run.js is loaded, which takes the function once.
require('../plugin/monitor/lib/key-channel').openKeyChannel = async (key) => ({ command: `printf %s '${key}'`, allow: () => {}, given: () => 1, close: () => {} });
const { KEY, macKey, newService } = require('./support/credit-work');

for (const slow of ['the key', 'the list of agents']) {
  test(`${slow} answers late, and the run is cut off meanwhile: reserved and waits agree`, async (t) => {
    let gate = null;
    const later = async (value) => { await gate; return value; };
    const keyOf = (...args) => { const key = macKey(...args); return { ...key, status: async () => later(await key.status()) }; };
    // claude answers only once the file is there: the reservation is held for as long as the test needs
    const at = tmpDir('held-claude-'); const go = path.join(at, 'go'); const held = path.join(at, 'claude');
    const made = newService(t, { tasks: ['TASK-1'], keyOf, claude: held, ...(slow === 'the list of agents' && { readWorkers: () => later([]) }) });
    fs.writeFileSync(held, `#!/bin/sh\nwhile [ ! -f '${go}' ]; do sleep 0.05; done\nexec '${made.tools.claude}' "$@"\n`, { mode: 0o755 });
    t.after(() => fs.writeFileSync(go, ''));
    made.tools.plan({ service: 'overloaded' });
    await made.consoleKey.save(KEY);
    await made.call('setting', { enabled: true });
    const before = await waitFor(async () => { const state = await made.service.state(); return state.runs.some((run) => run.phase === 'working') && state; }, { what: 'a run at work', timeoutMs: 60000 });
    assert.ok(before.reservedUsd > 0);
    let open; gate = new Promise((resolve) => { open = resolve; });
    const asked = made.service.state();
    fs.writeFileSync(go, '');
    // the row is written in the same step that makes the run wait; a run that ends instead is said at once, not after the whole wait
    await waitFor(() => made.rows().some((row) => row.stepKind === 'wait' || row.status !== 'working'), { what: 'the pause', timeoutMs: 60000 });
    assert.deepEqual(made.rows().map((row) => [row.status, row.stepKind]), [['working', 'wait']]);
    gate = null; open();
    const answer = await asked;
    assert.deepEqual([answer.runs.map((run) => Boolean(run.waits)), answer.reservedUsd], [[true], 0]);
  });
}
