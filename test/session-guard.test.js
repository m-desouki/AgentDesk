// The session guard (plugin/hooks/session-guard.js): pending clicks, the button watcher's heartbeat, questions without a
// card, and background jobs as monitor rows. Fed the JSON the harness sends on stdin, against a throwaway project.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { PLUGIN_DIR, makeProject, runScript, startScript, readJson, waitFor } = require('./helpers');

const HOOK = path.join(PLUGIN_DIR, 'hooks', 'session-guard.js');
const fire = (project, event, { env = {} } = {}) => {
  const started = Date.now();
  const result = runScript(project, HOOK, [], { input: JSON.stringify({ session_id: 's1', cwd: project.root, ...event }), env: { CLAUDE_PROJECT_DIR: project.root, ...env } });
  assert.equal(result.status, 0, 'a hook always exits 0');
  const output = result.stdout.trim() ? JSON.parse(result.stdout) : null;
  return { output, ms: Date.now() - started, stderr: result.stderr };
};
const contextOf = (output) => (output && output.hookSpecificOutput ? output.hookSpecificOutput.additionalContext : '');

const writeRequests = (project, rows) => {
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'requests.jsonl'), rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
};
// a minute old by default: older than the grace a live watcher gets for a fresh click (SG5b)
const click = (id, extra = {}) => ({ id, type: 'decide', target: 'decision-7', choice: 'accepted', note: 'الخيار الأول', status: 'pending', createdAt: new Date(Date.now() - 60000).toISOString(), at: new Date(Date.now() - 60000).toISOString(), ...extra });
const aliveWatcher = (project) => {
  fs.mkdirSync(path.join(project.stateDir, 'run'), { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'run', 'button-watcher.json'), JSON.stringify({ pid: 1, at: new Date().toISOString() }));
};

// A transcript: a prompt from the owner, then assistant entries with the given blocks.
const writeTranscript = (project, ...assistantBlocks) => {
  const file = path.join(project.root, 'transcript.jsonl');
  const entries = [
    { type: 'user', message: { role: 'user', content: 'an earlier prompt' } },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'old', name: 'mcp__plugin_agentdesk_monitor__monitor_decision_create', input: {} }] } },
    { type: 'user', message: { role: 'user', content: 'the owner asks something' } },
    ...assistantBlocks.map((blocks) => ({ type: 'assistant', message: { role: 'assistant', content: blocks } })),
  ];
  fs.writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
  return file;
};
const text = (value) => [{ type: 'text', text: value }];
const toolUse = (name, input = {}) => [{ type: 'tool_use', id: `t-${name}`, name, input }];

test('SG1: no monitor config: silent, exit 0; a broken event exits 0 too', () => {
  const project = makeProject();
  fs.rmSync(path.join(project.root, '.claude'), { recursive: true });
  assert.equal(fire(project, { hook_event_name: 'UserPromptSubmit' }).output, null);
  const res = runScript(project, HOOK, [], { input: '{not json', env: { CLAUDE_PROJECT_DIR: project.root } });
  assert.equal(res.status, 0);
});

