// The 2026-11-21 monitor faults: a half-saved page file blanked the page, stopped agents stayed "working", a deploy showed
// "done" the moment it started.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { PLUGIN_DIR, git, makeProject, runScript, startScript, readJson, waitFor, tmpDir } = require('./helpers');

const MONITOR_DIR = path.join(PLUGIN_DIR, 'monitor');
const HOOK = path.join(PLUGIN_DIR, 'hooks', 'record-agent.js');
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

const serve = async (project, port, env = {}) => {
  const server = startScript(project, 'server.js', [], { env });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  return { base, stop: async () => { server.child.kill('SIGTERM'); await server.exited; } };
};

test('page guard: a page file that does not compile is not served; the last good copy is, with one line, and open pages do not reload', async (t) => {
  const port = await freePort();
  const project = makeProject({ withGit: true, config: { port } });
  const pageDir = tmpDir('agentdesk-page-');
  const pageFile = path.join(pageDir, 'index.html');
  const good = '<!doctype html><title>{{MONITOR_TITLE}}</title><body><script>\n/*{{MONITOR_I18N}}*/\nwindow.ok = 1;\n</script></body>';
  fs.writeFileSync(pageFile, good);
  const s = await serve(project, port, { MONITOR_INDEX: path.relative(MONITOR_DIR, pageFile) });
  t.after(s.stop);
  const first = await fetch(`${s.base}/`);
  assert.equal(first.status, 200);
  assert.match(await first.text(), /window\.ok = 1/);
  const version = (await fetch(`${s.base}/api/state`)).headers.get('x-monitor-page');
  assert.ok(version);

  fs.writeFileSync(pageFile, good.replace('window.ok = 1;', 'const broken = { a: 1 b: 2 };'));
  fs.utimesSync(pageFile, new Date(), new Date(Date.now() + 5000));
  const served = await (await fetch(`${s.base}/`)).text();
  assert.match(served, /window\.ok = 1/, 'the last good copy');
  assert.match(served, /role="alert"/, 'one line says so');
  assert.doesNotMatch(served, /broken =/);
  assert.equal((await fetch(`${s.base}/api/state`)).headers.get('x-monitor-page'), version, 'open pages keep what they have');
  assert.ok((await (await fetch(`${s.base}/api/whoami`)).json()).pageError);
  assert.ok(fs.existsSync(path.join(project.stateDir, 'page-last-good.json')), 'kept for a restart');

  fs.writeFileSync(pageFile, good.replace('window.ok = 1;', 'window.ok = 2;'));
  fs.utimesSync(pageFile, new Date(), new Date(Date.now() + 10000));
  const fixed = await (await fetch(`${s.base}/`)).text();
  assert.match(fixed, /window\.ok = 2/);
  assert.doesNotMatch(fixed, /role="alert"/);
  assert.notEqual((await fetch(`${s.base}/api/state`)).headers.get('x-monitor-page'), version, 'the fixed page reloads open pages');
});

test('i18n-safe: a broken i18n.js falls back to the committed copy instead of throwing', () => {
  const repo = tmpDir('agentdesk-i18n-');
  fs.mkdirSync(path.join(repo, 'lib'));
  fs.copyFileSync(path.join(MONITOR_DIR, 'i18n.js'), path.join(repo, 'i18n.js'));
  fs.copyFileSync(path.join(MONITOR_DIR, 'lib', 'i18n-safe.js'), path.join(repo, 'lib', 'i18n-safe.js'));
  git(repo, 'init', '-q'); git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'good');
  fs.writeFileSync(path.join(repo, 'i18n.js'), fs.readFileSync(path.join(repo, 'i18n.js'), 'utf8').replace('const strings = { ar, en };', 'const strings = { ar en };'));
  const result = require('child_process').spawnSync(process.execPath, ['-e', `const a = require(${JSON.stringify(path.join(repo, 'lib', 'i18n-safe.js'))}); process.stdout.write(a.translate('en', 'wstatus').working)`], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'Working');
  assert.match(result.stderr, /last committed copy/);
});

