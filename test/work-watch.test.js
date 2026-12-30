// TASK-647 (R31): the work events are written even when the state beside them cannot be, and the trim of the file is atomic.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tmpDir } = require('./helpers');
const { createWorkWatch, STATE_FILE, EVENTS_FILE } = require('../plugin/monitor/lib/work-watch');

const NOW = Date.parse('2026-12-29T05:00:00Z');
const iso = (minutes) => new Date(NOW + minutes * 60000).toISOString();
const watchOf = () => {
  const stateDir = tmpDir();
  const input = { agents: [], checks: {}, autoGate: {}, waits: {}, facts: null };
  let minutes = 0;
  const logged = [];
  const watch = createWorkWatch({ stateDir, enabled: () => true, settings: () => ({ wakeOnStart: true }), readInputs: async () => input, now: () => NOW + (minutes += 1) * 60000, log: (text) => logged.push(text) });
  const ended = () => { input.autoGate = { tried: [{ key: `TASK-1:task-1@${'a'.repeat(40)}`, tasks: ['TASK-1'], at: iso(minutes), endedAt: iso(minutes), outcome: 'merged', merged: ['TASK-1'] }] }; };
  return { stateDir, watch, ended, logged, events: path.join(stateDir, EVENTS_FILE) };
};

test('a state file that cannot be written loses no event', async () => {
  const w = watchOf();
  await w.watch.pass();
  fs.rmSync(path.join(w.stateDir, STATE_FILE));
  fs.mkdirSync(path.join(w.stateDir, STATE_FILE)); // a folder: the write is refused
  w.ended();
  const events = await w.watch.pass();
  assert.ok(events.some((event) => event.kind === 'batch-end'));
  assert.match(fs.readFileSync(w.events, 'utf8'), /batch-end/);
  assert.ok(w.logged.length);
});

test('a long event file is cut to its newer half by replacing it', async () => {
  const w = watchOf();
  await w.watch.pass();
  const line = `${JSON.stringify({ seq: 0, text: 'x'.repeat(1000) })}\n`;
  fs.writeFileSync(w.events, `${line.repeat(1200)}{"last":true}\n`);
  const before = fs.statSync(w.events).ino;
  w.ended();
  await w.watch.pass();
  const text = fs.readFileSync(w.events, 'utf8');
  assert.ok(text.length < 700 * 1024);
  assert.match(text, /"last":true/);
  assert.match(text, /batch-end/);
  if (process.platform !== 'win32') assert.notEqual(fs.statSync(w.events).ino, before);
});

// TASK-672 (audit P6-L20): with nothing new the state was written only every 10 minutes; a restart then read its time as a sleep of up to
// 10 minutes and moved the idle wake off by that much.
test('with nothing new the state still records the time of a pass a few minutes later', async () => {
  const w = watchOf();
  await w.watch.pass();
  const first = JSON.parse(fs.readFileSync(path.join(w.stateDir, STATE_FILE), 'utf8')).at;
  await w.watch.pass();
  const second = JSON.parse(fs.readFileSync(path.join(w.stateDir, STATE_FILE), 'utf8')).at;
  assert.ok(Date.parse(second) > Date.parse(first), `${first} -> ${second}`);
});
