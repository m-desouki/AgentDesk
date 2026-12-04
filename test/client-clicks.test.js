// lib/client-clicks.js: one click per clientId; attempts take turns.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createClientClicks } = require('../plugin/monitor/lib/client-clicks');

const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

test('a failed first attempt with two retries waiting on it: they take turns, so only one writes', async () => {
  const clicks = createClientClicks();
  const writes = [];
  const firstDone = deferred();
  const first = clicks.take('page-0001', async () => { await firstDone.promise; return [500, { error: 'could not record request' }]; });
  // two retries arrive while the first is still running: both wait on it
  const retry = () => clicks.take('page-0001', async () => { await null; writes.push('note'); return [200, { id: `req-${writes.length}` }]; });
  const retries = [retry(), retry()];
  await null;
  assert.equal(writes.length, 0, 'nothing written while the first runs');
  firstDone.resolve();
  assert.deepEqual(await first, [500, { error: 'could not record request' }]);
  const [a, b] = await Promise.all(retries);
  assert.equal(writes.length, 1, 'one write, not two');
  assert.deepEqual([a, b], [[200, { id: 'req-1' }], [200, { id: 'req-1' }]], 'the other retry gets that same request');
});

test('a click already taken is answered with its request without running again; lookup finds older ones', async () => {
  const clicks = createClientClicks({ lookup: (id) => (id === 'page-old' ? { id: 'from-file' } : null) });
  let runs = 0;
  const run = async () => { runs++; return [200, { id: 'new' }]; };
  assert.deepEqual(await clicks.take('page-0002', run), [200, { id: 'new' }]);
  assert.deepEqual(await clicks.take('page-0002', run), [200, { id: 'new' }]);
  assert.deepEqual(await clicks.take('page-old', run), [200, { id: 'from-file' }]);
  assert.equal(runs, 1);
  // a refused click is checked again when it comes back
  assert.deepEqual(await clicks.take('page-0003', async () => [400, { error: 'busy' }]), [400, { error: 'busy' }]);
  assert.deepEqual(await clicks.take('page-0003', run), [200, { id: 'new' }]);
  assert.equal(runs, 2);
});
