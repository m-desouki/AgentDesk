#!/usr/bin/env node
// The alerts of failed runs in plugin/monitor/index.html. Applies once; a place that is not found exactly once stops it.
'use strict';
const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', 'plugin', 'monitor', 'index.html');
let html = fs.readFileSync(file, 'utf8');
const swap = (from, to) => {
  const parts = html.split(from);
  if (parts.length !== 2) throw new Error(`found ${parts.length - 1} times: ${from.slice(0, 80)}`);
  html = parts.join(to);
};

// ---- what to say of an ended run on Console credit, and which alerts the owner hid ----
swap(`// The alerts, worst first. A card waiting on the owner is not one of them: that is the hand icon's count.
`, `// The run on Console credit a failed row stands for; null when something else failed it (a gate, or a subscription agent).
const creditRunOf = (row) => (row.credit && !row.gate && (!row.agent || row.agent.credit) ? row.credit : null);
const KEY_REFUSALS = ['bad-key', 'org-key'];
const CUT_SHORT = ['cap', 'turns', 'timeout', 'server', 'lost']; // stopped at a limit or with the monitor: the work did not fail
const OWN_STOPS = ['debugger', 'key-changed']; // the monitor stopped it to keep the key safe: the work did not fail either
// What the alert of such a run says, from how it really ended; null: no alert, the owner asked for the stop.
//   endedBy: it ended neither by itself nor by the owner, but with what stopped the work for every task
const creditFailure = (run) => {
  const why = KEY_REFUSALS.includes(run.outcome) ? run.outcome : run.endedBy || '';
  if (KEY_REFUSALS.includes(why)) return { kind: 'key', level: 'bad', why, isStopped: Boolean(run.endedBy), didWork: run.spentUsd > 0, isUnproven: run.basis !== 'reported' };
  if (run.outcome === 'owner' && !why) return null;
  const isWaiting = run.review === 'waits' && CUT_SHORT.includes(run.outcome);
  return { kind: 'run', level: isWaiting || (OWN_STOPS.includes(run.outcome) && !why) ? 'warn' : 'bad', outcome: run.outcome, why, isWaiting, status: run.status || 0 };
};
// The alerts, worst first. A card waiting on the owner is not one of them: that is the hand icon's count.
`);
swap(`problems = [], creditStop = '' }) => {
  const alerts = [];`, `problems = [], creditStop = '', keyAccepted = false, hidden = [] }) => {
  const alerts = [];`);
