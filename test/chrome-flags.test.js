// Every Chrome that a file of this repository starts has --use-mock-keychain (why: test/support/chrome.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = path.join(__dirname, '..');
// A call that starts a program, up to its end, when it names Chrome or its headless mode.
const launches = (code) => [...code.matchAll(/(?:\b(?:spawn|exec|execFile|fork)(?:Sync)?|\b(?:chromium|puppeteer|playwright)\.launch\w*)\((?:(?!;\s*\n)[\s\S]){0,1500}/g)]
  .map(([call]) => call).filter((call) => /^(?:chromium|puppeteer|playwright)\.|^\w+\(\s*[^,)\n]*chrom|--headless/i.test(call));
const isSafe = (call) => call.includes('--use-mock-keychain');

// git names the files, without what .gitignore leaves out. A copy of the files alone (an export) has no list.
const listed = spawnSync('git', ['ls-files', '-co', '--exclude-standard', '*.js', '*.mjs', '*.cjs'], { cwd: REPO, encoding: 'utf8' });
const NO_LIST = (listed.error || (listed.status !== 0 && !fs.existsSync(path.join(REPO, '.git')))) && 'git cannot list the files: this folder is not a repository, or git is missing';

test('no file of the repository starts Chrome without --use-mock-keychain', { skip: NO_LIST }, () => {
  assert.equal(listed.status, 0, listed.stderr);
  const files = listed.stdout.split('\n').filter((file) => file && file !== 'test/chrome-flags.test.js' && fs.existsSync(path.join(REPO, file)));
  const found = files.flatMap((file) => launches(fs.readFileSync(path.join(REPO, file), 'utf8')).map((call) => ({ file, call })));
  assert.ok(found.some(({ file }) => file === 'test/support/chrome.js'), 'the check sees the helper');
  assert.deepEqual(found.filter(({ call }) => !isSafe(call)).map(({ file }) => file), []);
});

test('the check sees a launch on one line, over several lines and through a library, and not a sample command in a string', () => {
  const unsafe = ["spawn(CHROME, ['--disable-gpu']);\n", "execFile(chromePath, [\n  '--disable-gpu',\n]);\n", "spawn(browser, [\n  '--headless=new',\n]);\n", 'await chromium.launch({ headless: true });\n'];
  for (const code of unsafe) assert.deepEqual(launches(code).map(isSafe), [false], code);
  assert.deepEqual(launches("spawn(CHROME, ['--use-mock-keychain']);\n").map(isSafe), [true]);
  assert.deepEqual(launches("proc({ command: 'Google Chrome --headless' });\n"), []);
});
