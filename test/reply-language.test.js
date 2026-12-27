// The coordinator's reply language (lib/reply-language.js, TASK-566): the monitor's "language" is said under the role lines at a start, at
// a prompt and in a compaction's summary, and the Stop check asks once for a last message that is not in it. Zero false holds comes first:
// the fixtures below are written after the shapes of 920 last messages of one coordinator session (913 Arabic, 7 English, TASK-565), not
// copied from them.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { PLUGIN_DIR, makeStartedProject, projectEnv, runScript } = require('./helpers');
const { spawnSync } = require('child_process');
const { roleText } = require('../plugin/monitor/lib/coordinator-role');
const { offLanguage, offLanguageText, languageLine, letterCounts, MIN_LETTERS, LINE_HEAD } = require('../plugin/monitor/lib/reply-language');

const HOOK = path.join(PLUGIN_DIR, 'hooks', 'session-guard.js');
const fence = '```';

// Arabic replies as the coordinator writes them: ids first, English core terms, code, paths, tables, quoted output.
const ARABIC = [
  'TASK-12: انتهى البناء ونجح الـ gate على المسارين، وتم الـ merge على main. الخطوة التالية مراجعة الصفحة بنفسي.',
  `شغّلت الفحص، وهذا آخر الناتج:\n${fence}\nnot ok 3 - session guard holds the turn once\n  expected: null\n  actual: { decision: 'block', reason: 'Your last message is not in Arabic' }\n# tests 412, pass 411, fail 1\n${fence}\nالفشل في اختبار واحد، وأرسلته للوكيل.`,
  'عدّلت `plugin/hooks/session-guard.js` و`plugin/monitor/lib/reply-language.js` و`test/reply-language.test.js`، ولم ألمس docs/GUIDE.md بعد.',
  'الخطأ الذي ظهر: "Error: listen EADDRINUSE: address already in use 127.0.0.1:7421 while starting the monitor server" ومعناه أن الخادم القديم ما زال يعمل.',
  '| المهمة | الحالة | الملاحظة |\n|---|---|---|\n| TASK-3 | merge | تم |\n| TASK-4 | review | ينتظر الـ reviewer |\n| TASK-5 | deploy | لم يبدأ |',
  'راجعت الـ review: الـ reviewer قال ok، والـ gate passed على Mac وLinux، والـ deploy done، والـ commit 69d8e266 على main.',
  'أطلقت وكيلين: واحد على Opus للبناء وواحد على Sonnet للمراجعة، والثالث على Haiku للفحص السريع. كلهم في worktree خاص.',
  'decision-260: «الخيار الثاني» هو ما اخترته، لأن الأول يحتاج push إلى الريبو العام وهذا يحتاج كلمتك المكتوبة.',
  'تم. https://github.com/example/project/pull/12 جاهز للمراجعة، وفيه commit واحد.',
  'دمجت 69d8e266 وa014712d في main، ونجح `node --test test/session-guard.test.js`.',
];
// Arabic replies heavy with English that a reviewer found held by a first version (TASK-566 review): never held.
const HEAVY_ARABIC = [
  'الـ reviewer طلب FIX بسبب race condition في الـ watcher عند الإيقاف.',
  'عدّلت session-guard وrecord-agent وrole-line وpending-clicks وstatus-reminder، ولم ألمس غيرها.',
  'فشل الفحص بهذه الرسالة: AssertionError expected the hook to stay silent but it returned a block decision instead. أرسلته للوكيل.',
  'هذه الاختبارات نجحت:\n- prompt carries the language line\n- compaction keeps the language line\n- english project is mirrored\n- subagent is never asked\nكلها سليمة.',
  '| المهمة | العنوان |\n|---|---|\n| TASK-8 | Fix stale watcher heartbeat |\n| TASK-9 | Add load bar threshold mark |\n| TASK-10 | Remove old settings page |\nثلاث مهام مفتوحة.',
  'آخر ما دُمج:\n- Merge TASK-41: branch task-41\n- Merge TASK-40: branch task-40\n- Fix watcher restart after sleep on macOS\nكل شيء على main.',
  'ناتج التشغيل:\nserver listening on port 7421\nbutton watcher started\nqueue empty, nothing left to do\nانتهى بدون أخطاء.',
  'فتحت بطاقة عنوانها Owner approves the public release of version two، وهي تنتظرك.',
  "الرسالة 'permission denied while opening the socket file' جاءت من macOS.",
  "كتب المالك: it's fine, don't worry about it now. فتركتها.",
  'فشل الـ gate: AssertionError expected the watcher heartbeat to be fresh but found a stale one at line forty. أعدته للوكيل.',
  'ناتج الأمر:\nlistening on port 7421\nbutton watcher started\nqueue empty, nothing to do\nall requests settled\nانتهى.',
];
// Lines with too few prose letters to judge, whatever they are written in: never held.
const UNJUDGED = [
  `${fence}\nnode plugin/monitor/verify.js MAIN --lane full\n${fence}`,
  'TASK-12, TASK-13, decision-260, #44',
  'Done.',
  'OK, merged TASK-5 into main.',
  'Gate passed. Deploy next.',
  '`npm test` → 412/412',
  '',
];
// English replies of the shape that slipped through: long, headed, with ids and paths.
const ENGLISH = [
  'The gate passed on both lanes and the branch is merged into main. Next I will look at the deploy log myself and record the result on the monitor before telling you.',
  '**Where things stand**\n\n- TASK-523 is being merged now; the reviewer approved it with two small notes.\n- TASK-549 waits on it, since both change the Stop path in `session-guard.js`.\n- Nothing else is running on the Mac at the moment.\n\nI will report as soon as the gate finishes.',
  'I checked the server: the service restarted cleanly at noon, the logs show no errors since, and the disk has plenty of room left. «تمام» was the last thing you wrote, so I left it as it is.',
];

