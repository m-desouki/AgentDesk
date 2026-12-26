// `claude plugin validate plugin`, which scripts/test.js runs before a whole test run, so the gate runs it too.
// It needs no sign-in and is never given one: the command gets a scratch HOME and CLAUDE_CONFIG_DIR and only the variables
// below, so no API key or token of the shell reaches it. Without `claude` on PATH one line says so and nothing fails.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const TIME_LIMIT_MS = 120000;
const KEPT = ['PATH', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'LANG'];
const NAME = 'claude plugin validate plugin';

const scratchEnv = (env, scratch) => ({
  ...Object.fromEntries(KEPT.filter((key) => env[key] !== undefined).map((key) => [key, env[key]])),
  HOME: scratch,
  USERPROFILE: scratch,
  CLAUDE_CONFIG_DIR: path.join(scratch, 'config'),
  DISABLE_AUTOUPDATER: '1',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
});

// the exit code for the run: 0 when the plugin is valid or there is no `claude` here
const main = (root, env = process.env) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-validate-'));
  try {
    const out = spawnSync('claude', ['plugin', 'validate', 'plugin'], {
      cwd: root, env: scratchEnv(env, scratch), stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: TIME_LIMIT_MS, maxBuffer: 16 * 1024 * 1024,
    });
    if (out.error?.code === 'ENOENT') { console.log(`${NAME}: skipped, claude is not on PATH`); return 0; }
    if (out.status === 0) { console.log(`${NAME}: passed`); return 0; }
    process.stdout.write(`${out.stdout || ''}${out.stderr || ''}`);
    console.error(`${NAME}: failed (${out.error?.message || out.signal || `exit ${out.status}`})`);
    return out.status || 1;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
};

module.exports = { main };
