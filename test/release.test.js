// What a release relies on: one version number everywhere, and the notes taken from the CHANGELOG (scripts/release-notes.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { releaseNotes } = require('../scripts/release-notes');

const ROOT = path.join(__dirname, '..');
const readJson = (file) => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
const { version } = readJson('package.json');
const script = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'release-notes.js'), ...args], { encoding: 'utf8' });

test('package.json, the plugin and the marketplace carry the same version', () => {
  assert.equal(readJson('plugin/.claude-plugin/plugin.json').version, version, 'plugin/.claude-plugin/plugin.json');
  for (const plugin of readJson('.claude-plugin/marketplace.json').plugins) assert.equal(plugin.version, version, '.claude-plugin/marketplace.json');
});

test('release notes are one version\'s section, without its heading', () => {
  const changelog = '# Changelog\n\n## Unreleased\n\n- next\n\n## 1.2.30 (2026-01-02)\n\n### Added\n\n- thirty\n\n## 1.2.3 (2026-01-01)\n\n- three\n';
  assert.equal(releaseNotes(changelog, '1.2.3', 'https://example.test/r'), '- three');
  assert.equal(releaseNotes(changelog, '1.2.30', 'https://example.test/r'), '### Added\n\n- thirty');
  assert.equal(releaseNotes(changelog, '1.2.4', 'https://example.test/r'), '');
});

test('release notes point links to repository files at the tag, and leave other links alone', () => {
  const changelog = '## 1.0.0\n\n[a](docs/A.md#part) [b](https://example.test/b) [c](#c)\n';
  assert.equal(releaseNotes(changelog, '1.0.0', 'https://example.test/r'), '[a](https://example.test/r/blob/v1.0.0/docs/A.md#part) [b](https://example.test/b) [c](#c)');
});

test('the script prints the notes of the current version, with or without the v', () => {
  const plain = script(version);
  assert.equal(plain.status, 0, plain.stderr);
  assert.notEqual(plain.stdout.trim(), '');
  assert.equal(script(`v${version}`).stdout, plain.stdout);
});

test('the script fails, and prints no notes, for a version the CHANGELOG does not have', () => {
  for (const args of [['99.0.0'], ['latest'], []]) {
    const out = script(...args);
    assert.equal(out.status, 1, args.join(' '));
    assert.equal(out.stdout, '');
    assert.match(out.stderr, /release-notes/);
  }
});

test('two branches that each add an Unreleased line merge without a conflict', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentdesk-changelog-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => {
    const run = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stdout + run.stderr);
  };
  const changelog = (...lines) => ['## Unreleased', '', ...lines, '- old', '', '## 1.0.0', ''].join('\n');
  const commit = (...lines) => { fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), changelog(...lines)); git('add', '-A'); git('commit', '-qm', 'c'); };
  git('init', '-q', '-b', 'main');
  fs.copyFileSync(path.join(ROOT, '.gitattributes'), path.join(dir, '.gitattributes'));
  commit();
  for (const name of ['one', 'two']) {
    git('checkout', '-q', '-b', name, 'main');
    commit(`- ${name}`);
  }
  git('checkout', '-q', 'main');
  for (const name of ['one', 'two']) git('merge', '-q', '--no-ff', '--no-edit', name);
  assert.equal(fs.readFileSync(path.join(dir, 'CHANGELOG.md'), 'utf8'), changelog('- one', '- two'));
});