swap(`  const failures = new Map();
  for (const row of failedRows) {
    const key = row.gate && row.gate !== row.id ? \`gate:\${row.gate}:\${row.step}\` : \`row:\${row.id}\`;
    if (!failures.has(key)) failures.set(key, { step: row.step, ids: [], role: row.agent?.role || '' });
    failures.get(key).ids.push(row.id);
  }
  for (const { step, ids, role } of failures.values()) alerts.push({ level: 'bad', kind: 'stepFailed', id: ids.join(', '), step, ...(role ? { role } : {}), go: 'now-sec' });
`, `  // A mark names one failure: hiding it does not hide the next one of the same task.
  const failures = new Map(), refused = [];
  let isKeyRefusalSaid = false;
  for (const row of failedRows) {
    const run = creditRunOf(row);
    if (run) {
      const said = creditFailure(run);
      if (!said) continue;
      const mark = \`run:\${row.id}:\${run.id || ''}:\${run.endedAt || row.since || ''}\`;
      if (said.kind === 'key') {
        isKeyRefusalSaid = true;
        if (!keyAccepted && !hidden.includes(mark)) refused.push({ ...said, id: row.id, mark });
      } else if (!hidden.includes(mark)) alerts.push({ ...said, id: row.id, marks: [mark], go: 'now-sec' });
      continue;
    }
    const mark = \`row:\${row.id}:\${row.step}:\${row.since || ''}\`;
    if (hidden.includes(mark)) continue;
    const key = row.gate && row.gate !== row.id ? \`gate:\${row.gate}:\${row.step}\` : \`row:\${row.id}\`;
    if (!failures.has(key)) failures.set(key, { step: row.step, ids: [], marks: [], role: row.agent?.role || '' });
    failures.get(key).ids.push(row.id);
    failures.get(key).marks.push(mark);
  }
  refused.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
  if (refused.length) alerts.push({ level: 'bad', kind: 'key', id: refused.map((item) => item.id).join(', '), why: refused[0].why, items: refused, marks: refused.map((item) => item.mark), go: 'now-sec' });
  for (const { step, ids, marks, role } of failures.values()) alerts.push({ level: 'bad', kind: 'stepFailed', id: ids.join(', '), step, ...(role ? { role } : {}), marks, go: 'now-sec' });
`);
swap(`  for (const agent of loose) if (agent.status === 'failed' && now - Date.parse(agent.endedAt || 0) < (agent.keepMs || 180000)) alerts.push({ level: 'bad', kind: 'sideFailed', id: agent.id, name: agent.note || agent.id, role: isJobAgent(agent) ? 'job' : agent.role || '', go: 'now-sec' });
`, `  for (const agent of loose) {
    if (agent.status !== 'failed' || now - Date.parse(agent.endedAt || 0) >= (agent.keepMs || 180000)) continue;
    const mark = \`side:\${agent.id}:\${agent.endedAt || ''}\`;
    if (!hidden.includes(mark)) alerts.push({ level: 'bad', kind: 'sideFailed', id: agent.id, name: agent.note || agent.id, role: isJobAgent(agent) ? 'job' : agent.role || '', marks: [mark], go: 'now-sec' });
  }
`);
swap(`  if (creditStop && creditStop !== 'owner') alerts.push`, `  const isSaidByKey = KEY_REFUSALS.includes(creditStop) && isKeyRefusalSaid; // the alert of the tasks it stopped says it
  if (creditStop && creditStop !== 'owner' && !isSaidByKey) alerts.push`);

// ---- the words and the line ----
swap(`const alertText = (alert) => alert.kind === 'lost' ? tx('lost')
`, `// An ended run on Console credit, after the task's id.
const endedRunWords = (alert) => {
  if (alert.why) return tx('alert.run.ended', { why: tx('credit.stops')[alert.why] || alert.why });
  const halted = tx('alert.run.halted')[alert.outcome];
  if (alert.isWaiting) return tx('alert.run.waits', { why: halted });
  return \`\${halted || tx('credit.outcomes')[alert.outcome] || WORKER_STATUS.failed}\${alert.status ? \` (\${alert.status})\` : ''}\`;
};
// A task the refused key stopped.
const keyWords = (item) => {
  if (item.isStopped) return item.isUnproven ? tx('alert.run.keyStoppedUnproven') : tx('alert.run.keyStopped');
  const why = tx('credit.stops')[item.why];
  return item.didWork ? tx('alert.run.ended', { why }) : tx('alert.run.notStarted', { why });
};
const alertText = (alert) => alert.kind === 'lost' ? tx('lost')
  : alert.kind === 'key' ? [tx('credit.stops')[alert.why], ...alert.items.map((item) => \`\${item.id} · \${keyWords(item)}\`)].join(' · ')
  : alert.kind === 'run' ? \`\${alert.id} · \${endedRunWords(alert)}\`
`);
swap(`stepFailed: 'x', gateFailed: 'flask', sideFailed: 'x',`, `stepFailed: 'alert', key: 'key', run: 'alert', gateFailed: 'flask', sideFailed: 'alert',`);
swap(`const alertLineHtml = (alert) => alert.kind === 'problem' ? problemLineHtml(alert) : alert.kind === 'lateSum'
`, `// A failed run's line: a button to its row, and at the end the × that hides it (alert.marks).
const runLineHtml = (alert) => {
  const key = \`alert:\${alert.kind}:\${alert.id || ''}\`;
  const line = (icon, words) => \`<span class="ln">\${icon ? ico(icon) : '<i class="noico"></i>'}<span>\${words}</span></span>\`;
  const body = alert.kind === 'key'
    ? line('', \`<b>\${esc(tx('credit.stops')[alert.why])}</b>\`) + alert.items.map((item, i) => line(i ? '' : ALERT_ICON.key, esc(\`\${item.id} · \${keyWords(item)}\`))).join('')
    : line(alert.isWaiting ? 'clock' : ALERT_ICON[alert.kind], esc(alertText(alert)));
  return \`<div class="al \${alert.level} runal" role="listitem" data-key="\${esc(key)}"><button type="button" class="al-go" data-jump="\${alert.go}" data-key="\${esc(\`\${key}:go\`)}"><span class="t">\${body}</span><span class="go">\${OPS.view}\${ico('chev')}</span></button><button type="button" class="al-x" data-hide-alert="\${esc(JSON.stringify(alert.marks))}" data-key="\${esc(\`\${key}:x\`)}" title="\${esc(tx('alert.hide'))}" aria-label="\${esc(tx('alert.hide'))}">\${ico('x')}</button></div>\`;
};
const alertLineHtml = (alert) => alert.kind === 'problem' ? problemLineHtml(alert) : alert.marks ? runLineHtml(alert) : alert.kind === 'lateSum'
`);

