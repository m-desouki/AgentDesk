// CHANGELOG.md is merged with merge=union (.gitattributes), which keeps the lines of both sides: a bullet that two
// branches carry, or that one of them reworded, piles up in "Unreleased" without a conflict.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

// The bullets of "Unreleased" that appear more than once. A bullet with a bold lead is known by that lead, so two
// wordings of one change count as a repeat; any other bullet by its whole text, its indented lines included.
function repeatedBullets(changelog) {
  const bullets = [];
  let unreleased = false;
  let open = false;
  for (const line of changelog.split(/\r?\n/)) {
    if (line.startsWith('## ')) unreleased = /^## \[?Unreleased\b/i.test(line);
    const start = unreleased && /^[-*] +(.*)$/.exec(line);
    const more = open && /^\s+\S/.test(line);
    if (start) bullets.push(start[1].trim());
    else if (more) bullets[bullets.length - 1] += `\n${line.trim()}`;
    open = Boolean(start) || more;
  }
  const keys = bullets.map((bullet) => /^\*\*.+?\*\*/.exec(bullet)?.[0] ?? bullet);
  return [...new Set(keys.filter((key, index) => keys.indexOf(key) !== index))];
}

test('no bullet is repeated in the Unreleased section of the CHANGELOG', () => {
  const changelog = fs.readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf8');
  assert.deepEqual(repeatedBullets(changelog), [], 'keep one bullet of each in "Unreleased": the newest wording');
});

test('the check finds what a union merge leaves behind, and only in Unreleased', () => {
  const changelog = (...lines) => ['# Changelog', '', '## Unreleased', '', ...lines, '', '## 1.0.0', '', '- old', '- old', ''].join('\n');
  assert.deepEqual(repeatedBullets(changelog('- **A.** one', '- two', '- **B.** three', '  - sub', '- old')), []);
  assert.deepEqual(repeatedBullets(changelog('- **A.** one', '- two', '- **A.** one, reworded', '- two')), ['**A.**', 'two']);
  assert.deepEqual(repeatedBullets(changelog('### Added', '- two', '### Fixed', '- two')), ['two']);
  assert.deepEqual(repeatedBullets(changelog('- two', '', '## Unreleased', '', '- two')), ['two']);
  assert.deepEqual(repeatedBullets(changelog('- two', '  first', '- two', '  second')), []);
});
