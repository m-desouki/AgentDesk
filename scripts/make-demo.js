#!/usr/bin/env node
// Makes a throwaway demo project ("my-app") with made-up tasks, cards, agents, gates and usage, so the monitor can be looked at
// (and screenshots taken) without a real project. Nothing here comes from a real project.
//   node scripts/make-demo.js <folder> [--port 6498] [--language en|ar]
//   AGENTDESK_HOME=<folder>-desk AGENTDESK_CONFIG=<folder>/.claude/monitor.json node --require ./scripts/demo-live.js plugin/monitor/server.js     # then open http://127.0.0.1:<port>
// The folder must not exist yet. Delete it when done, and <folder>-desk beside it: the page's settings (3 agents at once), so that
// nothing goes to ~/.agentdesk.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { settingsFile, changeWorkSettings } = require('../plugin/monitor/lib/work-settings');
const { withRemoves } = require('../plugin/monitor/lib/card-removes');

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
json('.claude/monitor.json', { name: 'my-app', title: pick('Demo project - AgentDesk', 'مشروع تجريبي - AgentDesk'), port, language, repo: '.', stateDir: '.monitor/state', editGuard: { enabled: false }, taskCap: { open: 20 }, gate: { lanes: { fast: { command: 'npm run test:fast', usualSeconds: 40 }, full: { command: 'npm test', usualSeconds: 300 } } } });
write('.gitignore', '.monitor/\nnode_modules/\n');
write('README.md', '# my-app\n\nA made-up project for the AgentDesk demo.\n');

// Without it the backlog command calls the project not initialised, and a click on a decision never reaches the decision's file.
write('backlog/config.yml', 'project_name: "my-app"\ndefault_status: "To Do"\nstatuses: ["To Do", "In Progress", "Done"]\nremote_operations: false\nauto_commit: false\ncheck_active_branches: false\ntask_prefix: "task"\n');

const task = (n, title, status, { ago = HOUR, labels = [], done = 0, open = 0, description = '', deps = [], folder = 'tasks', criteria = [] } = {}) => write(`backlog/${folder}/task-${n} - demo.md`, [
  '---', `id: TASK-${n}`, `title: '${title}'`, `status: ${status}`, 'assignee: []', `created_date: '${day(ago + DAY)}'`, `updated_date: '${day(ago)}'`,
  labels.length ? `labels:\n${labels.map((label) => `  - ${label}`).join('\n')}` : 'labels: []', deps.length ? `dependencies:\n${deps.map((id) => `  - ${id}`).join('\n')}` : 'dependencies: []', '---', '',
  '## Description', '', '<!-- SECTION:DESCRIPTION:BEGIN -->', description || title, '<!-- SECTION:DESCRIPTION:END -->', '',
  '## Acceptance Criteria', '<!-- AC:BEGIN -->',
  ...Array.from({ length: done }, (_v, i) => `- [x] #${i + 1} ${criteria[i] || `${pick('Criterion', 'شرط')} ${i + 1}`}`),
  ...Array.from({ length: open }, (_v, i) => `- [ ] #${done + i + 1} ${criteria[done + i] || `${pick('Criterion', 'شرط')} ${done + i + 1}`}`),
  '<!-- AC:END -->', '',
].join('\n'));
task(41, pick('Search: filter results by category', 'البحث: تصفية النتائج حسب القسم'), 'In Progress', { ago: 20 * MIN, done: 2, open: 2 });
task(42, pick('Settings page: dark mode switch', 'صفحة الإعدادات: مفتاح الوضع الداكن'), 'In Progress', { ago: 35 * MIN, done: 3, open: 0, criteria: [
  pick('A switch in Settings turns dark mode on and off', 'مفتاح في الإعدادات يشغل الوضع الداكن ويوقفه'),
  pick('The choice is still there after the page is opened again', 'يبقى الاختيار بعد فتح الصفحة من جديد'),
  pick('With no choice made, the page follows the system setting', 'دون اختيار تتبع الصفحة إعداد النظام'),
] });
task(43, pick('Export orders as CSV', 'تصدير الطلبات بصيغة CSV'), 'To Do', { ago: 2 * HOUR, open: 3 });
task(44, pick('Upgrade the payment library', 'ترقية مكتبة الدفع'), 'To Do', { ago: 3 * HOUR, labels: ['needs-decision'], open: 2 });
task(45, pick('Order emails: add the delivery date', 'رسائل الطلبات: إضافة موعد التسليم'), 'In Progress', { ago: 50 * MIN, done: 3 });
task(46, pick('Cart: keep items after sign-in', 'السلة: الاحتفاظ بالعناصر بعد تسجيل الدخول'), 'In Progress', { ago: 70 * MIN, done: 4 });
task(47, pick('Invoices: download as PDF', 'الفواتير: التنزيل بصيغة PDF'), 'In Progress', { ago: 80 * MIN, done: 1, open: 2 });
task(40, pick('Sign-in form: clearer error messages', 'نموذج تسجيل الدخول: رسائل خطأ أوضح'), 'Done', { ago: 3 * HOUR, done: 4 });
task(39, pick('Home page: faster first load', 'الصفحة الرئيسية: تحميل أول أسرع'), 'Done', { ago: 5 * HOUR, done: 3 });
task(38, pick('Profile: upload a photo', 'الملف الشخصي: رفع صورة'), 'Done', { ago: 26 * HOUR, done: 2 });