test('SG2: UserPromptSubmit lists pending clicks (not picked or closed ones) and says when no watcher is alive', () => {
  const project = makeProject();
  writeRequests(project, [click('aaaaaaaa01'), click('bbbbbbbb02', { target: 'decision-8' }), { id: 'bbbbbbbb02', status: 'picked', at: new Date().toISOString() }, click('cccccccc03', { type: 'note', target: 'decision-9', comment: 'ملاحظة' })]);
  const { output } = fire(project, { hook_event_name: 'UserPromptSubmit' });
  const context = contextOf(output);
  assert.equal(output.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.match(context, /aaaaaaaa01 decide decision-7 accepted/);
  assert.match(context, /cccccccc03 note decision-9/);
  assert.doesNotMatch(context, /bbbbbbbb02/, 'a picked request is not pending');
  assert.match(context, /unchecked/, 'no server: the line says it could not be checked');
  assert.match(context, /button watcher is NOT running/);
});

test('SG3: nothing pending and a live watcher: UserPromptSubmit says nothing; AGENTDESK_SESSION_GUARD=0 silences it', () => {
  const project = makeProject();
  aliveWatcher(project);
  assert.equal(fire(project, { hook_event_name: 'UserPromptSubmit' }).output, null);
  writeRequests(project, [click('aaaaaaaa01')]);
  assert.equal(fire(project, { hook_event_name: 'UserPromptSubmit' }, { env: { AGENTDESK_SESSION_GUARD: '0' } }).output, null);
});

test('SG4: a stale heartbeat counts as no watcher', () => {
  const project = makeProject();
  fs.mkdirSync(path.join(project.stateDir, 'run'), { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'run', 'button-watcher.json'), JSON.stringify({ pid: 1, at: new Date(Date.now() - 10 * 60000).toISOString() }));
  assert.match(contextOf(fire(project, { hook_event_name: 'UserPromptSubmit' }).output), /last heartbeat 10 min ago/);
});

test('SG5: Stop blocks once per pending request id, never while stop_hook_active, and again for a new id', () => {
  const project = makeProject();
  aliveWatcher(project);
  writeRequests(project, [click('aaaaaaaa01')]);
  assert.equal(fire(project, { hook_event_name: 'Stop', stop_hook_active: true }).output, null, 'stop_hook_active: never block');
  const first = fire(project, { hook_event_name: 'Stop' }).output;
  assert.equal(first.decision, 'block');
  assert.match(first.reason, /aaaaaaaa01/);
  assert.equal(fire(project, { hook_event_name: 'Stop' }).output, null, 'the same id never blocks twice');
  writeRequests(project, [click('aaaaaaaa01'), click('dddddddd04', { target: 'decision-10' })]);
  const second = fire(project, { hook_event_name: 'Stop' }).output;
  assert.match(second.reason, /dddddddd04/);
  assert.doesNotMatch(second.reason, /aaaaaaaa01/);
});

test('SG5b: Stop leaves a click younger than 20 s to a live watcher (not one in its exit grace), and does not claim a miss', () => {
  const justNow = () => ({ createdAt: new Date(Date.now() - 3000).toISOString(), at: new Date(Date.now() - 3000).toISOString() });
  const project = makeProject();
  aliveWatcher(project);
  writeRequests(project, [click('eeeeeeee05', justNow())]);
  assert.equal(fire(project, { hook_event_name: 'Stop' }).output, null, 'a fresh click with a live watcher: the watcher picks it');
  writeRequests(project, [click('eeeeeeee05')]);
  const later = fire(project, { hook_event_name: 'Stop' }).output;
  assert.equal(later.decision, 'block', 'the same click, no longer fresh: the skip did not use up its one block');
  assert.match(later.reason, /eeeeeeee05/);
  assert.match(later.reason, /while you worked/);
  assert.doesNotMatch(later.reason, /missed/);

  const graceProject = makeProject();
  fs.mkdirSync(path.join(graceProject.stateDir, 'run'), { recursive: true });
  fs.writeFileSync(path.join(graceProject.stateDir, 'run', 'button-watcher.json'), JSON.stringify({ pid: 1, at: new Date(Date.now() - 20000).toISOString(), exitedAt: new Date(Date.now() - 10000).toISOString() }));
  writeRequests(graceProject, [click('ffffffff06', justNow())]);
  assert.match(fire(graceProject, { hook_event_name: 'Stop' }).output.reason, /ffffffff06/, 'the watcher just exited after a batch: it reads nothing now, so a fresh click is nudged, not skipped');

  const futureProject = makeProject();
  aliveWatcher(futureProject);
  const ahead = new Date(Date.now() + 60000).toISOString();
  writeRequests(futureProject, [click('cdcdcdcd08', { createdAt: ahead, at: ahead })]);
  assert.match(fire(futureProject, { hook_event_name: 'Stop' }).output.reason, /cdcdcdcd08/, 'a future-dated click is never skipped');

  const deadProject = makeProject();
  writeRequests(deadProject, [click('abababab07', justNow())]);
  assert.match(fire(deadProject, { hook_event_name: 'Stop' }).output.reason, /abababab07/, 'no watcher at all: even a fresh click blocks');
});

test('SG6: Stop blocks for a question with no card in this turn, once; a card made in the turn (tool or command) clears it', () => {
  const project = makeProject();
  aliveWatcher(project);
  const asking = writeTranscript(project, text('خلصت المراجعة.\nتحب أنشر دلوقتي؟'));
  const blocked = fire(project, { hook_event_name: 'Stop', transcript_path: asking }).output;
  assert.equal(blocked.decision, 'block');
  assert.match(blocked.reason, /تحب أنشر دلوقتي؟/);
  assert.match(blocked.reason, /monitor_decision_create/);
  assert.equal(fire(project, { hook_event_name: 'Stop', transcript_path: asking }).output, null, 'the same question once');

  const other = makeProject();
  aliveWatcher(other);
  const withCard = writeTranscript(other, toolUse('mcp__plugin_agentdesk_monitor__monitor_decision_create', { title: 'x' }), text('Shall I deploy now?'));
  assert.equal(fire(other, { hook_event_name: 'Stop', transcript_path: withCard }).output, null);
  const withCommand = writeTranscript(other, toolUse('Bash', { command: "node monitor/card.js action-open '{\"id\":\"x\"}'" }), text('Can you renew it?'));
  assert.equal(fire(other, { hook_event_name: 'Stop', transcript_path: withCommand }).output, null);
});

test('SG7: no false alarms: statements, questions inside code or quotes, a URL query; last_assistant_message is preferred', () => {
  const project = makeProject();
  aliveWatcher(project);
  const quiet = [
    'تم النشر بنجاح.',
    'Done.\n```\nwhat?\n```',
    '> did the owner ask why?\nAll good.',
    'Link: https://example.com/page?',
    'Run `which node?` later.',
  ];
  for (const message of quiet) {
    const file = writeTranscript(project, text(message));
    assert.equal(fire(project, { hook_event_name: 'Stop', transcript_path: file }).output, null, message);
  }
  const file = writeTranscript(project, text('All done.'));
  const blocked = fire(project, { hook_event_name: 'Stop', transcript_path: file, last_assistant_message: 'Which option do you want? **' }).output;
  assert.equal(blocked.decision, 'block');
});

test('SG8: an AskUserQuestion call counts as a question; a wrap_up ask (the host app\'s own question box) does not, nor the same question in the text (0.2.1)', () => {
  const project = makeProject();
  aliveWatcher(project);
  const asked = writeTranscript(project, toolUse('AskUserQuestion', { questions: [{ question: 'Which colour?' }] }), text('Done.'));
  assert.equal(fire(project, { hook_event_name: 'Stop', transcript_path: asked }).output.decision, 'block');
  const wrapUp = writeTranscript(project, toolUse('mcp__ccd_turn__wrap_up', { recap: 'r', ask: 'Deploy now' }), text('Done.'));
  assert.equal(fire(project, { hook_event_name: 'Stop', transcript_path: wrapUp }).output, null);
  const repeated = writeTranscript(project, toolUse('mcp__ccd_turn__wrap_up', { recap: 'r', ask: 'Should I deploy the fix now?' }), text('All set.\nShould I deploy the fix now?'));
  assert.equal(fire(project, { hook_event_name: 'Stop', transcript_path: repeated }).output, null);
});

test('SG8b: a question an open card already asks is not flagged; a closed card does not count (0.2.1)', () => {
  const project = makeProject({ files: {
    'backlog/decisions/decision-3 - Publish.md': "---\nid: decision-3\ntitle: 'Publish the new map page now?'\nstatus: proposed\n---\n\nbody\n",
    'backlog/decisions/decision-4 - Colour.md': "---\nid: decision-4\ntitle: Which colour for the header?\nstatus: accepted\n---\n\nbody\n",
  } });
  aliveWatcher(project);
  fs.writeFileSync(path.join(project.stateDir, 'user-actions.json'), JSON.stringify({ renew: { id: 'renew', title: 'جدد مفتاح الخريطة؟', status: 'open' } }));
  const open = writeTranscript(project, text('Ready.\nShall I publish the new map page now?'));
  assert.equal(fire(project, { hook_event_name: 'Stop', transcript_path: open }).output, null, 'decision-3 asks it');
  const action = writeTranscript(project, text('تحب تجدد مفتاح الخريطة؟'));
  assert.equal(fire(project, { hook_event_name: 'Stop', transcript_path: action }).output, null, 'the open user action asks it');
  const closed = writeTranscript(project, text('Which colour should the header be?'));
  assert.equal(fire(project, { hook_event_name: 'Stop', transcript_path: closed }).output.decision, 'block', 'decision-4 is closed');
});

test('SG8c: the watcher warning: none for 2 minutes after a normal --once exit, then once per 30 minutes on the prompt path (0.2.1)', () => {
  const project = makeProject();
  const record = (exitedMinutesAgo) => {
    fs.mkdirSync(path.join(project.stateDir, 'run'), { recursive: true });
    fs.writeFileSync(path.join(project.stateDir, 'run', 'button-watcher.json'), JSON.stringify({ pid: 1, at: new Date(Date.now() - (exitedMinutesAgo + 0.2) * 60000).toISOString(), exitedAt: new Date(Date.now() - exitedMinutesAgo * 60000).toISOString() }));
  };
  record(0.5);
  assert.equal(fire(project, { hook_event_name: 'UserPromptSubmit' }).output, null, 'just exited: the coordinator is re-arming it');
  record(3);
  assert.match(contextOf(fire(project, { hook_event_name: 'UserPromptSubmit' }).output), /button watcher is NOT running/);
  assert.equal(fire(project, { hook_event_name: 'UserPromptSubmit' }).output, null, 'said once, not at every prompt');
  assert.match(contextOf(fire(project, { hook_event_name: 'UserPromptSubmit', session_id: 's2' }).output), /NOT running/, 'per session');
});

test('SG9: Stop asks to re-arm a dead watcher only while the server runs, at most once per 30 minutes', async () => {
  const server = net.createServer((socket) => socket.destroy());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const project = makeProject({ config: { port: server.address().port } });
    const first = fire(project, { hook_event_name: 'Stop' }).output;
    assert.equal(first.decision, 'block');
    assert.match(first.reason, /Re-arm it now/);
    assert.equal(fire(project, { hook_event_name: 'Stop' }).output, null);
  } finally { server.close(); }
  const noServer = makeProject();
  assert.equal(fire(noServer, { hook_event_name: 'Stop' }).output, null, 'no server: nothing to watch');
});

