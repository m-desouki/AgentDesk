// Which background command really starts a MAIN gate (lib/gate-command.js). Previously any command that only mentioned
// "verify.js MAIN" (a pgrep, a grep of a log, an echo) became a "MAIN gate" row and a false gate line in the feed.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startsMainGate, startsDeploy } = require('../plugin/monitor/lib/gate-command');
const { jobOf } = require('../plugin/monitor/lib/background-jobs');

const STARTS = [
  'node monitor/verify.js MAIN',
  'node /repo/monitor/verify.js MAIN ../worktrees/deploy --events-only',
  'cd /repo && VERIFY_NO_CACHE=1 timeout 1800 node monitor/verify.js MAIN 2>&1 | tail -5',
  'caffeinate -i -s timeout -k 10 1800 node --max-old-space-size=4096 monitor/verify.js MAIN',
  'nohup env FOO=1 nice -n 5 node monitor/verify.js MAIN > log &',
  './monitor/verify.js MAIN',
  'agentdesk gate MAIN --events-only', // a shell function of that name, or the command before it left the PATH
  'node "/x/plugin/cli/agentdesk.js" gate MAIN',
  'cd /repo && node "/Users/dev/Application Support/plugin/cli/agentdesk.js" gate MAIN --events-only',
  'bash -lc "cd /repo && node monitor/verify.js MAIN"',
  'while sleep 60; do node monitor/verify.js MAIN; done',
];
const MENTIONS = [
  'pgrep -f "verify.js MAIN"',
  'pkill -f "monitor/verify.js MAIN"',
  'grep -n "verify.js MAIN" monitor/state/logs/MAIN.log',
  'echo "run node monitor/verify.js MAIN later"',
  'ps aux | grep "verify.js MAIN"',
  'node monitor/verify.js TASK-12',
  'node monitor/verify.js MAINTENANCE',
  'cat monitor/verify.js',
  'agentdesk gate TASK-3',
  'agentdesk status MAIN',
  'node "/x/plugin/cli/agentdesk.js" gate TASK-3',
  'cat /x/plugin/cli/agentdesk.js gate MAIN',
  'node build.js agentdesk gate MAIN',
];

test('a command that runs the MAIN gate is a MAIN gate start, through cd, env, timeout, caffeinate, pipes and sh -c', () => {
  for (const command of STARTS) assert.equal(startsMainGate(command), true, command);
});

test('a command that only mentions the MAIN gate is not a start', () => {
  for (const command of MENTIONS) assert.equal(startsMainGate(command), false, command);
});

test('jobOf: only a real MAIN gate start becomes a gate-main job', () => {
  assert.equal(jobOf('cd /repo && node monitor/verify.js MAIN', 'en').kind, 'gate-main');
  assert.equal(jobOf('agentdesk gate MAIN --events-only', 'en').kind, 'gate-main');
  for (const command of ['pgrep -f "verify.js MAIN"', 'grep "verify.js MAIN" log', 'until ! pgrep -f "verify.js MAIN"; do sleep 60; done']) assert.equal(jobOf(command, 'en'), null, command);
});

const DEPLOY_STARTS = [
  'npm run deploy -- deploy abc1234',
  'cd /repo/my-app && npm run deploy -- deploy abc1234 2>&1 | tail -20',
  'timeout 900 npm --prefix /repo run deploy',
  'node scripts/deploy/deploy.js deploy abc1234',
  'NODE_ENV=production node /repo/scripts/deploy/deploy.js deploy abc1234',
  './scripts/deploy-prod.sh',
  'bash scripts/deploy.sh',
  'bash -lc "npm run deploy -- deploy abc1234"',
  'agentdesk deploy-run abc1234',
  'cd myapp && PATH="/usr/bin:$PATH" npm run deploy -- deploy 1a2b3c4d5e',
];
const DEPLOY_MENTIONS = [
  'until ! pgrep -f "verify.js MAIN" && ! pgrep -f "npm run deploy"; do sleep 60; done',
  'pgrep -f "npm run deploy"',
  'grep -n "npm run deploy" monitor/state/logs/deploy.log',
  'echo "then npm run deploy -- deploy abc1234"',
  'cat scripts/deploy/deploy.js',
  'npm run deployment-check',
  'npm test',
];

test('a command that runs a deploy is a deploy start', () => {
  for (const command of DEPLOY_STARTS) assert.equal(startsDeploy(command), true, command);
});

test('a command that only mentions a deploy is not a start', () => {
  for (const command of DEPLOY_MENTIONS) assert.equal(startsDeploy(command), false, command);
});