// on Console credit: one is being built, one is in review, one has ended and waits for a review
task(48, pick('Reports page: orders per day', 'صفحة التقارير: الطلبات في اليوم'), 'In Progress', { ago: 25 * MIN, done: 1, open: 2 });
task(49, pick('Reports page: revenue per category', 'صفحة التقارير: الإيراد لكل قسم'), 'In Progress', { ago: 45 * MIN, done: 2, open: 1 });
task(50, pick('Wishlist: share by link', 'قائمة الأمنيات: المشاركة برابط'), 'In Progress', { ago: 12 * MIN, open: 3, labels: ['credit'] });
task(51, pick('Coupons: show the expiry date', 'القسائم: إظهار تاريخ الانتهاء'), 'In Progress', { ago: 40 * MIN, done: 2, open: 1, labels: ['credit'] });
task(58, pick('Search: remember the last filter', 'البحث: تذكر آخر تصفية'), 'In Progress', { ago: 30 * HOUR, done: 1, open: 2 });
task(57, pick('Reviews: sort by date', 'التقييمات: الترتيب حسب التاريخ'), 'In Progress', { ago: 90 * MIN, done: 3, labels: ['credit'] });
// «Remaining»: waits on another task, begun and left, put off, and ready to start
task(52, pick('Orders export: add the tax column', 'تصدير الطلبات: إضافة عمود الضريبة'), 'To Do', { ago: 4 * HOUR, open: 2, deps: ['TASK-43'] });
task(53, pick('Product page: zoom on images', 'صفحة المنتج: تكبير الصور'), 'To Do', { ago: 20 * HOUR, done: 1, open: 2 });
task(54, pick('Footer: add the help links', 'التذييل: إضافة روابط المساعدة'), 'To Do', { ago: 30 * HOUR, open: 1 });
task(55, pick('Newsletter: pick the sending day', 'النشرة البريدية: اختيار يوم الإرسال'), 'To Do', { ago: 50 * HOUR, open: 2 });
task(56, pick('Address form: suggest the city', 'نموذج العنوان: اقتراح المدينة'), 'To Do', { ago: 5 * HOUR, open: 3 });
task(37, pick('Old checkout: remove the second page', 'صفحة الدفع القديمة: حذف الصفحة الثانية'), 'Done', { ago: 90 * HOUR, done: 2, folder: 'completed' });

const decision = (n, title, ago) => write(`backlog/decisions/decision-${n} - demo.md`, `---\nid: decision-${n}\ntitle: '${title}'\ndate: '${day(ago)}'\nstatus: proposed\n---\n\n## Context\n\n${title}\n`);
decision(7, pick('Which chart library for the reports page?', 'أي مكتبة رسوم نستخدم في صفحة التقارير؟'), 40 * MIN);
decision(8, pick('Ship the new sign-up flow to everyone?', 'هل ننشر مسار التسجيل الجديد للجميع؟'), 3 * HOUR);

