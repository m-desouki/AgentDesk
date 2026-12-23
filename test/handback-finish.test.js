// An agent that handed back its report is finished (no false STALL), a job whose command only contains the word
// "deploy" inside a quoted pattern is not a deploy, a wait loop is labelled as waiting, and a row update never blanks the note.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { PLUGIN_DIR, makeProject, runScript, readJson } = require('./helpers');

const MONITOR_DIR = path.join(PLUGIN_DIR, 'monitor');
const HOOK = path.join(PLUGIN_DIR, 'hooks', 'record-agent.js');
const { startsDeploy, startsMainGate } = require(path.join(MONITOR_DIR, 'lib', 'gate-command'));
const { jobOf } = require(path.join(MONITOR_DIR, 'lib', 'background-jobs'));
const { closeEndedAgents } = require(path.join(MONITOR_DIR, 'lib', 'ended-agents'));
const { fileOf, parseBeat } = require(path.join(MONITOR_DIR, 'lib', 'agent-beat'));

const fire = (project, event) => assert.equal(runScript(project, HOOK, [], { input: JSON.stringify({ session_id: 's1', cwd: project.root, ...event }), env: { CLAUDE_PROJECT_DIR: project.root }, cwd: project.root }).status, 0);
const JOB = 'j bjob1'; // a background job of the agent's own, as its trail names it: an agent in the background, the job goes on
const ENDING_JOB = 'j bjob1 ends'; // an agent in the foreground: the job ends with its final report
const HANDBACK = '+ SubagentHandback m\n- SubagentHandback m';
const stillRuns = { background_tasks: [{ id: 'bjob1', type: 'shell', status: 'running', description: 'x', command: 'npm test' }] };
const addTrail = (project, agentId, ...lines) => fs.appendFileSync(fileOf(project.stateDir, agentId), `${lines.join('\n')}\n`);
// one working row of agent x, with this trail, quiet for some minutes
const withTrail = (project, minutes, ...lines) => {
  const at = Date.now() - minutes * 60000;
  const file = fileOf(project.stateDir, 'agent-x');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  fs.utimesSync(file, at / 1000, at / 1000);
  const old = new Date(at).toISOString();
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify({ x: { id: 'x', role: 'executor', status: 'working', task: 'TASK-9', note: 'keep me', startedAt: old, updatedAt: old, agentId: 'agent-x', waitingBackground: 1, recordedBy: 'hook' } }));
};

const WAIT_WITH_QUOTED_DEPLOY = 'until [ "$(uptime | awk -F\'load averages: \' \'{print $2}\' | awk \'{print int($2)}\')" -lt 8 ] && ! ps aux | grep -v grep | grep -qE "verify.js (TASK-|MAIN)|deploy\\.sh"; do sleep 20; done; cd /repo && node verify.js TASK-790';

test('a deploy word inside a quoted grep pattern is not a deploy start; operators inside quotes do not split', () => {
  assert.equal(startsDeploy(WAIT_WITH_QUOTED_DEPLOY), false);
  assert.equal(startsDeploy('ps aux | grep -E "foo|deploy.sh"'), false);
  assert.equal(startsDeploy('grep -qE "a|npm run deploy" log'), false);
  assert.equal(startsMainGate('pgrep -f "x|verify.js MAIN"'), false);
  // real starts, bare or through a quoted shell, still count
  assert.equal(startsDeploy('until ! pgrep -f x; do sleep 5; done; npm run deploy -- deploy abc1234'), true);
  assert.equal(startsDeploy('bash -lc "cd /r && npm run deploy -- deploy abc1234"'), true);
  assert.equal(startsDeploy('node scripts/deploy/deploy.js deploy abc1234'), true);
});

test('jobOf: a wait loop is no job at all; a real deploy after the wait still is one', () => {
  assert.equal(jobOf(WAIT_WITH_QUOTED_DEPLOY, 'ar'), null);
  assert.equal(jobOf('until ! pgrep -f "x|deploy.sh"; do sleep 20; done', 'ar'), null);
  assert.equal(jobOf('until ! pgrep -f x; do sleep 5; done; npm run deploy -- deploy abc1234', 'ar').kind, 'deploy');
  assert.equal(jobOf('echo hello', 'en'), null);
});

