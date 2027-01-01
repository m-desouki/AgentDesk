// Every program we start on Windows starts with `windowsHide: true` (TASK-86.7). The monitor's server runs with no console of its own
// (control.js starts it detached), so a console program it starts without that option opens a visible window for as long as it runs:
// trial 4 saw one flash when an agent ended and the janitor ran. One rule everywhere, so a call that is moved later still has it.
// This reads the source of plugin/ (the CLI is plugin/cli) and fails on a child_process call that has no windowsHide in its own
// arguments. An options object built elsewhere does not count: write `{ ...options, windowsHide: true }` at the call.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { PLUGIN_DIR } = require('./helpers');

const NAMES = ['spawn', 'exec', 'execFile', 'fork', 'spawnSync', 'execSync', 'execFileSync'];

// Calls that must not hide. Each says why.
const LEFT_OUT = {
  'monitor/lib/card-pictures.js': 'starts the photos app (explorer.exe on Windows), a window the user asked for: it has no console to flash, and hiding would hide the window',
};

const sourceFiles = (dir, found = []) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(file, found);
    else if (/\.[cm]?js$/.test(entry.name)) found.push(file);
    else if (!path.extname(entry.name) && /^#!.*\bnode\b/.test(fs.readFileSync(file, 'utf8').split('\n')[0])) found.push(file); // git hooks
  }
  return found;
};

// The text with comments blanked out and string contents kept, so a call named in a comment is no call, and lines stay where they were
const withoutComments = (text) => {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const two = text.slice(i, i + 2);
    if (two === '//' || two === '/*') {
      const end = two === '//' ? text.indexOf('\n', i) : text.indexOf('*/', i) + 2;
      const stop = end < (two === '//' ? 0 : 2) ? text.length : end;
      out += text.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
      continue;
    }
    const quote = text[i];
    if (quote === '"' || quote === "'" || quote === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== quote) j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (text[i] === '\\') { out += two; i += 2; continue; } // an escape in a regex: \/* starts no comment
    out += text[i];
    i += 1;
  }
  return out;
};

// What stands between the call's parentheses
const argumentsAt = (text, open) => {
  let depth = 0;
  let quote = null;
  for (let i = open; i < text.length; i += 1) {
    const c = text[i];
    if (quote) { if (c === '\\') i += 1; else if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if ('([{'.includes(c)) depth += 1;
    else if (')]}'.includes(c) && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
};

// [{ file, line, name, args }] of every child_process call in the file, also through a default like `{ run = spawnSync }`
const callsIn = (file) => {
  const raw = fs.readFileSync(file, 'utf8');
  if (!raw.includes('child_process')) return [];
  const text = withoutComments(raw);
  const aliases = [...text.matchAll(new RegExp(`\\b([A-Za-z_$][\\w$]*)\\s*=\\s*(?:${NAMES.join('|')})\\b(?!\\s*\\()`, 'g'))].map((m) => m[1]);
  const names = [...new Set([...NAMES, ...aliases])];
  const call = new RegExp(`(require\\(\\s*['"](?:node:)?child_process['"]\\s*\\)\\s*\\.\\s*|[^.\\w$]|^)(${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\s*\\(`, 'gm');
  const calls = [];
  for (const match of text.matchAll(call)) {
    const at = match.index + match[1].length;
    if (/\bfunction\s*$/.test(text.slice(Math.max(0, at - 12), at))) continue; // a declaration, not a call
    calls.push({ file, line: text.slice(0, at).split('\n').length, name: match[2], args: argumentsAt(text, match.index + match[0].length - 1) });
  }
  return calls;
};

// Shapes that start a program in a way callsIn cannot follow: a file of plugin/ must not have them
const NAME = `(?:${NAMES.join('|')})\\b`;
const REQUIRE = `require\\(\\s*['"](?:node:)?child_process['"]\\s*\\)`;
const UNREADABLE = [
  ['child_process as a namespace', new RegExp(`(?<!\\}\\s*=\\s*)${REQUIRE}(?!\\s*\\.)`)],
  ['a renamed destructure', new RegExp(`\\{[^{}]*\\b${NAME}\\s*:[^{}]*\\}\\s*=\\s*${REQUIRE}`)],
  ['promisify of a child_process function', new RegExp(`\\bpromisify\\(\\s*(?:${REQUIRE}\\s*\\.\\s*)?${NAME}`)],
  ['a fallback to a child_process function', new RegExp(`(?:\\|\\||\\?\\?)\\s*(?:${REQUIRE}\\s*\\.\\s*)?${NAME}(?!\\s*\\()`)],
];
const unreadableIn = (file) => {
  const raw = fs.readFileSync(file, 'utf8');
  if (!raw.includes('child_process')) return [];
  const text = withoutComments(raw);
  return UNREADABLE.filter(([, shape]) => shape.test(text)).map(([what]) => what);
};

const relative = (file) => path.relative(PLUGIN_DIR, file).split(path.sep).join('/');

test('every child_process call in plugin/ passes windowsHide, apart from the calls left out', () => {
  const calls = sourceFiles(PLUGIN_DIR).flatMap(callsIn);
  assert.ok(calls.length > 50, `the scan found only ${calls.length} calls: it is broken`);
  const missing = calls.filter((c) => !LEFT_OUT[relative(c.file)] && !/\bwindowsHide:\s*true\b/.test(c.args))
    .map((c) => `plugin/${relative(c.file)}:${c.line} ${c.name}(…) has no windowsHide`);
  assert.deepEqual(missing, [], `add windowsHide: true at the call (or, for a program whose window must be seen, an entry in LEFT_OUT with why):\n${missing.join('\n')}`);
});

test('no file of plugin/ starts programs in a shape the scan cannot read', () => {
  const found = sourceFiles(PLUGIN_DIR).flatMap((file) => unreadableIn(file).map((what) => `plugin/${relative(file)}: ${what}`));
  assert.deepEqual(found, [], `write it as a destructure of require('child_process') and call the function by its own name:\n${found.join('\n')}`);
});

test('the left-out list names files that are there and still start programs without windowsHide', () => {
  const stale = Object.keys(LEFT_OUT).filter((name) => {
    const file = path.join(PLUGIN_DIR, name);
    return !fs.existsSync(file) || callsIn(file).every((c) => /\bwindowsHide:\s*true\b/.test(c.args));
  });
  assert.deepEqual(stale, [], 'these entries of LEFT_OUT are not needed any more: remove them');
});

test('the scan sees the call shapes it must see', () => {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'windows-hide-'));
  const file = path.join(dir, 'sample.js');
  fs.writeFileSync(file, [
    "const { spawn, execFileSync } = require('child_process');",
    "spawn('a', [], { stdio: 'inherit' });",
    "execFileSync('b', ['x)'], { windowsHide: true });",
    "require('child_process').spawnSync('c', [], {});",
    "const probe = ({ run = execFileSync } = {}) => run('d', [], { cwd: '/' });",
    "/x/.exec('not a child');",
    "// spawn('in a comment')",
  ].join('\n'));
  try {
    assert.deepEqual(callsIn(file).map((c) => [c.line, c.name, /\bwindowsHide\b/.test(c.args)]),
      [[2, 'spawn', false], [3, 'execFileSync', true], [4, 'spawnSync', false], [5, 'run', false]]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
