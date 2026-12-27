// A run and the whole work on Console credit with stand-in programs (credit-tools.js), for the tests of both.
const fs = require('fs');
const path = require('path');
const { makeProject, waitFor, tmpDir } = require('../helpers');
const { makeTools } = require('./credit-tools');
const { createConsoleKey } = require('../../plugin/monitor/lib/console-key');
const spend = require('../../plugin/monitor/lib/credit-spend');
const runner = require('../../plugin/monitor/lib/credit-run');
const { createCreditService } = require('../../plugin/monitor/lib/credit-service');

const KEY = `sk-ant-api03-${'Fake_Key-0123456789abcdef'.repeat(3)}`;
const homeEnv = () => ({ AGENTDESK_HOME: path.join(tmpDir('credit-home-'), 'desk') });
const macKey = (tools, env, root = tmpDir()) => createConsoleKey({ root, env, platform: 'darwin', programs: tools.mac });
const refused = (code) => (e) => e.code === code && !String(e.stack).includes(KEY.slice(0, 20));

const newRun = (t, plan, { before = () => {}, ...extra } = {}) => {
  const project = makeProject({ withGit: true, files: { 'a.txt': 'a\n', ...(extra.ignore ? { '.gitignore': '.claude/settings.local.json\n.env\n*.log\n' } : {}) } });
  const tools = makeTools(tmpDir());
  before();
  const run = runner.startRun({ claude: tools.claude, key: KEY, model: 'opus', capUsd: 0.5, prompt: 'the task', repo: project.root, worktreesDir: path.join(project.root, 'worktrees'), base: 'main', task: 'TASK-7', id: 'ab12cd34', extraEnv: { FAKE_PLAN: plan }, ...extra });
  t.after(() => run.kill());
  return { project, tools, run };
};

// tasks: what the list would offer, in its order. now.plan is what the next claude does.
const newService = (t, { plan = 'done', keyOf = macKey, tasks = ['TASK-1', 'TASK-2', 'TASK-3', 'TASK-4'], details = {}, workers = [], others = 0, work = {}, atOnce = 1, project = makeProject({ withGit: true }), env = homeEnv(), ...options } = {}) => {
  const tools = makeTools(tmpDir()); const lines = []; const now = { FAKE_PLAN: plan };
  if (atOnce) spend.changeCredit(project.root, { atOnce }, env);
  const consoleKey = keyOf(tools, env, project.root); const settings = { parallel: false, agents: 2, paused: false, ...work }; const list = [...tasks];
  const service = createCreditService({ root: project.root, repo: project.root, stateDir: project.stateDir, worktreesDir: path.join(project.root, 'worktrees'), base: 'main', language: 'en', env, consoleKey, claude: tools.claude, extraEnv: now, lookMs: 50, reach: async () => 'yes',
    work: () => settings, findTasks: async () => ({ fit: [...list], unlabelled: 0, builds: list.length + others }), readWorkers: async () => workers,
    readTask: async (id) => ({ id, title: `Fix ${id}`, description: 'The total is wrong.', acceptanceCriteria: [{ text: 'It adds up' }], status: 'To Do', labels: ['credit-ok'], ...details[id] }), post: (line) => lines.push(line), ...options });
  t.after(() => service.close());
  const call = async (name, body, proof = { hasCookie: true }) => { const [code, answer] = await service.handle(name, body, proof); return { code, ...answer }; };
  // each run starts claude and git, and a test has up to twelve of them one after the other: the time is counted from the last one that started
  const progress = () => tools.calls('claude').length;
  const ended = async (count) => waitFor(async () => { const { runs } = await service.state(); return runs.filter((run) => run.phase === 'ended').length >= count && runs; }, { what: `${count} ended runs`, timeoutMs: 60000, progress });
  const working = (count) => waitFor(async () => (await service.state()).runs.filter((run) => run.phase === 'working').length === count, { what: `${count} runs at work`, timeoutMs: 60000, progress });
  // the tasks that began, without the reviews and the fixes (test/credit-review.test.js)
  const started = () => tools.calls('claude').filter(({ input }) => input.startsWith('Do the task')).map(({ input }) => /^# (TASK-\d+)/m.exec(input)[1]);
  const rows = () => Object.values(JSON.parse(fs.readFileSync(path.join(project.stateDir, 'agents.json'), 'utf8')));
  return { project, tools, env, lines, consoleKey, service, call, now, settings, list, ended, working, started, rows };
};
const newOn = async (t, options) => { const made = newService(t, options); await made.consoleKey.save(KEY); await made.call('setting', { enabled: true }); return made; };

module.exports = { KEY, homeEnv, macKey, refused, newRun, newService, newOn };
