'use strict';
// Runs on the gate server, inside the gate image, as code of the runner (never code of the commit under test): reads the TAP log of
// one run and prints the record the server signs, one JSON line. Its copy on the server is /usr/local/libexec/agentdesk-gate (setup-server.sh).
//   node summarize.js <log> <commit> <tree> <nonce> <runner> <image digest> <exit status> <started> <finished> <cpus> <concurrency>
// result: pass (exit 0, no failed or cancelled test, some tests), fail (tests failed or were cancelled), none (no result: the run was
// stopped or timed out, or never reached its tests). The Mac (plugin/monitor/lib/remote-gate.js) checks every field again.
const fs = require('fs');
const crypto = require('crypto');

const SUMMARY = /^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) (\d+(?:\.\d+)?)$/;
const SKIP = /^\s*ok \d+ - (.*?) # SKIP(?: (.*))?$/;
const FAILED = /^\s*not ok \d+ - (.*?)(?: # (?:TODO|SKIP)\b.*)?$/;
const STOPPED = /^test run: stopped after \d+s/m;
const NO_RESULT_STATUS = [124, 125, 126, 127, 137, 143]; // timeout, docker could not run, killed
const MAX_FAILED = 50;
const unescape = (name) => name.replace(/\\#/g, '#').replace(/\\\\/g, '\\');

const summarize = (text) => {
  const counts = {};
  const skipped = [];
  const failed = [];
  for (const line of text.split('\n')) {
    const total = SUMMARY.exec(line);
    if (total) { counts[total[1]] = Number(total[2]); continue; } // the last block wins: the runner's own, at the end
    const skip = SKIP.exec(line);
    if (skip) { skipped.push({ name: unescape(skip[1]), reason: (skip[2] || '').trim() }); continue; }
    const fail = FAILED.exec(line);
    if (fail && failed.length < MAX_FAILED) failed.push(unescape(fail[1]));
  }
  return { counts, skipped, failed };
};

const resultOf = ({ status, counts, text }) => {
  const ran = Number.isInteger(counts.tests) && counts.tests > 0;
  if (!ran || STOPPED.test(text) || NO_RESULT_STATUS.includes(status)) return 'none';
  if (status === 0 && counts.fail === 0 && counts.cancelled === 0) return 'pass';
  return counts.fail > 0 || counts.cancelled > 0 ? 'fail' : 'none';
};

const main = () => {
  const [log, commit, tree, nonce, runner, imageDigest, status, startedAt, finishedAt, cpus, concurrency] = process.argv.slice(2);
  const bytes = fs.readFileSync(log);
  const text = bytes.toString('utf8');
  const { counts, skipped, failed } = summarize(text);
  const exitStatus = Number(status);
  const record = {
    v: 1, runner, commit, tree, nonce, result: resultOf({ status: exitStatus, counts, text }), exitStatus,
    counts: { tests: counts.tests ?? 0, pass: counts.pass ?? 0, fail: counts.fail ?? 0, cancelled: counts.cancelled ?? 0, skipped: counts.skipped ?? 0, todo: counts.todo ?? 0 },
    skipped, failed, logSha256: crypto.createHash('sha256').update(bytes).digest('hex'), logBytes: bytes.length,
    imageDigest, cpus: Number(cpus), concurrency: Number(concurrency), startedAt, finishedAt,
  };
  process.stdout.write(`${JSON.stringify(record)}\n`);
};

module.exports = { summarize, resultOf };
if (require.main === module) main();
