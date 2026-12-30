// TASK-676: the page's left-over findings of the line-by-line code review (TASK-668, part 1 and P2-F34), on the page's own code.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const i18n = require('../plugin/monitor/i18n');
const { latestNotes } = require('../plugin/monitor/lib/note-answers');

const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const between = (begin, end) => { const from = html.indexOf(begin); const to = html.indexOf(end, from); assert.ok(from > 0 && to > from, `${begin} … ${end} is in the page`); return html.slice(from + begin.length, to); };
const defOf = (name) => {
  const at = html.indexOf(`\nconst ${name} = `);
  assert.ok(at >= 0, `const ${name} is in the page`);
  const lineEnd = html.indexOf('\n', at + 1);
  if (!/\{$/.test(html.slice(at + 1, lineEnd).trimEnd())) return `${html.slice(at + 1, lineEnd)}\n`;
  return `${html.slice(at + 1, html.indexOf('\n};', at) + 3)}\n`;
};
const tx = (key, vars) => i18n.translate('en', key, vars);
const txn = (key, count, vars) => i18n.plural('en', key, count, vars);
const esc = (s) => String(s ?? '');

test('the short age never says "60m" or "24h", and says the same days as its tooltip (P1-2)', () => {
  const ctx = { tx, txn, esc, Date };
  vm.runInNewContext(`${between('/* when:begin */', '/* when:end */')}
    ${['secondsSince', 'ago', 'agoC', 'sinceC'].map(defOf).join('\n')}
    Object.assign(this, { agoC, sinceC });`, ctx);
  const back = (s) => new Date(Date.now() - s * 1000).toISOString();
  const shown = (out) => out.replace(/^<[^>]*>|<\/time>$/g, '');
  assert.equal(shown(ctx.agoC(back(3590))), tx('ago.c.min', { n: 59 }));
  assert.equal(shown(ctx.agoC(back(86000))), tx('ago.c.hour', { n: 23 }));
  assert.equal(shown(ctx.agoC(back(1.6 * 86400))), txn('ago.c.day', 1));
  assert.equal(shown(ctx.sinceC(back(3590))), tx('ago.s.min', { n: 59 }));
  assert.equal(shown(ctx.sinceC(back(86000))), tx('ago.s.hour', { n: 23 }));
});

test('audio that was interrupted is started again, by an alert and by a click (P1-3)', async () => {
  const listeners = new Set(['pointerdown', 'keydown']);
  let resumed = 0;
  let played = 0;
  const audio = { state: 'interrupted', resume: async () => { resumed++; audio.state = 'running'; } };
  const ctx = {
    soundOn: true, beepHeld: false, audio, playBeep: () => { played++; }, AudioContext: class {},
    document: { removeEventListener: (name) => listeners.delete(name), addEventListener() {} },
  };
  vm.runInNewContext(`${defOf('beep')}${defOf('unlockAudio')}; Object.assign(this, { beep, unlockAudio });`, ctx);
  ctx.beep();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([resumed, played], [1, 1], 'resumed, then played');
  ctx.unlockAudio(); // running
  assert.equal(listeners.size, 2, 'the listeners stay');
  audio.state = 'interrupted';
  ctx.unlockAudio();
  assert.equal(resumed, 2);
});

test('a click that arrived is known by its own id when the browser clock is ahead (P1-10)', () => {
  const now = Date.now();
  const unsureClicks = new Map([
    ['decision-1', { at: now, since: now, kind: 'action', body: {}, clientId: 'a1' }],
    ['decision-2', { at: now, since: now, kind: 'note', body: {}, clientId: 'b2' }],
  ]);
  const told = [];
  const ctx = { unsureClicks, UNSURE_MS: 10000, clickDone() {}, dropDraft() {}, drafts: new Map(), noteDrafts: new Map(), reasonDrafts: new Map(), optimistic: new Map(), tx, setSendError() {}, showToast: (m) => told.push(m), Date };
  vm.runInNewContext(`${defOf('settleUnsure')}; this.settleUnsure = settleUnsure;`, ctx);
  const early = new Date(now - 20000).toISOString(); // the server's clock, 20 s behind the browser's
  ctx.settleUnsure({ requests: [{ target: 'decision-1', createdAt: early, clientId: 'a1' }], notes: [{ target: 'decision-2', createdAt: early, clientId: 'b2' }] }, now + 11000);
  assert.equal(unsureClicks.size, 0);
  assert.deepEqual(told, []);
  assert.match(html, /clientId: withClientId\(payload\)\.clientId[\s\S]*clientId: withClientId\(payload\)\.clientId/, 'both senders keep the id');
  const [note] = latestNotes({ requests: [{ id: 'n1', type: 'note', target: 'decision-2', comment: 'x', createdAt: early, status: 'pending', clientId: 'b2' }], decisions: [{ id: 'decision-2', open: true }], decideClicks: new Map(), read: new Map() });
  assert.equal(note.clientId, 'b2', 'the state gives a note its id');
});

test('a task id with characters a pattern reads is taken as it is (P1-12)', () => {
  const expression = between("const said = (a.note || '').replace(", ", '') || verb;");
  for (const id of ['C++-12', 'TASK(A)-3', 'TASK-668.1']) {
    const pattern = vm.runInNewContext(expression, { r: { id } });
    assert.equal(`${id}: build`.replace(pattern, ''), 'build', id);
  }
});

test('an alert of a kind the page has no words for is named, not thrown on (P1-14)', () => {
  const from = html.indexOf('\nconst alertText = ');
  const source = html.slice(from, html.indexOf('\nconst ALERT_ICON', from));
  const alertText = vm.runInNewContext(`${source}\n;alertText`, { tx: (key) => (key === 'alert.health.lines' ? {} : key), txn: (key) => key, isolated: (s) => s });
  assert.equal(alertText({ kind: 'somethingNew', name: 'x' }), 'x');
  assert.equal(alertText({ kind: 'somethingNew' }), 'somethingNew');
});

test('a too long note says the server\'s own limit (P2-F34)', () => {
  const errText = vm.runInNewContext(`${defOf('errText')}; errText`, { tx });
  assert.equal(errText('comment must be up to 3000 chars', 400), 'The note is longer than 3000 characters');
});
