// The row of a background job closes when the job ends, also when a subagent started it: Claude Code tells the result to that agent alone and
// no hook hears of it (seen with 2.1.355). And a job that runs and says nothing stays open. The shells here are real processes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { MONITOR_DIR, makeProject, startScript, tmpDir, waitFor } = require('./helpers');
const { session, shellTask, resultPrompt, agentsOf, rowOf } = require('./support/hook-events');
const { sweepJobs, settleJobs, STALE_JOB_MS } = require(path.join(MONITOR_DIR, 'lib', 'background-jobs'));
const { shellIn, lookAtShells, elapsedMs } = require(path.join(MONITOR_DIR, 'lib', 'job-process'));
const { stallOf, isPresumedGone } = require(path.join(MONITOR_DIR, 'lib', 'agent-stall'));
const { closeEndedAgents } = require(path.join(MONITOR_DIR, 'lib', 'ended-agents'));
const { pidSpace } = require(path.join(MONITOR_DIR, 'lib', 'file-lock'));
const { processListRefused } = require(path.join(MONITOR_DIR, 'lib', 'platform'));

// A command sandbox may refuse `ps`, and without it no job is ever seen to end: those tests cannot say anything there.
const NEEDS_PS = { skip: processListRefused() && '`ps` is refused here (a command sandbox?): run outside it' };
const MIN = 60 * 1000;
const AGENT = { id: 'abc123def456' };
const OTHER = { id: 'fff123def456' };
const GATE = { gate: { jobCommands: ['\\bnpm test\\b'] } };
const jobOf = (project, taskId) => Object.values(agentsOf(project)).find((row) => row.agentId === taskId);
const feedOf = (project) => fs.readFileSync(path.join(project.stateDir, 'feed.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
const configOf = (project) => ({ stateDir: project.stateDir, language: 'en' });
const edit = (project, change) => { const agents = agentsOf(project); change(agents); fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify(agents)); };

// A job as Claude Code runs it: a shell of its own, a child of this process as the hooks are.
// The command mentions the tests, so it is recorded, and waits for the file `end`, or until this process is gone: a run that is cut off writes no file. The path comes from the environment: in the command, a
// temp folder named after a task (task-12) would make the job that task's.
const started = new Set();
test.after(() => { for (const child of started) child.kill('SIGKILL'); });
const startJob = async (taskId) => {
  const dir = tmpDir('agentdesk-job-');
  const end = path.join(dir, 'end');
  const command = `echo "it's npm test ${taskId}" > /dev/null\nwhile [ ! -e "$JOB_END" ] && kill -0 "$TEST_OWNER_PID" 2>/dev/null; do sleep 0.1; done # \u0627\u062e\u062a\u0628\u0627\u0631`;
  const child = spawn('sh', ['-c', `true && eval '${command.replace(/'/g, `'"'"'`)}' < /dev/null && true`], { stdio: 'ignore', env: { ...process.env, JOB_END: end } });
  started.add(child);
  const exited = new Promise((resolve) => child.on('exit', () => { started.delete(child); resolve(); }));
  return { command, child, finish: async () => { fs.writeFileSync(end, ''); await exited; } };
};
const AS_CLAUDE = { env: { CLAUDE_PID: String(process.pid) } }; // this process stands for Claude Code
const record = (project, s, agent, taskId, job) => {
  s.after(agent, 'Bash', { command: job.command, run_in_background: true }, { stdout: '', stderr: '', backgroundTaskId: taskId });
  return jobOf(project, taskId);
};
const startAgent = (s, agent) => { s.launch(`call-${agent.id}`, { description: 'TASK-7 build', run_in_background: true }); s.start(agent); s.answer(`call-${agent.id}`, agent, 'async_launched'); };

test('JE1: a subagent\'s job that ended is closed at the next sweep, while its agent still works; one that runs is not', NEEDS_PS, async () => {
  const project = makeProject({ config: GATE });
  const s = session(project, AS_CLAUDE);
  startAgent(s, AGENT);
  const [ends, runs] = [await startJob('bends1'), await startJob('bruns1')];
  assert.deepEqual(record(project, s, AGENT, 'bends1', ends).shell, { pid: ends.child.pid, space: pidSpace() });
  assert.equal(record(project, s, AGENT, 'bruns1', runs).shell.pid, runs.child.pid);
  assert.deepEqual(await sweepJobs(configOf(project)), [], 'both run');
  await ends.finish();
  assert.deepEqual(await sweepJobs(configOf(project)), [jobOf(project, 'bends1').id]);
  const row = jobOf(project, 'bends1');
  assert.deepEqual([row.status, row.step, row.endedAt], ['stopped', 'ended, its result goes to its agent', row.updatedAt], 'ended, and never called a success');
  assert.equal(jobOf(project, 'bruns1').status, 'working');
  assert.equal(rowOf(project, AGENT).status, 'working');
  assert.deepEqual([feedOf(project).at(-1).kind, /goes to the agent/.test(feedOf(project).at(-1).text)], ['info', true], 'nothing is asked of the owner');
  assert.deepEqual(await sweepJobs(configOf(project)), [], 'once');
  await runs.finish();
});

test('JE2: a job that runs for hours without a word stays open, with no silence notice and not as "no updates"', NEEDS_PS, async () => {
  const project = makeProject({ config: GATE });
  const s = session(project, AS_CLAUDE);
  const job = await startJob('bquiet');
  record(project, s, AGENT, 'bquiet', job);
  const later = Date.now() + 40 * MIN;
  assert.equal(stallOf(jobOf(project, 'bquiet'), later).level, 'bad', 'as it was before the sweep looked');
  assert.deepEqual(await sweepJobs(configOf(project), { now: later }), []);
  const row = jobOf(project, 'bquiet');
  assert.deepEqual([row.status, stallOf(row, later), isPresumedGone(row, later + 50 * MIN)], ['working', null, false]);
  assert.deepEqual(closeEndedAgents({ stateDir: project.stateDir, now: later + 24 * 60 * MIN }), [], 'the sweep for agents leaves a job alone');
  await job.finish();
});

test('JE3: the agent\'s own turn that ends without the job closes it, also where processes cannot be seen; a listed one and another agent\'s stay', () => {
  const project = makeProject();
  const s = session(project);
  startAgent(s, AGENT);
  startAgent(s, OTHER);
  s.background(AGENT, 'npm run deploy -- deploy 1a2b3c4', 'bover1');
  s.background(AGENT, 'ssh srv systemd-run x', 'bruns1');
  s.background(OTHER, 'ssh srv systemd-run y', 'bother');
  s.background(null, 'ssh srv systemd-run z', 'bmain1');
  s.agentStop(AGENT, [shellTask('bruns1')]);
  assert.deepEqual(['bover1', 'bruns1', 'bother', 'bmain1'].map((id) => jobOf(project, id).status), ['stopped', 'working', 'working', 'working']);
  s.before(AGENT, 'SubagentHandback');
  s.after(AGENT, 'SubagentHandback');
  s.agentStop(AGENT, []);
  assert.equal(jobOf(project, 'bruns1').status, 'stopped', 'a report handed back first changes nothing');
});

test('JE4: an older Claude Code sends no list with the stop: nothing is concluded from that', () => {
  const project = makeProject();
  const s = session(project, { older: true });
  startAgent(s, AGENT);
  s.background(AGENT, 'npm run deploy -- deploy 1a2b3c4', 'bjob1');
  s.agentStop(AGENT);
  assert.equal(jobOf(project, 'bjob1').status, 'working');
});

test('JE5: the session\'s own job has five minutes for its result, and a result that comes later still counts', NEEDS_PS, async () => {
  const project = makeProject({ config: GATE });
  const s = session(project, AS_CLAUDE);
  const job = await startJob('bmain1');
  record(project, s, null, 'bmain1', job);
  await job.finish();
  const now = Date.now();
  assert.deepEqual(await sweepJobs(configOf(project), { now }), []);
  assert.deepEqual(await sweepJobs(configOf(project), { now: now + 4 * MIN }), []);
  assert.equal(jobOf(project, 'bmain1').status, 'working');
  assert.equal((await sweepJobs(configOf(project), { now: now + 5 * MIN })).length, 1);
  const row = jobOf(project, 'bmain1');
  assert.deepEqual([row.status, row.step, row.endedAt], ['stopped', 'ended, its result did not arrive', new Date(now).toISOString()]);
  s.prompt(resultPrompt('bmain1', 'completed', 0));
  assert.deepEqual([jobOf(project, 'bmain1').status, jobOf(project, 'bmain1').noResult], ['done', undefined]);
});

test('a job older than the stale limit stays open while it gives signs of life; one closed for silence still takes its result', () => {
  const project = makeProject();
  const s = session(project);
  s.background(null, 'ssh srv systemd-run z', 'blong1');
  const now = Date.now();
  const old = new Date(now - STALE_JOB_MS - 60 * MIN).toISOString();
  edit(project, (agents) => {
    for (const row of Object.values(agents)) Object.assign(row, { startedAt: old, updatedAt: old, lastActivity: new Date(now - MIN).toISOString() });
  });
  assert.deepEqual(settleJobs(configOf(project), new Map(), now), [], 'it ran a minute ago');
  assert.equal(jobOf(project, 'blong1').status, 'working');
  assert.equal(settleJobs(configOf(project), new Map(), now + STALE_JOB_MS).length, 1);
  assert.deepEqual([jobOf(project, 'blong1').status, jobOf(project, 'blong1').noResult], ['stopped', true]);
  s.prompt(resultPrompt('blong1', 'completed', 0));
  assert.deepEqual([jobOf(project, 'blong1').status, jobOf(project, 'blong1').noResult], ['done', undefined]);
});

test('JE6: a job that failed before the hook looked is closed once Claude Code has no unexplained child from that moment', NEEDS_PS, async () => {
  const project = makeProject({ config: GATE });
  const s = session(project, AS_CLAUDE);
  // the other shell starts before the row is written: after it, it has only 2 s to start (CLOCK_SLACK_MS), and a loaded machine takes longer
  const otherFrom = Date.now();
  const other = await startJob('bother');
  record(project, s, AGENT, 'bfast1', { command: 'cd /nowhere-at-all && npm test' });
  assert.deepEqual(jobOf(project, 'bfast1').shell, { pid: 0, space: pidSpace(), parent: process.pid });
  assert.deepEqual(await sweepJobs(configOf(project)), [], 'the hook may only have failed to know that shell again');
  const { id, ...row } = jobOf(project, 'bfast1');
  const earlier = { ...row, id, startedAt: new Date(otherFrom - 10 * 1000).toISOString() };
  assert.equal((await lookAtShells([earlier])).get(id), false, 'a program that started after the row was written is not its shell');
  record(project, s, AGENT, 'bother', other);
  assert.deepEqual(await sweepJobs(configOf(project)), [jobOf(project, 'bfast1').id], 'it is another job\'s');
  assert.equal(jobOf(project, 'bother').status, 'working');
  await other.finish();
});

test('JE7: what cannot be told closes nothing: another machine\'s process numbers, a Claude Code that is gone, a look that fails', NEEDS_PS, async () => {
  const project = makeProject();
  const s = session(project);
  s.background(AGENT, 'npm run deploy -- deploy 1a2b3c4', 'bjob1');
  for (const shell of [undefined, { pid: 999999999, space: 'linux-elsewhere' }, { pid: 0, space: pidSpace() }, { pid: 0, space: pidSpace(), parent: 999999999 }, { pid: '1; x', space: pidSpace() }]) {
    edit(project, (agents) => { Object.values(agents)[0].shell = shell; });
    assert.deepEqual(await sweepJobs(configOf(project)), [], JSON.stringify(shell));
  }
  edit(project, (agents) => { Object.values(agents)[0].shell = { pid: 999999999, space: pidSpace() }; });
  assert.deepEqual(await sweepJobs(configOf(project), { look: async () => new Map() }), []);
  assert.equal(jobOf(project, 'bjob1').status, 'working');
  assert.equal((await sweepJobs(configOf(project))).length, 1, 'the same row, when ps answers');
});

test('JE8: a process number the system gave to a later program does not keep the job open', NEEDS_PS, async () => {
  const row = { id: 'job-x', agentId: 'b1', shell: { pid: process.pid, space: pidSpace() } };
  assert.equal((await lookAtShells([{ ...row, startedAt: new Date().toISOString() }])).get('job-x'), true);
  assert.equal((await lookAtShells([{ ...row, startedAt: new Date(Date.now() - 24 * 60 * MIN).toISOString() }])).get('job-x'), false);
});

test('JE9: the shell is found among the children of the programs above the hook, by its command however it is quoted', () => {
  const listing = (...lines) => ['    1     0 09-00:00:00 /sbin/init', '  100     1 01:00:00 claude', '  200   100 00:00 sh -c hook', '  201   200 00:00 node hook.js', ...lines].join('\n');
  const find = (command, lines, options = {}) => shellIn(listing(...lines), command, { self: 201, ...options });
  const command = `cd "/a b" &&\nnpm test 'x'`;
  const wrapped = `/bin/zsh -c source snap && eval 'cd "/a b" &&\\012npm test '"'"'x'"'"'' < /dev/null`;
  assert.equal(find(command, [`  300   100 00:01 ${wrapped}`]), 300);
  assert.equal(find(command, [`  300     1 00:01 ${wrapped}`]), 0, 'another session\'s');
  assert.equal(find(command, ['  300   100 00:01 /bin/zsh -c eval \'npm run build\'']), 0);
  assert.equal(find(command, [`  300   100 00:01 ${wrapped}`, `  305   100 00:01 ${wrapped}`], { taken: [305] }), 300, 'the other one is another job\'s');
  assert.equal(find(command, [`   50     1 01:00:00 sh`, `  300    50 00:01 ${wrapped}`]), 0, 'not a child of a program above');
  const nested = ['   90     1 01:00:00 sh', '  100    90 01:00:00 claude', '  200   100 00:00 sh -c hook', '  201   200 00:00 node hook.js', `  300    90 00:01 ${wrapped}`].join('\n');
  assert.deepEqual([shellIn(nested, command, { self: 201 }), shellIn(nested, command, { self: 201, claude: 100 })], [300, 0], 'only Claude Code\'s own children, when it is known');
  assert.equal(shellIn('', command, { self: 201 }), null, 'ps shows nothing: not the same as no shell');
  assert.equal(find('\u0627\u062e\u062a\u0628\u0627\u0631', []), null, 'nothing to compare');
  assert.deepEqual(['00:05', '02:00:01', '01-07:43:06', '?'].map(elapsedMs), [5000, 7201000, 114186000, NaN]);
});

test('JE11: a short command is not taken for an older child of Claude Code, nor for one that only holds its letters', () => {
  const find = (command, ...children) => shellIn(['  100     1 01:00:00 claude', '  201   100 00:00 node hook.js', ...children].join('\n'), command, { self: 201, claude: 100 });
  const shell = (command, age = '00:02') => `  300   100 ${age} /bin/zsh -c source snap && eval '${command}' < /dev/null`;
  assert.equal(find('ls', '  150   100 59:58 node /opt/tools/mcp/server.js'), 0);
  assert.equal(find('ls', '  150   100 00:03 node /opt/tools/mcp/server.js'), 0, 'started a moment ago, and "tools" is not "ls"');
  assert.equal(find('ls', '  150   100 59:58 node /opt/ls/server.js'), 0, 'the word itself, in an older program');
  assert.equal(find('ls', '  350   100 59:58 node /opt/ls/server.js', shell('ls')), 300, 'the shell is still found beside it');
  assert.equal(find('ls', shell('ls', '441077234-00:18:40')), 300, 'born during the look, as ps on Linux writes it');
  assert.deepEqual(['01:00', '01:01', '1-00:00:02', '-'].map((age) => find('ls', shell('ls', age))), [300, 0, 0, 0]);
  // as ps on macOS writes a line break and letters outside ASCII
  assert.equal(find('sleep 4 # a\nb\u00e9 \u0627npm\tx', shell('sleep 4 # a\\012bM-CM-) M-XM-\'npm\\011x')), 300);
});

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
test('JE10: the server closes the job that ended, keeps the one that runs, and posts no silence notice for either', NEEDS_PS, async (t) => {
  const port = await freePort();
  const project = makeProject({ withGit: true, config: { ...GATE, port, language: 'en' } });
  const s = session(project, AS_CLAUDE);
  const [ended, quiet] = [await startJob('bended'), await startJob('bquiet')];
  record(project, s, AGENT, 'bended', ended);
  record(project, s, AGENT, 'bquiet', quiet);
  await ended.finish();
  // 31 minutes without a word, by the row's own time; the start stays: the process is as young as it is
  edit(project, (agents) => {
    agents['by-hand'] = { id: 'by-hand', role: 'executor', status: 'working', task: '', note: 'x', startedAt: new Date().toISOString() }; // this one does get its notice
    for (const row of Object.values(agents)) row.updatedAt = new Date(Date.now() - 31 * MIN).toISOString();
  });
  const server = startScript(project, 'server.js', []);
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  await waitFor(() => jobOf(project, 'bended').status !== 'working' && jobOf(project, 'bquiet').lastActivity, { what: 'the first sweep', timeoutMs: 20000 });
  assert.deepEqual([jobOf(project, 'bended').status, jobOf(project, 'bquiet').status], ['stopped', 'working']);
  await waitFor(() => feedOf(project).some((line) => line.kind === 'need'), { what: 'the notices' });
  assert.deepEqual(feedOf(project).filter((line) => line.kind === 'need').map((line) => /by-hand/.test(line.text)), [true]);
  assert.equal(feedOf(project).filter((line) => /^Ended/.test(line.text)).length, 1);
  // the page is told that the result is unknown and who gets it, in both lists; the running job says nothing of it
  const listsNow = async () => {
    const state = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json();
    return [new Map(state.pipeline.loose.map((row) => [row.id, row])), new Map(state.workers.map((row) => [row.name, row]))];
  };
  // the state is served from a snapshot, which can still be the one from before the sweep: that one is rebuilt a moment after the file changed
  const [endedId, quietId] = [jobOf(project, 'bended').id, jobOf(project, 'bquiet').id];
  const lists = await waitFor(async () => { const now = await listsNow(); return now.every((rows) => rows.get(endedId)?.status === 'stopped' && rows.get(quietId)?.status === 'working') && now; }, { what: 'the page to show both jobs as they are now' });
  for (const rows of lists) assert.deepEqual([rows.get(endedId).noResult, rows.get(quietId).noResult], ['agent', undefined]);
  await quiet.finish();
});