const bash = (command, response = { backgroundTaskId: 'bg12345' }, background = true) => ({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'tool-bg', tool_input: { command, run_in_background: background, description: 'x' }, tool_response: response });

test('SG10: a background deploy, MAIN gate, bulk-approve or systemd-run becomes a working row with an Arabic title', () => {
  const project = makeProject();
  const { output } = fire(project, bash('cd myapp && PATH="/usr/bin:$PATH" npm run deploy -- deploy 1a2b3c4d5e --host srv.example TASK-44'));
  assert.match(contextOf(output), /deploy-1a2b3c4/);
  fire(project, bash('node monitor/verify.js MAIN ../worktrees/deploy', { backgroundTaskId: 'bgmain01' }));
  fire(project, bash('ssh srv "sudo bulk-approve --all"', { backgroundTaskId: 'bgbulk01' }));
  fire(project, bash('ssh srv sudo systemd-run --unit=reindex-places node reindex.js', { backgroundTaskId: 'bgsysd01' }));
  const agents = readJson(path.join(project.stateDir, 'agents.json'));
  const deploy = agents['deploy-1a2b3c4'];
  assert.deepEqual([deploy.status, deploy.note, deploy.task, deploy.agentId, deploy.recordedBy], ['working', 'نشر النسخة 1a2b3c4 إلى الموقع', 'TASK-44', 'bg12345', 'hook-job']);
  assert.equal(agents['job-gate-main-bgmain01'].note, 'الفحص الكامل للفرع الرئيسي');
  assert.equal(agents['job-bulk-approve-bgbulk01'].note, 'اعتماد جماعي (bulk-approve) على الخادم');
  assert.equal(agents['job-systemd-bgsysd01'].note, 'مهمة إنتاج على الخادم (reindex-places)');
  const feed = fs.readFileSync(path.join(project.stateDir, 'feed.jsonl'), 'utf8');
  assert.match(feed, /بدأ في الخلفية: نشر النسخة 1a2b3c4/);
});

