// Records that name a process by pid and start time, written before start times were read in C and UTC (lib/platform startOf): a credit host,
// the server's run/server.json. Such a record holds the text as its writer read it, in its own language and zone; while that process lives it is
// not taken for gone. The real ps, on a process this test started itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { tmpDir } = require('./helpers');
const { pidSpace } = require('../plugin/monitor/lib/file-lock');
const { startOf } = require('../plugin/monitor/lib/platform');
const hosts = require('../plugin/monitor/lib/credit-host-file');
const { serverProcessRuns } = require('../plugin/monitor/lib/watch-blocked');

const psWorks = () => startOf(process.pid) !== '';
const lstartIn = (pid, env) => execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, ...env } }).trim();
const sleeper = (t) => { const child = spawn('/bin/sleep', ['60'], { stdio: 'ignore' }); t.after(() => child.kill('SIGKILL')); return child; };

test('a credit host started before the update, its start time written in its own zone, is still there', { skip: !psWorks() && 'ps is blocked here (a sandbox)' }, (t) => {
  const host = sleeper(t);
  const home = { AGENTDESK_HOME: path.join(tmpDir('start-home-'), 'desk') };
  const root = fs.realpathSync(tmpDir('start-root-'));
  const file = hosts.hostFile(root, home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const write = (procStart) => fs.writeFileSync(file, JSON.stringify({ format: 1, root, pid: host.pid, space: pidSpace(), procStart, version: '9.9.9', since: '' }), { mode: 0o600 });
  for (const env of [{ TZ: 'Asia/Tokyo', LC_ALL: 'C' }, { TZ: 'America/New_York', LC_ALL: 'en_US.UTF-8' }, { TZ: 'Europe/London', LC_ALL: 'en_GB.UTF-8' }, { LC_ALL: 'de_DE.UTF-8' }]) {
    write(lstartIn(host.pid, env));
    assert.equal(hosts.hostThere(root, home)?.pid, host.pid, JSON.stringify(env));
  }
  write('Mon Jan  1 00:00:01 2001');
  assert.equal(hosts.hostThere(root, home), null, 'another process on that number');
});

test('run/server.json of a server started before the update counts while that server lives', { skip: !psWorks() && 'ps is blocked here (a sandbox)' }, (t) => {
  const server = sleeper(t);
  const stateDir = tmpDir('start-state-');
  fs.mkdirSync(path.join(stateDir, 'run'), { recursive: true });
  const write = (procStart) => fs.writeFileSync(path.join(stateDir, 'run', 'server.json'), JSON.stringify({ pid: server.pid, space: pidSpace(), procStart }));
  write(lstartIn(server.pid, { TZ: 'Asia/Kolkata', LC_ALL: 'C' }));
  assert.equal(serverProcessRuns(stateDir), true);
  write(lstartIn(server.pid, { LC_ALL: 'ar_EG.UTF-8' }));
  assert.equal(serverProcessRuns(stateDir), true, 'another language: not known, so it counts');
  write('Mon Jan  1 00:00:01 2001');
  assert.equal(serverProcessRuns(stateDir), false);
});

// Start times read now are C and UTC text, which names no zone: taken for local time they were hours off (2 h early at UTC+2, 8 h late in
// Los Angeles). Each case runs in a process of that zone.
const ZONES = ['Europe/Athens', 'America/Los_Angeles', 'UTC'];
const inZone = (TZ, code) => {
  const out = require('child_process').spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env: { ...process.env, TZ } });
  assert.equal(out.status, 0, out.stderr);
  return JSON.parse(out.stdout);
};
const LIB = JSON.stringify(path.join(__dirname, '..', 'plugin', 'monitor', 'lib'));

test('a simulator claimed before it booted: its boot time, read in UTC, is compared as UTC in every zone', () => {
  for (const TZ of ZONES) {
    const answers = inZone(TZ, `
      const claims = require(${LIB} + '/janitor-claims.js');
      const registry = { procs: {}, sims: { U: { start: '', at: '2026-12-26T08:00:00.000Z' } } };
      process.stdout.write(JSON.stringify(['Sat Dec 26 08:00:30 2026', 'Sat Dec 26 07:58:00 2026', 'Sat Dec 26 06:00:30 2026', 'Sat Dec 26 15:58:00 2026'].map((start) => claims.isSimClaimed(registry, 'U', start))));`);
    assert.deepEqual(answers, [true, false, false, true], TZ);
  }
});

test('a load card is proven against its gate\'s start time in UTC; a card file of an older version, in the gate\'s local time, still is', () => {
  for (const TZ of ZONES) {
    const dir = tmpDir('start-card-');
    const answers = inZone(TZ, `
      const fs = require('fs'); const path = require('path');
      const card = require(${LIB} + '/load-card.js');
      const i18n = require(${LIB} + '/i18n-safe.js');
      const dir = ${JSON.stringify(dir)};
      const backlogDir = path.join(dir, 'backlog'); const stateDir = path.join(dir, 'state');
      fs.mkdirSync(path.join(backlogDir, 'decisions'), { recursive: true }); fs.mkdirSync(stateDir, { recursive: true });
      const title = i18n.translate('en', 'lcard.title', { id: 'TASK-1', waited: '31 minutes' });
      const options = [i18n.translate('en', 'lcard.start'), i18n.translate('en', 'lcard.wait')].map((label) => ({ label, effect: '' }));
      const details = {};
      for (const [id, date] of [['decision-1', '2026-12-26 08:31'], ['decision-2', '2026-12-26 07:58']]) {
        fs.writeFileSync(path.join(backlogDir, 'decisions', id + ' - x.md'), '---\\nid: ' + id + '\\ntitle: ' + JSON.stringify(title) + "\\ndate: '" + date + "'\\nstatus: proposed\\n---\\n");
        details[id] = { summary: 's', options };
      }
      fs.writeFileSync(path.join(stateDir, 'details.json'), JSON.stringify(details));
      const proven = (start) => ['decision-1', 'decision-2'].map((id) => card.isLoadCard({ backlogDir, stateDir, card: id, task: 'TASK-1', gateStart: start, translate: i18n.translate, language: 'en' }));
      const local = new Date('2026-12-26T08:00:00Z').toString().slice(0, 24);
      card.rememberCard(stateDir, { card: 'decision-1', task: 'TASK-1', pid: 2, start: 'Sat Dec 26 08:00:00 2026' });
      const now = proven('Sat Dec 26 08:00:00 2026');
      fs.writeFileSync(card.cardFile(stateDir, 'TASK-1'), JSON.stringify({ card: 'decision-1', task: 'TASK-1', pid: 2, start: local }));
      process.stdout.write(JSON.stringify({ now, old: proven(local) }));`);
    assert.deepEqual(answers, { now: [true, false], old: [true, false] }, TZ);
  }
});
