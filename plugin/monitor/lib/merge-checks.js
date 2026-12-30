'use strict';
// The short runs `merge` does around its full gates (TASK-652, decision-353). None of them ever moves a protected branch on its own:
//   quick checks  gate.quickCommand (this project: `npm run guards`), run in the merge checkout before a full gate. Red, and green on
//                 the protected branch: the branch that turns it red is named failing with no full run (lib/merge-batch.js).
//   test files    gate.filesCommand (this project: `node scripts/test.js --test-reporter=tap`), the failing files of a full run given as
//                 its arguments: rerun once, run on the protected branch's tree, and used to bisect a batch.
//   failures      the tests a run failed, read from its TAP output (the remote runner's log, gate.filesCommand with
//                 --test-reporter=tap). Other output (node's spec reporter: a local gate's `npm test`) says nothing sure, and the bisect
//                 runs full gates as before.
// A failing test is known by its file and its whole path, "a.test.js > suite > test" (parents from TAP's nesting, never from its
// comments or from error text). A suite or a test that failed only because a subtest did (failureType subtestsFailed) is left out,
// its failing subtests stand for it; a file that failed as a whole is "file:<name>.test.js". Anything that would make two failures
// one, or hide one, makes the whole run unsure: a key seen twice, a parent marked subtestsFailed with no failing child, a failure
// with no test file.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { withoutProjectPointers } = require('./env-names');

const REPO_VARIABLES = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_NAMESPACE', 'GIT_PREFIX'];
const cleanEnv = () => withoutProjectPointers(Object.fromEntries(Object.entries(process.env).filter(([name]) => !REPO_VARIABLES.includes(name))));
const MAX_OUTPUT = 64 * 1024 * 1024;
const QUICK_LIMIT_S = 600;
const FILES_LIMIT_S = 1800;

