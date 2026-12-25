const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'page-truth.js');

const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const taskFile = (root, id, status, criteria = []) => write(path.join(root, 'backlog', 'tasks', `${id.toLowerCase()} - example.md`),
  `---\nid: ${id}\ntitle: Example\nstatus: ${status}\n---\n\n<!-- AC:BEGIN -->\n${criteria.map((done, i) => `- [${done ? 'x' : ' '}] #${i + 1} Criterion\n`).join('')}<!-- AC:END -->\n`);

// A repository with main tagged v1.1.0; the branch task-1-work is one commit ahead of main.
const project = (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'page-truth-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { stdio: 'pipe' });
  write(path.join(root, '.claude', 'monitor.json'), JSON.stringify({ name: 'example', port: 1 }));
  fs.mkdirSync(path.join(root, 'backlog', 'tasks'), { recursive: true });
  git('init', '-q');
  git('symbolic-ref', 'HEAD', 'refs/heads/main');
  git('commit', '-q', '--allow-empty', '-m', 'start');
  git('tag', 'v1.1.0');
  git('checkout', '-q', '-b', 'task-1-work');
  git('commit', '-q', '--allow-empty', '-m', 'work');
  git('checkout', '-q', 'main');
  return root;
};

const answer = (more = {}) => ({
  generatedAt: '2030-01-02T12:00:00.000Z',
  deploy: { release: 'v1.1.0' },
  tasks: [], archivedTasks: [], workers: [], archivedWorkers: [], decisions: [], userActions: [], suggestions: [], requests: [],
  pipeline: { rows: [] }, remaining: { rows: [] },
  ...more,
});

const run = (root, state) => {
  const file = path.join(root, 'state.json');
  fs.writeFileSync(file, JSON.stringify(state));
  const env = { ...process.env };
  delete env.MONITOR_CONFIG;
  delete env.AGENTDESK_CONFIG;
  return spawnSync(process.execPath, [SCRIPT, '--state', file], { cwd: root, env, encoding: 'utf8' });
};

const found = (result, ...patterns) => {
  assert.strictEqual(result.status, 1, result.stdout + result.stderr);
  const lines = result.stdout.trim().split('\n');
  assert.strictEqual(lines.length, patterns.length, result.stdout);
  patterns.forEach((pattern, i) => assert.match(lines[i], pattern));
};

test('a clean project prints nothing', (t) => {
  const root = project(t);
  taskFile(root, 'TASK-2', 'Done', [true]);
  taskFile(root, 'TASK-3', 'To Do', [false]);
  const result = run(root, answer({ tasks: [{ id: 'TASK-2', status: 'Done', deployState: 'deployed' }], remaining: { rows: [{ id: 'TASK-3', reason: 'notStarted', group: 'notStarted' }] } }));
  assert.strictEqual(result.stdout, '', result.stderr);
  assert.strictEqual(result.status, 0);
});

test('1: shown as deployed, branch not in main', (t) => {
  const root = project(t);
  taskFile(root, 'TASK-1', 'Done', [true]);
  found(run(root, answer({ tasks: [{ id: 'TASK-1', status: 'Done', deployState: 'deployed' }] })), /^1: TASK-1 .*task-1-work/);
});

test('1: a Done row shown as ready is not shown as deployed', (t) => {
  const root = project(t);
  taskFile(root, 'TASK-1', 'Done', [true]);
  const row = { id: 'TASK-1', status: 'Done', step: 6, state: 'done', local: false, branch: 'task-1-work', ready: true, unreviewed: 'branch' };
  const result = run(root, answer({ pipeline: { rows: [row] } }));
  assert.strictEqual(result.stdout, '', result.stderr);
  assert.strictEqual(result.status, 0);
});

test('2: shown as not started, but work is recorded',(t) => {
  const root = project(t);
  taskFile(root, 'TASK-3', 'To Do', [true, false]);
  taskFile(root, 'TASK-4', 'To Do');
  taskFile(root, 'TASK-9', 'To Do');
  taskFile(root, 'TASK-9.1', 'Done');
  taskFile(root, 'TASK-9.2', 'To Do');
  const rows = ['TASK-3', 'TASK-4', 'TASK-9'].map((id) => ({ id, reason: 'notStarted', group: 'notStarted' }));
  found(run(root, answer({ remaining: { rows }, archivedWorkers: [{ name: 'a', taskId: 'TASK-4', status: 'done' }] })),
    /^2: TASK-3 .*criteria/, /^2: TASK-4 .*agent/, /^2: TASK-9 .*sub-tasks/);
});

test('2: every row of the not started group is checked, also one whose reason says an agent ran', (t) => {
  const root = project(t);
  taskFile(root, 'TASK-3', 'To Do', [true]);
  taskFile(root, 'TASK-4', 'To Do');
  const rows = [{ id: 'TASK-3', reason: 'dep', group: 'notStarted' }, { id: 'TASK-4', reason: 'ran', group: 'notStarted' }];
  found(run(root, answer({ remaining: { rows }, archivedWorkers: [{ name: 'a', taskId: 'TASK-4', status: 'done' }] })), /^2: TASK-3 .*criteria/, /^2: TASK-4 .*agent/);
});

test('2 and 3: the other tasks of an agent count as run and as busy', (t) => {
  const root = project(t);
  taskFile(root, 'TASK-4', 'To Do');
  taskFile(root, 'TASK-5', 'In Progress');
  const workers = [{ name: 'a', taskId: 'TASK-8', alsoTasks: ['TASK-4', 'TASK-5'], status: 'working' }];
  found(run(root, answer({ workers, remaining: { rows: [{ id: 'TASK-4', reason: 'notStarted', group: 'notStarted' }] } })), /^2: TASK-4 .*agent/);
});

test('3: In Progress, nobody on it, no reason', (t) => {
  const root = project(t);
  taskFile(root, 'TASK-5', 'In Progress');
  found(run(root, answer({ remaining: { rows: [{ id: 'TASK-5', reason: 'idle' }] } })), /^3: TASK-5 /);
});

test('4: a tag newer than the release on the page', (t) => {
  found(run(project(t), answer({ deploy: { release: 'v1.0.0' } })), /^4: .*v1\.1\.0.*v1\.0\.0/);
});

test('5: a request picked up long ago for a Done task', (t) => {
  const root = project(t);
  taskFile(root, 'TASK-6', 'Done', [true]);
  found(run(root, answer({ requests: [{ target: 'TASK-6', status: 'picked', updatedAt: '2030-01-02T05:00:00.000Z' }] })), /^5: TASK-6 /);
});

test('6: an open card names an older version', (t) => {
  found(run(project(t), answer({ userActions: [{ id: 'ua-1', status: 'open', title: 'Publish v1.0.0' }] })), /^6: ua-1 .*v1\.0\.0/);
});

test('6: the summary of an open suggestion is read', (t) => {
  found(run(project(t), answer({ suggestions: [{ id: 'sg-1', status: 'open', title: 'Publish', summary: 'Publish v1.0.0' }] })), /^6: sg-1 .*v1\.0\.0/);
});

test('5 and 6: a decision card, its tasks in about and its options as plain labels', (t) => {
  const root = project(t);
  taskFile(root, 'TASK-6', 'Done', [true]);
  const decisions = [{ id: 'decision-1', about: ['TASK-6'], title: 'Release', status: 'proposed', open: true, options: ['Release v1.0.0', 'Wait'] }];
  const requests = [{ target: 'decision-1', status: 'picked', updatedAt: '2030-01-02T05:00:00.000Z' }];
  found(run(root, answer({ decisions, requests })), /^5: decision-1 .*TASK-6/, /^6: decision-1 .*v1\.0\.0/);
});

test('the backlog is the one in repo, also in .backlog or a folder named in backlog.config.yml', (t) => {
  for (const folder of ['backlog', '.backlog', 'planning']) {
    const root = project(t);
    const repo = path.join(root, 'app');
    write(path.join(root, '.claude', 'monitor.json'), JSON.stringify({ name: 'example', port: 1, repo: 'app' }));
    fs.mkdirSync(repo);
    fs.renameSync(path.join(root, '.git'), path.join(repo, '.git'));
    // a folder beside the repository, which the monitor does not read
    taskFile(root, 'TASK-7', 'To Do');
    write(path.join(repo, folder, 'tasks', 'task-7 - example.md'), '---\nid: TASK-7\nstatus: Done\n---\n<!-- AC:BEGIN -->\n- [ ] #1 Criterion\n<!-- AC:END -->\n');
    if (folder === 'planning') write(path.join(repo, 'backlog.config.yml'), 'backlog_directory: "planning"\n');
    found(run(root, answer({ tasks: [{ id: 'TASK-7', status: 'Done' }] })), /^7: TASK-7 /);
  }
});

test('7: Done with an unchecked criterion', (t) => {
  const root = project(t);
  taskFile(root, 'TASK-7', 'Done', [true, false]);
  found(run(root, answer({ tasks: [{ id: 'TASK-7', status: 'Done' }] })), /^7: TASK-7 /);
});

test('missing data is said and is no contradiction', (t) => {
  const result = run(project(t), answer({ deploy: {} }));
  assert.strictEqual(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^4: no data/);
});

test('an answer that is not a state exits 2', (t) => {
  assert.strictEqual(run(project(t), { error: 'state not ready' }).status, 2);
});
