// The coordinator skill's model table must say what the scheduler's rules do (plugin/monitor/lib/scheduler/rules.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { PLUGIN_DIR } = require('./helpers');
const rules = require('../plugin/monitor/lib/scheduler/rules');

test('the skill\'s table of models matches the scheduler rules, kind by kind', () => {
  const skill = fs.readFileSync(path.join(PLUGIN_DIR, 'skills', 'coordinator', 'SKILL.md'), 'utf8');
  const section = skill.split(/^## /m).find((part) => part.startsWith('Models\n'));
  assert.ok(section, 'the skill has a Models section');
  const rows = section.split('\n').filter((line) => line.startsWith('| `')).map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()));
  const written = rows.map(([kind, build, review, fix]) => [/^`([\w-]+)`/.exec(kind)[1], build, review, fix]);
  const models = (action, kind) => rules.modelsFor(action, kind).join(', ');
  assert.deepEqual(written, Object.keys(rules.CLASS_MODELS).map((kind) => [kind, models('start-build', kind), models('start-review', kind), models('start-fix', kind)]));
  assert.ok(section.includes(`a task with no label is \`${rules.DEFAULT_CLASS}\``));
});
