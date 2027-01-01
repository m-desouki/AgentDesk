// The «Now» line (TASK-702, decision-483): the hooks write what the coordinator session does (hooks/on-agent-tool.sh, on-bash.sh,
// session-guard.js), the server reads it, masks it and names each step (lib/coordinator-now.js), the page draws one line (index.html,
// now-line block). Every event goes through hooks.json, as Claude Code sends it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeStartedProject: makeProject } = require('./helpers');
const { session, shellTask, resultPrompt, trailOf } = require('./support/hook-events');
const { coordinatorNow, classify, fieldOf } = require('../plugin/monitor/lib/coordinator-now');
const i18n = require('../plugin/monitor/i18n');

const A = { id: 'a1111111aa', model: 'claude-sonnet-5-6' };
const dirOf = (project) => path.join(project.stateDir, 'run', 'coordinator');
const linesOf = (project, id = 's1') => { try { return fs.readFileSync(path.join(dirOf(project), `${id}.now`), 'utf8').split('\n').filter(Boolean); } catch { return []; } };
const waitsOf = (project, id = 's1') => { try { return JSON.parse(fs.readFileSync(path.join(dirOf(project), `${id}.waits.json`), 'utf8')); } catch { return {}; } };
const nowOf = (project) => coordinatorNow({ stateDir: project.stateDir, root: project.root });
const SECRET = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';

// ---- what the hooks write -----------------------------------------------------------------------------------------------
const pointerOf = (id = 's1') => path.join(process.env.AGENTDESK_HOME, 'coordinator', id);
const modeOf = (file) => fs.statSync(file).mode & 0o777;