test('a real deploy is never missed: comments, heredocs, unterminated quotes and nested shells', () => {
  assert.equal(startsDeploy("# don't wait\nnpm run deploy"), true);
  assert.equal(startsDeploy("cat <<'EOF' > note.txt\nit's here; deploy.sh\nEOF\nnpm run deploy"), true);
  assert.equal(startsDeploy("cat <<EOF\nit's a \"test\nEOF\nnpm run deploy -- deploy abc1234"), true);
  assert.equal(startsDeploy('echo "oops; npm run deploy'), true, 'an unterminated quote is also read quote-blind');
  assert.equal(startsDeploy("echo it's; npm run deploy"), true);
  assert.equal(startsDeploy('bash -lc "bash -c \'npm run deploy\'"'), true);
  // text that only mentions a deploy stays out
  assert.equal(startsDeploy("# npm run deploy\necho hi"), false);
  assert.equal(startsDeploy("cat <<'EOF'\nnpm run deploy\nEOF"), false);
  for (const odd of ['', '"', "'", '<<', '<<EOF', '\\', '#', 'a <<-"X', null, undefined]) assert.doesNotThrow(() => startsDeploy(odd), String(odd));
});

test('the final report (SubagentHandback) ends the jobs marked so, and no other', () => {
  assert.deepEqual(parseBeat('+ Bash m\nj b1\n- Bash m\nj b2').jobs, ['b1', 'b2']);
  assert.deepEqual(parseBeat(`j b1 ends\nj b2\n${HANDBACK}`).jobs, ['b2']);
  assert.deepEqual(parseBeat(`j b1 ends\n${HANDBACK}\n=\n+ Bash m\nj b3 ends`).jobs, ['b3'], 'resumed and working on new background work');
  const late = parseBeat(`+ Bash m\nj b1\n- Bash m\n+ SubagentHandback m\n=\n- SubagentHandback m`);
  assert.deepEqual([late.last, late.handback, late.inTool], ['=', false, false], 'its answer comes after the end of the turn');
});

test('the SubagentStop of a foreground agent that handed back finishes the row although its background job is still listed', () => {
  const project = makeProject();
  const row = () => Object.values(readJson(path.join(project.stateDir, 'agents.json')))[0];
  fire(project, { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'l1', tool_input: { description: 'TASK-12 build', subagent_type: 'general-purpose', model: 'sonnet' } });
  fire(project, { hook_event_name: 'SubagentStart', agent_id: 'agent-hb0001', agent_type: 'general-purpose' });
  addTrail(project, 'agent-hb0001', ENDING_JOB, HANDBACK);
  fire(project, { hook_event_name: 'SubagentStop', agent_id: 'agent-hb0001', agent_type: 'general-purpose', last_assistant_message: 'report', ...stillRuns });
  assert.equal(row().status, 'done');
  assert.equal(row().waitingBackground, undefined);
  assert.equal(row().note, 'TASK-12 build', 'the note stays');
});

test('PostToolUse(SubagentHandback) from a foreground agent finishes its row even with background work waiting; the main session is ignored', () => {
  const project = makeProject();
  const row = () => Object.values(readJson(path.join(project.stateDir, 'agents.json')))[0];
  fire(project, { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'l1', tool_input: { description: 'TASK-13 build', subagent_type: 'general-purpose' } });
  fire(project, { hook_event_name: 'SubagentStart', agent_id: 'agent-hb0002', agent_type: 'general-purpose' });
  addTrail(project, 'agent-hb0002', ENDING_JOB);
  fire(project, { hook_event_name: 'SubagentStop', agent_id: 'agent-hb0002', agent_type: 'general-purpose', ...stillRuns });
  assert.equal(row().status, 'working');
  assert.equal(row().waitingBackground, 1);
  fire(project, { hook_event_name: 'PostToolUse', tool_name: 'SubagentHandback', tool_input: { message: 'all done' } }); // no agent_id: the coordinator itself
  assert.equal(row().status, 'working');
  addTrail(project, 'agent-hb0002', '+ SubagentHandback m');
  fire(project, { hook_event_name: 'PostToolUse', tool_name: 'SubagentHandback', agent_id: 'agent-hb0002', tool_input: { message: 'all done\nmore' } });
  assert.equal(row().status, 'done');
  assert.equal('lastMessage' in row(), false, 'nothing of the report is kept');
  assert.equal(row().waitingBackground, undefined);
  assert.equal(row().note, 'TASK-13 build');
  assert.match(fs.readFileSync(path.join(PLUGIN_DIR, 'hooks', 'hooks.json'), 'utf8'), /TaskStop\|SubagentHandback/);
});

