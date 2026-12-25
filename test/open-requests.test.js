const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { quietPort, tmpDir } = require('./helpers');
const { spawnSync } = require('child_process');
const { latestRequests, splitOpenRequests, STALE_HINT } = require('../plugin/monitor/lib/open-requests');
const { loadConfig, MonitorConfigError } = require('../plugin/monitor/lib/config');

const NOW = Date.parse('2026-11-19T12:00:00Z');
const hoursAgo = (h) => new Date(NOW - h * 3600 * 1000).toISOString();
const lines = (rows) => rows.map((r) => JSON.stringify(r)).join('\n');

test('latest line per id wins and bad lines are skipped', () => {
  const rows = latestRequests(`${lines([{ id: 'a', status: 'pending', type: 't' }, { id: 'a', status: 'picked', at: 'x' }])}\nnot json\n`);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'picked');
  assert.equal(rows[0].type, 't');
});

test('new and recently picked requests stay open; picked, or never picked, 6h or more ago are stale, with age and hint', () => {
  const rows = [
    { id: 'new', type: 't', status: 'pending', createdAt: hoursAgo(1) },
    { id: 'unpicked', type: 't', status: 'pending', createdAt: hoursAgo(30) },
    { id: 'fresh', type: 't', status: 'picked', createdAt: hoursAgo(30), at: hoursAgo(5.9) },
    { id: 'edge', type: 't', status: 'picked', createdAt: hoursAgo(7), at: hoursAgo(6) },
    { id: 'old', type: 't', status: 'picked', createdAt: hoursAgo(25), at: hoursAgo(24) },
    { id: 'closed', type: 't', status: 'done', createdAt: hoursAgo(50) },
  ];
  const { openRequests, staleRequests } = splitOpenRequests(rows, { now: NOW });
  assert.deepEqual(openRequests.map((r) => r.id), ['new', 'fresh']);
  assert.deepEqual(staleRequests.map((r) => r.id), ['unpicked', 'edge', 'old']);
  assert.equal(openRequests[1].ageHours, 5.9);
  assert.equal(staleRequests[2].ageHours, 24);
  assert.equal(staleRequests[2].hint, STALE_HINT);
  assert.match(STALE_HINT, /monitor_request_close/);
  assert.equal(openRequests[0].hint, undefined);
});

test('the threshold is configurable', () => {
  const rows = [{ id: 'r', type: 't', status: 'picked', createdAt: hoursAgo(3), at: hoursAgo(3) }];
  assert.equal(splitOpenRequests(rows, { now: NOW, staleAfterHours: 2 }).staleRequests.length, 1);
  assert.equal(splitOpenRequests(rows, { now: NOW, staleAfterHours: 12 }).staleRequests.length, 0);
});

test('requests.staleAfterHours: default 6, validated', () => {
  const dir = tmpDir('stale-cfg-');
  fs.mkdirSync(path.join(dir, '.claude'));
  const write = (extra) => fs.writeFileSync(path.join(dir, '.claude', 'monitor.json'), JSON.stringify({ name: 'p', port: 6477, ...extra }));
  write({});
  assert.equal(loadConfig({ cwd: dir, env: {} }).requests.staleAfterHours, 6);
  write({ requests: { staleAfterHours: 2.5 } });
  assert.equal(loadConfig({ cwd: dir, env: {} }).requests.staleAfterHours, 2.5);
  write({ requests: { staleAfterHours: 0 } });
  assert.throws(() => loadConfig({ cwd: dir, env: {} }), MonitorConfigError);
});

test('monitor_status over MCP separates openRequests from staleRequests', () => {
  const dir = tmpDir('stale-mcp-');
  fs.mkdirSync(path.join(dir, '.claude'));
  fs.mkdirSync(path.join(dir, '.monitor', 'state'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude', 'monitor.json'), JSON.stringify({ name: 'p', port: quietPort() }));
  fs.writeFileSync(path.join(dir, '.monitor', 'state', 'requests.jsonl'), `${lines([
    { id: 'n', type: 't', status: 'pending', createdAt: new Date().toISOString() },
    { id: 'w', type: 't', status: 'pending', writing: true, createdAt: new Date().toISOString() }, // the server still writes this one
    { id: 'o', type: 't', status: 'picked', createdAt: hoursAgo(40), at: hoursAgo(30) },
  ].map((r) => (r.id === 'o' ? { ...r, createdAt: new Date(Date.now() - 40 * 3600e3).toISOString(), at: new Date(Date.now() - 30 * 3600e3).toISOString() } : r)))}\n`);
  const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'monitor_status', arguments: {} } };
  const res = spawnSync(process.execPath, [path.join(__dirname, '..', 'plugin', 'mcp', 'server.js')], {
    input: `${JSON.stringify(call)}\n`, encoding: 'utf8', cwd: dir, env: { ...process.env, CLAUDE_PROJECT_DIR: dir, MONITOR_CONFIG: '' }, timeout: 15000,
  });
  const reply = JSON.parse(res.stdout.trim().split('\n').find((l) => l.includes('"id":1')));
  const out = JSON.parse(reply.result.content[0].text);
  assert.deepEqual(out.openRequests.map((r) => r.id), ['n']);
  assert.deepEqual(out.staleRequests.map((r) => r.id), ['o']);
  assert.equal(out.staleRequests[0].hint, STALE_HINT);
  assert.ok(out.staleRequests[0].ageHours >= 30);
});
