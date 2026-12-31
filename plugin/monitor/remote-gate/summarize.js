'use strict';
// Runs on the gate server, inside the gate image, as code of the runner (never code of the commit under test): reads the TAP logs of
// one run's shards and prints the record the server signs, one JSON line. Its copy on the server is /usr/local/libexec/agentdesk-gate (setup-server.sh).
//   node summarize.js <logs folder> <commit> <tree> <nonce> <runner> <image digest> <shards> <started> <finished> <cpus> <concurrency> [<memory>]
// The folder holds shard-<i>.log and shard-<i>.status for i = 1..shards, and all.log (the run's one log, which the record's hash names).
// TASK-666: also, when gate.sh could read them, shard-<i>.state (docker inspect: "<status> <oomKilled> <exit code>") and shard-<i>.mem
// (the cgroup's "<peak bytes> <oom_kill count>"). They add the optional fields oomKilled, oomKills and peakMemory (and memory, the
// limit), only to say how a run ended: no result depends on them, and a Mac that does not know them reads the record as before.
// result of a shard: pass (exit 0, no failed or cancelled test, some tests), fail (tests failed or were cancelled), none (no result: it
// was stopped, timed out or killed, or never reached its tests). With more than one shard, a shard must also say which files it ran
// (scripts/test.js prints `test shard i/n: k of N files: ...`), count at least one test per file it names (true of top-level test() files, see shardOf), and the shards' files
// together must be the suite's N files, each once.
// The run passes only when every shard passes; a shard that failed makes it a fail, anything else no result.
// One shard (shards off, or a commit that cannot be cut) is the run as before shards, and its record is version 1, which every Mac
// reads: no `shards`, the exit status 1 when there is no status file.
// The Mac (plugin/monitor/lib/remote-gate.js) checks every field again, and the files against the commit's own test files.
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');