decision(9, pick('What should the new dashboard show?', 'ماذا تعرض لوحة المتابعة الجديدة؟'), 100 * MIN);
// two made-up pictures a card can name: the page shows them as thumbnails that open large
const shot = (name, color) => write(`backlog/docs/shots/${name}.svg`, `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="${color}"/><rect x="60" y="60" width="520" height="60" rx="8" fill="#fff"/><rect x="60" y="150" width="520" height="150" rx="8" fill="#fff" opacity=".7"/></svg>\n`);
shot('checkout-before', '#8a94a6'); shot('checkout-after', '#3b6fd4');

const draft = (n, title, priority, summary, ago) => write(`backlog/drafts/draft-${n} - demo.md`, [
  '---', `id: DRAFT-${n}`, `title: '${title}'`, 'status: Draft', 'assignee: []', `created_date: '${day(ago)}'`, 'labels:\n  - suggestion', `priority: ${priority}`, 'dependencies: []', '---', '',
  '## Description', '', '<!-- SECTION:DESCRIPTION:BEGIN -->', summary, '<!-- SECTION:DESCRIPTION:END -->', '',
].join('\n'));
draft(3, pick('Keyboard shortcuts for the search box', 'اختصارات لوحة المفاتيح لمربع البحث'), 'medium', pick('Summary: press / to focus the search box, Esc to clear it.', 'ملخص: الضغط على / ينقل المؤشر إلى مربع البحث، وEsc يمسحه.'), 2 * HOUR);
draft(4, pick('Weekly email with new items', 'بريد أسبوعي بالعناصر الجديدة'), 'low', pick('Summary: one short email a week, opt-in only.', 'ملخص: رسالة قصيرة واحدة كل أسبوع، لمن يشترك فقط.'), 6 * HOUR);

const git = (...gitArgs) => execFileSync('git', gitArgs, { cwd: root, stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_NAME: 'Demo', GIT_AUTHOR_EMAIL: 'demo@example.invalid', GIT_COMMITTER_NAME: 'Demo', GIT_COMMITTER_EMAIL: 'demo@example.invalid' } });
git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-q', '-m', 'Demo project');
const full = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const head = full.slice(0, 8);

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
  // built, their gates running or waiting for the machine lock
  { ...agent('exec-task-48-1a2b3c', 'executor', 'done', 'TASK-48', pick('Orders per day, with tests', 'الطلبات في اليوم مع الاختبارات'), 'sonnet', 24 * MIN, 3 * MIN), endedAt: iso(3 * MIN) },
  { ...agent('exec-task-49-4d5e6f', 'executor', 'done', 'TASK-49', pick('Revenue per category, with tests', 'الإيراد لكل قسم مع الاختبارات'), 'sonnet', 44 * MIN, 2 * MIN), endedAt: iso(2 * MIN) },
  // built by runs on the owner's Console credit
  agent('credit-task-50-aa11bb', 'executor', 'working', 'TASK-50', pick('Adding the share link', 'إضافة رابط المشاركة'), 'sonnet', 11 * MIN, 1 * MIN, { expectedMs: 30 * MIN, credit: true, stepKind: 'build', stepAt: iso(11 * MIN) }),
  agent('credit-task-51-cc22dd', 'reviewer', 'working', 'TASK-51', pick('Second-model review of the expiry date', 'مراجعة نموذج ثان لتاريخ الانتهاء'), 'opus', 7 * MIN, 1 * MIN, { expectedMs: 12 * MIN, credit: true, stepKind: 'review', stepAt: iso(7 * MIN) }),
  // a result the coordinator has not passed on yet
  { ...agent('exec-task-55-ee33ff', 'executor', 'done', 'TASK-55', pick('Proposes Tuesday, with the reasons', 'يقترح يوم الثلاثاء مع الأسباب'), 'haiku', 70 * MIN, 50 * MIN), endedAt: iso(50 * MIN), recordedBy: 'hook', agentId: 'ee33ff', result: 'not delivered', resultAt: iso(50 * MIN), resultAsks: 0 },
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

