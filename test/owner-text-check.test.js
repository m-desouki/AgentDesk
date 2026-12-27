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

const setUp = (t, { rows, archived, files, base }) => {
  const root = tmpDir('owner-text-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name, text) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); };
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=x', '-c', 'user.email=x@example.com', '-c', 'commit.gpgsign=false', ...args]);
  const add = (entries) => { for (const [name, text] of Object.entries(entries)) write(name, text); git('add', '-A'); };
  // `base` is what main already holds; `files` are added on a branch beside it
  execFileSync('git', ['init', '-q', '-b', 'main', root]);
  add(base || {});
  git('commit', '-q', '--allow-empty', '-m', 'base');
  git('checkout', '-q', '-b', 'task');
  add(files);
  if (rows) write('.monitor/state/requests.jsonl', `${rows.map((row) => JSON.stringify(row)).join('\n')}\nhalf a li`);
  if (archived) write('.monitor/archive/requests-2026-11.jsonl', `${archived.map((row) => JSON.stringify(row)).join('\n')}\n`);
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, root, '--project', root, ...args], { encoding: 'utf8', timeout: 60000 });
  return Object.assign(run, { root, write, git });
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
  assert.match(out.stdout, /clean \(1 owner texts, the lines added since main\)/);
});

test('with no monitor state it says that it skipped, and passes', (t) => {
  const out = setUp(t, { files: { 'one.md': `${NOTE}\n` } })();
  assert.equal(out.status, 0, out.stdout + out.stderr);
  assert.match(out.stdout, /skipped/);
});

test('text that main already holds does not fail; an added line does, and --all finds both', (t) => {
  const run = setUp(t, {
    rows: [{ id: 'aaa', note: NOTE }],
    base: { 'ui with space.md': `${NOTE}\nsecond\n` },
    files: { 'ui with space.md': `${NOTE}\nsecond, edited\n` },
  });
  assert.equal(run().status, 0, run().stderr);
  run.write('new.js', `${NOTE}\n`);
  run.git('add', '-A'); // staged, not committed
  const added = run();
  assert.equal(added.status, 1);
  assert.match(added.stderr, /new\.js:1 {2}request aaa/);
  assert.doesNotMatch(added.stderr, /ui with space/);
  assert.match(run('--all').stderr, /ui with space\.md:1 {2}request aaa/);
});

test('one added line of a wrapped text is enough', (t) => {
  const run = setUp(t, {
    rows: [{ id: 'aaa', note: NOTE }],
    base: { 'a.md': 'please move the blue button\n' },
    files: { 'a.md': 'please move the blue button\nunder the table\n' },
  });
  assert.match(run().stderr, /a\.md:1 {2}request aaa/);
});

test('comment markers, vowel marks and tatweel do not hide a text', (t) => {
  const run = setUp(t, {
    rows: [{ id: 'aaa', note: NOTE }, { id: 'bbb', comment: COMMENT }],
    files: {
      'a.js': '// please move the blue\n//   button under the table\n',
      'b.sh': '# please move the blue button\n# under the table\n',
      'c.css': '/*\n * please move the blue button\n * under the table\n */\n',
      'd.md': `${COMMENT.replace('الزر', 'الزِّرّ').replace('الجدول', 'الجـــدول')}\n`,
    },
  });
  const out = run();
  for (const place of ['a.js:1  request aaa', 'b.sh:1  request aaa', 'c.css:2  request aaa', 'd.md:1  request bbb']) assert.ok(out.stderr.includes(place), `${place} in ${out.stderr}`);
});

test('a literal \\n inside a string does not hide a wrapped text', (t) => {
  const run = setUp(t, {
    rows: [{ id: 'aaa', note: NOTE }],
    files: {
      'a.js': "const s = 'please move the blue\\nbutton under the table';\n",
      'b.json': '{ "x": "please move the blue button\\n\\tunder the table" }\n',
      'c.js': "const s = 'please move the blue\\\\button under the table';\n", // a backslash that is not a line break still differs
    },
  });
  const out = run();
  assert.equal(out.status, 1, out.stdout + out.stderr);
  for (const place of ['a.js:1  request aaa', 'b.json:1  request aaa']) assert.ok(out.stderr.includes(place), `${place} in ${out.stderr}`);
  assert.doesNotMatch(out.stderr, /c\.js/);
  assert.ok(!out.stderr.includes('blue'), 'the text is never printed');
});

