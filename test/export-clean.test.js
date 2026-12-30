// scripts/export-clean.sh: what it must find before a copy is published. The script runs in a small repository of its own.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { git, tmpDir } = require('./helpers');

const SCRIPTS = path.join(__dirname, '..', 'scripts');
const skip = process.platform === 'win32' && 'a bash script';
// put together here, so that this file holds none of them as written
const HOME_OF = (name) => ['', 'Users', name, 'notes'].join('/');
const MAIL_OF = (name) => [name, 'realmail.net'].join('@');
const CONTACT = MAIL_OF('author');

const exportOf = ({ files, deny, link }) => {
  const root = tmpDir('export-src-');
  const all = {
    'package.json': '{ "version": "1.0.0" }\n',
    'plugin/.claude-plugin/plugin.json': `{ "author": { "email": "${CONTACT}" } }\n`,
    'scripts/export-clean.sh': fs.readFileSync(path.join(SCRIPTS, 'export-clean.sh'), 'utf8'),
    'scripts/owner-text-check.js': fs.readFileSync(path.join(SCRIPTS, 'owner-text-check.js'), 'utf8'),
    ...files,
  };
  for (const [name, text] of Object.entries(all)) { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); }
  if (link) { fs.mkdirSync(path.dirname(path.join(root, link.name)), { recursive: true }); fs.symlinkSync(link.to, path.join(root, link.name)); }
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'first');
  const env = { ...process.env, EXPORT_DENY_FILE: path.join(tmpDir('export-deny-'), 'deny') };
  if (deny !== undefined) fs.writeFileSync(env.EXPORT_DENY_FILE, deny);
  const target = path.join(tmpDir('export-out-'), 'copy');
  return spawnSync('bash', [path.join(root, 'scripts', 'export-clean.sh'), target], { encoding: 'utf8', env });
};

test('an allowed path or address does not hide a real one on the same line', { skip }, () => {
  const out = exportOf({ files: { 'fixture.json': `{"a":"${HOME_OF('dev')}","b":"${HOME_OF('realperson')}","c":"noreply@x.invalid","d":"${MAIL_OF('someone')}"}\n` } });
  assert.equal(out.status, 2, out.stdout + out.stderr);
  assert.match(out.stderr, /found a home-folder path:\n {2}fixture\.json:1:\{"a"/);
  assert.match(out.stderr, /found an e-mail address:\n {2}fixture\.json:1:\{"a"/);
});

test('allowed values alone pass, the contact address only in the places meant for it', { skip }, () => {
  const clean = exportOf({ files: { 'fixture.json': `{"a":"${HOME_OF('dev')}","b":"${HOME_OF('x')}","c":"noreply@x.invalid"}\n`, 'plugin/README.md': `write to ${CONTACT}\n` } });
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  const elsewhere = exportOf({ files: { 'notes.md': `${CONTACT}\n` } });
  assert.equal(elsewhere.status, 2, elsewhere.stdout + elsewhere.stderr);
  const beside = exportOf({ files: { 'plugin/README.md': `${CONTACT} ${MAIL_OF('other')}\n` } });
  assert.equal(beside.status, 2, beside.stdout + beside.stderr);
});

test('a deny-list line that is not a regular expression fails the export, loudly and without the pattern', { skip }, () => {
  const out = exportOf({ files: { 'a.txt': 'build-box-7\n' }, deny: '# hosts\nbuild-box-(7\n' });
  assert.equal(out.status, 2, out.stdout + out.stderr);
  assert.match(out.stderr, /could not search.*line 2/);
  assert.doesNotMatch(out.stderr + out.stdout, /clean copy at|build-box-\(7/);
});

test('# starts a comment only at the start of a deny line or after a space', { skip }, () => {
  const out = exportOf({ files: { 'a.txt': 'we use C here\n' }, deny: 'C#team # the chat room\n' });
  assert.equal(out.status, 0, out.stdout + out.stderr);
  const found = exportOf({ files: { 'a.txt': 'ask in C#team\n' }, deny: 'C#team # the chat room\n' });
  assert.equal(found.status, 2, found.stdout + found.stderr);
});

// TASK-672 (audit P8-2): grep -r looks inside files only; a word in a file or folder name, or in where a tracked link points, was published.
test('a deny-list word in a file or folder name fails the export', { skip }, () => {
  const named = exportOf({ files: { 'docs/mockups/acme-dashboard/1.txt': 'a picture\n' }, deny: 'acme\n' });
  assert.equal(named.status, 2, named.stdout + named.stderr);
  assert.match(named.stderr, /found a deny-list match in a file name or link target:\n {2}docs\/mockups\/acme-dashboard\/1\.txt/);
  const clean = exportOf({ files: { 'docs/mockups/dashboard/1.txt': 'a picture\n' }, deny: 'acme\n' });
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
});

test('a tracked symbolic link whose target is a home path fails the export; an allowed one passes', { skip }, () => {
  const run = (to) => exportOf({ files: {}, link: { name: 'docs/shared', to } });
  const real = run(HOME_OF('realperson'));
  assert.equal(real.status, 2, real.stdout + real.stderr);
  assert.match(real.stderr, /found a home-folder path in a file name or link target/);
  const allowed = run(HOME_OF('dev'));
  assert.equal(allowed.status, 0, allowed.stdout + allowed.stderr);
});