// the last commit that passed the full gate (the line under the five cells), and the tasks whose waits the coordinator recorded
write(state('gate-ledger.jsonl'), `${JSON.stringify({ commit: full, result: 'pass', at: iso(200 * MIN) })}\n`);
const later = (hour) => { const d = new Date(now); d.setHours(hour, 0, 0, 0); if (d.getTime() <= now + HOUR) d.setDate(d.getDate() + 1); return d.toISOString(); };
const wait = (on, why, more = {}) => ({ on, target: null, why, at: iso(10 * MIN), until: null, status: 'In Progress', ...more });
json(state('task-waits.json'), {
  'TASK-45': wait('checks', pick('The mail service test runs on the server', 'اختبار خدمة البريد يعمل على الخادم')),
  'TASK-46': wait('time', pick('Goes out with the evening release', 'يخرج مع إصدار المساء'), { until: later(18) }),
});
json(state('deferred-tasks.json'), ['TASK-54']);

json(state('details.json'), {
  'decision-9': { ...withRemoves({
    summary: pick('The dashboard replaces the weekly report. Tick what it should show.', 'لوحة المتابعة تحل محل التقرير الأسبوعي. حدد ما تعرضه.'),
    options: [
      { label: pick('Orders per day', 'الطلبات في اليوم'), effect: pick('A line for the last 30 days.', 'خط لآخر 30 يوما.') },
      { label: pick('Revenue per category', 'الإيراد لكل قسم'), effect: pick('Bars, one per category.', 'أعمدة، عمود لكل قسم.') },
      { label: pick('Returned items', 'المنتجات المرتجعة'), effect: pick('A short table of the last week.', 'جدول قصير للأسبوع الأخير.') },
    ],
    recommendation: pick('Start with Orders per day; the others can follow.', 'ابدأ بـ الطلبات في اليوم، ثم الباقي لاحقا.'),
  }, [pick('the weekly PDF report', 'تقرير PDF الأسبوعي')], language), combinable: true },
  'check-new-checkout': { pictures: ['backlog/docs/shots/checkout-before.svg', 'backlog/docs/shots/checkout-after.svg'] },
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
  'remove-old-export': { id: 'remove-old-export', title: pick('Allow the old export folder to be deleted', 'السماح بحذف مجلد التصدير القديم'), detail: pick('It holds last year\'s CSV files. Nothing reads them any more. To allow it, write these words in the chat.', 'يحتوي على ملفات CSV للعام الماضي ولا يقرأها شيء الآن. للسماح اكتب هذه الكلمات في المحادثة.'), phrase: pick('Yes, delete the old export folder', 'نعم، احذف مجلد التصدير القديم'), status: 'open', createdAt: iso(20 * MIN) },
  'check-new-checkout': { id: 'check-new-checkout', title: pick('Look at the new checkout page', 'ألق نظرة على صفحة الدفع الجديدة'), detail: pick('Two pictures, before and after. Say if the new layout is fine.', 'صورتان، قبل وبعد. هل التخطيط الجديد مناسب؟'), status: 'open', createdAt: iso(15 * MIN) },
  'pick-launch-day': { id: 'pick-launch-day', kind: 'question', title: pick('Which day should the new sign-up flow go live?', 'في أي يوم ينشر مسار التسجيل الجديد؟'), detail: '', status: 'open', createdAt: iso(50 * MIN) },
});
const check = (id, lane, result, seconds, ago, counts) => ({ task: id, lane, result, exitCode: result === 'passed' ? 0 : 1, commit: head, seconds, startedAt: iso(ago + seconds * 1000), finishedAt: iso(ago), log: `.monitor/state/logs/${id}.log`, ...counts });
json(state('checks.json'), {
  MAIN: check('MAIN', 'full', 'passed', 292, 200 * MIN),
  'TASK-42': check('TASK-42', 'fast', 'passed', 38, 9 * MIN),
  'TASK-46': check('TASK-46', 'fast', 'passed', 36, 25 * MIN),
  'TASK-40': check('TASK-40', 'fast', 'passed', 41, 215 * MIN),
  'TASK-39': check('TASK-39', 'fast', 'passed', 44, 5 * HOUR),
  // a gate that runs now, and one that waits for the machine lock (scripts/demo-live.js holds their locks while the server lives)
  'TASK-48': { task: 'TASK-48', lane: 'fast', result: 'running', commit: head, startedAt: iso(12 * 1000) },
  'TASK-49': { task: 'TASK-49', lane: 'full', result: 'running', phase: 'queued', commit: head, queuedAt: iso(1 * MIN), wait: { layer: 'machine', holder: { project: 'shop-api', task: 'MAIN', since: iso(3 * MIN), leftSeconds: 150 } } },
});
json(state('gate-runs.json'), { fast: [38, 41, 44, 40, 39].map((seconds, i) => ({ seconds, at: iso(i === 0 ? 9 * MIN : (i + 1) * HOUR), task: `TASK-${42 - i}`, commit: head })), full: [292, 305, 288].map((seconds, i) => ({ seconds, at: iso((i + 3) * HOUR), task: 'MAIN', commit: head })) });
// The «Whole project» panel of the Agents tab: the gate counter (lib/gate-tally.js), agents of earlier days in the day archive, and
// decisions closed and put away in earlier days. Their tasks stay below 37: a run on a task the demo still shows would mark it as begun.
json(state('gate-tally.json'), { since: iso(2 * DAY), passed: 212, failed: 17 });
json(state(`archive/agents-before-${iso(DAY).slice(0, 10).replace(/-/g, '')}.json`), Object.fromEntries(Array.from({ length: 90 }, (_v, i) => {
  const id = `${['exec', 'rev'][i % 2]}-task-${1 + ((i >> 1) % 36)}-${String(i).padStart(4, '0')}`;
  return [id, { id, role: i % 2 ? 'reviewer' : 'executor', model: ['sonnet', 'opus', 'haiku'][i % 3], task: `TASK-${1 + ((i >> 1) % 36)}`, status: 'done', startedAt: iso(DAY + (i + 2) * HOUR), updatedAt: iso(DAY + (i + 1) * HOUR) }];
})));
for (let n = 1; n <= 38; n++) write(`backlog/archive/decisions/decision-${100 + n} - demo.md`, `---\nid: decision-${100 + n}\ntitle: '${pick('An earlier choice', 'اختيار سابق')} ${n}'\ndate: '${day(DAY + n * HOUR)}'\nstatus: accepted\n---\n\n## Context\n\n-\n`);
json(state('deploy.json'), { release: `${iso(3 * HOUR).slice(0, 10).replace(/-/g, '')}-main-${head}`, commit: head, deployedAt: iso(3 * HOUR), backup: '', history: [] });

