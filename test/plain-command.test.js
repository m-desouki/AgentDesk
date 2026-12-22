// The command a step card shows and its Copy button copies has no characters the owner cannot see.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { PLUGIN_DIR } = require('./helpers');
const { plainCommand } = require('../plugin/monitor/lib/plain-command');

test('invisible characters are dropped from a card\'s command, what is visible stays', () => {
  for (const [input, expected] of [
    ['npm test', 'npm test'],
    ['npm test\n', 'npm test'], // a line break at the end would run it on paste
    ['cd app\r\nnpm test', 'cd app\nnpm test'],
    ['echo a\u200bb\u2060c\ufeff', 'echo abc'],
    ['echo \u202egpj.exe\u202c \u2066x\u2069', 'echo gpj.exe x'],
    ['ls\u0003\u001b[31m -la\u0008', 'ls[31m -la'],
    ['git\u00a0status\t-s', 'git status -s'],
    ['echo \u{e0041}\u{e0042}ok\u3164', 'echo ok'],
    ['echo "\u0645\u0631\u062d\u0628\u0627 \u00e9 \u{1f600}"', 'echo "\u0645\u0631\u062d\u0628\u0627 \u00e9 \u{1f600}"'],
    ['a\u2800b\u2800', 'a b'], // the blank braille pattern looks like a space
    ['echo a\u2065\u{e0080}\u{e0fff}\u034fb', 'echo ab'],
    [undefined, ''],
  ]) assert.equal(plainCommand(input), expected, JSON.stringify(input));
});

test('every card the server sends goes through it, and the page shows where a line ends', () => {
  const read = (name) => fs.readFileSync(path.join(PLUGIN_DIR, 'monitor', name), 'utf8');
  assert.match(read('server.js'), /command: plainCommand\(a\.command\)/);
  assert.equal(read('index.html').match(/\$\{esc\(shownCommand\(u\.command\)\)\}<\/code>/g).length, 2);
});