test('the hooks write the coordinator\'s calls, turns and waits; the input of four tools only; nothing for an agent or before the prompt', () => {
  const project = makeProject();
  const s = session(project);
  s.before(null, 'Bash', { command: 'git push origin release-1.8.4' });
  assert.equal(fs.existsSync(dirOf(project)), false, 'no folder before the prompt: the shell hook makes none');
  s.prompt('Publish 1.8.4');
  assert.deepEqual([modeOf(dirOf(project)), modeOf(path.join(dirOf(project), 's1.now'))], [0o700, 0o600]);
  assert.equal(fs.readFileSync(pointerOf(), 'utf8').trim(), path.join(dirOf(project), 's1.now'), 'the pointer names the session\'s own file');
  s.before(null, 'Bash', { command: 'git push origin release-1.8.4', description: 'Push' });
  s.after(null, 'Bash', { command: 'git push origin release-1.8.4' });
  s.before(null, 'Read', { file_path: '/x' }); s.failed(null, 'Read');
  for (const tool of ['Write', 'Edit', 'SendMessage', 'mcp__x__send']) s.before(null, tool, { content: `the text ${SECRET}`, message: 'private words' });
  s.before(null, 'Agent', { description: 'TASK-9 build', prompt: 'Build it.' });
  s.before(A, 'Bash', { command: 'npm test' });
  const lines = linesOf(project);
  assert.equal(lines.length, 10, lines.join('\n'));
  assert.match(lines[0], /^t \d+ - turn$/);
  assert.match(lines[1], /^\+ \d+ toolu_1 Bash \{"command":"git push origin release-1\.8\.4","description":"Push"\}/);
  assert.match(lines[2], /^- \d+ toolu_1 Bash $/, 'the end has no input');
  assert.match(lines[3], /^\+ \d+ toolu_1 Read $/, 'a Read keeps no input');
  assert.match(lines[4], /^f \d+ toolu_1 Read $/);
  for (const line of lines.slice(5, 9)) assert.match(line, /^\+ \d+ toolu_1 (?:Write|Edit|SendMessage|mcp__x__send) $/);
  assert.match(lines[9], /^\+ \d+ toolu_1 Agent \{"description":"TASK-9 build"/);
  assert.doesNotMatch(lines.join('\n'), /private words|the text/, 'what is written or sent is never kept');
  assert.ok(Math.abs(Number(lines[1].split(' ')[1]) - Date.now() / 1000) < 30, 'the time in seconds');
  assert.doesNotMatch(lines.join('\n'), /npm test/, 'an agent\'s call is no line of the coordinator');
  // a background command is a wait until its notification; it keeps only its command and description, masked
  s.background(null, 'gh pr checks 23 --watch', 'bg1');
  s.send({ ...s.common, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'toolu_3', tool_input: { command: 'gh pr checks 25 --watch', run_in_background: true, env: { TOKEN: SECRET }, list: [SECRET] }, tool_response: { backgroundTaskId: 'bg5' } });
  s.background(null, 'node agentdesk.js watch --once', 'bg2'); // the button watcher is no work
  assert.deepEqual(Object.keys(waitsOf(project)).sort(), ['bg1', 'bg5']);
  assert.deepEqual(JSON.parse(waitsOf(project).bg5.input), { command: 'gh pr checks 25 --watch' });
  assert.equal(modeOf(path.join(dirOf(project), 's1.waits.json')), 0o600);
  s.prompt(resultPrompt('bg1', 'completed', 0));
  assert.deepEqual(Object.keys(waitsOf(project)), ['bg5']);
  assert.doesNotMatch(linesOf(project).join('\n'), /git push origin|TASK-9 build/, 'the prompt reduced the last turn\'s inputs to their steps');
  assert.match(linesOf(project).join('\n'), /Bash =\{"kind":"push","args":\{"branch":"release-1\.8\.4"\}\}/);
  // one the Stop event still lists stays; one it no longer lists is over
  s.before(null, 'Bash', { command: 'gh release create v1.8.4' });
  s.background(null, 'gh pr checks 24 --watch', 'bg3');
  s.background(null, 'gh run watch 9', 'bg4');
  s.stop([shellTask('bg3', 'gh pr checks 24 --watch')]);
  assert.deepEqual(Object.keys(waitsOf(project)), ['bg3']);
  assert.match(linesOf(project).at(-1), /^s \d+ - stop$/);
  assert.doesNotMatch(linesOf(project).join('\n'), /"command"/, 'the Stop reduced the turn too');
  s.end();
  assert.match(linesOf(project).at(-1), /^e \d+ - end$/);
  assert.deepEqual(waitsOf(project), {});
  assert.equal(fs.existsSync(pointerOf()), false, 'no pointer after the session: the shell writes no more');
  s.before(null, 'Bash', { command: 'ls' });
  assert.match(linesOf(project).at(-1), /^e /);
});

test('only the coordinator session gets a file; another session writes nothing, and a link is never written through', () => {
  const project = makeProject();
  const other = session(project, { id: 's2', env: { AGENTDESK_SESSION_GUARD: '0' } }); // not the coordinator (lib/coordinator-role.js)
  other.prompt('hello');
  other.before(null, 'Bash', { command: 'git push origin x' });
  assert.deepEqual([fs.existsSync(path.join(dirOf(project), 's2.now')), fs.existsSync(pointerOf('s2'))], [false, false]);
  const s = session(project);
  s.prompt('go');
  other.before(null, 'Bash', { command: 'git push origin x' });
  assert.deepEqual(linesOf(project, 's2'), []);
  // a folder made before, open to others: the prompt closes it
  fs.chmodSync(dirOf(project), 0o755); fs.chmodSync(path.join(dirOf(project), 's1.now'), 0o644);
  s.prompt('again');
  assert.deepEqual([modeOf(dirOf(project)), modeOf(path.join(dirOf(project), 's1.now'))], [0o700, 0o600]);
  // a pointer that names another file, and a link in the place of the file
  const elsewhere = path.join(project.root, 'elsewhere.txt');
  fs.writeFileSync(elsewhere, '');
  fs.writeFileSync(pointerOf('s3'), `${elsewhere}\n`);
  session(project, { id: 's3' }).before(null, 'Bash', { command: 'ls' });
  fs.rmSync(path.join(dirOf(project), 's1.now'));
  fs.symlinkSync(elsewhere, path.join(dirOf(project), 's1.now'));
  s.before(null, 'Bash', { command: 'ls' });
  assert.equal(fs.readFileSync(elsewhere, 'utf8'), '');
  assert.equal(fs.existsSync(trailOf(project, A)), false);
});

test('the turn starts only once its pointer is written, and old leftovers of a broken write go', () => {
  const project = makeProject();
  const { noteTurnStart } = require('../plugin/monitor/lib/coordinator-now');
  const where = { stateDir: project.stateDir, root: project.root };
  // the pointer folder cannot be made (a file in its place): no "turn started", so the line never reads «working» for ever
  const desk = path.join(project.root, 'desk-file');
  fs.writeFileSync(desk, '');
  noteTurnStart(where, 's7', Date.now(), { AGENTDESK_HOME: desk });
  assert.deepEqual(linesOf(project, 's7'), []);
  // a temp file left by a write that died, older than two days, goes at the next prompt; a new one stays
  const old = path.join(dirOf(project), 's7.now.123.tmp'); const young = path.join(dirOf(project), 's7.now.456.tmp');
  fs.writeFileSync(old, ''); fs.writeFileSync(young, '');
  const past = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000); fs.utimesSync(old, past, past);
  noteTurnStart(where, 's7');
  assert.deepEqual([fs.existsSync(old), fs.existsSync(young)], [false, true]);
  assert.match(linesOf(project, 's7').at(-1), /^t /);
});