test('Arabic replies of every measured shape are never held in an Arabic project', () => {
  for (const message of [...ARABIC, ...HEAVY_ARABIC]) assert.equal(offLanguage(message, 'ar'), false, message);
});

test('code, ids and short lines are never held, in either language', () => {
  for (const message of UNJUDGED) {
    assert.equal(offLanguage(message, 'ar'), false, message);
    assert.equal(offLanguage(message, 'en'), false, message);
  }
  assert.ok(letterCounts(UNJUDGED[0]).latin + letterCounts(UNJUDGED[0]).arabic < MIN_LETTERS, 'code only: no prose letters');
  assert.equal(offLanguage(undefined, 'ar'), false);
});

test('an English reply in an Arabic project is held; the check is mirrored in an English one', () => {
  for (const message of ENGLISH) {
    assert.equal(offLanguage(message, 'ar'), true, message);
    assert.equal(offLanguage(message, 'en'), false, message);
  }
  for (const message of ARABIC.filter((text) => letterCounts(text).arabic >= MIN_LETTERS)) assert.equal(offLanguage(message, 'en'), true, message);
});

test('the language line and the request name the language and keep the core terms', () => {
  assert.match(languageLine('ar'), /Arabic, the monitor's language/);
  assert.match(languageLine('ar'), /gate, deploy, commit, merge, push, TASK-n, file names, commands, model names and code/);
  assert.match(languageLine('ar'), /بالعربية/);
  assert.match(languageLine('en'), /English/);
  assert.doesNotMatch(languageLine('en'), /\p{Script=Arabic}/u);
  assert.match(offLanguageText('ar'), /Write the same answer again in Arabic/);
});

// ---- through the hook, as the harness runs it ----------------------------------------------------------------------------
const projectIn = (language, extra = {}) => makeStartedProject({ config: { language, replyLanguage: undefined, ...extra } });
const fire = (project, event) => {
  const result = runScript(project, HOOK, [], { input: JSON.stringify({ session_id: 's1', cwd: project.root, ...event }), env: { CLAUDE_PROJECT_DIR: project.root } });
  assert.equal(result.status, 0);
  return result.stdout.trim() ? JSON.parse(result.stdout) : null;
};
const stop = (project, message, extra = {}) => fire(project, { hook_event_name: 'Stop', last_assistant_message: message, ...extra });

test('Stop holds an English last message once, with the request in place of "do not repeat"', () => {
  const project = projectIn('ar');
  const held = stop(project, ENGLISH[0]);
  assert.equal(held.decision, 'block');
  assert.equal(held.reason, offLanguageText('ar'));
  assert.doesNotMatch(held.reason, /Do not repeat/);
  assert.equal(stop(project, ENGLISH[0], { stop_hook_active: true }), null, 'never at a Stop that already goes on');
  // Other checks may still hold some of these (a decision left with the owner): only the language request must never come.
  const askedBack = (output) => Boolean(output && output.reason.includes(offLanguageText('ar')));
  for (const message of [...ARABIC, ...HEAVY_ARABIC, ...UNJUDGED]) assert.equal(askedBack(stop(project, message)), false, message);
});

test('an English project holds an Arabic last message and lets English pass', () => {
  const project = projectIn('en');
  assert.equal(stop(project, ARABIC[0]).reason, offLanguageText('en'));
  for (const message of ENGLISH) assert.equal(stop(project, message), null, message);
});

test('not held: "replyLanguage": false, a subagent, a session outside the checkout, a language the page does not have is English', () => {
  assert.equal(stop(projectIn('ar', { replyLanguage: false }), ENGLISH[0]), null);
  assert.equal(stop(projectIn('ar'), ENGLISH[0], { agent_id: 'a1' }), null);
  assert.equal(stop(projectIn('ar'), ENGLISH[0], { cwd: require('os').tmpdir() }), null);
  assert.equal(stop(projectIn('fr'), ENGLISH[0]), null);
  const quiet = projectIn('ar');
  fire(quiet, { hook_event_name: 'UserPromptSubmit', prompt: '/agentdesk:status' });
  const output = stop(quiet, ENGLISH[0]);
  assert.ok(!output || !output.reason.includes(offLanguageText('ar')), 'a turn that is only /agentdesk:status');
});

test('the coordinator is told the language at every prompt, at a session start and in a compaction, right under the role lines', () => {
  const project = projectIn('ar');
  const prompt = fire(project, { hook_event_name: 'UserPromptSubmit', prompt: 'hi' }).hookSpecificOutput.additionalContext;
  assert.ok(prompt.startsWith(`${roleText()}\n${languageLine('ar')}`), prompt);
  const start = spawnSync(process.execPath, [path.join(PLUGIN_DIR, 'hooks', 'record-agent.js')], { cwd: project.root, encoding: 'utf8', input: JSON.stringify({ hook_event_name: 'SessionStart', source: 'compact', session_id: 's1', cwd: project.root }), env: projectEnv(project, { CLAUDE_PROJECT_DIR: project.root }) });
  assert.ok(JSON.parse(start.stdout).hookSpecificOutput.additionalContext.startsWith(`${roleText()}\n${languageLine('ar')}\n\n`));
  const compact = runScript(project, HOOK, [], { input: JSON.stringify({ hook_event_name: 'PreCompact', trigger: 'auto', session_id: 's1', cwd: project.root }), env: { CLAUDE_PROJECT_DIR: project.root } }).stdout;
  assert.ok(compact.endsWith(languageLine('ar')), compact);
  const english = fire(projectIn('en'), { hook_event_name: 'UserPromptSubmit', prompt: 'hi' }).hookSpecificOutput.additionalContext;
  assert.ok(english.includes(languageLine('en')));
  const off = fire(projectIn('ar', { replyLanguage: false }), { hook_event_name: 'UserPromptSubmit', prompt: 'hi' });
  assert.ok(!off || !off.hookSpecificOutput.additionalContext.includes(LINE_HEAD), 'off: no line');
  assert.equal(fire(project, { hook_event_name: 'UserPromptSubmit', prompt: 'hi', agent_id: 'a1' }), null, 'never for a subagent');
});