const SUMMARY = /^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) (\d+(?:\.\d+)?)$/;
const SKIP = /^\s*ok \d+ - (.*?) # SKIP(?: (.*))?$/;
const FAILED = /^\s*not ok \d+ - (.*?)(?: # (?:TODO|SKIP)\b.*)?$/;
const STOPPED = /^test run: stopped after \d+s/m;
const NO_RESULT_STATUS = [124, 125, 126, 127, 137, 143]; // timeout, docker could not run, killed
const MAX_FAILED = 50;
const SHARD_LINE = /^test shard (\d+)\/(\d+): (\d+) of (\d+) files: (.*)$/m;
const COUNTS = ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'];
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

// What gate.sh saw of a shard's container -> { oomKilled?, oomKills?, peakMemory? }, only the fields it could read
const STATE = /^[a-z]+ (true|false) \d+\s*$/;
const MEM = /^(\d{1,18}) (\d{1,9})\s*$/;
const memoryOf = (stateText, memText) => {
  const fields = {};
  const state = STATE.exec(stateText);
  if (state) fields.oomKilled = state[1] === 'true';
  const mem = MEM.exec(memText);
  if (mem) { fields.oomKills = Number(mem[2]); fields.peakMemory = Number(mem[1]); }
  return fields;
};
// the record's own: any part out of memory, the kills added up, the largest peak (each only when some part has it)
const memoryOfAll = (shards) => {
  const fields = {};
  const has = (name) => shards.filter((shard) => name in shard);
  if (has('oomKilled').length) fields.oomKilled = has('oomKilled').some((shard) => shard.oomKilled);
  if (has('oomKills').length) fields.oomKills = has('oomKills').reduce((sum, shard) => sum + shard.oomKills, 0);
  if (has('peakMemory').length) fields.peakMemory = Math.max(...has('peakMemory').map((shard) => shard.peakMemory));
  return fields;
};
const memoryLimit = (memory) => (/^[1-9]\d?g$/.test(memory || '') ? { memory } : {});

const fullCounts = (counts) => Object.fromEntries(COUNTS.map((name) => [name, counts[name] ?? 0]));

// One shard's log and exit status -> its part of the record. status: the text of its status file, '' when there is none (killed).
const shardOf = ({ text, status, index, total, state = '', mem = '' }) => {
  const exitStatus = /^\d+$/.test(status.trim()) ? Number(status.trim()) : null;
  const { counts, skipped, failed } = summarize(text);
  const said = SHARD_LINE.exec(text);
  const files = said && Number(said[1]) === index && Number(said[2]) === total ? said[5].split(' ').filter(Boolean) : null;
  const filesOk = files !== null && files.length === Number(said[3]);
  let result = exitStatus === null ? 'none' : resultOf({ status: exitStatus, counts, text });
  if (total > 1 && result === 'pass' && !filesOk) result = 'none'; // a part that does not say which files it ran is no pass
  // `node --test` counts a file it ran as one test at least when the file's tests are test() at its top level (a file with no test at
  // all is reported as one, by its name), as every test file here is; a file of describe() blocks only, empty or skipped, counts 0
  // (node 26). So in this suite a part with fewer tests than files did not run them all: no pass
  if (total > 1 && result === 'pass' && counts.tests < files.length) result = 'none';
  return {
    shard: { shard: index, of: total, result, exitStatus, counts: fullCounts(counts), durationMs: Math.round(counts.duration_ms ?? 0), suiteFiles: said ? Number(said[4]) : null, files: filesOk ? files : null, ...memoryOf(state, mem) },
    skipped, failed,
  };
};

// The shards' files together are the suite's, each once, and every shard counts the same suite: '' when so, else what is wrong.
const coverageProblem = (shards) => {
  if (shards.length === 1 && shards[0].files === null) return '';
  if (shards.some(({ files }) => files === null)) return 'a shard did not say which files it ran';
  const suite = new Set(shards.map(({ suiteFiles }) => suiteFiles));
  const all = shards.flatMap(({ files }) => files);
  if (suite.size !== 1) return 'the shards count different suites';
  if (new Set(all).size !== all.length) return 'a file ran in more than one shard';
  if (all.length !== [...suite][0]) return `the shards ran ${all.length} of ${[...suite][0]} files`;
  return '';
};

const combine = (results) => {
  if (results.every((result) => result === 'pass')) return 'pass';
  return results.includes('fail') ? 'fail' : 'none';
};

const main = () => {
  const [dir, commit, tree, nonce, runner, imageDigest, shardCount, startedAt, finishedAt, cpus, concurrency, memory] = process.argv.slice(2);
  const total = Number(shardCount);
  if (!Number.isInteger(total) || total < 1 || total > 64) throw new Error(`bad number of shards: ${shardCount}`);
  const read = (name) => { try { return fs.readFileSync(path.join(dir, name)); } catch { return Buffer.alloc(0); } };
  const small = (name) => read(name).subarray(0, 200).toString('utf8');
  if (total === 1) {
    const text = read('shard-1.log').toString('utf8');
    const statusText = read('shard-1.status').toString('utf8').trim();
    const exitStatus = /^\d+$/.test(statusText) ? Number(statusText) : 1;
    const { counts, skipped, failed } = summarize(text);
    const bytes = read('all.log');
    const record = {
      v: 1, runner, commit, tree, nonce, result: resultOf({ status: exitStatus, counts, text }), exitStatus, counts: fullCounts(counts),
      skipped, failed, logSha256: crypto.createHash('sha256').update(bytes).digest('hex'), logBytes: bytes.length,
      imageDigest, cpus: Number(cpus), concurrency: Number(concurrency), startedAt, finishedAt,
      ...memoryOf(small('shard-1.state'), small('shard-1.mem')), ...memoryLimit(memory),
    };
    process.stdout.write(`${JSON.stringify(record)}\n`);
    return;
  }
  const parts = Array.from({ length: total }, (_, at) => shardOf({ text: read(`shard-${at + 1}.log`).toString('utf8'), status: read(`shard-${at + 1}.status`).toString('utf8'), index: at + 1, total, state: small(`shard-${at + 1}.state`), mem: small(`shard-${at + 1}.mem`) }));
  const shards = parts.map(({ shard }) => shard);
  const problem = coverageProblem(shards);
  const result = problem && combine(shards.map((shard) => shard.result)) === 'pass' ? 'none' : combine(shards.map((shard) => shard.result));
  const bytes = read('all.log');
  const firstBad = shards.find((shard) => shard.exitStatus !== 0);
  const record = {
    v: 2, runner, commit, tree, nonce, result, exitStatus: firstBad ? firstBad.exitStatus ?? -1 : 0,
    counts: fullCounts(Object.fromEntries(COUNTS.map((name) => [name, shards.reduce((sum, shard) => sum + shard.counts[name], 0)]))),
    skipped: parts.flatMap((part) => part.skipped), failed: parts.flatMap((part) => part.failed).slice(0, MAX_FAILED),
    logSha256: crypto.createHash('sha256').update(bytes).digest('hex'), logBytes: bytes.length,
    imageDigest, cpus: Number(cpus), concurrency: Number(concurrency), startedAt, finishedAt, shards, ...(problem ? { problem } : {}),
    ...memoryOfAll(shards), ...memoryLimit(memory),
  };
  process.stdout.write(`${JSON.stringify(record)}\n`);
};

module.exports = { summarize, resultOf, shardOf, coverageProblem, combine, memoryOf };
if (require.main === module) main();
