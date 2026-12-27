// The gate row while a gate waits for the machine lock (lib/machine-lock.js), and when it runs without it: the Arabic and English texts,
// and no late clock while it waits (it has not started).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const i18n = require('../plugin/monitor/i18n');

const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const between = (begin, end) => { const from = html.indexOf(begin); const to = html.indexOf(end, from); assert.ok(from > 0 && to > from, `${begin} … ${end} is in the page`); return html.slice(from + begin.length, to); };
const machineWaitText = vm.runInNewContext(`${between('/* machine-wait:begin */', '/* machine-wait:end */')}; machineWaitText`);
const helpers = (language) => ({ tx: (key, vars) => i18n.translate(language, key, vars), txn: (key, n, vars) => i18n.plural(language, key, n, vars), clock: (iso) => (iso ? '10:42' : '') });

const known = { phase: 'queued', wait: { layer: 'machine', holder: { project: 'teampulse', task: 'MAIN', lane: 'full', since: '2026-12-26T10:42:00Z', leftSeconds: 240 } } };
const unknown = { phase: 'queued', wait: { layer: 'machine', holder: null } };
const gaveUp = { machine: { state: 'gave-up', holder: { project: 'teampulse', task: 'MAIN', heldSeconds: 75 * 60 } } };
const none = { machine: { state: 'none', missing: true, holder: null } };

test('the row says who holds the machine and about how long it has left, in Arabic and in English', () => {
  assert.deepEqual({ ...machineWaitText(known, helpers('ar')) }, { cls: 'm', text: 'ينتظر الجهاز: يفحص الآن مشروع teampulse (MAIN) منذ 10:42، والمتبقي له نحو 4 دقائق' });
  assert.equal(machineWaitText(known, helpers('en')).text, 'Waiting for the machine: project teampulse (MAIN) is being checked since 10:42, about 4 minutes left');
  const noLeft = { phase: 'queued', wait: { layer: 'machine', holder: { ...known.wait.holder, leftSeconds: null } } };
  assert.equal(machineWaitText(noLeft, helpers('ar')).text, 'ينتظر الجهاز: يفحص الآن مشروع teampulse (MAIN) منذ 10:42', 'no time left shown when it is not known');
});

test('an unknown holder, a wait in the project after the machine, a run that gave up and a run with no lock possible', () => {
  assert.equal(machineWaitText(unknown, helpers('ar')).text, 'ينتظر الجهاز: فحص آخر يعمل الآن');
  assert.equal(machineWaitText(unknown, helpers('en')).text, 'Waiting for the machine: another check is running now');
  assert.equal(machineWaitText({ phase: 'queued', wait: { layer: 'local' } }, helpers('ar')).text, 'ينتظر دوره في هذا المشروع');
  assert.deepEqual({ ...machineWaitText(gaveUp, helpers('ar')) }, { cls: 'warn', text: 'يعمل دون قفل الجهاز: teampulse (MAIN) يمسكه منذ 75 دقيقة' });
  assert.equal(machineWaitText(gaveUp, helpers('en')).text, 'Running without the machine lock: teampulse (MAIN) has held it for 75 minutes');
  assert.deepEqual({ ...machineWaitText(none, helpers('ar')) }, { cls: 'warn', text: 'يعمل دون قفل الجهاز: الملف غير موجود ولا يمكن إنشاؤه' });
  assert.equal(machineWaitText({ startedAt: '2026-12-26T10:00:00Z' }, helpers('ar')), null, 'a normal running gate says nothing more');
});

test('a waiting gate has no late clock: its row has no meter against the usual time, only how long it has waited', () => {
  const script = html.slice(html.indexOf('const queuedGate = '), html.indexOf('const runningGate = '));
  assert.ok(script.length > 0);
  assert.doesNotMatch(script, /bullet\(/, 'no meter, so no amber "late" fill');
  assert.match(script, /data-since="\$\{esc\(g\.queuedAt\)\}"/);
  const running = html.slice(html.indexOf('const runningGate = '), html.indexOf('const GATE_HEAD'));
  assert.match(running, /if \(g\.phase === 'queued'\) return queuedGate\(g\);/);
});

test('a gate that runs with the machine lock switched off says so in amber, in Arabic and in English (TASK-453)', () => {
  const off = { machine: { state: 'off', holder: null } };
  assert.deepEqual({ ...machineWaitText(off, helpers('ar')) }, { cls: 'warn', text: 'يعمل دون قفل الجهاز: أوقفه AGENTDESK_MACHINE_LOCK=off لهذا التشغيل' });
  assert.equal(machineWaitText(off, helpers('en')).text, 'Running without the machine lock: AGENTDESK_MACHINE_LOCK=off turned it off for this run');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'lib', 'gate-live.js'), 'utf8'), /\['gave-up', 'none', 'off'\]\.includes\(machine\.state\)/, 'the gate list passes it on');
});

test('a gate that waits for the load says the reading and the line, or that the load guard holds it', () => {
  const load = { phase: 'queued', wait: { layer: 'load', load: 14.2, limit: 10, held: false } };
  assert.equal(machineWaitText(load, helpers('ar')).text, 'ينتظر انخفاض الحمل: 14.2 فوق 10 (عدد الأنوية)');
  assert.equal(machineWaitText(load, helpers('en')).text, 'Waiting for the load to fall: 14.2 is above 10 (the core count)');
  assert.equal(machineWaitText({ phase: 'queued', wait: { layer: 'load', held: true } }, helpers('en')).text, 'Waiting for the load to leave the danger level');
  const { waitOf } = require('../plugin/monitor/lib/gate-live');
  assert.deepEqual(waitOf({ layer: 'load', load: 14.2, limit: 10, held: false, extra: 'x' }), { layer: 'load', load: 14.2, limit: 10, held: false, holder: null });
});