const counts = (input, output, cacheWrite, cacheRead, messages) => ({ input, output, cacheWrite, cacheRead, messages });
const today = iso(0).slice(0, 10); const yesterday = iso(DAY).slice(0, 10);
json(state('usage.json'), { version: 1, activatedAt: iso(2 * DAY), activatedFrom: 'demo', scannedAt: '', recordedAt: iso(0), recent: [], pending: [], days: {
  [today]: { 'claude-opus-5-6': counts(1840, 96200, 412000, 9150000, 212), 'claude-sonnet-5-6': counts(2210, 184500, 655000, 14800000, 431), 'claude-haiku-5-5': counts(310, 12400, 48000, 620000, 37) },
  [yesterday]: { 'claude-opus-5-6': counts(1210, 61000, 290000, 6400000, 150), 'claude-sonnet-5-6': counts(3020, 240100, 810000, 19300000, 566), 'claude-fable-5-2': counts(420, 38000, 120000, 2100000, 61) },
} });

write(state('logs/TASK-48.log'), ['orders are grouped by day', 'an empty day shows as zero', 'the chart reads the shop time zone', 'refunds are left out'].map((name, i) => `✔ ${name} (${12 + i * 7}ms)`).join('\n') + '\n');

// What scripts/demo-live.js serves while the server runs: work on Console credit (no key, no account, nothing is spent or read), the
// coordinator's role line, a gate's locks and the health list's facts.
const creditRun = (id, taskId, title, model, phase, startedAgo, more) => ({ id, task: taskId, title, model, reserveUsd: 3, phase, at: iso(startedAgo), answers: 0, ...more });
json(state('demo.json'), {
  credit: {
    enabled: true, capUsd: 50, limits: { min: 5, max: 10000 }, spentUsd: 14.2, reservedUsd: 6, leftUsd: 29.8, since: iso(2 * DAY), month: iso(0).slice(0, 7), monthUsd: 14.2, allUsd: 14.2,
    tasksLeft: 9, isReady: true, lostAt: '', stopped: '', tooDear: 0, tooDearUsd: null, source: 'share', sources: ['share', 'credit'], ofTen: 3, shares: [1, 3, 5, 7, 9],
    lastStarts: { credit: 3, plan: 7 }, isTurn: true, isCreditNext: false, service: null, isPaused: false, minReserveUsd: 3, results: 1, maxResults: 5, fitting: 2, unlabelled: 0,
    key: { saved: true, since: iso(2 * DAY), mode: 'window', refused: false }, waiting: null, claude: true, typedError: '', atOnce: 2, isAtOnceBroken: false,
    runs: [
      creditRun('r50', 'TASK-50', pick('Wishlist: share by link', 'قائمة الأمنيات: المشاركة برابط'), 'sonnet', 'working', 11 * MIN, { step: 'build', stepModel: 'sonnet' }),
      creditRun('r51', 'TASK-51', pick('Coupons: show the expiry date', 'القسائم: إظهار تاريخ الانتهاء'), 'sonnet', 'working', 30 * MIN, { step: 'review', stepModel: 'opus', round: 1 }),
      creditRun('r57', 'TASK-57', pick('Reviews: sort by date', 'التقييمات: الترتيب حسب التاريخ'), 'sonnet', 'ended', 90 * MIN, { outcome: 'done', endedAt: iso(20 * MIN), spentUsd: 1.6, review: 'waits', verdict: 'pass', reviewedBy: 'claude-opus-5-6', files: 3 }),
    ],
  },
  roleLine: { handed: 7, own: 2, list: [{ at: iso(48 * MIN), tool: 'Edit', file: 'src/cart/totals.js', refused: false }, { at: iso(17 * MIN), tool: 'Bash', file: 'docs/release-notes.md', refused: false }] },
});
// The health list: a coordinator at work (a turn a moment ago) whose button watcher went 40 minutes ago, shown at once
json(state('hook-nudges.json'), { sessions: { demo: { turn: { at: iso(1 * MIN) } } } });
json(state('run/button-watcher.json'), { pid: 1, at: iso(40 * MIN) });
json(state('health.json'), { open: Object.fromEntries(['watcher', 'guard:editGuard', 'undelivered:TASK-55'].map((key) => [key, { seenAt: iso(5 * MIN), said: true }])) });

// The page's settings are never read from the project itself. A folder the monitor would not take as its home is left out.
const desk = `${fs.realpathSync(root)}-desk`;
const hasDesk = settingsFile(root, { AGENTDESK_HOME: desk }).startsWith(desk + path.sep);
if (hasDesk) changeWorkSettings(root, { parallel: true, agents: 3 }, { AGENTDESK_HOME: desk });

// No MONITOR_STATE_DIR here: it would make the server a replay instance, which never writes to the backlog.
console.log(`demo project: ${root}\nstart it:     ${hasDesk ? `AGENTDESK_HOME=${desk} ` : ''}AGENTDESK_CONFIG=${path.join(root, '.claude', 'monitor.json')} node --require ${path.join(__dirname, 'demo-live.js')} ${path.join(__dirname, '..', 'plugin', 'monitor', 'server.js')}\nopen:         http://127.0.0.1:${port}`);