test('a long input is cut to 1 KB on its line, and each turn keeps the file short', () => {
  const project = makeProject();
  const s = session(project);
  s.prompt('go');
  s.before(null, 'Bash', { command: `echo ${'x'.repeat(5000)}` });
  const line = linesOf(project).at(-1);
  assert.ok(line.length < 1100 && line.length > 1024, String(line.length));
  for (let n = 0; n < 100; n += 1) fs.appendFileSync(path.join(dirOf(project), 's1.now'), `+ 1 - Read \n`);
  s.prompt('again');
  assert.equal(linesOf(project).length, 81, 'the last 80 lines and the new turn');
});

// ---- what the server makes of it ----------------------------------------------------------------------------------------
test('each command is named by its kind, with short checked values only', () => {
  const bash = (command) => classify('Bash', JSON.stringify({ command, description: 'x' }));
  const cases = [
    ['git push origin release-1.8.4', 'push', { branch: 'release-1.8.4' }],
    ['cd worktrees/x && git push -u origin HEAD:task-9', 'push', { branch: 'task-9' }],
    ['git push', 'push', { branch: '' }],
    ['gh pr create --title "Release 1.8.4" --body x', 'prCreate', {}],
    ['gh pr checks 23 --watch --interval 30', 'checks', { pr: '23' }],
    ['until gh pr checks 23 | grep -q pass; do sleep 30; done', 'checks', { pr: '23' }],
    ['gh pr merge 23 --squash', 'prMerge', { pr: '23' }],
    ['gh release create v1.8.4 --notes-file x.md', 'release', { tag: 'v1.8.4' }],
    ['npm publish', 'publish', {}],
    ['npm test 2>&1 | tail -5', 'tests', {}],
    ['node --test test/a.test.js', 'tests', {}],
    ['git merge --no-ff task-9', 'merge', { branch: 'task-9' }],
    ['git commit -m "WIP"', 'commit', {}],
    ['node "/x/cli/agentdesk.js" agent --row r-1 --progress 5', 'monitor', {}],
    ['sleep 60', 'wait', {}],
    ['cat README.md', 'read', {}],
    ['git log --oneline -5', 'read', {}],
    ['FOO=1 python3 build.py', 'other', { tool: 'Bash', program: 'python3' }],
  ];
  for (const [command, kind, args] of cases) {
    const found = bash(command);
    assert.equal(found.kind, kind, command);
    for (const [name, value] of Object.entries(args)) assert.equal(found.args[name] || '', value, `${command}: ${name}`);
  }
  assert.deepEqual(classify('Monitor', JSON.stringify({ command: 'tail -f log' })), { kind: 'wait', args: {} }, 'a Monitor is a wait');
  assert.equal(classify('Monitor', JSON.stringify({ command: 'gh pr checks 7 --watch' })).args.pr, '7');
  assert.deepEqual(classify('Agent', JSON.stringify({ description: 'TASK-9 build', prompt: 'x' })), { kind: 'agent', args: { task: 'TASK-9' } });
  assert.equal(classify('mcp__plugin_agentdesk_monitor__monitor_progress', '{}').kind, 'monitor');
  assert.equal(classify('AskUserQuestion', '{}').kind, 'ask');
  assert.deepEqual(classify('mcp__x__do_thing', '{}'), { kind: 'other', args: { tool: 'do_thing' } });
  // a value that is not a plain name is left out
  assert.equal(bash('git push origin "$(cat secret)"').args.branch, '');
  // an input cut in the middle of an escape
  assert.equal(fieldOf('{"command":"echo \\"a\\" \\u00', 'command'), 'echo "a" ');
});

