// scripts/compare-page.js: what the published page had and the candidate lacks stops the release, unless it is accepted by name.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmpDir } = require('./helpers');
const { SKIP } = require('./support/browser-page');
const { missingParts, changedParts, readAccepted, judge } = require('../scripts/compare-page');

const REPO = path.join(__dirname, '..');

const seen = (parts) => new Map(Object.entries(parts).map(([part, places]) => [part, new Map(Object.entries(places))]));

test('a part is missing where it is no longer seen', () => {
  const published = seen({ '#gate': { 'en 570 now': '', 'ar 570 now': '' }, '#load': { 'en 570 now': '' } });
  const candidate = seen({ '#gate': { 'en 570 now': '' }, '#load': { 'en 570 now': '' }, '#more': { 'en 570 now': '' } });
  assert.deepEqual(missingParts(published, candidate), [{ part: '#gate', places: ['ar 570 now'] }]);
});

test('an accepted line holds only for the places it names', () => {
  const missing = [{ part: '#recent', places: ['ar 1400 finished', 'en 1400 finished', 'en 570 now'] }];
  const open = (list) => judge(missing, readAccepted(list)).open.flatMap((row) => row.places);
  assert.deepEqual(open('// on purpose\n\n#recent | * 1400 finished | decision-1\n'), ['en 570 now']);
  assert.deepEqual(open('#recent | ar 1400 finished, en 570 now | decision-1'), ['en 1400 finished']);
  assert.deepEqual(open('#recent | * | decision-1'), []);
  assert.deepEqual(judge(missing, readAccepted('#recent | * 360 * | decision-1')).stale.map((entry) => entry.part), ['#recent']);
  for (const line of ['#recent', '#recent | decision-1', '#recent | 1400 finished | decision-1']) assert.throws(() => readAccepted(line), /owner's answer/, line);
});

test('words that differ are reported, and clocks, commit names and estimates are not', () => {
  const published = seen({ '#agents': { 'en 570 now': 'Agents 3 / 3', 'en 360 now': 'Agents 3 / 3' }, '#run': { 'en 570 now': '18:09 / 45:00 ≈39% 41b3a37f' } });
  const candidate = seen({ '#agents': { 'en 570 now': 'Agents 3', 'en 360 now': 'Agents 3' }, '#run': { 'en 570 now': '18:11 / 45:00 ≈40% 8f1cf589' } });
  assert.deepEqual(changedParts(published, candidate), [{ part: '#agents', before: 'Agents 3 / 3', after: 'Agents 3', places: ['en 570 now', 'en 360 now'] }]);
});

test('a button taken off the page stops the release until accepted; changed words are only a warning', { skip: SKIP, timeout: 240000 }, () => {
  const dir = tmpDir('agentdesk-compare-test-');
  const candidate = path.join(dir, 'candidate');
  const temp = path.join(dir, 'temp');
  fs.mkdirSync(temp);
  fs.cpSync(path.join(REPO, 'plugin'), path.join(candidate, 'plugin'), { recursive: true });
  const edit = (file, from, to) => {
    const at = path.join(candidate, 'plugin', 'monitor', file);
    const text = fs.readFileSync(at, 'utf8');
    assert.ok(text.includes(from), `${file} has ${from}`);
    fs.writeFileSync(at, text.replace(from, to));
  };
  edit('index.html', '</style>', '#ideas-btn { display: none !important; }</style>');
  edit('i18n.js', "'Feed'", "'Stream'");
  const list = path.join(dir, 'accepted');
  const env = { ...process.env, TMPDIR: temp, TMP: temp, TEMP: temp };
  delete env.AGENTDESK_KEEP_TEMP;
  const compare = () => spawnSync(process.execPath, [path.join(REPO, 'scripts', 'compare-page.js'), '--published', REPO, '--candidate', candidate, '--widths', '570', '--languages', 'en', '--accept', list, '--out', path.join(dir, 'out')], { encoding: 'utf8', env, timeout: 110000 });
  const left = () => fs.readdirSync(temp).filter((name) => name.startsWith('agentdesk-compare-'));
  fs.writeFileSync(list, '');
  const stopped = compare();
  assert.equal(stopped.status, 1, stopped.stdout + stopped.stderr);
  const missing = stopped.stdout.split('\n').filter((line) => line.startsWith('MISSING')).map((line) => line.slice(9).split('  (')[0]);
  assert.ok(missing.includes('#ideas-btn'), stopped.stdout);
  assert.match(stopped.stdout, /CHANGED .*"Feed" -> "Stream"/);
  // each side has folders of its own: a part that copies a path is still one part
  assert.doesNotMatch(stopped.stdout, /^(MISSING|new|CHANGED) .*agentdesk-compare-/m);
  assert.ok(fs.existsSync(path.join(dir, 'out', 'en-570-now.png')));
  assert.deepEqual(left(), [], 'no temp folder stays');
  fs.writeFileSync(list, missing.map((part) => `${part} | en 570 * | decision-1`).join('\n'));
  const accepted = compare();
  assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
  assert.match(fs.readFileSync(path.join(dir, 'out', 'report.txt'), 'utf8'), /^accepted #ideas-btn \| en 570 \* \| decision-1$/m);
  assert.deepEqual(left(), []);
});

test('a temp folder that cannot be removed is a warning and keeps the result', { skip: SKIP, timeout: 180000 }, () => {
  const dir = tmpDir('agentdesk-compare-test-');
  const temp = path.join(dir, 'temp');
  fs.mkdirSync(temp);
  const env = { ...process.env, TMPDIR: temp, TMP: temp, TEMP: temp };
  delete env.AGENTDESK_KEEP_TEMP;
  const list = path.join(dir, 'accepted');
  fs.writeFileSync(list, '');
  // every removal in the script's temp folder throws ENOTEMPTY, as a Chrome cache still being written did
  const run = spawnSync(process.execPath, ['--require', path.join(__dirname, 'support', 'rm-fails.js'), path.join(REPO, 'scripts', 'compare-page.js'), '--published', REPO, '--candidate', REPO,
    '--widths', '570', '--languages', 'en', '--accept', list, '--out', path.join(dir, 'out')], { encoding: 'utf8', env, timeout: 110000 });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /^missing: 0;/m);
  assert.match(run.stderr, /compare-page: warning: could not remove \S*agentdesk-compare-\S+: ENOTEMPTY/);
  assert.doesNotMatch(run.stderr, /could not look/);
});
