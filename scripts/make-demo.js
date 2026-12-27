#!/usr/bin/env node
// Makes a throwaway demo project ("my-app") with made-up tasks, cards, agents, gates and usage, so the monitor can be looked at
// (and screenshots taken) without a real project. Nothing here comes from a real project.
//   node scripts/make-demo.js <folder> [--port 6498] [--language en|ar]
//   AGENTDESK_HOME=<folder>-desk AGENTDESK_CONFIG=<folder>/.claude/monitor.json node plugin/monitor/server.js     # then open http://127.0.0.1:<port>
// The folder must not exist yet. Delete it when done, and <folder>-desk beside it: the page's settings (3 agents at once), so that
// nothing goes to ~/.agentdesk.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { settingsFile, changeWorkSettings } = require('../plugin/monitor/lib/work-settings');

const args = process.argv.slice(2);
const flag = (name, fallback) => { const at = args.indexOf(`--${name}`); return at >= 0 ? args[at + 1] : fallback; };
const root = args[0] && !args[0].startsWith('--') ? path.resolve(args[0]) : '';
const port = Number(flag('port', 6498));
const language = flag('language', 'en') === 'ar' ? 'ar' : 'en';
if (!root || fs.existsSync(root)) { console.error('usage: node scripts/make-demo.js <new folder> [--port n] [--language en|ar]'); process.exit(1); }

