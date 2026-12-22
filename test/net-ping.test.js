// The internet-connection icon: the probe (lib/net-ping.js, with a stand-in for `ping`), the config key, /api/state, and the page's colours.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const vm = require('vm');
const { createNetProbe, parseLatency, pingArgs, fakeSnapshot } = require('../plugin/monitor/lib/net-ping');
const i18n = require('../plugin/monitor/i18n');
const config = require('../plugin/monitor/lib/config');
const { makeProject, startScript, waitFor, tmpDir } = require('./helpers');

const REPLY = (ms) => `PING 1.1.1.1 (1.1.1.1): 56 data bytes\n64 bytes from 1.1.1.1: icmp_seq=0 ttl=57 time=${ms} ms\n`;
// a stand-in for execFile: each call takes the next scripted answer ('fail' or a latency); `hold` keeps the call open until released
const fakeExec = (answers) => {
  const calls = []; const pending = [];
  const exec = (cmd, args, options, done) => {
    const answer = answers.shift();
    const child = { killed: false, kill() { this.killed = true; } };
    calls.push({ cmd, args, options, child });
    const finish = () => (answer === 'fail' ? done(new Error('timeout'), '') : done(null, REPLY(answer)));
    if (answer === 'hold') pending.push(() => done(null, REPLY(5))); else finish();
    return child;
  };
  return { exec, calls, release: () => pending.splice(0).forEach((fn) => fn()) };
};

test('parseLatency and the ping arguments', () => {
  assert.equal(parseLatency(REPLY('17.6')), 18);
  assert.equal(parseLatency('64 bytes from x: time<1 ms'), 1);
  assert.equal(parseLatency('Request timeout'), null);
  assert.deepEqual(pingArgs('1.1.1.1', 'linux'), ['-c', '1', '-W', '2', '1.1.1.1']);
  assert.deepEqual(pingArgs('1.1.1.1', 'darwin'), ['-c', '1', '-W', '2000', '1.1.1.1'], 'macOS counts -W in milliseconds');
});

test('the probe: no answer yet, up, slow with loss, down after 3 failures in a row, back up', async () => {
  let clock = 1_000_000;
  const stub = fakeExec([18, 240, 'fail', 'fail', 'fail', 'fail', 20]);
  const probe = createNetProbe({ exec: stub.exec, now: () => clock, platform: 'linux' });
  assert.equal(probe.snapshot(), null);
  await probe.tick();
  assert.deepEqual(probe.snapshot(), { ok: true, ms: 18, lossPct: 0, downSince: null });
  clock += 10000; await probe.tick();
  assert.equal(probe.snapshot().ms, 240);
  clock += 10000; await probe.tick(); // first failure: loss, still not down
  let snap = probe.snapshot();
  assert.deepEqual([snap.ok, snap.ms, snap.lossPct, snap.downSince], [true, 240, 33, null]);
  clock += 10000; await probe.tick();
  assert.equal(probe.snapshot().downSince, null, 'two failures are not an outage');
  clock += 10000; await probe.tick(); // third in a row: down since the FIRST failure of the streak
  snap = probe.snapshot();
  assert.equal(snap.ok, false);
  assert.equal(snap.downSince, new Date(1_000_000 + 20000).toISOString());
  clock += 10000; await probe.tick();
  assert.equal(probe.snapshot().downSince, snap.downSince, 'the start of the outage does not move');
  clock += 10000; await probe.tick();
  snap = probe.snapshot();
  assert.deepEqual([snap.ok, snap.ms, snap.downSince], [true, 20, null]);
  assert.ok(snap.lossPct > 0, 'recent loss stays in the window');
  assert.deepEqual(stub.calls[0].args, ['-c', '1', '-W', '2', '1.1.1.1']);
  assert.ok(stub.calls[0].options.timeout > 0, 'a hung ping is killed');
});

test('a ping still running is never joined by a second one; stop kills it and ends the timer', async () => {
  const stub = fakeExec(['hold', 30]);
  const probe = createNetProbe({ exec: stub.exec, intervalMs: 5, platform: 'linux' });
  probe.start();
  await new Promise((resolve) => setTimeout(resolve, 60)); // many intervals pass while the first ping is open
  assert.equal(stub.calls.length, 1, 'no overlapping pings');
  probe.stop();
  assert.equal(stub.calls[0].child.killed, true, 'stop kills the running ping');
  stub.release();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(stub.calls.length, 1, 'no ping after stop');
  assert.equal(probe.snapshot(), null, 'a result that arrives after stop is dropped');
});

