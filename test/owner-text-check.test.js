// scripts/owner-text-check.js: the owner's notes and comments must not be word for word in a tracked file. Every text here is invented.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');
const { tmpDir } = require('./helpers');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'owner-text-check.js');
const NOTE = 'please move the blue button under the table';
const COMMENT = 'اجعل الزر الأزرق تحت الجدول من فضلك';
const ARCHIVED = 'an older remark that was archived last month';

const setUp = (t, { rows, archived, files }) => {
  const root = tmpDir('owner-text-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name, text) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); };
  execFileSync('git', ['init', '-q', root]);
  for (const [name, text] of Object.entries(files)) write(name, text);
  execFileSync('git', ['-C', root, 'add', '-A']);
  if (rows) write('.monitor/state/requests.jsonl', `${rows.map((row) => JSON.stringify(row)).join('\n')}\nhalf a li`);
  if (archived) write('.monitor/archive/requests-2026-11.jsonl', `${archived.map((row) => JSON.stringify(row)).join('\n')}\n`);
  return () => spawnSync(process.execPath, [SCRIPT, root, '--project', root], { encoding: 'utf8', timeout: 60000 });
};

test('a note, a comment and an archived note are found, by file, line and request id, never by their text', (t) => {
  const run = setUp(t, {
    rows: [{ id: 'aaa', note: NOTE }, { id: 'bbb', comment: COMMENT }],
    archived: [{ id: 'ccc', note: ARCHIVED }],
    files: {
      'one.js': `// first\nconst a = '${NOTE}';\n`,
      'docs/two.md': `x\n\ny ${COMMENT.replace(' تحت ', '\n   تحت ')}\n`,
      'three.txt': `${ARCHIVED}\n`,
    },
  });
  const out = run();
  assert.equal(out.status, 1, out.stdout + out.stderr);
  for (const place of ['one.js:2  request aaa', 'docs/two.md:3  request bbb', 'three.txt:1  request ccc']) assert.ok(out.stderr.includes(place), `${place} in ${out.stderr}`);
  for (const text of [NOTE, COMMENT, ARCHIVED, 'blue', 'الأزرق']) assert.ok(!(out.stdout + out.stderr).includes(text), 'the text is never printed');
});

test('short texts, single words, the coordinator\'s message, changed words and untracked files pass', (t) => {
  const address = 'somebody.long.name@example.com';
  const run = setUp(t, {
    rows: [{ id: 'aaa', note: 'too short to count' }, { id: 'bbb', note: address }, { id: 'ccc', note: NOTE }, { id: 'ccc', status: 'done', message: 'the button now sits under the table' }],
    files: { 'one.md': `too short to count\n${address}\nthe button now sits under the table\n${NOTE.replace('blue', 'red')}\n` },
  });
  const out = run();
  assert.equal(out.status, 0, out.stdout + out.stderr);
  assert.match(out.stdout, /clean \(1 owner texts\)/);
});

test('with no monitor state it says that it skipped, and passes', (t) => {
  const out = setUp(t, { files: { 'one.md': `${NOTE}\n` } })();
  assert.equal(out.status, 0, out.stdout + out.stderr);
  assert.match(out.stdout, /skipped/);
});
