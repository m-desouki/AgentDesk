// The stall signal for a silent agent, and the line icons that replace the monitor's last emoji.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const i18n = require('../plugin/monitor/i18n');
const { stallOf, stallNoticesDue, announceStalls, isPresumedGone, spellOf, STALL_TIMEOUT_MS } = require('../plugin/monitor/lib/agent-stall');
const { tmpDir, projectEnv } = require('./helpers');

const MIN = 60 * 1000;
const NOW = Date.parse('2026-11-29T12:00:00Z');
const quietFor = (minutes, extra = {}) => ({ id: 'a1', status: 'working', task: 'TASK-9', lastActivity: new Date(NOW - minutes * MIN).toISOString(), ...extra });

test('stall: no badge under half the timeout, amber at half, red from the timeout', () => {
  assert.equal(STALL_TIMEOUT_MS, 30 * MIN, 'the default limit is 30 minutes');
  assert.equal(stallOf(quietFor(14), NOW), null);
  assert.deepEqual(stallOf(quietFor(15), NOW), { level: 'warn', quietMin: 15, limitMin: 30 });
  assert.equal(stallOf(quietFor(29), NOW).level, 'warn');
  assert.deepEqual(stallOf(quietFor(30), NOW), { level: 'bad', quietMin: 30, limitMin: 30 });
  assert.equal(stallOf(quietFor(34), NOW).level, 'bad');
  assert.equal(stallOf(quietFor(20), NOW, 60 * MIN), null, 'the limit is a parameter');
});

test('stall: an agent inside a long tool call, or one that is not working, is never flagged', () => {
  assert.equal(stallOf(quietFor(90, { inTool: true }), NOW), null);
  assert.equal(stallOf(quietFor(90, { status: 'done' }), NOW), null);
  assert.equal(stallOf({ id: 'x', status: 'working' }, NOW), null, 'a row with no time at all');
});

test('stall: the newest of lastActivity and updatedAt counts', () => {
  const agent = quietFor(40, { updatedAt: new Date(NOW - 5 * MIN).toISOString() });
  assert.equal(stallOf(agent, NOW), null);
});

test('stall: one feed notice per stall, again only after new activity and a new silence', () => {
  const dir = tmpDir('agentdesk-stall-');
  const file = path.join(dir, 'agents.json');
  fs.writeFileSync(file, JSON.stringify({ a1: quietFor(34), a2: quietFor(20), a3: quietFor(90, { inTool: true }) }));
  const posted = [];
  const run = (now) => announceStalls({ file, now, post: (entry) => posted.push(entry), describe: ({ id, stall }) => `${id} ${stall.quietMin}` });
  assert.deepEqual(run(NOW), ['a1'], 'only the red one, not the amber or the in-tool one');
  assert.equal(posted.length, 1);
  assert.equal(posted[0].kind, 'need');
  assert.equal(posted[0].ref, 'TASK-9');
  assert.deepEqual(run(NOW + MIN), [], 'the next sweep stays quiet');
  assert.deepEqual(run(NOW + 20 * MIN).sort(), ['a2'], 'a2 crosses the limit later; a1 is not repeated');
  assert.equal(posted.length, 2);
  const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
  rows.a1.lastActivity = new Date(NOW + 21 * MIN).toISOString();
  fs.writeFileSync(file, JSON.stringify(rows));
  assert.deepEqual(run(NOW + 21 * MIN), [], 'active again: nothing to say');
  assert.deepEqual(run(NOW + 52 * MIN), ['a1'], 'a new silence past the limit earns a new notice');
  assert.equal(stallNoticesDue(JSON.parse(fs.readFileSync(file, 'utf8')), NOW + 53 * MIN).filter((n) => n.id === 'a1').length, 0);
});

test('stall: the time the machine slept is not silence, so the notice counts from the wake', () => {
  const file = path.join(tmpDir('agentdesk-stall-'), 'agents.json');
  fs.writeFileSync(file, JSON.stringify({ a1: quietFor(90) }));
  const posted = [];
  const run = (now) => announceStalls({ file, now, awakeSince: NOW, post: (entry) => posted.push(entry), describe: ({ id, stall }) => `${id} ${stall.quietMin}` });
  assert.deepEqual(run(NOW + MIN), [], 'just woken');
  assert.deepEqual(run(NOW + 29 * MIN), []);
  assert.deepEqual(run(NOW + 30 * MIN), ['a1'], 'still silent for the whole limit after the wake');
  assert.deepEqual(posted.map((entry) => entry.text), ['a1 30']);
});

test('stall: a post that fails is not repeated, and rows that need no notice are skipped', () => {
  const dir = tmpDir('agentdesk-stall-');
  const file = path.join(dir, 'agents.json');
  fs.writeFileSync(file, JSON.stringify({ a1: quietFor(40), a2: quietFor(40, { id: 'a2' }) }));
  const attempts = [];
  const failing = (entry) => { attempts.push(entry); throw new Error('feed locked'); };
  const describe = ({ id }) => id;
  assert.deepEqual(announceStalls({ file, now: NOW, post: failing, describe, skip: (agent) => agent.id === 'a2' }), [], 'nothing announced, nothing thrown');
  assert.equal(attempts.length, 1, 'a2 was skipped');
  assert.deepEqual(announceStalls({ file, now: NOW + MIN, post: failing, describe, skip: (agent) => agent.id === 'a2' }), []);
  assert.equal(attempts.length, 1, 'the claim was recorded before the post: at most once');
});

