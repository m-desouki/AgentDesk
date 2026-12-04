// The scheduler's learned values (plan: scheduler-learning, section 5): status, a learning run now, freeze, reset, drift ack.
// Usage: node monitor/sched-learn.js [--status]        mode, last run, the values in use with their samples and confidence
//        node monitor/sched-learn.js --run             learn now (normally once a day after 04:00 and after each MAIN Gate)
//        node monitor/sched-learn.js --freeze ["why"]  suggestions use the fixed values; learning keeps collecting
//        node monitor/sched-learn.js --unfreeze
//        node monitor/sched-learn.js --reset [group.key]  archive sched-learned.json, start again from the priors
//        node monitor/sched-learn.js --ignore <TASK-n|agent-id|from..to> ["why"]  exclude samples from learning (sched-ignore.json)
//        node monitor/sched-learn.js --unignore <same>   |   --ignored   list the exclusions
//        node monitor/sched-learn.js --ack group.key   accept a drifted value (not flagged again for 7 days)
// Switching shadow -> on is the owner's click (scheduler.learning.mode in monitor.json), never this script.
const { loadConfigOrExit } = require('./lib/config');
const store = require('./lib/scheduler/learn/store');
const learner = require('./lib/scheduler/learn');
const ignoreList = require('./lib/scheduler/learn/ignore');
const { readBacklogTasks } = require('./lib/scheduler/learn/backfill');

const config = loadConfigOrExit('sched-learn.js');
const stateDir = config.stateDir;
const args = process.argv.slice(2);
const cmd = args[0] || '--status';
const usage = (why) => { console.error(`sched-learn.js: ${why}\nusage: sched-learn.js [--status|--run|--freeze ["why"]|--unfreeze|--reset [group.key]|--ack group.key|--ignore <id|from..to> ["why"]|--unignore <id|from..to>|--ignored]`); process.exit(1); };

const summary = (s) => {
  const rows = (group, pick) => Object.entries(s[group] || {}).map(([key, e]) => ({ key, ...pick(e) }));
  const used = (r) => r.applied !== null && r.applied !== undefined;
  const durations = rows('durations', (e) => ({ applied: e.applied, raw: e.raw, prior: e.prior, n: e.n, nEff: e.nEff, confidence: e.confidence, clamped: e.clamped, drift: e.drift }));
  const impact = rows('impact', (e) => ({ applied: e.applied, mean: e.mean, sd: e.sd, prior: e.prior, n: e.n, days: e.days, confidence: e.confidence, drift: e.drift }));
  const success = rows('success', (e) => ({ applied: e.applied, mean: e.mean, n: e.n, confidence: e.confidence, clamped: e.clamped, drift: e.drift }));
  return {
    mode: config.scheduler.learning.mode,
    effectiveMode: learner.effectiveMode(config.scheduler.learning.mode, s),
    learnedAt: s.learnedAt,
    shadowStartedAt: s.shadowStartedAt,
    control: s.control,
    load: s.meta && s.meta.load,
    inUse: { durations: durations.filter(used), impact: impact.filter(used), success: success.filter(used) },
    onPrior: { durations: durations.filter((r) => !used(r)).length, impact: impact.filter((r) => !used(r)).map((r) => `${r.key} n=${r.n} days=${r.days}`), success: success.filter((r) => !used(r)).length },
    drift: [...durations, ...impact, ...success].filter((r) => r.drift).map((r) => r.key),
  };
};

switch (cmd) {
  case '--status': console.log(JSON.stringify(summary(store.readStore(stateDir)), null, 2)); break;
  case '--run': {
    const r = learner.runLearning({ stateDir, tasks: readBacklogTasks(config.backlogDir) });
    console.log(JSON.stringify({ ...summary(r.store), newDrift: r.newDrift }, null, 2));
    break;
  }
  case '--freeze': store.freeze(stateDir, args[1] || 'manual'); console.log('learning: frozen'); break;
  case '--unfreeze': store.unfreeze(stateDir); console.log('learning: unfrozen'); break;
  case '--reset': {
    try { const archived = store.reset(stateDir, args[1] || ''); console.log(`reset ${args[1] || 'all'}${archived ? ` (old file kept as ${archived})` : ''}`); } catch (e) { usage(e.message); }
    break;
  }
  case '--ack': if (!args[1]) usage('name the parameter, e.g. durations.build|opus'); store.acknowledge(stateDir, args[1]); console.log(`acknowledged ${args[1]}`); break;
  case '--ignore': case '--unignore': {
    try { console.log(JSON.stringify(cmd === '--ignore' ? ignoreList.addIgnore(stateDir, args[1], args[2] || '') : ignoreList.removeIgnore(stateDir, args[1]), null, 2)); } catch (e) { usage(e.message); }
    break;
  }
  case '--ignored': console.log(JSON.stringify(ignoreList.readIgnore(stateDir), null, 2)); break;
  default: usage(`unknown command ${cmd}`);
}