test('SG10b: a background job started by a subagent gets a row too, but a subagent never gets the prompt or Stop nudges', () => {
  const project = makeProject();
  const fromSubagent = { ...bash('node monitor/verify.js MAIN ../worktrees/deploy', { backgroundTaskId: 'bgsub0001' }), agent_id: 'sub-1', agent_type: 'general-purpose' };
  assert.match(contextOf(fire(project, fromSubagent).output), /job-gate-main-bgsub0001/);
  assert.equal(readJson(path.join(project.stateDir, 'agents.json'))['job-gate-main-bgsub0001'].status, 'working');
  assert.equal(fire(project, { hook_event_name: 'UserPromptSubmit', agent_id: 'sub-1' }).output, null);
  assert.equal(fire(project, { hook_event_name: 'Stop', agent_id: 'sub-1' }).output, null);
});

test('SG11: foreground commands and ordinary background commands record nothing', () => {
  const project = makeProject();
  assert.equal(fire(project, bash('npm run deploy -- deploy main', {}, false)).output, null);
  assert.equal(fire(project, bash('npm test')).output, null);
  assert.equal(fire(project, bash('cd worktrees/deploy && git log')).output, null, 'the deploy worktree is not a deploy');
  assert.equal(fs.existsSync(path.join(project.stateDir, 'agents.json')), false);
});

