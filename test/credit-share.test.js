// Where work goes: the credit first, or a share of every 10 tasks (lib/scheduler/credit-share.js). Pure: no server, no program, no key.
// That the server follows it is in console-credit.test.js, the row in the gear in credit-page.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { IS_PLAN_LIMIT_TRUSTED, SHARES, sourcesOffered, lastStarts, countOf, shareOut } = require('../plugin/monitor/lib/scheduler/credit-share');

const sidesOf = (text) => [...text].map((letter) => (letter === 'c' ? 'credit' : 'plan'));
const out = (more) => shareOut({ source: 'share', ofTen: 3, fit: ['A', 'B', 'C'], others: 20, sides: [], ...more });

test('the plan first is not offered while nobody has seen the limit told rightly', () => {
  assert.equal(IS_PLAN_LIMIT_TRUSTED, false);
  assert.deepEqual([sourcesOffered(false), sourcesOffered(true)], [['share', 'credit'], ['plan', 'share', 'credit']]);
});

test('the last 10 tasks started: each once, on the side that first built it, whatever came later', () => {
  const at = (minute) => new Date(Date.UTC(2026, 11, 20, 10, minute)).toISOString();
  const agent = (task, minute, more = {}) => ({ name: `a-${task}-${minute}`, role: 'executor', taskId: task, startedAt: at(minute), ...more });
  const run = (id, task, minute, outcome = 'done') => ({ id, task, at: at(minute), outcome });
  const workers = [
    agent('TASK-1', 1), agent('TASK-1', 9), agent('TASK-2', 2, { alsoTasks: ['TASK-3'] }),
    agent('TASK-4', 4, { name: 'credit-aa', credit: true }), agent('TASK-4', 12), // the credit began it, an agent went on
    agent('TASK-5', 5, { name: 'credit-bb', credit: true }), agent('TASK-5', 13), // that run never started
    agent('TASK-6', 6, { role: 'reviewer' }), agent('TASK-7', 7, { role: 'planner' }), agent('TASK-8', 8, { sideOf: 'x' }), agent('TASK-9', 9, { kind: 'job' }), agent('TASK-10', 9, { fromWorktree: true }), agent('', 9), agent('TASK-11', 9, { startedAt: '' }),
  ];
  const runs = [run('aa', 'TASK-4', 4), run('bb', 'TASK-5', 5, 'not-started'), run('cc', 'TASK-12', 14, '')]; // cc: the state does not have it yet
  assert.deepEqual(lastStarts({ workers, runs }), sidesOf('pppcpc'));
  const many = Array.from({ length: 14 }, (_, i) => agent(`TASK-${100 + i}`, 20 + i));
  assert.deepEqual(countOf(lastStarts({ workers: many, runs: [run('dd', 'TASK-1', 1), run('ee', 'TASK-2', 40)] })), { credit: 1, plan: 9 });
  assert.deepEqual(countOf(lastStarts({ workers: [], runs: [] })), { credit: 0, plan: 0 });
});

test('a row whose fields are not text is left out, and the others still count', () => {
  const broken = JSON.parse('{ "toString": 1, "valueOf": 1 }');
  const good = { name: 'a', role: 'executor', taskId: 'TASK-1', startedAt: '2026-12-20T10:00:00Z' };
  const workers = [null, { ...good, taskId: broken }, { ...good, startedAt: broken }, { ...good, name: broken }, { ...good, taskId: 7 }, { ...good, alsoTasks: [broken, 'TASK-2'] }, { ...good, taskId: 'TASK-3', alsoTasks: broken }];
  assert.deepEqual(lastStarts({ workers, runs: [] }), sidesOf('ppp'));
});

test('the next task goes to the side that is behind, and the tasks of the next 10 starts are told apart', () => {
  assert.deepEqual(out({ sides: sidesOf('pppppppppp') }), { credit: ['A', 'B', 'C'], due: 3, plan: [] }, 'three behind: three now');
  assert.deepEqual(out({ sides: sidesOf('pppppppccc') }).due, 0, 'three of ten: the subscription is next');
  assert.deepEqual(out({ sides: sidesOf('cpppppppcc') }), { credit: ['A', 'B', 'C'], due: 1, plan: [] }, 'the oldest of the ten makes room');
  assert.deepEqual(out({ sides: [] }), { credit: ['A', 'B', 'C'], due: 1, plan: [] }, 'a new project does not begin with a row of them');
  assert.deepEqual(out({ source: 'credit', sides: sidesOf('cccccccccc') }), { credit: ['A', 'B', 'C'], due: 3, plan: [] });
});

test('no side waits for ever: with no fitting task the credit takes none, with no other task the subscription takes a fitting one', () => {
  assert.deepEqual(out({ fit: [], sides: sidesOf('pppppppppp') }), { credit: [], due: 0, plan: [] });
  assert.deepEqual(out({ others: 0, sides: sidesOf('pppppppccc') }), { credit: [], due: 0, plan: ['A', 'B', 'C'] });
  assert.deepEqual(out({ others: 0, ofTen: 5, sides: sidesOf('cpcpcpcpcp') }), { credit: ['A', 'C'], due: 1, plan: ['B'] });
  // both sides at work on lists of every mix: the first step always has somebody who may take it, and with enough fitting tasks the last 10 are the share
  for (const ofTen of SHARES) for (const [fitting, others] of [[60, 60], [60, 0], [5, 60], [0, 60]]) {
    let fit = Array.from({ length: fitting }, (_, i) => `F${i}`); let left = others; const sides = [];
    const total = fitting + others;
    for (let step = 0; step < total; step += 1) {
      const { credit, due, plan } = shareOut({ source: 'share', ofTen, fit, others: left, sides });
      if (due) { fit = fit.filter((task) => task !== credit[0]); sides.push('credit'); continue; }
      const own = fit.filter((task) => !credit.includes(task));
      assert.ok(left || plan.length, `${ofTen} of 10, step ${step}: the coordinator has a task`);
      if (left) left -= 1; else fit = fit.filter((task) => task !== own[0]);
      sides.push('plan');
      if (step === 39 && fitting === 60) assert.equal(countOf(sides.slice(-10)).credit, ofTen);
    }
    assert.equal(sides.length, total);
  }
});

test('a limit that is reached chooses the moment: only then the plan first gives tasks to the credit, and a share gives all', () => {
  const none = { credit: [], due: 0, plan: [] }; const all = { credit: ['A', 'B', 'C'], due: 3, plan: [] };
  assert.deepEqual([out({ source: 'plan' }), out({ source: 'plan', isPlanReached: true }), out({ sides: sidesOf('pppppppccc'), isPlanReached: true })], [none, all, all]);
});