test('no secret of a command reaches what the server gives the page', () => {
  const project = makeProject();
  const s = session(project);
  s.prompt('go');
  s.before(null, 'Bash', { command: `git push https://x-access-token:${SECRET}@github.com/o/r.git ${SECRET}` });
  s.after(null, 'Bash', {});
  s.before(null, 'Bash', { command: `GITHUB_TOKEN=${SECRET} ${SECRET}/run.sh` });
  s.background(null, `curl -H "Authorization: token ${SECRET}" https://api.github.com/x; gh pr checks 3 --watch`, 'bg9');
  assert.doesNotMatch(JSON.stringify(waitsOf(project)), new RegExp(SECRET), 'the wait is masked as it is written');
  const now = nowOf(project);
  assert.doesNotMatch(JSON.stringify(now), new RegExp(SECRET.slice(4)));
  assert.doesNotMatch(JSON.stringify(now), /x-access-token|github\.com|GITHUB_TOKEN|Authorization/, 'no raw text at all, only kinds and checked values');
  assert.equal(now.call.kind, 'other');
  assert.equal(now.waits[0].kind, 'checks');
});

test('the record says what runs now, the steps before it, the waits, and when the coordinator waits for the owner', () => {
  const project = makeProject();
  const s = session(project);
  s.prompt('Publish 1.8.4');
  const call = (command, id) => s.send({ ...s.common, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, tool_use_id: id });
  const done = (id) => s.send({ ...s.common, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: {}, tool_response: {}, tool_use_id: id });
  call('git push origin release-1.8.4', 't1'); done('t1');
  s.before(null, 'Read', { file_path: '/x' }); s.after(null, 'Read');
  call('gh pr create --fill', 't2'); done('t2');
  call('git commit -m x', 't3'); done('t3');
  call('npm test', 't4');
  let now = nowOf(project);
  assert.equal(now.turn.open, true);
  assert.deepEqual([now.call.kind, now.trail.map((step) => step.kind)], ['tests', ['commit', 'prCreate', 'push']], 'reading files is left out of the trail while other steps were done');
  assert.equal(now.trail[2].args.branch, 'release-1.8.4');
  done('t4');
  s.background(null, 'gh pr checks 23 --watch', 'bg1');
  now = nowOf(project);
  assert.equal(now.call, null, 'between calls: thinking, said by the page');
  assert.deepEqual(now.waits.map((wait) => [wait.kind, wait.args.pr]), [['checks', '23']]);
  s.stop([shellTask('bg1', 'gh pr checks 23 --watch')]);
  now = nowOf(project);
  assert.deepEqual([now.turn.open, now.waits.length, now.ended], [false, 1, false]);
  assert.ok(now.turn.since);
  // the newest session is the one shown
  const other = session(project, { id: 's2' });
  other.prompt('x');
  assert.equal(nowOf(project).session, 's2');
  assert.equal(coordinatorNow({ stateDir: path.join(project.root, 'none'), root: project.root }), null);
});

test('a call after a Stop opens the turn again, a long turn whose prompt was cut off stays open, and failed or refused calls are no done steps', () => {
  const project = makeProject();
  const s = session(project);
  const file = path.join(dirOf(project), 's1.now');
  const call = (command, id) => s.send({ ...s.common, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, tool_use_id: id });
  const done = (id, failed = false) => s.send({ ...s.common, hook_event_name: failed ? 'PostToolUseFailure' : 'PostToolUse', tool_name: 'Bash', tool_input: {}, tool_response: {}, tool_use_id: id, ...(failed ? { error: 'x' } : {}) });
  s.prompt('go');
  call('git push origin a', 't1'); done('t1');
  call('gh pr merge 5', 't2'); done('t2', true); // failed
  call('gh release create v9', 't3'); // refused: never ended
  s.stop();
  let now = nowOf(project);
  assert.deepEqual([now.turn.open, now.call, now.trail.map((step) => step.kind)], [false, null, ['push']]);
  // a Stop hook let the turn go on (TASK-703): the calls after it are the turn's
  call('npm test', 't4');
  now = nowOf(project);
  assert.deepEqual([now.turn.open, now.call && now.call.kind], [true, 'tests']);
  done('t4');
  assert.deepEqual([nowOf(project).turn.open, nowOf(project).call], [true, null], 'between calls: working');
  // only the end of a long file is read: with no turn mark in it the turn is still open
  fs.appendFileSync(file, Array.from({ length: 1500 }, (_, n) => `+ ${Math.floor(Date.now() / 1000)} c${n} Read \n- ${Math.floor(Date.now() / 1000)} c${n} Read \n`).join(''));
  assert.ok(fs.statSync(file).size > 64 * 1024);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').split('\n').filter((line) => !/^[tse] /.test(line)).join('\n'));
  assert.equal(nowOf(project).turn.open, true);
  // a reduced line is read back as its step, its values checked again
  fs.writeFileSync(file, `t 1 - turn\n+ 2 x Bash =${JSON.stringify({ kind: 'push', args: { branch: 'main', pr: '<b>' } })}\n- 3 x Bash \n+ 4 y Bash =${JSON.stringify({ kind: 'evil', args: {} })}\n- 5 y Bash \n`);
  assert.deepEqual(nowOf(project).trail.map((step) => [step.kind, step.args]), [['other', {}], ['push', { branch: 'main' }]]);
});