test('jobOf: only a real deploy start becomes a deploy job, with its sha', () => {
  const job = jobOf('npm run deploy -- deploy abc1234', 'en');
  assert.equal(job.kind, 'deploy');
  assert.equal(job.sha, 'abc1234');
  assert.equal(jobOf('until ! pgrep -f "verify.js MAIN" && ! pgrep -f "npm run deploy"; do sleep 60; done', 'en'), null);
});

// TASK-676 (audit P4-F24, P4-F25)
test('a backslash outside quotes keeps the character after it; before a newline the word goes on', () => {
  for (const command of ['n\\pm run deploy', 'npm run \\deploy', 'npm run dep\\\nloy']) assert.equal(startsDeploy(command), true, command);
  assert.equal(startsDeploy('echo \\$\\(npm run deploy\\)'), false, 'escaped: no command');
});

test('a command inside $( ), backticks, a subshell or after bash -l -c is read as a command', () => {
  for (const command of ['out=$(npm run deploy 2>&1)', 'echo $(npm run deploy)', 'echo "done: $(npm run deploy)"', 'x=`npm run deploy`',
    'bash -l -c "cd x && npm run deploy"', 'bash -o pipefail -c "npm run deploy"', 'bash -eo pipefail -c "npm run deploy"', '(cd repo && npm run deploy)']) assert.equal(startsDeploy(command), true, command);
  for (const command of ['(cd repo && node plugin/monitor/verify.js MAIN)', 'log=$(node verify.js MAIN)']) assert.equal(startsMainGate(command), true, command);
  for (const command of ["echo '$(npm run deploy)'", 'echo "a (npm run deploy) note"', 'list=(deploy.sh other.sh)', 'echo "$(date) deploy.sh"',
    'n=$(grep -c "npm run deploy" log)', "cat <<'EOF'\n$(npm run deploy)\nEOF", 'git commit -m "$(cat <<\'EOF\'\nit\'s about npm run deploy\nEOF\n)"', 'ls # (npm run deploy)']) {
    assert.equal(startsDeploy(command), false, command);
  }
});

// Backslashes as bash reads them: a Windows path in double quotes stays whole (macOS guards read the same words)
test('a backslash is read as bash reads it, inside and outside double quotes', () => {
  const { simpleCommands, wordsOf } = require('../plugin/monitor/lib/gate-command');
  const words = (command) => simpleCommands(command).map(wordsOf);
  assert.deepEqual(words('git -C "C:\\Users\\x" merge t'), [['git', '-C', 'C:\\Users\\x', 'merge', 't']]);
  assert.deepEqual(words('cd "C:\\work\\a b" && git merge x'), [['cd', 'C:\\work\\a', 'b'], ['git', 'merge', 'x']]);
  assert.deepEqual(words('echo "a\\"b \\$HOME \\\\ c"'), [['echo', 'a"b', '$HOME', '\\', 'c']]);
  assert.deepEqual(words('cd C:\\work\\x && git merge y'), [['cd', 'C:workx'], ['git', 'merge', 'y']], 'unquoted: the backslash goes, the letter stays');
  assert.deepEqual(words('echo a\\;b; git push'), [['echo', 'a;b'], ['git', 'push']], 'an escaped ; splits nothing');
  assert.deepEqual(words('git merge \\\nx'), [['git', 'merge', 'x']], 'a line continuation');
  assert.deepEqual(words("echo 'C:\\x'"), [['echo', 'C:\\x']], 'single quotes keep everything');
});

test('an escaped blank stays in its word, a line continuation joins, and <<< is no heredoc', () => {
  const { simpleCommands, wordsOf } = require('../plugin/monitor/lib/gate-command');
  const words = (command) => simpleCommands(command).map(wordsOf);
  assert.deepEqual(words('X=a\\ b git push origin main'), [['X=a b', 'git', 'push', 'origin', 'main']]);
  assert.deepEqual(words('echo a\\ #b ; git merge x'), [['echo', 'a #b'], ['git', 'merge', 'x']], 'no comment after an escaped blank');
  assert.deepEqual(words('git\\ push origin main'), [['git push', 'origin', 'main']], 'one word, as bash runs it');
  assert.deepEqual(words('git push origin ma\\\nin'), [['git', 'push', 'origin', 'main']]);
  assert.deepEqual(words('g\\\nit merge x'), [['git', 'merge', 'x']]);
  assert.deepEqual(words('grep -c x <<<"$y"\ngit push origin main'), [['grep', '-c', 'x', '<<<$y'], ['git', 'push', 'origin', 'main']]);
});
