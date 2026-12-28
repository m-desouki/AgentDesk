// The environment variables a user sets. Each is read under its AGENTDESK_ name first; the name it had before still works.
// No dependencies.
const OLD_NAMES = {
  AGENTDESK_CONFIG: 'MONITOR_CONFIG',
  // names a folder nothing reads any more: `usage` says so. The name stays until 2.0.0
  AGENTDESK_TRANSCRIPTS_DIR: 'MONITOR_TRANSCRIPTS_DIR',
  ...Object.fromEntries(['LANE', 'NO_CACHE', 'TIMEOUT_S', 'LOCK_WAIT_S', 'BROWSER_WAIT_S', 'NO_PREFLIGHT', 'LOAD_MAX', 'LOAD_WAIT_S', 'LOAD_POLL_S', 'NO_CAFFEINATE', 'BACKGROUND_QOS']
    .map((name) => [`AGENTDESK_GATE_${name}`, `VERIFY_${name}`])),
};

// name: the AGENTDESK_ one. An empty value under it counts as unset.
const envValue = (name, env = process.env) => env[name] || env[OLD_NAMES[name]];
// The name the value came from, for a message about it.
const envName = (name, env = process.env) => (!env[name] && env[OLD_NAMES[name]] !== undefined ? OLD_NAMES[name] : name);

// The names that point AgentDesk at a project or at a state folder: the config file (and its old name), the replay instance's state,
// the old transcripts folder, and Claude Code's project folder (a hook's fallback). A gate's lane and `npm test` drop them all: the code
// under test must find the project it is run in, never the one whose monitor started the gate. Left in, AGENTDESK_CONFIG of the auto
// gate reached test/linux.test.js and its `control.js stop` stopped the owner's real monitor without a word (TASK-599).
// AGENTDESK_HOME stays: it names the account's folder (machine lock, sessions), not a project. scripts/test.js keeps a copy of this list.
const PROJECT_POINTERS = ['AGENTDESK_CONFIG', 'MONITOR_CONFIG', 'MONITOR_STATE_DIR', 'MONITOR_REPLAY', 'AGENTDESK_TRANSCRIPTS_DIR', 'MONITOR_TRANSCRIPTS_DIR', 'CLAUDE_PROJECT_DIR'];
const withoutProjectPointers = (env = process.env) => Object.fromEntries(Object.entries(env).filter(([name]) => !PROJECT_POINTERS.includes(name)));

module.exports = { OLD_NAMES, envValue, envName, PROJECT_POINTERS, withoutProjectPointers };