test('a release tag is the word after the flags and their values', () => {
  const tag = (command) => classify('Bash', JSON.stringify({ command })).args.tag;
  assert.equal(tag('gh release create --title "Release 1.2.3" v1.2.3 --notes-file x.md'), 'v1.2.3');
  assert.equal(tag('gh release create -t X -n notes --draft v2.0.0 dist/a.tgz'), 'v2.0.0');
  assert.equal(tag('gh release create v1.8.4 --generate-notes'), 'v1.8.4');
});

// ---- what the page draws ------------------------------------------------------------------------------------------------
const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const between = (begin, end) => html.slice(html.indexOf(begin) + begin.length, html.indexOf(end));
const nowLine = vm.runInNewContext(`${between('/* now-line:begin */', '/* now-line:end */')}; nowLine`);
const helpers = (lang) => ({ text: (key, vars) => i18n.translate(lang, key, vars), txn: (key, count, vars) => i18n.plural(lang, key, count, vars), esc: (text) => String(text ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])), ico: (name) => `[${name}]` });
const textOf = (markup) => markup.replace(/<\/?bdi>|<span class="nl-pct">([^<]*)<\/span>/g, '$1').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const NOW = Date.parse('2026-12-31T12:00:00Z');
const ago = (ms) => new Date(NOW - ms).toISOString();