// ---- what was hidden stays hidden in this browser ----
swap(`let alertsNow = [];
`, `let alertsNow = [];
const HIDDEN_ALERTS_KEY = 'monitor-alerts-hidden';
const HIDDEN_ALERTS_KEPT = 200;
let alertsHidden = [];
try { alertsHidden = [].concat(JSON.parse(store.get(HIDDEN_ALERTS_KEY) || '[]')); } catch { /* a broken value hides nothing */ }
const hideAlert = (marks) => {
  alertsHidden = [...new Set([...alertsHidden, ...marks])].slice(-HIDDEN_ALERTS_KEPT);
  store.set(HIDDEN_ALERTS_KEY, JSON.stringify(alertsHidden));
  renderHealth();
  if (!$('alerts').contains(document.activeElement)) $('health').focus({ preventScroll: true });
};
document.addEventListener('click', (e) => {
  const marks = e.target.closest('[data-hide-alert]')?.dataset.hideAlert;
  if (marks) hideAlert(JSON.parse(marks));
});
// The key the refused runs asked with is no longer in question: a newer one is saved, or a later run got through.
const keyAcceptedNow = () => Boolean(credit?.key?.saved) && !credit.key.refused;
`);
const ARGS = 'creditStop: creditStopNow() });';
const parts = html.split(ARGS);
if (parts.length !== 3) throw new Error('the two calls of computeAlerts were not found');
html = parts.join('creditStop: creditStopNow(), keyAccepted: keyAcceptedNow(), hidden: alertsHidden });');

// ---- a stop of the monitor's own is no failure of the work ----
swap(`const FROM_OUTSIDE = ['owner', 'server', 'lost', 'network', 'overloaded'];`, `const FROM_OUTSIDE = ['owner', 'server', 'lost', 'network', 'overloaded', 'debugger', 'key-changed'];`);

// ---- the look ----
swap(`  .al .go svg { width: 12px; height: 12px; }
`, `  .al .go svg { width: 12px; height: 12px; }
  .alerts .al.runal { align-items: center; gap: 0; padding: 0; padding-inline-end: 8px; }
  .alerts .al-go { flex: 1; min-width: 0; display: flex; align-items: center; justify-content: flex-start; gap: 8px; min-height: 36px; padding: 4px 10px; border: 0; border-radius: 0; background: transparent; box-shadow: none; color: inherit; font: inherit; text-align: start; }
  .alerts .al-go:hover:not(:disabled) { background: transparent; }
  .al .ln { display: flex; align-items: flex-start; gap: 8px; line-height: 1.6; }
  .al .ln svg, .al .ln .noico { flex: none; width: 14px; height: 14px; margin-top: 3px; }
  .al.runal .t { white-space: normal; }
  .alerts .al-x { flex: none; display: grid; place-items: center; width: 28px; height: 28px; min-height: 28px; padding: 0; border: 1px solid var(--line-2); border-radius: 7px; background: transparent; box-shadow: none; color: inherit; }
  .al.bad.runal { color: var(--red); } .al.warn.runal { color: var(--amber); }
`);
fs.writeFileSync(file, html);
