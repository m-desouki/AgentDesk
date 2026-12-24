// The test helpers remove the temp folders they made when their process ends, and no other.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmpDir } = require('./helpers');

// A process of its own that makes folders through the helpers and ends; it says which.
const made = (keep) => {
  const script = `const h = require(${JSON.stringify(path.join(__dirname, 'helpers.js'))});
    const fs = require('fs'); const path = require('path');
    const plain = h.tmpDir(); fs.writeFileSync(path.join(plain, 'file'), 'x');
    const project = h.makeProject({ config: { port: 6477 }, alone: true });
    const beside = plain + '-beside'; fs.mkdirSync(beside);
    console.log(JSON.stringify({ own: [plain, path.dirname(project.root), path.dirname(process.env.AGENTDESK_HOME)], beside }));`;
  const env = { ...process.env, AGENTDESK_KEEP_TEST_FOLDERS: keep };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', env, timeout: 60000 });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout.split('\n')[0]);
};

test('the folders the helpers made are removed when the process ends; one with a like name stays', (t) => {
  const { own, beside } = made('');
  t.after(() => fs.rmSync(beside, { recursive: true, force: true }));
  assert.deepEqual(own.map((dir) => fs.existsSync(dir)), [false, false, false]);
  assert.equal(fs.existsSync(beside), true);
});

test('AGENTDESK_KEEP_TEST_FOLDERS=1 keeps them', (t) => {
  const { own, beside } = made('1');
  t.after(() => { for (const dir of [...own, beside]) fs.rmSync(dir, { recursive: true, force: true }); });
  assert.deepEqual(own.map((dir) => fs.existsSync(dir)), [true, true, true]);
});

test('a folder from tmpDir is there while its process runs', () => {
  assert.equal(fs.statSync(tmpDir()).isDirectory(), true);
});

test('AGENTDESK_HOME is absolute, in a folder of this process, also when TMPDIR is relative', () => {
  const cwd = tmpDir();
  fs.mkdirSync(path.join(cwd, 'relative'));
  const script = `require(${JSON.stringify(path.join(__dirname, 'helpers.js'))});
    const fs = require('fs'); const path = require('path'); const home = process.env.AGENTDESK_HOME;
    console.log(JSON.stringify({ home, made: fs.existsSync(path.dirname(home)) }));`;
  const env = { ...process.env, TMPDIR: 'relative', TMP: 'relative', TEMP: 'relative' };
  delete env.NODE_TEST_CONTEXT;
  delete env.AGENTDESK_KEEP_TEST_FOLDERS;
  const result = spawnSync(process.execPath, ['-e', script], { cwd, encoding: 'utf8', env, timeout: 60000 });
  assert.equal(result.status, 0, result.stderr);
  const { home, made: isMade } = JSON.parse(result.stdout.split('\n')[0]);
  assert.equal(path.isAbsolute(home), true);
  assert.equal(path.dirname(path.dirname(home)), path.join(cwd, 'relative'));
  assert.equal(isMade, true);
  assert.equal(fs.existsSync(path.dirname(home)), false);
});
