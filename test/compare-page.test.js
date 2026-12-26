// scripts/compare-page.js: what the published page had and the candidate lacks stops the release, unless it is accepted by name.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmpDir } = require('./helpers');
const { SKIP } = require('./support/browser-page');
const { missingParts, readAccepted } = require('../scripts/compare-page');

const REPO = path.join(__dirname, '..');

test('a part is missing where it is no longer seen, and an accepted line needs the answer', () => {
  const published = new Map([['#gate', new Set(['en 570 now', 'ar 570 now'])], ['#load', new Set(['en 570 now'])]]);
  const candidate = new Map([['#gate', new Set(['en 570 now'])], ['#load', new Set(['en 570 now'])], ['#more', new Set(['en 570 now'])]]);
  assert.deepEqual(missingParts(published, candidate), [{ part: '#gate', places: ['ar 570 now'] }]);
  assert.deepEqual([...readAccepted('// removed on purpose\n\n#gate | decision-1\n')], [['#gate', 'decision-1']]);
  assert.throws(() => readAccepted('#gate\n'), /owner's answer/);
});

test('a button taken off the page stops the release, and passes once it is accepted', { skip: SKIP, timeout: 240000 }, () => {
  const dir = tmpDir('agentdesk-compare-test-');
  const candidate = path.join(dir, 'candidate');
  fs.cpSync(path.join(REPO, 'plugin'), path.join(candidate, 'plugin'), { recursive: true });
  const page = path.join(candidate, 'plugin', 'monitor', 'index.html');
  fs.writeFileSync(page, fs.readFileSync(page, 'utf8').replace('</style>', '#ideas-btn { display: none !important; }</style>'));
  const list = path.join(dir, 'accepted');
  const compare = () => spawnSync(process.execPath, [path.join(REPO, 'scripts', 'compare-page.js'), '--published', REPO, '--candidate', candidate, '--widths', '570', '--languages', 'en', '--accept', list, '--out', path.join(dir, 'out')], { encoding: 'utf8', timeout: 110000 });
  fs.writeFileSync(list, '');
  const stopped = compare();
  assert.equal(stopped.status, 1, stopped.stdout + stopped.stderr);
  const missing = stopped.stdout.split('\n').filter((line) => line.startsWith('MISSING')).map((line) => line.slice(9).split('  (')[0]);
  assert.ok(missing.includes('#ideas-btn'), stopped.stdout);
  assert.ok(fs.existsSync(path.join(dir, 'out', 'en-570-now.png')));
  fs.writeFileSync(list, missing.map((part) => `${part} | decision-1`).join('\n'));
  const accepted = compare();
  assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
});
