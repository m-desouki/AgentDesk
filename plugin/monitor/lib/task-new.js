// `task new "title" [options of backlog task create]`: creates a backlog task. Where .claude/monitor.json sets "taskCap.open", only while
// fewer tasks are open than that; then hooks/guard-task.js sends a direct `backlog task create` here.
// The count and the lock are in lib/task-cap.js.
const { spawnSync } = require('child_process');
const { cliCommand } = require('./cli-command');
const { underTaskCap } = require('./task-cap');
const { endOnRefusal } = require('./state-file');

// A command of its own, never run by the server: what it says goes to its caller, not through console.error, whose lines the server log
// labels (test/diagnostics.test.js).
const say = (text) => process.stderr.write(`${text}\n`);

// Exit codes: 0 created, 1 refused by the cap or not created, 2 wrong arguments or config.
const main = () => {
  endOnRefusal('task');
  const [verb, title = '', ...options] = process.argv.slice(2);
  // a title that starts with a dash would be read as an option by the backlog CLI
  if (verb !== 'new' || !title.trim() || title.startsWith('-')) { say(`usage: ${cliCommand('task new "title" [-d "description"] [other options of backlog task create]')}`); process.exit(2); }
  const config = require('./config').loadConfigOrExit('task');
  process.exitCode = underTaskCap(config, (full) => {
    if (full) {
      say(`task: refused, ${full}. Finish or close one first; an idea for later goes to a draft: backlog draft create "title"`);
      return 1;
    }
    const { status, error } = spawnSync('backlog', ['task', 'create', title, ...options], { cwd: config.repo, stdio: 'inherit', windowsHide: true });
    if (error) say(error.code === 'ENOENT' ? 'task: the `backlog` CLI is not installed; tasks live in the project backlog' : `task: backlog could not be started: ${error.message}`);
    return status === 0 ? 0 : 1;
  });
};

main();