test('an agent stopped with TaskStop is closed by the hook; an interrupted one by its transcript', () => {
  const project = makeProject();
  const fire = (event) => assert.equal(runScript(project, HOOK, [], { input: JSON.stringify({ session_id: 's1', cwd: project.root, ...event }), env: { CLAUDE_PROJECT_DIR: project.root }, cwd: project.root }).status, 0);
  const transcriptDir = tmpDir('agentdesk-transcripts-');
  fire({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 't1', tool_input: { description: 'review one', subagent_type: 'general-purpose', model: 'sonnet' } });
  fire({ hook_event_name: 'SubagentStart', agent_id: 'agentone1', agent_type: 'general-purpose', transcript_path: path.join(transcriptDir, 's1.jsonl') });
  fire({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 't2', tool_input: { description: 'review two', subagent_type: 'general-purpose', model: 'sonnet' } });
  fire({ hook_event_name: 'SubagentStart', agent_id: 'agenttwo2', agent_type: 'general-purpose', transcript_path: path.join(transcriptDir, 's1.jsonl') });
  fire({ hook_event_name: 'PostToolUse', tool_name: 'TaskStop', tool_use_id: 't3', tool_input: { task_id: 'agentone1' }, tool_response: { message: 'Successfully stopped task' } });
  const rows = () => Object.values(readJson(path.join(project.stateDir, 'agents.json')));
  assert.equal(rows().find((r) => r.agentId === 'agentone1').status, 'stopped');
  const two = rows().find((r) => r.agentId === 'agenttwo2');
  assert.equal(two.status, 'working');
  assert.equal(two.transcript, path.join(transcriptDir, 's1', 'subagents', 'agent-agenttwo2.jsonl'));

  // its transcript ends with the harness's interrupt line and has been still for a while: the sweep closes it
  const { closeEndedAgents } = require(path.join(MONITOR_DIR, 'lib', 'ended-agents'));
  fs.mkdirSync(path.dirname(two.transcript), { recursive: true });
  fs.writeFileSync(two.transcript, `${JSON.stringify({ type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } })}\n`);
  assert.deepEqual(closeEndedAgents({ stateDir: project.stateDir, root: project.root }), [], 'too fresh to tell');
  const later = Date.now() + 10 * 60 * 1000;
  assert.deepEqual(closeEndedAgents({ stateDir: project.stateDir, root: project.root, now: later }), [two.id]);
  assert.equal(rows().find((r) => r.agentId === 'agenttwo2').status, 'stopped');
});

test('a deploy record, or an agent started after its task merged, is not shown as finished by that merge', async (t) => {
  const port = await freePort();
  const project = makeProject({ withGit: true, config: { port } });
  git(project.root, 'checkout', '-q', '-b', 'task/TASK-5');
  fs.writeFileSync(path.join(project.root, 'f.txt'), 'x');
  git(project.root, 'add', '-A'); git(project.root, 'commit', '-q', '-m', 'TASK-5: work');
  git(project.root, 'checkout', '-q', 'main');
  git(project.root, 'merge', '-q', '--no-ff', '-m', 'Merge task/TASK-5', 'task/TASK-5');
  const before = new Date(Date.now() - 3600 * 1000).toISOString();
  const after = new Date(Date.now() + 60 * 1000).toISOString();
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify({
    'exec-task-5-old': { id: 'exec-task-5-old', role: 'executor', status: 'working', task: 'TASK-5', startedAt: before, updatedAt: before }, // quiet for an hour: the merge finished it (one that still writes is not finished by a merge)
    'exec-task-5-new': { id: 'exec-task-5-new', role: 'executor', status: 'working', task: 'TASK-5', startedAt: after, updatedAt: after },
    'deploy-5': { id: 'deploy-5', role: 'executor', status: 'working', task: 'TASK-5', startedAt: after, updatedAt: after },
  }));
  const s = await serve(project, port);
  t.after(s.stop);
  const state = await (await fetch(`${s.base}/api/state`)).json();
  const status = (name) => [...(state.workers || []), ...(state.archivedWorkers || [])].find((w) => w.name === name)?.status;
  assert.equal(status('exec-task-5-old'), 'done', 'merged before it was asked about: finished');
  assert.equal(status('exec-task-5-new'), 'working');
  assert.equal(status('deploy-5'), 'working');
});