test('stall: a spell is the activity time as an ISO string, and only a transcript agent that is merely quiet stays visible', () => {
  const agent = quietFor(40, { updatedAt: new Date(NOW - 41 * MIN).toISOString() });
  assert.equal(spellOf(agent), agent.lastActivity);
  assert.equal(spellOf({ id: 'u', updatedAt: new Date(NOW - 5 * MIN).toISOString() }), new Date(NOW - 5 * MIN).toISOString());
  assert.equal(isPresumedGone(quietFor(20), NOW), false, 'quiet for 20 minutes: not gone');
  assert.equal(isPresumedGone(quietFor(120), NOW), false, 'a transcript agent never vanishes for being quiet');
  assert.equal(isPresumedGone(quietFor(50, { inTool: true }), NOW), true);
  assert.equal(isPresumedGone({ id: 'h', status: 'working', updatedAt: new Date(NOW - 50 * MIN).toISOString() }, NOW), true, 'a hand-recorded row');
});

test('stall: a replay instance never posts into a feed that is not its own', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'server.js'), 'utf8');
  assert.match(server, /if \(!process\.env\.MONITOR_STATE_DIR && !process\.env\.MONITOR_REPLAY\) try \{[\s\S]*?announceStalls\(/);
  const replayDir = tmpDir('agentdesk-replay-');
  const script = `require(${JSON.stringify(path.join(__dirname, '..', 'plugin', 'monitor', 'lib', 'archive-feed.js'))}).postFeedEntry({ id: 'x', at: new Date().toISOString(), kind: 'info', ref: '', text: 'replay' })`;
  const run = require('child_process').spawnSync(process.execPath, ['-e', script], { env: projectEnv(null, { MONITOR_STATE_DIR: replayDir }), encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(fs.readFileSync(path.join(replayDir, 'feed.jsonl'), 'utf8'), /"text":"replay"/, 'the post landed in the replay folder');
});

test('stall: the strings exist in both languages and the page draws the badge', () => {
  for (const language of i18n.languages) {
    for (const key of ['server.stall.notice', 'stall.warn', 'stall.bad', 'stall.tip']) {
      assert.notEqual(i18n.translate(language, key, { id: 'a', ref: 'T', min: 31, left: 9, quiet: 21, limit: 30 }), key, `${language} ${key}`);
    }
  }
  const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
  assert.match(html, /stallBadge\(a\.stall\)/);
  assert.match(html, /\.stall\.warn \{ color: var\(--amber\); \} \.stall\.bad \{ color: var\(--red\); \}/);
});

const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const between = (begin, end) => html.slice(html.indexOf(begin) + begin.length, html.indexOf(end));
const { GLYPH_ICONS, glyphParts, stripGlyphs } = vm.runInNewContext(`${between('/* glyph-icons:begin */', '/* glyph-icons:end */')}; ({ GLYPH_ICONS, glyphParts, stripGlyphs })`, { RegExp, String });
const GLYPHS = '✅❌⏳🔄💡📦🚀🧹⚠⏸↩🌿⬜☑☐✓✔✕';
const stringsOf = (value) => (typeof value === 'string' ? [value] : value && typeof value === 'object' && !(value instanceof RegExp) ? Object.values(value).flatMap(stringsOf) : []);

test('icons: all 18 glyphs have a lucide line icon that the page defines', () => {
  assert.equal(GLYPH_ICONS.length, 18);
  assert.deepEqual(GLYPH_ICONS.map(([glyph]) => glyph).join(''), GLYPHS);
  for (const [, icon] of GLYPH_ICONS) assert.match(html, new RegExp(`\\n  ${icon}: '<`), `ICON.${icon}`);
});

test('icons: no emoji survive in any i18n string once the page has drawn the icons, and titles keep the words only', () => {
  for (const language of i18n.languages) {
    for (const text of stringsOf(i18n.strings[language]).filter((value) => [...GLYPHS].some((glyph) => value.includes(glyph)))) {
      const parts = glyphParts(text);
      assert.equal(parts.filter((part) => typeof part === 'string').some((part) => [...GLYPHS].some((glyph) => part.includes(glyph))), false, `${language}: ${text}`);
    }
  }
  const sample = ['✅ انتهوا (3)', '⚠️ ملف', ' · 🚀 منشورة', '↩️ استبدل', 'تم التنفيذ ✓', '✕ فشل', '⏸ مؤجلة (2)'];
  for (const text of sample) {
    const parts = glyphParts(text);
    assert.ok(parts.some((part) => typeof part === 'object'), text);
    assert.equal(parts.filter((part) => typeof part === 'string').some((part) => [...GLYPHS].some((glyph) => part.includes(glyph))), false, text);
    assert.equal([...GLYPHS].some((glyph) => stripGlyphs(text).includes(glyph)), false, text);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(glyphParts('✅ ok')[0])), { icon: 'circleCheck', tone: 'ok' });
  assert.deepEqual(JSON.parse(JSON.stringify(glyphParts('✕', true)[0])), { icon: 'x', tone: 'cur' }, 'a close button keeps its own colour');
  assert.deepEqual(JSON.parse(JSON.stringify(glyphParts('✕ فشل')[0])), { icon: 'x', tone: 'bad' });
});

test('icons: the page source has none of the glyphs outside the glyph table', () => {
  const table = between('/* glyph-icons:begin */', '/* glyph-icons:end */');
  const rest = html.replace(table, '');
  const found = [...GLYPHS].filter((glyph) => rest.includes(glyph) && !(glyph === '⏳' || glyph === '✅' || glyph === '❌' || glyph === '🔄' || glyph === '🌿'));
  assert.deepEqual(found, []);
  assert.match(html, /new MutationObserver\(/);
});