test('SG12: a row the coordinator recorded by hand for the same deploy is linked, not doubled', () => {
  const project = makeProject();
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify({ 'deploy-1a2b3c4': { id: 'deploy-1a2b3c4', role: 'executor', status: 'working', task: 'TASK-44', note: 'by hand' } }));
  fire(project, bash('npm run deploy -- deploy 1a2b3c4'));
  const agents = readJson(path.join(project.stateDir, 'agents.json'));
  assert.equal(Object.keys(agents).length, 1);
  assert.deepEqual([agents['deploy-1a2b3c4'].note, agents['deploy-1a2b3c4'].agentId], ['by hand', 'bg12345']);
});

const notification = (taskId, status, exitCode) => `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>toolu_x</tool-use-id>\n<status>${status}</status>\n<summary>Background command "x" ${status}${exitCode === undefined ? '' : ` (exit code ${exitCode})`}</summary>\n</task-notification>`;

test('SG13: the shell\'s task notification in the transcript settles the row at the next prompt or stop: done, failed, stopped', () => {
  const project = makeProject();
  aliveWatcher(project);
  fire(project, bash('npm run deploy -- deploy 1a2b3c4', { backgroundTaskId: 'bgok' }));
  fire(project, bash('node monitor/verify.js MAIN', { backgroundTaskId: 'bgfail' }));
  fire(project, bash('ssh srv systemd-run x', { backgroundTaskId: 'bgkill' }));
  const file = path.join(project.root, 'transcript.jsonl');
  const lines = [
    { type: 'user', message: { role: 'user', content: notification('bgok', 'completed', 0) } },
    { type: 'user', message: { role: 'user', content: notification('bgfail', 'completed', 1) } },
    { type: 'user', message: { role: 'user', content: notification('bgkill', 'killed') } },
  ];
  fs.writeFileSync(file, lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
  fire(project, { hook_event_name: 'UserPromptSubmit', transcript_path: file });
  const agents = readJson(path.join(project.stateDir, 'agents.json'));
  assert.deepEqual([agents['deploy-1a2b3c4'].status, agents['deploy-1a2b3c4'].step], ['done', 'انتهى بنجاح']);
  assert.deepEqual([agents['job-gate-main-bgfail'].status, agents['job-gate-main-bgfail'].step], ['failed', 'فشل (رمز الخروج 1)']);
  assert.equal(agents['job-systemd-bgkill'].status, 'stopped');
  assert.match(fs.readFileSync(path.join(project.stateDir, 'feed.jsonl'), 'utf8'), /فشل: الفحص الكامل للفرع الرئيسي/);
});

test('SG14: TaskStop on the job\'s shell closes its row through the agent recorder', () => {
  const project = makeProject();
  fire(project, bash('npm run deploy -- deploy main', { backgroundTaskId: 'bgstop1' }));
  runScript(project, path.join(PLUGIN_DIR, 'hooks', 'record-agent.js'), [], { input: JSON.stringify({ hook_event_name: 'PostToolUse', session_id: 's1', cwd: project.root, tool_name: 'TaskStop', tool_input: { task_id: 'bgstop1' }, tool_response: {} }), env: { CLAUDE_PROJECT_DIR: project.root } });
  const [row] = Object.values(readJson(path.join(project.stateDir, 'agents.json')));
  assert.equal(row.status, 'stopped');
});

test('SG15: the watcher writes its heartbeat while it runs and removes it when stopped', async () => {
  const project = makeProject();
  const file = path.join(project.stateDir, 'run', 'button-watcher.json');
  const watcher = startScript(project, 'watch-buttons.js');
  try {
    await waitFor(() => fs.existsSync(file), { what: 'heartbeat file' });
    assert.equal(readJson(file).pid, watcher.child.pid);
    assert.equal(fire(project, { hook_event_name: 'UserPromptSubmit' }).output, null, 'a live watcher: nothing to say');
  } finally { watcher.child.kill('SIGTERM'); }
  await watcher.exited;
  assert.equal(fs.existsSync(file), false);
});

test('SG16: hooks.json routes UserPromptSubmit, Stop and background Bash to the guard', () => {
  const hooks = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'hooks', 'hooks.json'), 'utf8')).hooks;
  assert.match(hooks.UserPromptSubmit[0].hooks[0].command, /session-guard\.js/);
  assert.match(hooks.Stop[0].hooks[0].command, /session-guard\.js/);
  const bashPost = hooks.PostToolUse.find((entry) => entry.matcher === 'Bash');
  assert.match(bashPost.hooks[0].command, /run_in_background.*session-guard\.js/);
});