const now = Date.now();
const MIN = 60 * 1000; const HOUR = 60 * MIN; const DAY = 24 * HOUR;
const iso = (msAgo) => new Date(now - msAgo).toISOString();
const day = (msAgo) => iso(msAgo).slice(0, 16).replace('T', ' ');
const write = (relative, text) => { const file = path.join(root, relative); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const json = (relative, value) => write(relative, `${JSON.stringify(value, null, 2)}\n`);
const pick = (en, ar) => (language === 'ar' ? ar : en);

// ---- the project ----
json('.claude/monitor.json', { name: 'my-app', title: pick('Demo project - AgentDesk', 'مشروع تجريبي - AgentDesk'), port, language, repo: '.', stateDir: '.monitor/state', gate: { lanes: { fast: { command: 'npm run test:fast', usualSeconds: 40 }, full: { command: 'npm test', usualSeconds: 300 } } } });
write('.gitignore', '.monitor/\nnode_modules/\n');
write('README.md', '# my-app\n\nA made-up project for the AgentDesk demo.\n');

// Without it the backlog command calls the project not initialised, and a click on a decision never reaches the decision's file.
write('backlog/config.yml', 'project_name: "my-app"\ndefault_status: "To Do"\nstatuses: ["To Do", "In Progress", "Done"]\nremote_operations: false\nauto_commit: false\ncheck_active_branches: false\ntask_prefix: "task"\n');

const task = (n, title, status, { ago = HOUR, labels = [], done = 0, open = 0, description = '' } = {}) => write(`backlog/tasks/task-${n} - demo.md`, [
  '---', `id: TASK-${n}`, `title: '${title}'`, `status: ${status}`, 'assignee: []', `created_date: '${day(ago + DAY)}'`, `updated_date: '${day(ago)}'`,
  labels.length ? `labels:\n${labels.map((label) => `  - ${label}`).join('\n')}` : 'labels: []', 'dependencies: []', '---', '',
  '## Description', '', '<!-- SECTION:DESCRIPTION:BEGIN -->', description || title, '<!-- SECTION:DESCRIPTION:END -->', '',
  '## Acceptance Criteria', '<!-- AC:BEGIN -->',
  ...Array.from({ length: done }, (_v, i) => `- [x] #${i + 1} ${pick('Criterion', 'شرط')} ${i + 1}`),
  ...Array.from({ length: open }, (_v, i) => `- [ ] #${done + i + 1} ${pick('Criterion', 'شرط')} ${done + i + 1}`),
  '<!-- AC:END -->', '',
].join('\n'));
task(41, pick('Search: filter results by category', 'البحث: تصفية النتائج حسب القسم'), 'In Progress', { ago: 20 * MIN, done: 2, open: 2 });
task(42, pick('Settings page: dark mode switch', 'صفحة الإعدادات: مفتاح الوضع الداكن'), 'In Progress', { ago: 35 * MIN, done: 3, open: 0 });
task(43, pick('Export orders as CSV', 'تصدير الطلبات بصيغة CSV'), 'To Do', { ago: 2 * HOUR, open: 3 });
task(44, pick('Upgrade the payment library', 'ترقية مكتبة الدفع'), 'To Do', { ago: 3 * HOUR, labels: ['needs-decision'], open: 2 });
task(45, pick('Order emails: add the delivery date', 'رسائل الطلبات: إضافة موعد التسليم'), 'In Progress', { ago: 50 * MIN, done: 3 });
task(46, pick('Cart: keep items after sign-in', 'السلة: الاحتفاظ بالعناصر بعد تسجيل الدخول'), 'In Progress', { ago: 70 * MIN, done: 4 });
task(47, pick('Invoices: download as PDF', 'الفواتير: التنزيل بصيغة PDF'), 'In Progress', { ago: 80 * MIN, done: 1, open: 2 });
task(40, pick('Sign-in form: clearer error messages', 'نموذج تسجيل الدخول: رسائل خطأ أوضح'), 'Done', { ago: 3 * HOUR, done: 4 });
task(39, pick('Home page: faster first load', 'الصفحة الرئيسية: تحميل أول أسرع'), 'Done', { ago: 5 * HOUR, done: 3 });
task(38, pick('Profile: upload a photo', 'الملف الشخصي: رفع صورة'), 'Done', { ago: 26 * HOUR, done: 2 });

const decision = (n, title, ago) => write(`backlog/decisions/decision-${n} - demo.md`, `---\nid: decision-${n}\ntitle: '${title}'\ndate: '${day(ago)}'\nstatus: proposed\n---\n\n## Context\n\n${title}\n`);
decision(7, pick('Which chart library for the reports page?', 'أي مكتبة رسوم نستخدم في صفحة التقارير؟'), 40 * MIN);
decision(8, pick('Ship the new sign-up flow to everyone?', 'هل ننشر مسار التسجيل الجديد للجميع؟'), 3 * HOUR);

const draft = (n, title, priority, summary, ago) => write(`backlog/drafts/draft-${n} - demo.md`, [
  '---', `id: DRAFT-${n}`, `title: '${title}'`, 'status: Draft', 'assignee: []', `created_date: '${day(ago)}'`, 'labels:\n  - suggestion', `priority: ${priority}`, 'dependencies: []', '---', '',
  '## Description', '', '<!-- SECTION:DESCRIPTION:BEGIN -->', summary, '<!-- SECTION:DESCRIPTION:END -->', '',
].join('\n'));
draft(3, pick('Keyboard shortcuts for the search box', 'اختصارات لوحة المفاتيح لمربع البحث'), 'medium', pick('Summary: press / to focus the search box, Esc to clear it.', 'ملخص: الضغط على / ينقل المؤشر إلى مربع البحث، وEsc يمسحه.'), 2 * HOUR);
draft(4, pick('Weekly email with new items', 'بريد أسبوعي بالعناصر الجديدة'), 'low', pick('Summary: one short email a week, opt-in only.', 'ملخص: رسالة قصيرة واحدة كل أسبوع، لمن يشترك فقط.'), 6 * HOUR);

const git = (...gitArgs) => execFileSync('git', gitArgs, { cwd: root, stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_NAME: 'Demo', GIT_AUTHOR_EMAIL: 'demo@example.invalid', GIT_COMMITTER_NAME: 'Demo', GIT_COMMITTER_EMAIL: 'demo@example.invalid' } });
git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-q', '-m', 'Demo project');
const head = execFileSync('git', ['rev-parse', '--short=8', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();

// ---- the state folder ----
const state = (name) => path.join('.monitor', 'state', name);
const agent = (id, role, status, taskId, note, model, startedAgo, updatedAgo, more = {}) => ({ id, role, status, task: taskId, note, model, startedAt: iso(startedAgo), updatedAt: iso(updatedAgo), ...more });
json(state('agents.json'), Object.fromEntries([
  agent('exec-task-41-a1b2c3', 'executor', 'working', 'TASK-41', pick('Wiring the category filter into the query', 'ربط تصفية الأقسام بالاستعلام'), 'sonnet', 18 * MIN, 1 * MIN, { expectedMs: 45 * MIN }),
  { ...agent('exec-task-42-0a1b2c', 'executor', 'done', 'TASK-42', pick('Dark mode switch with tests', 'مفتاح الوضع الداكن مع الاختبارات'), 'sonnet', 34 * MIN, 8 * MIN), endedAt: iso(8 * MIN) },
  agent('review-task-42-d4e5f6', 'reviewer', 'working', 'TASK-42', pick('Reviewing the settings page change', 'مراجعة تعديل صفحة الإعدادات'), 'opus', 6 * MIN, 2 * MIN, { expectedMs: 10 * MIN, progress: 70 }),
  agent('exec-general-9f8e7d', 'executor', 'working', '', pick('Looking for unused dependencies', 'البحث عن اعتماديات غير مستخدمة'), 'haiku', 4 * MIN, 1 * MIN, { expectedMs: 8 * MIN }),
  // tasks that do not run: built and waiting for its review, reviewed with its gate passed, held by another task
  { ...agent('exec-task-45-5a6b7c', 'executor', 'done', 'TASK-45', pick('Delivery date in the order email', 'موعد التسليم في رسالة الطلب'), 'sonnet', 55 * MIN, 12 * MIN), endedAt: iso(12 * MIN) },
  { ...agent('exec-task-46-8d9e0f', 'executor', 'done', 'TASK-46', pick('Cart kept through sign-in, with tests', 'السلة تبقى بعد تسجيل الدخول مع الاختبارات'), 'sonnet', 75 * MIN, 45 * MIN), endedAt: iso(45 * MIN) },
  { ...agent('review-task-46-1f2e3d', 'reviewer', 'done', 'TASK-46', pick('Approved', 'تمت الموافقة'), 'opus', 40 * MIN, 30 * MIN), endedAt: iso(30 * MIN), verdict: 'pass' },
  { ...agent('exec-task-47-4c5b6a', 'executor', 'stopped', 'TASK-47', pick('Waits for the order export', 'ينتظر تصدير الطلبات'), 'sonnet', 80 * MIN, 60 * MIN), endedAt: iso(60 * MIN), waitingOn: 'TASK-43' },
  agent('exec-task-40-112233', 'executor', 'done', 'TASK-40', pick('Clearer sign-in errors, with tests', 'رسائل خطأ أوضح في تسجيل الدخول مع الاختبارات'), 'sonnet', 4 * HOUR, 3 * HOUR),
  agent('review-task-40-445566', 'reviewer', 'done', 'TASK-40', pick('Approved, one small note fixed', 'تمت الموافقة بعد إصلاح ملاحظة صغيرة'), 'fable', 200 * MIN, 190 * MIN),
  agent('exec-task-39-778899', 'executor', 'done', 'TASK-39', pick('Lazy-loads the hero image', 'تحميل مؤجل لصورة الواجهة'), 'sonnet', 6 * HOUR, 5 * HOUR),
].map((row) => [row.id, row])));

// the owner last wrote four hours ago: "Finished since your last message" has something to show
json(state('owner-seen.json'), { at: iso(4 * HOUR) });

const feed = [
  [2 * MIN, 'info', 'TASK-41', pick('TASK-41: the category filter works for the first page of results; pagination next', 'TASK-41: تصفية الأقسام تعمل في الصفحة الأولى من النتائج، والتالي ترقيم الصفحات')],
  [6 * MIN, 'info', 'TASK-42', pick('TASK-42 is with the reviewer', 'TASK-42 لدى المراجع الآن')],
  [40 * MIN, 'need', 'decision-7', pick('A decision is waiting: which chart library for the reports page?', 'قرار بانتظارك: أي مكتبة رسوم نستخدم في صفحة التقارير؟')],
  [3 * HOUR, 'done', 'TASK-40', pick('TASK-40 is deployed and checked live', 'TASK-40 نشرت وتم التحقق منها')],
  [200 * MIN, 'info', 'MAIN', pick('Full gate on main passed in 4:52', 'نجح الفحص الكامل على main في 4:52')],
  [5 * HOUR, 'done', 'TASK-39', pick('TASK-39 merged into main', 'TASK-39 دمجت في main')],
  [6 * HOUR, 'warn', '', pick('The staging server answered slowly twice; the gate was run again and passed', 'خادم الاختبار استجاب ببطء مرتين، فأعيد الفحص ونجح')],
  [26 * HOUR, 'done', 'TASK-38', pick('TASK-38 is deployed', 'TASK-38 نشرت')],
];
write(state('feed.jsonl'), feed.sort((a, b) => b[0] - a[0]).map(([ago, kind, ref, text], index) => JSON.stringify({ id: `demo${index}`, at: iso(ago), kind, ref, text })).join('\n') + '\n');

json(state('details.json'), {
  'decision-7': {
    summary: pick('The reports page needs two charts: orders per day and revenue per category.', 'صفحة التقارير تحتاج إلى رسمين: الطلبات في اليوم، والإيراد لكل قسم.'),
    options: [
      { label: pick('A small SVG helper', 'أداة SVG صغيرة'), effect: pick('No new dependency, about one day of work, only the two chart types we need.', 'بلا اعتمادية جديدة، نحو يوم عمل، وتغطي نوعي الرسم المطلوبين فقط.') },
      { label: pick('A full chart library', 'مكتبة رسوم كاملة'), effect: pick('Ready in an hour, adds about 60 KB to the page.', 'جاهزة خلال ساعة، وتضيف نحو 60 كيلوبايت إلى الصفحة.') },
      { label: pick('Later', 'لاحقا'), effect: pick('The reports page ships with tables only.', 'تنشر صفحة التقارير بالجداول فقط.') },
    ],
    recommendation: pick('A small SVG helper: the page stays light and we only need two charts.', 'أداة SVG صغيرة: تبقى الصفحة خفيفة ولا نحتاج إلا إلى رسمين.'),
  },
});
// A note the owner sent on the first card, and its answer. Without `forCard` the page takes the answer as read: no blue dot.
write(state('requests.jsonl'), [
  { id: 'de30000000000001', type: 'note', target: 'decision-7', choice: null, note: '', comment: pick('What is the difference if we add a third chart later?', 'ما الفرق بين الخيارين عند إضافة رسم ثالث لاحقا؟'), createdAt: iso(30 * MIN), status: 'pending' },
  { id: 'de30000000000001', status: 'done', at: iso(25 * MIN), message: pick('With the small helper a third chart takes about half a day. With the library it takes almost no work.', 'مع الأداة الصغيرة يحتاج الرسم الثالث إلى نحو نصف يوم. ومع المكتبة لا يحتاج إلى عمل يذكر.') },
].map((row) => JSON.stringify(row)).join('\n') + '\n');
json(state('user-actions.json'), {
  'renew-api-key': { id: 'renew-api-key', title: pick('Renew the staging API key', 'تجديد مفتاح API لبيئة الاختبار'), detail: pick('The key expires on Friday. Create a new one in the provider dashboard and put it in the staging secrets.', 'تنتهي صلاحية المفتاح يوم الجمعة. أنشئ مفتاحا جديدا من لوحة المزود وضعه في أسرار بيئة الاختبار.'), status: 'open', delegatable: false, risk: pick('Staging stops working on Friday if this is skipped.', 'تتوقف بيئة الاختبار يوم الجمعة إذا تخطيت هذه الخطوة.'), createdAt: iso(90 * MIN) },
  'pick-launch-day': { id: 'pick-launch-day', kind: 'question', title: pick('Which day should the new sign-up flow go live?', 'في أي يوم ينشر مسار التسجيل الجديد؟'), detail: '', status: 'open', createdAt: iso(50 * MIN) },
});
const check = (id, lane, result, seconds, ago, counts) => ({ task: id, lane, result, exitCode: result === 'passed' ? 0 : 1, commit: head, seconds, startedAt: iso(ago + seconds * 1000), finishedAt: iso(ago), log: path.join(root, '.monitor', 'state', 'logs', `${id}.log`), ...counts });
json(state('checks.json'), {
  MAIN: check('MAIN', 'full', 'passed', 292, 200 * MIN),
  'TASK-42': check('TASK-42', 'fast', 'passed', 38, 9 * MIN),
  'TASK-46': check('TASK-46', 'fast', 'passed', 36, 25 * MIN),
  'TASK-40': check('TASK-40', 'fast', 'passed', 41, 215 * MIN),
  'TASK-39': check('TASK-39', 'fast', 'passed', 44, 5 * HOUR),
});
json(state('gate-runs.json'), { fast: [38, 41, 44, 40, 39].map((seconds, i) => ({ seconds, at: iso(i === 0 ? 9 * MIN : (i + 1) * HOUR), task: `TASK-${42 - i}`, commit: head })), full: [292, 305, 288].map((seconds, i) => ({ seconds, at: iso((i + 3) * HOUR), task: 'MAIN', commit: head })) });
json(state('deploy.json'), { release: `${iso(3 * HOUR).slice(0, 10).replace(/-/g, '')}-main-${head}`, commit: head, deployedAt: iso(3 * HOUR), backup: '', history: [] });

const counts = (input, output, cacheWrite, cacheRead, messages) => ({ input, output, cacheWrite, cacheRead, messages });
const today = iso(0).slice(0, 10); const yesterday = iso(DAY).slice(0, 10);
json(state('usage.json'), { version: 1, activatedAt: iso(2 * DAY), activatedFrom: 'demo', scannedAt: '', recordedAt: iso(0), recent: [], pending: [], days: {
  [today]: { 'claude-opus-5-5': counts(1840, 96200, 412000, 9150000, 212), 'claude-sonnet-5-5': counts(2210, 184500, 655000, 14800000, 431), 'claude-haiku-5-5': counts(310, 12400, 48000, 620000, 37) },
  [yesterday]: { 'claude-opus-5-5': counts(1210, 61000, 290000, 6400000, 150), 'claude-sonnet-5-5': counts(3020, 240100, 810000, 19300000, 566), 'claude-fable-5-2': counts(420, 38000, 120000, 2100000, 61) },
} });

// The page's settings are never read from the project itself. A folder the monitor would not take as its home is left out.
const desk = `${fs.realpathSync(root)}-desk`;
const hasDesk = settingsFile(root, { AGENTDESK_HOME: desk }).startsWith(desk + path.sep);
if (hasDesk) changeWorkSettings(root, { parallel: true, agents: 3 }, { AGENTDESK_HOME: desk });

// No MONITOR_STATE_DIR here: it would make the server a replay instance, which never writes to the backlog.
console.log(`demo project: ${root}\nstart it:     ${hasDesk ? `AGENTDESK_HOME=${desk} ` : ''}AGENTDESK_CONFIG=${path.join(root, '.claude', 'monitor.json')} node ${path.join(__dirname, '..', 'plugin', 'monitor', 'server.js')}\nopen:         http://127.0.0.1:${port}`);
