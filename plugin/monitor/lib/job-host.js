// Where a background job runs, for the icon that stands in for the model badge on rows with no model.
// The agent record keeps no host field, so it is derived: deploy rows (deploy-<sha>), systemd-run jobs and any recorded
// command that goes through ssh/scp/rsync or names the server run on the server (Linux); every other job runs on this
// machine. `remoteHosts` (monitor.json) lists host names; a command that mentions one of them runs on the server too. A row that is not a job gets '' (the page keeps its dash).
const REMOTE_COMMAND = /\b(?:ssh|scp|sftp)\b|\brsync\b[^|;&]*\S+:\S|\bsystemd-run\b/;
const isJob = (a) => Boolean(a) && (a.kind === 'job' || /^(?:deploy|job)-/.test(String(a.id || '')));
const mentionsHost = (command, hosts) => hosts.some((h) => h && command.toLowerCase().includes(String(h).toLowerCase()));
const jobHost = (a, remoteHosts = []) => {
  if (!isJob(a)) return '';
  if (/^deploy-/.test(String(a.id || '')) || a.jobKind === 'deploy' || a.jobKind === 'systemd') return 'server';
  const command = String(a.command || '');
  return REMOTE_COMMAND.test(command) || mentionsHost(command, remoteHosts) ? 'server' : 'local';
};
module.exports = { jobHost, isJob };