test('SG17: fast: a Stop with pending clicks, a transcript and no server stays well under a second', () => {
  const project = makeProject();
  aliveWatcher(project);
  writeRequests(project, Array.from({ length: 50 }, (_, n) => click(`eeeeeeee${String(n).padStart(2, '0')}`, { target: `decision-${n}` })));
  const file = writeTranscript(project, text('Done.'));
  const { output, ms } = fire(project, { hook_event_name: 'Stop', transcript_path: file });
  assert.equal(output.decision, 'block');
  assert.match(output.reason, /and 40 more/);
  assert.ok(ms < 1000, `took ${ms} ms`);
});

// ---- 0.2.2: gates started through the Monitor tool ----
const monitorCall = (command, response = { taskId: 'mon12345' }) => ({ hook_event_name: 'PostToolUse', tool_name: 'Monitor', tool_use_id: 'tool-mon', tool_input: { command, description: 'gate MAIN', timeout_ms: 1800000 }, tool_response: response });

test('SG18: a gate started through the Monitor tool (no run_in_background flag) becomes a working row', () => {
  const project = makeProject();
  const { output } = fire(project, monitorCall('agentdesk gate MAIN --events-only'));
  assert.match(contextOf(output), /job-gate-main-mon12345/);
  const row = readJson(path.join(project.stateDir, 'agents.json'))['job-gate-main-mon12345'];
  assert.deepEqual([row.status, row.jobKind, row.agentId, row.recordedBy], ['working', 'gate-main', 'mon12345', 'hook-job']);
});

test('SG19: a Monitor call that is not a long job, or has no command (ws source), records nothing', () => {
  const project = makeProject();
  assert.equal(fire(project, monitorCall('tail -f app.log | grep --line-buffered ERROR')).output, null);
  assert.equal(fire(project, { ...monitorCall(''), tool_input: { ws: { url: 'wss://x.example/s' }, description: 'x', timeout_ms: 1000 } }).output, null);
  assert.equal(fs.existsSync(path.join(project.stateDir, 'agents.json')), false);
});

test('SG20: hooks.json routes the Monitor tool to the guard', () => {
  const hooks = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'hooks', 'hooks.json'), 'utf8')).hooks;
  const monitorPost = hooks.PostToolUse.find((entry) => entry.matcher === 'Monitor');
  assert.match(monitorPost.hooks[0].command, /session-guard\.js/);
});

test('SG21: closeGateJobs closes the MAIN gate row as done or failed when the gate itself finishes', () => {
  const { closeGateJobs } = require('../plugin/monitor/lib/background-jobs');
  const project = makeProject();
  fire(project, monitorCall('agentdesk gate MAIN --events-only'));
  const config = { stateDir: project.stateDir, language: 'ar' };
  assert.equal(closeGateJobs(config, 'TASK-9', true).length, 0, 'another gate id leaves the row alone');
  assert.equal(closeGateJobs(config, 'MAIN', false).length, 1);
  const row = readJson(path.join(project.stateDir, 'agents.json'))['job-gate-main-mon12345'];
  assert.equal(row.status, 'failed');
  assert.equal(closeGateJobs(config, 'MAIN', true).length, 0, 'a closed row is not touched again');
});
