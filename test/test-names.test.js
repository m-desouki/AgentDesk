// The monitor's test panel shows every test file by a readable name (the project's gate.testNames map, else a generated one).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { loadConfigIfPresent } = require('../plugin/monitor/lib/config');

// TEST_DIR=<a project's test folder> also checks that project's map is complete (run it with the project's AGENTDESK_CONFIG).
const TEST_DIR = process.env.TEST_DIR || '';

// A config with no gate.testNames leaves nothing to check: use the fixture project's map. Not with TEST_DIR, which checks that project's own.
// Set before test-names is required: it reads the config on load. `env` keeps this first read out of the config cache.
if (!TEST_DIR && !loadConfigIfPresent({ env: process.env })?.gate?.testNamesFile) process.env.AGENTDESK_CONFIG = path.join(__dirname, 'fixture-project', '.claude', 'monitor.json');
const { describeTest, generate, NAMES } = require('../plugin/monitor/lib/test-names');
const ARABIC = /[ء-ي]/;
const NON_WESTERN_DIGITS = /[٠-٩۰-۹]/;

test('every test file has a name in the project map', { skip: !TEST_DIR && 'set TEST_DIR to check a project' }, () => {
  const files = fs.readdirSync(TEST_DIR).filter((f) => f.endsWith('.test.js'));
  assert.ok(files.length > 0, `no test files in ${TEST_DIR}`);
  const missing = files.filter((f) => !NAMES[f]);
  assert.deepEqual(missing, [], `add a name to the project's test-names file for: ${missing.join(', ')}`);
});

test('every name is short, has Western digits, and no two files share one', () => {
  assert.ok(Object.keys(NAMES).length > 0, 'no names loaded: the gate.testNames file is missing, unreadable or empty');
  const seen = new Map();
  for (const [file, label] of Object.entries(NAMES)) {
    assert.match(file, /^[\w.-]+\.test\.js$/, file);
    assert.equal(typeof label, 'string', file);
    assert.ok(!NON_WESTERN_DIGITS.test(label), `${file}: Western digits only`);
    assert.ok([...label].length <= 60, `${file}: keep the name under 60 characters`);
    assert.equal(label, label.trim().normalize('NFC'), `${file}: trimmed, NFC`);
    assert.ok(!seen.has(label), `${file} and ${seen.get(label)} have the same name`);
    seen.set(label, file);
  }
});

test('a file that is not in the list gets a generated name in the project language', () => {
  const [knownFile, knownLabel] = Object.entries(NAMES)[0];
  assert.deepEqual(describeTest(`test/${knownFile}`), { file: knownFile, label: knownLabel, mapped: true });

  const made = describeTest('admin-new-prices-table-browser.test.js');
  assert.equal(made.mapped, false);
  assert.equal(made.label, generate('admin-new-prices-table-browser'), 'the fixture project has no language: English, the default');
  // Arabic: the words come from the dictionary's table, the area last, and the first word drops its article
  const words = require('../plugin/monitor/i18n').testWords;
  assert.equal(generate('admin-new-prices-table-browser', 'ar'), `${words.table.replace(/^ال/, '')} ${words.prices} في ${words.admin} (متصفح)`);
  assert.equal(generate('search-task12', 'ar'), `${words.search} TASK-12`);
  assert.equal(generate('task-13-zzz-api', 'ar'), 'اختبار TASK-13 (API)');
  assert.ok(ARABIC.test(generate('qqq-zzz', 'ar')), 'no known word still gives Arabic');
  // English: the words of the file name
  assert.equal(generate('admin-new-prices-table-browser', 'en'), 'Admin: new prices table (browser)');
  assert.equal(generate('search-task12', 'en'), 'Search TASK-12');
  assert.equal(generate('task-13-zzz-api', 'en'), 'Zzz TASK-13 (API)');
  assert.equal(generate('task-13', 'en'), 'Test TASK-13');
  assert.equal(generate('', 'en'), 'New test without a description');
});