const TEST_FILE = /([^/\\'"\s]+\.test\.[cm]?[jt]s)$/;
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
const TAP_RESULT = /^( *)(not ok|ok) \d+ - (.*?)(?: # (TODO|SKIP)\b.*)?$/;
const SUMMARY = /^# (tests|pass|fail|cancelled) (\d+)$/;
const SPEC_SUMMARY = /^ℹ (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) /;
const unescapeTap = (name) => name.replace(/\\#/g, '#').replace(/\\\\/g, '\\');
const fileOf = (where) => (TEST_FILE.exec(String(where || '').trim()) || [])[1] || '';
const isFileName = (name) => Boolean(fileOf(name)) && fileOf(name) === name.trim().split(/[\\/]/).pop();

// The YAML block of the result line at lines[at], indented `indent`: its own keys only (indent + 2), the first of each, so that an
// error text or a stack (deeper, or after) never sets location or failureType -> { location, failureType }.
const blockOf = (lines, at, indent) => {
  const own = ' '.repeat(indent + 2);
  const keys = {};
  if ((lines[at + 1] || '') !== `${own}---`) return keys;
  for (let i = at + 2; i < lines.length; i++) {
    const line = lines[i];
    if (line === `${own}...`) break;
    if (!line.startsWith(own) || line[own.length] === ' ') continue;
    const key = /^(\w+): (.*)$/.exec(line.slice(own.length));
    if (key && !(key[1] in keys)) keys[key[1]] = key[2];
  }
  const location = /^'(.*?):\d+:\d+'$/.exec(keys.location || '');
  const failureType = /^'(\w+)'$/.exec(keys.failureType || '');
  return { location: location ? location[1] : '', failureType: failureType ? failureType[1] : '' };
};

// The TAP text of a run -> { names: [key], files: { key -> 'x.test.js' }, counted: { tests, pass, fail, cancelled } | null, unsure }.
// Node prints the results of a test's subtests (deeper) before its own line, so each failure waits at its indent until its parent's
// line gives it the parent's name.
const streamFailures = (text) => {
  const lines = String(text || '').replace(ANSI, '').split(/\r?\n/);
  let counted = null, unsure = false, versions = 0;
  let waiting = []; // { indent, file, path: [names] }: failures not yet under their parent
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at];
    // a real TAP stream: one version line, one summary, no spec summary. In TAP, node prefixes a test's own output with "# ", so
    // these can only come from the runner; the spec reporter passes a test's output raw, and a test printing TAP there must not count
    if (line === 'TAP version 13') { versions += 1; continue; }
    if (SPEC_SUMMARY.test(line)) { unsure = true; continue; }
    const total = SUMMARY.exec(line);
    if (total) {
      if (counted && total[1] in counted) unsure = true;
      counted = { ...(counted || {}), [total[1]]: Number(total[2]) };
      continue;
    }
    const result = TAP_RESULT.exec(line);
    if (!result) continue;
    if (versions !== 1) unsure = true; // a result before the version line, or after a second one
    const indent = result[1].length, name = unescapeTap(result[3]);
    const children = waiting.filter((one) => one.indent > indent);
    waiting = [...waiting.filter((one) => one.indent <= indent), ...children.map((one) => ({ ...one, indent, path: [name, ...one.path] }))];
    if (result[2] !== 'not ok' || result[4]) continue;
    const { location, failureType } = blockOf(lines, at, indent);
    if (failureType === 'subtestsFailed') { if (!children.length) unsure = true; continue; }
    waiting.push({ indent, file: fileOf(location) || (isFileName(name) ? fileOf(name) : ''), path: [name], whole: isFileName(name) });
  }
  if (versions !== 1) unsure = true;
  const found = new Map();
  for (const one of waiting) {
    if (!one.file) unsure = true;
    const key = one.whole && one.path.length === 1 ? `file:${one.file}` : `${one.file} > ${one.path.join(' > ')}`;
    if (found.has(key)) unsure = true;
    found.set(key, one.file);
  }
  return { names: [...found.keys()], files: Object.fromEntries(found), counted, unsure };
};

// The runner's log of a run cut in shards (TASK-651, plugin/monitor/remote-gate/gate.sh): each shard's TAP under a column-0 line
// "# AgentDesk remote gate: shard i/n, exit status s". Every part is read as one stream with the rules above and must be sure on its own;
// the failures are their union, the counts their sums. Unsure: a shard whose exit status does not match its stream (0 with no
// failure, 1 with some), no text before the first header, headers 1..n in order with the same n,
// n the number of shards the signed record names (shards; 1 or none: the log is one stream as before), and a key in two shards.
// A test cannot print such a header and pass unseen: it would cut its own shard's stream into parts that are not sure.
const SHARD_HEADER = /^# AgentDesk remote gate: shard (\d+)\/(\d+), exit status (\S+)$/;
const failuresInLog = (text, { shards = 0 } = {}) => {
  const lines = String(text || '').split(/\r?\n/);
  const heads = lines.map((line, at) => [SHARD_HEADER.exec(line), at]).filter(([found]) => found);
  if (!heads.length && !(shards > 1)) return streamFailures(text);
  const total = heads.length ? Number(heads[0][0][2]) : 0;
  let unsure = total < 2 || (shards > 0 && shards !== total) || heads.length !== total || heads[0][1] !== 0
    || heads.some(([found], i) => Number(found[1]) !== i + 1 || Number(found[2]) !== total);
  const found = new Map();
  const counted = {};
  heads.forEach(([head, at], i) => {
    const part = streamFailures(lines.slice(at + 1, i + 1 < heads.length ? heads[i + 1][1] : lines.length).join('\n'));
    if (part.unsure || !part.counted) unsure = true;
    // the shard's exit status must say what its stream says: 0 with no failure, 1 with some; anything else (none: killed, a time
    // limit, docker) and the stream may not be the whole shard
    const failed = (part.counted?.fail || 0) + (part.counted?.cancelled || 0);
    if (!((head[3] === '0' && failed === 0) || (head[3] === '1' && failed > 0))) unsure = true;
    for (const [key, value] of Object.entries(part.counted || {})) counted[key] = (counted[key] || 0) + value;
    for (const key of part.names) { if (found.has(key)) unsure = true; found.set(key, part.files[key]); }
  });
  return { names: [...found.keys()], files: Object.fromEntries(found), counted: heads.length ? counted : null, unsure: Boolean(unsure) };
};

// The failures of a full gate that `merge` ran on `commit` under the id `task`, from the log its checks.json record names
// (verify.js writes one, and the remote gate keeps the runner's log here too) -> { names, files: ['x.test.js'] } or null when nothing
// sure can be said: no record of this commit, a run that ended early, no log, a log without its counts, an unsure run (above), a failure that is no test or whose file is not known,
// or a file not in the checkout's test folder (testDir: there).
const failuresOfGate = ({ config, task, commit, testDir }) => {
  let record;
  try { record = JSON.parse(fs.readFileSync(path.join(config.stateDir, 'checks.json'), 'utf8'))[task]; } catch { return null; }
  // a run that ended early (time limit, a signal, a sleep: verify.js writes a note) may not have reached every test
  if (!record || record.result !== 'failed' || record.exitCode !== 1 || record.note || !record.commit || !commit.startsWith(record.commit) || !record.log) return null;
  let text;
  try {
    const stat = fs.statSync(record.log);
    if (!stat.isFile() || stat.size > MAX_OUTPUT) return null;
    text = fs.readFileSync(record.log, 'utf8');
  } catch { return null; }
  const { names, files, counted, unsure } = failuresInLog(text, { shards: Number.isInteger(record.shards) ? record.shards : 0 });
  if (unsure || !counted || !(counted.fail + (counted.cancelled || 0) > 0) || !names.length) return null;
  const list = [...new Set(names.map((name) => files[name]))];
  if (list.some((file) => !file || !fs.existsSync(path.join(testDir, file)))) return null;
  return { names, files: list.sort() };
};

// A command of the owner's config in `dir`, through sh (like a lane: it is the project's own command), in a process group of its own
// that a stop of `merge` or the time limit ends whole -> { status, signal, timedOut, output }. The output is also written to `log`.
// AGENTDESK_MERGE_RUN marks it as a merge's: scripts/test.js then records no test run, so the load guard never pauses it (TASK-672, P4-F34).
const runCommand = (command, { dir, limitSeconds, log }) => new Promise((resolve) => {
  const child = spawn('/bin/sh', ['-c', command], { cwd: dir, env: { ...cleanEnv(), AGENTDESK_TEST_TIMEOUT_S: '0', AGENTDESK_MERGE_RUN: '1' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true, windowsHide: true });
  const stop = (signal) => { try { process.kill(-child.pid, signal); } catch { /* gone */ } };
  const chunks = [];
  let size = 0, timedOut = false;
  const take = (chunk) => { size += chunk.length; if (size <= MAX_OUTPUT) chunks.push(chunk); };
  child.stdout.on('data', take);
  child.stderr.on('data', take);
  const release = require('./merge-stop').forward(child, { group: true });
  const timer = setTimeout(() => { timedOut = true; stop('SIGTERM'); setTimeout(() => stop('SIGKILL'), 8000).unref(); }, limitSeconds * 1000);
  const settle = (status, signal) => {
    clearTimeout(timer);
    release();
    stop('SIGKILL'); // what the group left behind does not outlive the run
    const output = Buffer.concat(chunks).toString('utf8');
    if (log) { try { fs.mkdirSync(path.dirname(log), { recursive: true }); fs.writeFileSync(log, `$ ${command}\n${output}\nexit ${status === null ? signal : status}${timedOut ? ' (time limit)' : ''}\n`); } catch { /* the log only goes without it */ } }
    resolve({ status, signal, timedOut, output });
  };
  child.on('error', () => settle(null, 'error'));
  child.on('close', settle);
});

const linkModules = (config, dir) => require('./gate-preflight').ensureNodeModules({ target: dir, mainRepo: config.repo, merge: true }).ok;
const logOf = (config, kind, commit) => path.join(config.stateDir, 'logs', `merge-${kind}-${commit.slice(0, 12)}-${Date.now().toString(36)}.log`);

// gate.quickCommand in `dir` -> 'pass' | 'fail' | 'none' (no command, no modules, stopped, over its limit) and its log.
const runQuick = async ({ config, dir, commit }) => {
  const command = config.gate.quickCommand;
  if (!command || !linkModules(config, dir)) return { result: 'none', log: '' };
  const log = logOf(config, 'quick', commit);
  const { status, signal, timedOut } = await runCommand(command, { dir, limitSeconds: QUICK_LIMIT_S, log });
  return { result: timedOut || signal || status === null ? 'none' : status === 0 ? 'pass' : 'fail', log };
};

// gate.filesCommand with `files` (names in the test folder, given as <testDir>/<file> from the checkout) in `dir`
// -> { result: 'pass' | 'fail' | 'none', names } . A red run that names no failing test says nothing ('none').
const runFiles = async ({ config, dir, commit, files }) => {
  const command = config.gate.filesCommand;
  if (!command || !files.length || !linkModules(config, dir)) return { result: 'none', names: [] };
  const folder = path.relative(config.repo, config.gate.testDir) || '.';
  const quoted = files.map((file) => `'${path.join(folder, file).replace(/'/g, "'\\''")}'`).join(' ');
  const { status, signal, timedOut, output } = await runCommand(`${command} ${quoted}`, { dir, limitSeconds: FILES_LIMIT_S, log: logOf(config, 'files', commit) });
  if (timedOut || signal || status === null) return { result: 'none', names: [] };
  if (status === 0) return { result: 'pass', names: [] };
  const { names, unsure, counted } = failuresInLog(output);
  // a run that died half way has no counts and only a part of the list: a name missing from it would read as "passes here"
  return names.length && !unsure && counted && counted.fail + (counted.cancelled || 0) > 0 ? { result: 'fail', names } : { result: 'none', names: [] };
};

// The files a local full gate failed in, from its spec output (`npm test` prints node's spec reporter), for the recheck of the remote
// gate (decision-356) -> ['x.test.js'] or null when not sure. Only the runner's closing list counts: one "✖ failing tests:" line at
// column 0, after every test ran, and each "test at <file>" after it. A test's own output comes before that list (the spec reporter
// passes it raw), so a second list, a summary key twice, or no list at all makes it unsure.
const SPEC_COUNT = /^ℹ (tests|pass|fail|cancelled) (\d+)$/;
const specFailingFiles = (text) => {
  const lines = String(text || '').replace(ANSI, '').split(/\r?\n/);
  const counted = {};
  let list = -1;
  for (const [at, line] of lines.entries()) {
    const total = SPEC_COUNT.exec(line);
    if (total) { if (total[1] in counted) return null; counted[total[1]] = Number(total[2]); }
    if (line === '✖ failing tests:') { if (list >= 0) return null; list = at; }
  }
  if (list < 0 || !(counted.fail + (counted.cancelled || 0) > 0)) return null;
  const files = lines.slice(list + 1).map((line) => /^test at (.*?):\d+:\d+$/.exec(line)).filter(Boolean).map((found) => fileOf(found[1]));
  // fewer places than failures: one has no location and would not run again. (A test that failed only by its subtests is counted
  // but not listed, so such a run says nothing: the runner is distrusted as before.)
  if (files.length < counted.fail + (counted.cancelled || 0)) return null;
  return files.length && files.every(Boolean) ? [...new Set(files)].sort() : null;
};

// decision-356: the local recheck of a remote gate failed where the runner passed. The files it failed in run once more here
// (gate.filesCommand) -> 'pass' only when that rerun is green; anything else ('fail', 'none': no command, no sure list of files, a
// record that is not this commit's, a run that ended early) and the runner is distrusted, as before.
const rerunLocalFailures = async ({ config, task, dir, commit, run = runFiles }) => {
  if (!config.gate.filesCommand) return 'none';
  let record;
  try { record = JSON.parse(fs.readFileSync(path.join(config.stateDir, 'checks.json'), 'utf8'))[task]; } catch { return 'none'; }
  if (!record || record.result !== 'failed' || record.exitCode !== 1 || record.note || !record.commit || !commit.startsWith(record.commit) || !record.log) return 'none';
  let text;
  try {
    const stat = fs.statSync(record.log);
    if (!stat.isFile() || stat.size > MAX_OUTPUT) return 'none';
    text = fs.readFileSync(record.log, 'utf8');
  } catch { return 'none'; }
  const tap = failuresInLog(text);
  const files = tap.counted && !tap.unsure && tap.names.length ? [...new Set(Object.values(tap.files))].sort() : specFailingFiles(text);
  const testDir = path.join(dir, path.relative(config.repo, config.gate.testDir));
  if (!files || files.some((file) => !file || !fs.existsSync(path.join(testDir, file)))) return 'none';
  const again = await run({ config, dir, commit, files });
  return again.result === 'pass' ? 'pass' : again.result;
};

module.exports = { failuresInLog, failuresOfGate, runQuick, runFiles, specFailingFiles, rerunLocalFailures };
