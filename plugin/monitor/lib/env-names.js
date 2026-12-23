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

module.exports = { OLD_NAMES, envValue, envName };
