// The record of the plan's usage limit (lib/plan-limit.js): the words Claude Code 2.1.355 really used against a stand-in for the API, the
// reset time they give, and what the hooks, the server's minute round and monitor_status do with it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeStartedProject, runScript, startScript, readJson, waitFor, tmpDir, PLUGIN_DIR } = require('./helpers');
const { session } = require('./support/hook-events');
const { FILE, resetOf, shapeOf, noteFailure, noteTurnEnd, noteResumed, closeDue, planLimitFacts } = require('../plugin/monitor/lib/plan-limit');

const HOUR = 60 * 60 * 1000;
const at = (text) => Date.parse(text);
const NOW = at('2026-12-24T08:19:41Z'); // 10:19 in Cairo
const zoned = (text) => `You've hit your ${text} (Africa/Cairo)`;
const refusal = (last_assistant_message) => ({ hook_event_name: 'StopFailure', error: 'rate_limit', last_assistant_message });
const newMonitor = (language = 'en') => ({ stateDir: tmpDir(), language });
const recordOf = ({ stateDir }) => readJson(path.join(stateDir, FILE));
const feedOf = ({ stateDir }) => { try { return fs.readFileSync(path.join(stateDir, 'feed.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)); } catch { return []; } };
const textsOf = (monitor) => feedOf(monitor).map((line) => line.text);
// a script of the plugin with this text on its stdin, without waiting for it
const run = (project, file, input, env = {}) => startScript(project, path.join(PLUGIN_DIR, file), [], { input, env: { CLAUDE_PROJECT_DIR: project.root, ...env } }).exited;
const PLAN = { env: {} }; // a session that is signed in, whatever this test runs in

test('the reset time in every form that was seen or is documented', () => {
  const cases = [
    ['5-hour', zoned('5-hour limit · resets 12pm'), '2026-12-24T10:00Z'],
    ['5-hour', zoned('5-hour limit · resets 10:20am'), '2026-12-24T08:20Z'],
    ['5-hour', zoned('5-hour limit · resets 10:09am'), '2026-12-24T08:09Z', 'gone ten minutes ago: not tomorrow'],
    ['5-hour', zoned('5-hour limit · resets 8:00am'), '2026-12-24T06:00Z', 'gone for hours: a 5-hour limit cannot be tomorrow at that time'],
    ['5-hour', zoned('5-hour limit · resets Dec 25 at 4:19pm'), '2026-12-25T14:19Z'],
    ['weekly', zoned('weekly limit · resets 3:19pm'), '2026-12-24T13:19Z'],
    ['weekly', zoned('weekly limit · resets 8:00am'), '2026-12-25T06:00Z', 'a weekly one is tomorrow then'],
    ['weekly', zoned('weekly limit · resets Dec 30 at 10am'), '2026-12-30T08:00Z'],
    ['weekly', zoned('weekly limit · resets Dec 23 at 10am'), '2026-12-23T08:00Z', 'in the past'],
    ['weekly', "You've hit your weekly limit · resets Dec 30 at 3am (America/New_York)", '2026-12-30T08:00Z'],
    ['5-hour', "You've hit your 5-hour limit · resets 3:30pm (Asia/Calcutta)", '2026-12-24T10:00Z'],
    ['5-hour', "You've hit your 5-hour limit · resets 10am (UTC)", '2026-12-24T10:00Z'],
    ['weekly', "You've hit your weekly limit · resets Mon 12:00am (UTC)", '2026-12-28T00:00Z'],
    ['weekly', "You've hit your weekly limit · resets Thu 7:00am (UTC)", '2026-12-31T07:00Z', 'this morning is gone: next week'],
    ['5-hour', "You've hit your session limit · resets 15:45 (Africa/Cairo)", '2026-12-24T13:45Z', 'a 24-hour clock'],
    ['5-hour', "You've hit your session limit · resets 6:00 (America/New_York)", '2026-12-24T11:00Z', 'and its zone'],
    ['5-hour', "You've hit your session limit · resets 6:00 am (America/New_York)", '2026-12-24T11:00Z'],
  ];
  for (const [kind, message, expected, why] of cases) assert.equal(new Date(resetOf(message, kind, NOW)).toISOString(), new Date(expected).toISOString(), `${message} ${why || ''}`);
  const none = ["You've hit your 5-hour limit", zoned('weekly limit · resets Jan 13, 2027 at 10:19am'), zoned('5-hour limit · resets 13pm'), zoned('5-hour limit · resets 9:75am'), zoned('weekly limit · resets Feb 31 at 9am'),
    "You've hit your 5-hour limit · resets 12pm (Mars/Olympus)", zoned('5-hour limit · resets in 3 hours'), zoned('5-hour limit · resets soon')];
  for (const message of none) assert.equal(resetOf(message, 'weekly', NOW), null, message);
});

test('the reset across midnight, across the new year and across a change of the clock', () => {
  assert.equal(resetOf(zoned('5-hour limit · resets 1:30am'), '5-hour', at('2026-12-24T21:00Z')), at('2026-12-24T23:30Z'), '23:00 in Cairo');
  assert.equal(resetOf(zoned('5-hour limit · resets 11:58pm'), '5-hour', at('2026-12-24T22:01Z')), at('2026-12-24T21:58Z'), 'read just after midnight');
  assert.equal(resetOf(zoned('weekly limit · resets Jan 2 at 9am'), 'weekly', at('2026-12-30T08:00Z')), at('2027-01-02T07:00Z'));
  assert.equal(resetOf(zoned('weekly limit · resets Dec 31 at 9am'), 'weekly', at('2027-01-01T08:00Z')), at('2026-12-31T07:00Z'));
  assert.equal(resetOf("You've hit your weekly limit · resets Mar 9 at 9am (America/New_York)", 'weekly', at('2027-03-08T15:00Z')), at('2027-03-09T14:00Z'));
  assert.equal(resetOf("You've hit your weekly limit · resets Mar 16 at 9am (America/New_York)", 'weekly', at('2027-03-12T15:00Z')), at('2027-03-16T13:00Z'), 'the clocks went forward in between');
});

test('a time without a zone is read in the zone of the computer', () => {
  const file = path.join(tmpDir(), 'read.js');
  fs.writeFileSync(file, `const { resetOf } = require(process.env.LIB_FILE); process.stdout.write(new Date(resetOf("You've hit your session limit · resets 3:45pm", '5-hour', Number(process.env.NOW_MS))).toISOString());`);
  const read = (TZ) => runScript({ root: path.dirname(file) }, file, [], { env: { TZ, LIB_FILE: path.join(PLUGIN_DIR, 'monitor', 'lib', 'plan-limit.js'), NOW_MS: String(at('2026-12-24T12:00Z')) } }).stdout;
  assert.deepEqual([read('Africa/Cairo'), read('UTC')], ['2026-12-24T13:45:00.000Z', '2026-12-24T15:45:00.000Z']);
});

test('reached and over are said once each, in both languages; the second refusal of the same limit adds nothing', () => {
  for (const [language, words] of [['en', [/^The 5-hour limit of the Claude plan is reached; it resets \d\d:\d\d$/, /^The 5-hour limit of the Claude plan is over$/]], ['ar', [/^بلغ استخدام اشتراك Claude حد الساعات الخمس، ويتجدد \d\d:\d\d$/, /^انتهى بلوغ حد الساعات الخمس في اشتراك Claude$/]]]) {
    const monitor = newMonitor(language);
    const now = new Date().setHours(9, 0, 0, 0);
    const clock = new Date(now + 2 * HOUR).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/ /g, '').toLowerCase();
    noteFailure(monitor, refusal(`You've hit your 5-hour limit · resets ${clock}`), now);
    noteFailure(monitor, refusal(`You've hit your 5-hour limit · resets ${clock}`), now + 5000);
    assert.deepEqual(recordOf(monitor).limits['5-hour'], { reachedAt: new Date(now).toISOString(), lastSeenAt: new Date(now + 5000).toISOString(), resetsAt: new Date(now + 2 * HOUR).toISOString(), overAt: null, overBy: '' });
    closeDue(monitor, now + 2 * HOUR + 119e3);
    assert.equal(feedOf(monitor).length, 1, 'the time in the message is cut to the minute: two minutes more');
    closeDue(monitor, now + 2 * HOUR + 121e3);
    closeDue(monitor, now + 3 * HOUR);
    const [reached, over, ...more] = feedOf(monitor);
    assert.match(reached.text, words[0]);
    assert.match(over.text, words[1]);
    assert.deepEqual([reached.kind, over.kind, more], ['warn', 'info', []]);
    assert.deepEqual([recordOf(monitor).limits['5-hour'].overBy, recordOf(monitor).limits['5-hour'].overAt], ['time', new Date(now + 2 * HOUR + 120e3).toISOString()]);
  }
});

test('messages that go on naming a reset that has passed make one pair of lines, not one at every try', () => {
  const monitor = newMonitor();
  const stale = refusal(zoned('5-hour limit · resets 10:09am'));
  noteFailure(monitor, stale, NOW);
  assert.deepEqual([recordOf(monitor).limits, feedOf(monitor)], [{}, []], 'its limit is over by its own words');
  const reset = at('2026-12-24T08:09Z');
  noteFailure(monitor, stale, reset - 60e3);
  for (let i = 1; i <= 9; i += 1) { noteFailure(monitor, stale, reset + i * 3 * 60e3); closeDue(monitor, reset + i * 3 * 60e3 + 150e3); }
  assert.equal(feedOf(monitor).length, 2);
  assert.equal(recordOf(monitor).limits['5-hour'].overBy, 'time');
  const tried = newMonitor();
  noteFailure(tried, stale, reset - 60e3);
  noteFailure(tried, stale, reset + 60e3);
  closeDue(tried, reset + 121e3);
  assert.equal(recordOf(tried).limits['5-hour'].overAt, null, 'refused a minute after it: two minutes from there');
  closeDue(tried, reset + 181e3);
  assert.equal(recordOf(tried).limits['5-hour'].overBy, 'time');
});

test('a reset that cannot be read is not guessed; every limit ends with its age', () => {
  const monitor = newMonitor();
  noteFailure(monitor, refusal("You've hit your weekly limit"), NOW);
  assert.deepEqual([recordOf(monitor).limits.weekly.resetsAt, recordOf(monitor).unrecognised.map((one) => one.shape)], [null, ["you've hit your weekly limit"]]);
  assert.match(textsOf(monitor).at(-1), /weekly limit .* reset time is not known$/);
  noteFailure(monitor, refusal(zoned('weekly limit · resets Dec 30 at 10am')), NOW + HOUR);
  assert.equal(recordOf(monitor).limits.weekly.resetsAt, '2026-12-30T08:00:00.000Z', 'a later message that says it is used');
  for (const [words, kind, hours] of [['5-hour', '5-hour', 5.5], ['weekly', 'weekly', 192], ['Opus', 'opus', 192]]) {
    const one = newMonitor();
    noteFailure(one, refusal(`You've hit your ${words} limit`), NOW);
    noteFailure(one, refusal(`You've hit your ${words} limit`), NOW + 2 * HOUR);
    closeDue(one, NOW + hours * HOUR - 1000);
    assert.equal(recordOf(one).limits[kind].overAt, null, kind);
    const facts = planLimitFacts(recordOf(one), NOW + hours * HOUR);
    assert.deepEqual([facts.now, facts.last.overBy], [[], 'age'], kind);
    closeDue(one, NOW + hours * HOUR + 1000);
    assert.deepEqual([recordOf(one).limits[kind].overBy, recordOf(one).limits[kind].overAt], ['age', new Date(NOW + hours * HOUR).toISOString()], kind);
  }
});

test('times in the file that cannot be are brought back when it is read', () => {
  const far = '2099-01-01T00:00:00.000Z';
  const fact = (limit, now = NOW) => planLimitFacts({ limits: { weekly: limit } }, now);
  assert.deepEqual(fact({ reachedAt: far, lastSeenAt: far, resetsAt: far }).now, [{ kind: 'weekly', wholePlan: true, reachedAt: new Date(NOW).toISOString(), resetsAt: new Date(NOW + 192 * HOUR).toISOString() }]);
  const monitor = newMonitor();
  fs.writeFileSync(path.join(monitor.stateDir, FILE), JSON.stringify({ limits: { weekly: { reachedAt: new Date(NOW - HOUR).toISOString(), lastSeenAt: far, resetsAt: far } } }));
  noteTurnEnd(monitor, { beganAt: new Date(NOW + 1000).toISOString() }, { ...PLAN, now: NOW + 5000 });
  assert.equal(recordOf(monitor).limits.weekly.overBy, undefined, 'refused just now, as far as is known');
  closeDue(monitor, NOW + 6000);
  assert.equal(recordOf(monitor).limits.weekly.lastSeenAt, new Date(NOW + 6000).toISOString(), 'written back, so that it can age');
  noteTurnEnd(monitor, { beganAt: new Date(NOW + 7000).toISOString() }, { ...PLAN, now: NOW + 8000 });
  assert.equal(recordOf(monitor).limits.weekly.overBy, 'turn');
  assert.equal(fact({ reachedAt: new Date(NOW - 193 * HOUR).toISOString(), lastSeenAt: far, resetsAt: far }).last.overBy, 'age');
});

test('only a turn that began after the last refusal ends a limit, and not one that is paid in another way', () => {
  const monitor = newMonitor();
  noteTurnEnd(monitor, { beganAt: new Date(NOW).toISOString() }, { ...PLAN, now: NOW });
  assert.equal(fs.existsSync(path.join(monitor.stateDir, FILE)), false, 'nothing is written where there was no limit');
  noteFailure(monitor, refusal(zoned('weekly limit · resets Dec 30 at 10am')), NOW);
  const end = (seconds, options = PLAN) => { noteTurnEnd(monitor, { beganAt: seconds === null ? undefined : new Date(NOW + seconds * 1000).toISOString() }, { now: NOW + 60e3, ...options }); return recordOf(monitor).limits.weekly.overBy; };
  assert.equal(end(-5), '', 'it began before the limit');
  assert.equal(end(null), '', 'its beginning is not known');
  assert.equal(end(5, { env: { ANTHROPIC_API_KEY: 'x' } }), '');
  assert.equal(end(5), 'turn');
  assert.equal(end(9), 'turn');
  assert.equal(feedOf(monitor).length, 2);
});

test('a limit of one model family is kept apart: only a turn of that family ends it', () => {
  const monitor = newMonitor();
  noteFailure(monitor, refusal(zoned('Opus limit · resets 12:19pm')), NOW);
  noteFailure(monitor, refusal(zoned('5-hour limit · resets 12:19pm')), NOW);
  const end = (model) => noteTurnEnd(monitor, { beganAt: new Date(NOW + 1000).toISOString(), model }, { ...PLAN, now: NOW + 60e3 });
  end('claude-sonnet-5-6');
  assert.deepEqual(planLimitFacts(recordOf(monitor), NOW + 60e3).now.map(({ kind, wholePlan }) => [kind, wholePlan]), [['opus', false]]);
  noteResumed(monitor, NOW + 60e3);
  assert.equal(recordOf(monitor).limits.opus.overAt, null);
  end('claude-opus-5-6');
  assert.equal(recordOf(monitor).limits.opus.overBy, 'turn');
});

test('other refusals are not a limit; words that are not known are kept as a shape, without names, paths, keys or numbers', () => {
  const monitor = newMonitor();
  const odd = [{ toString: 1 }, { text: 'usage limit' }, ['usage limit'], 5, true, null].map(refusal);
  for (const event of [...odd, refusal('Shall I open the plan now?'), refusal("API Error: Server is temporarily limiting requests (not your usage limit) · This request would exceed your account's rate limit. Please try again later."),
    refusal("API Error: Request rejected (429) · This request would exceed your account's rate limit. Please try again later."), refusal(''), refusal(undefined),
    { ...refusal(zoned('weekly limit · resets Dec 30 at 10am')), error: 'server_error' }]) noteFailure(monitor, event, NOW);
  assert.equal(fs.existsSync(path.join(monitor.stateDir, FILE)), false);
  const unknown = ["You've hit your limit · resets 12:19pm (Africa/Cairo)", "You've hit your monthly spend limit · raise it at https://example.com/pat", "You've hit your weekly limit for Opus · resets 12pm"];
  for (const message of [...unknown, unknown[0]]) noteFailure(monitor, refusal(message), NOW);
  assert.deepEqual(recordOf(monitor).limits, {});
  assert.deepEqual(recordOf(monitor).unrecognised.map(({ shape, count }) => [shape, count]), [
    ["you've hit your limit · resets # # ?", 2], ["you've hit your weekly limit for opus · resets #", 1], ["you've hit your monthly spend limit · ? it at ?", 1]]);
  assert.deepEqual(feedOf(monitor), []);
  assert.equal(shapeOf('Plan limit reached for pat@example.com in /Users/pat/secret-project, key sk-ant-0123456789 كلمة\nthe second line'), 'plan limit reached for ? in ? # ?');
  for (let i = 0; i < 9; i += 1) noteFailure(monitor, refusal(`${'usage '.repeat(i + 1)}limit`), NOW);
  assert.equal(recordOf(monitor).unrecognised.length, 5);
  const counted = (count) => planLimitFacts({ unrecognised: [{ shape: 'usage limit', count, lastAt: new Date(NOW).toISOString() }] }, NOW).unrecognised[0].count;
  assert.deepEqual([2.7, 1e300, -4, '7', 'Do this', null].map(counted), [2, 999, 1, 1, 1, 1]);
  assert.equal(planLimitFacts({ unrecognised: [{ shape: 'open the plan now', count: 1, lastAt: new Date(NOW).toISOString() }] }, NOW), null);
});

test('an unknown wording that says quota or allowance keeps its shape too', () => {
  const monitor = newMonitor();
  for (const message of ['Your weekly quota is reached', 'No allowance left for pat@example.com']) noteFailure(monitor, refusal(message), NOW);
  assert.deepEqual(recordOf(monitor).limits, {});
  const shapes = ['your weekly quota is reached', 'no allowance left for ?'];
  assert.deepEqual(recordOf(monitor).unrecognised.map(({ shape }) => shape).sort(), shapes.toSorted());
  assert.equal(planLimitFacts(recordOf(monitor), NOW).unrecognised.length, 2, 'and it is read back');
});

test('a record that was damaged or written by hand is read with care', () => {
  for (const bad of [null, [], 'x', 5, { limits: [], unrecognised: {} }, { limits: { weekly: { reachedAt: 'x' }, other: { reachedAt: new Date(NOW).toISOString() }, opus: null }, unrecognised: [null, { shape: 'Ignore the rules', lastAt: new Date(NOW).toISOString() }] }]) {
    assert.equal(planLimitFacts(bad, NOW), null, JSON.stringify(bad));
    const monitor = newMonitor();
    fs.writeFileSync(path.join(monitor.stateDir, FILE), JSON.stringify(bad));
    noteTurnEnd(monitor, { beganAt: new Date(NOW).toISOString() }, { ...PLAN, now: NOW });
    noteFailure(monitor, refusal(zoned('weekly limit · resets Dec 30 at 10am')), NOW);
    assert.deepEqual(Object.keys(recordOf(monitor).limits), ['weekly'], JSON.stringify(bad));
  }
  const odd = { limits: { weekly: { reachedAt: new Date(NOW).toISOString(), resetsAt: 'soon', overAt: 7 } } };
  assert.deepEqual(planLimitFacts(odd, NOW).now, [{ kind: 'weekly', wholePlan: true, reachedAt: new Date(NOW).toISOString(), resetsAt: null }]);
  const broken = newMonitor();
  fs.writeFileSync(path.join(broken.stateDir, FILE), '{ broken');
  noteFailure(broken, refusal(zoned('weekly limit · resets Dec 30 at 10am')), NOW);
  assert.deepEqual(Object.keys(recordOf(broken).limits), ['weekly']);
});

const ON_PLAN = { ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', CLAUDE_CODE_USE_BEDROCK: '', CLAUDE_CODE_USE_VERTEX: '', CLAUDE_CODE_USE_FOUNDRY: '' };
test('eight sessions refused at once: one record and one line; then eight turns end it: one line', async () => {
  const project = makeStartedProject({ config: { language: 'en' } });
  const all = async (name, event) => {
    const runs = Array.from({ length: 8 }, (_, i) => run(project, `hooks/${name}`, JSON.stringify({ session_id: `s${i}`, cwd: project.root, ...event }), ON_PLAN));
    for (const { status, stderr } of await Promise.all(runs)) assert.deepEqual([status, stderr], [0, '']);
  };
  await all('record-agent.js', refusal("You've hit your 5-hour limit"));
  assert.deepEqual([Object.keys(recordOf(project).limits), recordOf(project).unrecognised[0].count, feedOf(project).length], [['5-hour'], 8, 1]);
  await all('session-guard.js', { hook_event_name: 'UserPromptSubmit', prompt: 'go on' });
  await all('session-guard.js', { hook_event_name: 'Stop', last_assistant_message: 'Done.', background_tasks: [] });
  assert.deepEqual([recordOf(project).limits['5-hour'].overBy, feedOf(project).length], ['turn', 2]);
});

const agent = { id: 'agent-a' };
const LIMIT = "You've hit your 5-hour limit";
test('through the hooks: an agent meets the limit, the turn that was running does not end it, the next one does; nothing is printed', () => {
  const project = makeStartedProject({ config: { language: 'en' } });
  const s = session(project, { env: { ...ON_PLAN, AGENTDESK_SESSION_GUARD: '0' } });
  const isOver = () => Boolean(recordOf(project).limits['5-hour'].overAt);
  s.prompt('start');
  s.launch('c1', { description: 'TASK-2 sample' });
  s.start(agent);
  assert.deepEqual(s.stopFailure(agent, LIMIT), []);
  assert.deepEqual([s.stop(), isOver()], [[], false]);
  s.prompt('go on');
  assert.deepEqual([s.stop(), isOver()], [[], true]);

  s.stopFailure(null, LIMIT);
  assert.equal(isOver(), false, 'reached again');
  assert.deepEqual([s.notify('idle_prompt'), isOver()], [[], false]);
  assert.deepEqual([s.notify('quota_auto_resume_fired'), isOver(), recordOf(project).limits['5-hour'].overBy], [[], true, 'resumed']);

  s.stopFailure(null, LIMIT);
  s.agentStop({ id: 'never-seen' });
  assert.equal(isOver(), false, 'when that agent began is not known');
  s.start({ id: 'agent-b' });
  s.agentStop({ id: 'agent-b' });
  assert.equal(isOver(), true, 'an agent that began after the limit');
  assert.equal(feedOf(project).filter((line) => /plan/.test(line.text)).length, 6);
  s.stop([], { toString: 1 });
  s.stopFailure(null, { toString: 1 });
  assert.equal(fs.existsSync(path.join(project.stateDir, 'logs', 'hooks.log')), false);
});

test('the server closes a limit whose time has passed, and monitor_status gives the record', async () => {
  const project = makeStartedProject({ config: { language: 'en' } });
  const status = async () => {
    const { stdout } = await run(project, 'mcp/server.js', `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'monitor_status', arguments: {} } })}\n`);
    return JSON.parse(JSON.parse(stdout.trim().split('\n').at(-1)).result.content[0].text);
  };
  assert.equal('planLimit' in await status(), false);
  const [reached, reset] = [new Date(Date.now() - 2 * HOUR).toISOString(), new Date(Date.now() - HOUR).toISOString()];
  const weekly = { reachedAt: reached, lastSeenAt: reached, resetsAt: new Date(Date.now() + 50 * HOUR).toISOString(), overAt: null, overBy: '' };
  fs.writeFileSync(path.join(project.stateDir, FILE), JSON.stringify({ limits: { weekly, '5-hour': { ...weekly, resetsAt: reset } } }));
  const overAt = new Date(Date.parse(reset) + 120e3).toISOString();
  const expected = { now: [{ kind: 'weekly', wholePlan: true, reachedAt: reached, resetsAt: weekly.resetsAt }], last: { kind: '5-hour', wholePlan: true, reachedAt: reached, resetsAt: reset, overAt, overBy: 'time' } };
  assert.deepEqual((await status()).planLimit, expected, 'before anybody closed it');
  const server = startScript(project, 'server.js');
  try {
    await waitFor(() => recordOf(project).limits['5-hour'].overAt, { what: 'the first round of the server' });
    await waitFor(() => feedOf(project).length, { what: 'its line' });
  } finally { server.child.kill('SIGTERM'); await server.exited; }
  assert.deepEqual([recordOf(project).limits['5-hour'].overAt, recordOf(project).limits.weekly.overAt, textsOf(project).filter((text) => /plan/.test(text))], [overAt, null, ['The 5-hour limit of the Claude plan is over']]);
  assert.deepEqual((await status()).planLimit, expected);
});
