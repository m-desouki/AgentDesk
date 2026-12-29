// The row of a live agent on a task that is not In Progress yet shows the task's title, not the agent's description (which stays in the
// tooltip). An agent without a task, or whose task the backlog does not have, keeps its description.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { SKIP, TEST_MS, openPage } = require('./support/browser-page');

const TITLE = 'نموذج العنوان: اقتراح المدينة';
const NOTE = 'TASK-56 address form: which city list to suggest';

test('the row of an agent on a task not yet started reads the task title; the description is its tooltip', { skip: SKIP, timeout: TEST_MS }, async (t) => {
  const { project, run, size, load, eventually } = await openPage(t, { language: 'ar' }, {
    files: { [path.join('backlog', 'tasks', 'task-56 - form.md')]: `---\nid: TASK-56\ntitle: '${TITLE}'\nstatus: To Do\ncreated_date: '2026-11-20 10:00'\nlabels: []\ndependencies: []\n---\n\nbody\n` },
  });
  const now = new Date().toISOString();
  const agent = (id, task, note) => [id, { id, role: 'researcher', task, note, status: 'working', startedAt: now, updatedAt: now }];
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify(Object.fromEntries([agent('on-task', 'TASK-56', NOTE), agent('unknown-task', 'TASK-77', 'an unknown task'), agent('no-task', '', 'a look around')])));
  await load();
  await size(1280, 900);
  await eventually("document.querySelectorAll('#now .ox-ops > .ox-tr').length === 3", 'the three rows');
  const rows = await run("Object.fromEntries([...document.querySelectorAll('#now .ox-ops > .ox-tr')].map((row) => [row.dataset.key, [row.querySelector('.ox-t > bdi').textContent, row.title]]))");
  assert.ok(rows['who:on-task'], JSON.stringify(rows));
  assert.equal(rows['who:on-task'][0], TITLE);
  assert.ok(rows['who:on-task'][1].includes(NOTE), rows['who:on-task'][1]);
  assert.ok(rows['who:unknown-task'], JSON.stringify(rows));
  assert.equal(rows['who:unknown-task'][0], 'an unknown task');
  assert.ok(Object.values(rows).some(([words]) => words === 'a look around'), JSON.stringify(rows));
});