// TASK-714 (decision-499): the words sit at the start of the one status bar: no counts (the tiles say them) and no «Live operations» button
// (the Helpers tile jumps there). busy: something else works (an agent, a run on the credit, a gate); it picks the owner's turn over «idle».
test('the page words: busy with the steps before it, thinking, stale, the owner\'s turn and nothing at all, in both languages; no counts and no button', () => {
  const waitingOnChecks = { at: ago(5000), turn: { open: true, since: ago(600000) }, call: null, waits: [{ kind: 'checks', args: { pr: '23' }, at: ago(240000) }],
    trail: [{ kind: 'prCreate', args: {} }, { kind: 'push', args: { branch: 'release-1.8.4' } }] };
  const en = nowLine({ coord: waitingOnChecks, busy: true, nowMs: NOW }, helpers('en'));
  assert.equal(textOf(en.html), 'Now [hourglass] Coordinator: waiting for GitHub checks on PR 23 · for 4 min before: opened a PR · pushed release-1.8.4');
  assert.doesNotMatch(en.html, /data-jump|nl-go|nl-sum|\[bot\]|\[flask\]|\[key\]/, 'no counts and no button');
  const ar = nowLine({ coord: waitingOnChecks, busy: true, nowMs: NOW }, helpers('ar'));
  assert.equal(textOf(ar.html), 'الآن [hourglass] المنسق: ينتظر فحوص GitHub على PR 23 · منذ 4 د قبلها: فتح PR · دفع الفرع release-1.8.4');
  assert.match(ar.html, /<bdi>23<\/bdi>/, 'values kept apart from the Arabic sentence');
  // a call that runs now
  const calling = { ...waitingOnChecks, waits: [], call: { kind: 'prMerge', args: { pr: '23' }, at: ago(30000) } };
  assert.match(textOf(nowLine({ coord: calling, busy: false, nowMs: NOW }, helpers('en')).html), /Coordinator: merging PR 23 · for 30 s before:/);
  // between calls
  const thinking = { ...waitingOnChecks, waits: [], at: ago(40000) };
  assert.match(textOf(nowLine({ coord: thinking, busy: false, nowMs: NOW }, helpers('ar')).html), /المنسق: يعمل على رسالتك · آخر خطوة منذ 40 ث/);
  // no sign for 15 minutes
  const stale = nowLine({ coord: { ...thinking, at: ago(16 * 60000) }, busy: false, nowMs: NOW }, helpers('en'));
  assert.equal(stale.cls, 'stale');
  assert.match(textOf(stale.html), /no sign from the coordinator for 16 min/);
  // the coordinator's turn ended, agents work: the words of the owner's turn and nothing else
  const owner = nowLine({ coord: { ...thinking, turn: { open: false, since: ago(180000) } }, busy: true, nowMs: NOW }, helpers('en'));
  assert.equal(textOf(owner.html), 'Now [moon] the coordinator waits for your message, for 3 min');
  assert.equal(textOf(nowLine({ coord: { ...thinking, turn: { open: false, since: ago(29000) } }, busy: true, nowMs: NOW }, helpers('ar')).html), 'الآن [moon] المنسق ينتظر رسالتك منذ 29 ث');
  // nothing runs
  const idleCoord = { at: ago(180000), turn: { open: false, since: ago(180000) }, call: null, waits: [], trail: [{ kind: 'release', args: { tag: 'v1.8.4' } }] };
  const idle = nowLine({ coord: idleCoord, busy: false, last: { text: 'TASK-40 · deployed', at: '12:48' }, nowMs: NOW }, helpers('ar'));
  assert.equal(idle.cls, 'idle');
  assert.equal(textOf(idle.html), 'الآن لا شيء يجري الآن · [moon] المنسق ينتظر رسالتك منذ 3 د · آخر شيء: TASK-40 · deployed · 12:48');
  assert.equal(textOf(nowLine({ coord: idleCoord, busy: false, last: null, nowMs: NOW }, helpers('en')).html), 'Now Nothing is running now · [moon] the coordinator waits for your message, for 3 min · last: published release v1.8.4');
  // no record at all (an older plugin, a new project): nothing is said about the coordinator, and the start of the bar is hidden
  assert.deepEqual({ ...nowLine({ coord: null, busy: false, last: null, nowMs: NOW }, helpers('en')) }, { cls: '', html: '' });
  assert.deepEqual({ ...nowLine({ coord: null, busy: true, last: null, nowMs: NOW }, helpers('ar')) }, { cls: '', html: '' });
  // a call still open after 15 minutes without a sign (a question to the owner, an agent in the foreground) keeps its words, amber
  const asking = nowLine({ coord: { ...calling, call: { kind: 'ask', args: {}, at: ago(20 * 60000) }, at: ago(20 * 60000) }, busy: false, nowMs: NOW }, helpers('en'));
  assert.equal(asking.cls, 'stale');
  assert.match(textOf(asking.html), /Coordinator: waiting for your answer to a question · for 20 min/);
  // the clock changes only the texts that count time: the shape of the words stays
  const nowShape = vm.runInNewContext(`${between('/* now-line:begin */', '/* now-line:end */')}; nowShape`);
  const later = nowLine({ coord: waitingOnChecks, busy: true, nowMs: NOW + 70000 }, helpers('en'));
  assert.notEqual(later.html, en.html);
  assert.equal(nowShape(later.html), nowShape(en.html));
  assert.match(en.html, /<span class="nl-dur" data-form="now.for" data-at="\d+">for 4 min<\/span>/);
  // a value with markup in it is text
  assert.doesNotMatch(nowLine({ coord: { ...calling, call: { kind: 'push', args: { branch: '<b>x' }, at: ago(1) } }, busy: false, nowMs: NOW }, helpers('en')).html, /<b>x/);
});

test('the words sit at the start of the status bar, above «Needs you», with no panel of their own, and the server merges the record into every answer', () => {
  const bar = html.slice(html.indexOf('<div class="as-bar">'), html.indexOf('id="alerts"'));
  assert.ok(bar.indexOf('id="as-coord"') > 0 && bar.indexOf('id="as-coord"') < bar.indexOf('id="as-top"'), 'first in the bar, before the health');
  assert.ok(html.indexOf('id="astrip"') < html.indexOf('id="waitbox"'));
  assert.equal(html.includes('id="nowline"'), false, 'no «Now» panel (TASK-714)');
  assert.match(html, /renderNowLine\(s, working\.length > 0 \|\| /, 'only whether something else works, no counts');
  const server = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'server.js'), 'utf8');
  assert.match(server, /coordNow: snapshot\.state\.coordNow/, 'the short answer of an unchanged state carries it too');
  assert.match(html, /lastState\.coordNow = body\.coordNow;/);
});