test('safety net: a working row whose last event is the handback is closed as done after two quiet minutes', () => {
  const project = makeProject();
  withTrail(project, 1, JOB, HANDBACK);
  assert.deepEqual(closeEndedAgents({ stateDir: project.stateDir }), []);
  for (const report of [HANDBACK, '+ SubagentHandback m']) {
    withTrail(project, 5, JOB, report);
    assert.deepEqual(closeEndedAgents({ stateDir: project.stateDir }), ['x']);
    const row = readJson(path.join(project.stateDir, 'agents.json')).x;
    assert.deepEqual([row.status, row.endReason, row.note, row.waitingBackground], ['done', 'handback', 'keep me', undefined]);
  }
});

test('agent.js: updating a row without a note keeps its note; a new note replaces it', () => {
  const project = makeProject();
  const file = path.join(project.stateDir, 'agents.json');
  assert.equal(runScript(project, 'agent.js', ['exec-a', 'executor', 'working', 'TASK-5', 'build the thing']).status, 0);
  assert.equal(runScript(project, 'agent.js', ['exec-a', 'executor', 'done', 'TASK-5']).status, 0);
  assert.equal(readJson(file)['exec-a'].note, 'build the thing');
  assert.equal(runScript(project, 'agent.js', ['exec-a', 'executor', 'done', 'TASK-5', 'new words']).status, 0);
  assert.equal(readJson(file)['exec-a'].note, 'new words');
});

test('safety net: an agent that goes on after the handback is not closed with it', () => {
  const project = makeProject();
  withTrail(project, 10, HANDBACK, '=', '+ Read m', '- Read m');
  assert.deepEqual(closeEndedAgents({ stateDir: project.stateDir }), []);
});

test('a finished agent is reopened through every resume path, with its note', () => {
  const project = makeProject();
  const row = () => Object.values(readJson(path.join(project.stateDir, 'agents.json')))[0];
  fire(project, { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'l1', tool_input: { description: 'TASK-14 build', subagent_type: 'general-purpose' } });
  fire(project, { hook_event_name: 'SubagentStart', agent_id: 'agent-rs0001', agent_type: 'general-purpose' });
  const handBack = () => fire(project, { hook_event_name: 'PostToolUse', tool_name: 'SubagentHandback', agent_id: 'agent-rs0001', tool_input: { message: 'report' } });
  handBack();
  assert.equal(row().status, 'done');
  // 1. SendMessage that resumes it
  fire(project, { hook_event_name: 'PostToolUse', tool_name: 'SendMessage', tool_response: { resumedAgentId: 'agent-rs0001' } });
  assert.equal(row().status, 'working');
  assert.equal(row().note, 'TASK-14 build');
  // 2. a plain start event of the known agent
  handBack();
  fire(project, { hook_event_name: 'SubagentStart', agent_id: 'agent-rs0001', agent_type: 'general-purpose' });
  assert.equal(row().status, 'working');
  assert.equal(row().resumes, 2);
  // 3. SendMessage without resumedAgentId (queued): nothing yet, the start that follows reopens it
  handBack();
  fire(project, { hook_event_name: 'PostToolUse', tool_name: 'SendMessage', tool_response: { message: 'queued for delivery' } });
  assert.equal(row().status, 'done');
  fire(project, { hook_event_name: 'SubagentStart', agent_id: 'agent-rs0001', agent_type: 'general-purpose' });
  assert.equal(row().status, 'working');
  // 4. confirmLaunch of a new Agent call that answers with this agent id: no second row, the note stays
  fire(project, { hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: 'l-none', tool_input: {}, tool_response: { agentId: 'agent-rs0001', status: 'async_launched' } });
  assert.equal(Object.keys(readJson(path.join(project.stateDir, 'agents.json'))).length, 1);
  assert.equal(row().note, 'TASK-14 build');
  assert.equal(row().status, 'working');
});