test('the timer is unref\'d: an idle probe never keeps the server alive', async () => {
  const probe = createNetProbe({ exec: fakeExec([10, 10, 10]).exec, intervalMs: 1000, platform: 'linux' });
  probe.start(); probe.stop();
  assert.equal(fakeSnapshot('{"ms":240,"lossPct":10}').ms, 240);
  assert.equal(fakeSnapshot('nope'), null);
});

test('config: on by default, "net": false or { enabled: false } turns it off', () => {
  const load = (net) => config.loadConfig({ cwd: makeProject({ config: net === undefined ? {} : { net } }).root, env: {} });
  assert.equal(load(undefined).net.enabled, true);
  assert.equal(load(false).net.enabled, false);
  assert.equal(load({ enabled: false }).net.enabled, false);
  assert.equal(load({ enabled: true }).net.enabled, true);
});

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const stateOf = async (extraConfig, env) => {
  const port = await freePort();
  const project = makeProject({ withGit: true, config: { port, ...extraConfig } });
  const server = startScript(project, 'server.js', [], { env });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server', timeoutMs: 15000 });
  return { base, stop: async () => { server.child.kill('SIGTERM'); await server.exited; } };
};

test('/api/state carries net (a replay instance fixes it); off in the config means no net', async (t) => {
  const replayState = tmpDir('agentdesk-net-state-');
  const fake = await stateOf({}, { MONITOR_STATE_DIR: replayState, MONITOR_NET_FAKE: '{"downSecAgo":180}' });
  t.after(fake.stop);
  const down = (await (await fetch(`${fake.base}/api/state`)).json()).net;
  assert.equal(down.ok, false);
  assert.ok(Math.abs(Date.now() - Date.parse(down.downSince) - 180000) < 30000);
  const same = await (await fetch(`${fake.base}/api/state?since=${(await (await fetch(`${fake.base}/api/state`)).json()).rev}`)).json();
  assert.equal(same.unchanged, true);
  assert.equal(same.net.ok, false, 'the short answer carries net too');

  const off = await stateOf({ net: false }, {});
  t.after(off.stop);
  assert.equal('net' in (await (await fetch(`${off.base}/api/state`)).json()), false);
});

// ---- the page ----
const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const netBlock = html.slice(html.indexOf('/* net:begin */'), html.indexOf('/* net:end */'));
const view = (language) => vm.runInNewContext(`${netBlock}; netView`, { tx: (key, vars) => i18n.translate(language, key, vars), txn: (key, n, vars) => i18n.plural(language, key, n, vars) });
const NOW = Date.parse('2026-11-28T12:00:00Z');

test('the page: green under 150 ms without loss, amber when slow or lossy, red with the minutes down, hidden without net', () => {
  const netView = view('ar');
  assert.equal(netView(undefined, NOW), null);
  assert.deepEqual(JSON.parse(JSON.stringify(netView({ ok: true, ms: 18, lossPct: 0, downSince: null }, NOW))), { cls: 'ok', icon: 'wifi', label: '18ms', tip: i18n.translate('ar', 'net.tipOk', { ms: 18 }) });
  assert.equal(netView({ ok: true, ms: 149, lossPct: 0, downSince: null }, NOW).cls, 'ok');
  assert.equal(netView({ ok: true, ms: 150, lossPct: 0, downSince: null }, NOW).cls, 'slow');
  assert.equal(netView({ ok: true, ms: 20, lossPct: 10, downSince: null }, NOW).cls, 'slow');
  const down = netView({ ok: false, ms: null, lossPct: 100, downSince: new Date(NOW - 3 * 60000 - 5000).toISOString() }, NOW);
  assert.deepEqual([down.cls, down.icon, down.label], ['down', 'wifiOff', '3د']);
  assert.equal(down.tip, 'لا يوجد اتصال بالإنترنت منذ 3 دقائق (لا استجابة من 1.1.1.1)');
  assert.equal(netView({ ok: false, ms: null, lossPct: 100, downSince: new Date(NOW - 5000).toISOString() }, NOW).label, '1د', 'never "0"');
  assert.equal(view('en')({ ok: false, downSince: new Date(NOW - 125 * 60000).toISOString() }, NOW).label, '2h');
  assert.match(view('en')({ ok: false, downSince: new Date(NOW - 3 * 60000).toISOString() }, NOW).tip, /No internet connection for 3 minutes \(no reply from 1\.1\.1\.1\)/);
});