test('.owner-text-allow lets the text of one request stay in the named file only, in both modes', (t) => {
  const run = setUp(t, {
    rows: [{ id: 'aaa', note: NOTE }, { id: 'bbb', comment: COMMENT }],
    base: { 'ui/button.js': `const label = '${NOTE}';\n` },
    files: {
      'ui/button.js': `const label = '${NOTE}';\nconst other = '${NOTE}';\n`,
      'docs/notes.md': `${NOTE}\n`,
      'ui/arabic.js': `${COMMENT}\n`,
      '.owner-text-allow': '# the button must carry this wording\naaa ui/button.js\nbbb docs/notes.md  # another file than where it is\n',
    },
  });
  const added = run();
  assert.equal(added.status, 1, added.stdout + added.stderr);
  assert.match(added.stderr, /docs\/notes\.md:1 {2}request aaa/);
  assert.match(added.stderr, /ui\/arabic\.js:1 {2}request bbb/);
  assert.doesNotMatch(added.stderr, /ui\/button\.js/);
  const all = run('--all');
  assert.equal(all.status, 1);
  assert.doesNotMatch(all.stderr, /ui\/button\.js/);
  assert.match(all.stderr, /2 place\(s\)/);
  run.write('docs/notes.md', 'invented\n');
  run.write('ui/arabic.js', 'invented\n');
  const clean = run('--all');
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /clean \(2 owner texts, all tracked files, 2 allowed by \.owner-text-allow\)/);
  assert.ok(!(clean.stdout + clean.stderr).includes('blue'), 'the text is never printed');
});

test('an allow-list line without a file is an error, not an empty list', (t) => {
  const run = setUp(t, { rows: [{ id: 'aaa', note: NOTE }], files: { 'a.md': 'x\n', '.owner-text-allow': 'aaa ui/b.js\naaa\n' } });
  const out = run('--all');
  assert.equal(out.status, 2, out.stdout);
  assert.match(out.stderr, /could not look \(BADALLOW .*\.owner-text-allow:2\)/);
});

test('without a main branch it skips; --all still looks', (t) => {
  const run = setUp(t, { rows: [{ id: 'aaa', note: NOTE }], files: { 'a.md': `${NOTE}\n` } });
  run.git('branch', '-q', '-D', 'main');
  const out = run();
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /skipped, no merge base with main/);
  assert.equal(run('--all').status, 1);
});

test('outside a git checkout (a source zip) it skips with one line and passes, with no --project either', (t) => {
  const root = tmpDir('owner-text-zip-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'scripts'));
  const copy = path.join(root, 'scripts', 'owner-text-check.js');
  fs.copyFileSync(SCRIPT, copy);
  const out = spawnSync(process.execPath, [copy, root], { encoding: 'utf8', timeout: 60000 });
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout, 'owner-text-check: skipped, not a git checkout\n');
  assert.equal(out.stderr, '');
});

test('a state file that cannot be read is reported, not taken for no requests', (t) => {
  const run = setUp(t, { files: { 'a.md': 'x\n' } });
  fs.mkdirSync(path.join(run.root, '.monitor', 'state', 'requests.jsonl'), { recursive: true }); // reading a folder fails on every system
  const out = run();
  assert.equal(out.status, 2, out.stdout);
  assert.match(out.stderr, /could not look \(EISDIR/);
});

test('`npm test` stops on what the check finds; a run of named files leaves the check out', (t) => {
  const root = tmpDir('owner-text-npm-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ['scripts', 'test']) fs.mkdirSync(path.join(root, dir));
  fs.copyFileSync(path.join(__dirname, '..', 'scripts', 'test.js'), path.join(root, 'scripts', 'test.js'));
  fs.writeFileSync(path.join(root, 'scripts', 'owner-text-check.js'), "exports.main = () => { console.log('looked'); return 1; };");
  fs.writeFileSync(path.join(root, 'test', 'windows-skips.json'), '{}');
  fs.writeFileSync(path.join(root, 'test', 'one.test.js'), "require('node:test')('one', () => {});");
  const env = { ...process.env, AGENTDESK_TEST_LOCK: 'off' };
  delete env.NODE_TEST_CONTEXT; // set by the run this test is part of
  const run = (...args) => spawnSync(process.execPath, [path.join(root, 'scripts', 'test.js'), ...args], { env, encoding: 'utf8', timeout: 60000 });
  const whole = run();
  assert.equal(whole.status, 1, whole.stdout + whole.stderr);
  assert.equal(whole.stdout, 'looked\n', 'no test ran after it');
  const named = run('test/one.test.js');
  assert.equal(named.status, 0, named.stdout + named.stderr);
  assert.doesNotMatch(named.stdout, /looked/);
});
