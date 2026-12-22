// The demo project (scripts/make-demo.js) works with the backlog command, and its start line is not a replay instance.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmpDir } = require('./helpers');

// git may still be writing in the folder just after make-demo's commit: a removal that meets it is tried again
const remove = (dir) => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
const hasBacklogCli = spawnSync('backlog', ['--version']).status === 0;

const demo = (t) => {
  const root = path.join(tmpDir('demo-'), 'my-app');
  t.after(() => remove(path.dirname(root)));
  const made = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'make-demo.js'), root, '--port', '6496'], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  return { root, made };
};

test('the demo project has an initialised backlog, and its start line is not a replay instance', (t) => {
  const { root, made } = demo(t);
  assert.match(fs.readFileSync(path.join(root, 'backlog', 'config.yml'), 'utf8'), /^project_name: "my-app"$/m);
  assert.doesNotMatch(made.stdout, /MONITOR_STATE_DIR/, 'a replay instance never writes to the backlog');
});

test('a click on a decision can be written to the demo\'s backlog', { skip: hasBacklogCli ? false : 'the backlog CLI is not installed' }, (t) => {
  const { root } = demo(t);
  const edit = spawnSync('backlog', ['decision', 'edit', 'decision-7', '-s', 'accepted'], { cwd: root, encoding: 'utf8' });
  assert.equal(edit.status, 0, edit.stderr + edit.stdout);
  assert.match(fs.readFileSync(path.join(root, 'backlog', 'decisions', 'decision-7 - demo.md'), 'utf8'), /^status: accepted$/m);
});

test('the demo\'s recommendation names one of its options, in both languages, so the card shows the recommended button', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
  const rule = html.slice(html.indexOf('/* recommend:begin */'), html.indexOf('/* recommend:end */'));
  const recommendedOption = require('vm').runInNewContext(`${rule}; recommendedOption`);
  for (const language of ['en', 'ar']) {
    const root = path.join(tmpDir('demo-'), 'my-app');
    const made = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'make-demo.js'), root, '--language', language], { encoding: 'utf8' });
    assert.equal(made.status, 0, made.stderr);
    const card = JSON.parse(fs.readFileSync(path.join(root, '.monitor', 'state', 'details.json'), 'utf8'))['decision-7'];
    remove(path.dirname(root));
    assert.equal(recommendedOption(card.options.map((option) => option.label), card.recommendation), card.options[0].label, language);
  }
});