test('a ping that cannot start (ENOENT, EPERM, EACCES) is not an outage: hidden, logged once, timer stopped', async () => {
  for (const code of ['ENOENT', 'EPERM', 'EACCES']) {
    const errors = []; let calls = 0;
    const exec = (cmd, args, options, done) => { calls++; const e = new Error(`spawn ${code}`); e.code = code; done(e, ''); return { kill() {} }; };
    const probe = createNetProbe({ exec, intervalMs: 5, platform: 'linux', onError: (e) => errors.push(e.code) });
    probe.start();
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(probe.snapshot(), null, code);
    assert.deepEqual(errors, [code], 'logged once');
    assert.equal(calls, 1, 'the timer stopped');
    probe.stop();
  }
  // an ordinary non-zero exit (code 1) is a failed ping, not an unavailable probe
  const probe = createNetProbe({ exec: (c, a, o, done) => { const e = new Error('x'); e.code = 1; done(e, ''); return { kill() {} }; }, platform: 'linux' });
  await probe.tick();
  assert.equal(probe.snapshot().lossPct, 100);
});

test('the page: the three icons always stay, lit in use and dim otherwise; one role=img with both readings; click shows the net tip; icon only, no text', () => {
  assert.match(html, /\.where \.wseg, \.where \.wnet \{ display: inline-flex; \}/);
  assert.equal(/\.where[^{}]*\{[^}]*display: none/.test(html), false, 'no icon of the chip is ever hidden');
  assert.equal(/id="w-net"[^>]*hidden/.test(html), false, 'the wifi is there before the first answer');
  assert.match(html, /addEventListener\('click', \(e\) => \{ const el = e\.target\.closest\?\.\('\.topbar \.wnet, \.topbar \.spill'\)/);
  const update = html.slice(html.indexOf('const updateNetChip'), html.indexOf('const renderMachine'));
  assert.match(update, /pill\.setAttribute\('aria-label', \[pill\.dataset\.tip, tip\]/, 'the parent label includes the net tip');
  assert.equal(/setAttribute\('role'/.test(update), false, 'no nested role=img');
  assert.match(update, /el\.innerHTML = ico\(view\.icon\);/, 'the chip shows the icon only, no visible text');
  assert.ok(!update.includes('${view.label}'), 'no ms or down-time text in the chip');
  assert.match(update, /el\.dataset\.tip = tip;/, 'the reading stays in the tooltip');
  // No divider, so the chip's one gap spaces all three icons evenly
  assert.doesNotMatch(html, /\.where \.wnet \{[^}]*(border|padding|margin)/, 'no divider, no extra spacing on the net part');
  assert.match(i18n.translate('ar', 'net.tipOk', { ms: 18 }), /18 ملي ثانية/);
});

test('the where chip says in use or not in use for each icon, and a connection with no answer is dim, not hidden', () => {
  const src = html.slice(html.indexOf('/* where-icon:begin */'), html.indexOf('const renderMachine'));
  const run = (language, state) => {
    const make = () => ({ dataset: {}, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; } });
    const els = { 'sp-where': make(), 'w-net': make(), 'w-local-path': make() };
    vm.runInNewContext(`${src}; updateWherePill(); updateNetChip();`, {
      lastState: state, gates: null, $: (id) => els[id], ico: (name) => name, workingAgents: (list) => (list || []).filter((w) => w.active),
      tx: (key, vars) => i18n.translate(language, key, vars), txn: (key, n, vars) => i18n.plural(language, key, n, vars),
    });
    return { where: els['sp-where'].dataset.where, tip: els['sp-where'].dataset.tip, label: els['sp-where'].attrs['aria-label'], net: els['w-net'] };
  };
  const machine = { platform: 'darwin' }, busy = { ...machine, gateIds: ['TASK-7'] }, workers = [{ active: true }];
  const idle = run('en', { machine });
  assert.equal(idle.where, 'idle');
  assert.equal(idle.net.className, 'wnet off');
  assert.equal(idle.net.innerHTML, 'wifi');
  assert.equal(idle.label.match(/Not in use/g).length, 3, idle.label);
  const both = run('en', { machine: busy, workers, net: { ok: true, ms: 18, lossPct: 0, downSince: null } });
  assert.equal(both.where, 'both');
  assert.equal(both.net.className, 'wnet ok');
  assert.equal(both.label.match(/In use/g).length, 3, both.label);
  const local = run('en', { machine: busy });
  assert.equal(local.where, 'local');
  assert.match(local.tip, /In use: .*TASK-7.*Not in use: cloud/);
  const model = run('ar', { machine, workers });
  assert.equal(model.where, 'model');
  assert.match(model.tip, /غير مستخدم الآن: هذا الجهاز.*قيد الاستخدام: سحابي/);
});
