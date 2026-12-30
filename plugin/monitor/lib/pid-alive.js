// Is this pid a running process? The one answer for every place that asks. No dependencies beyond fs: the hooks load this.
//
// A signal 0 also succeeds on a zombie, a process that has ended and that its parent has not collected yet. In a container
// without an init process an orphan stays one for as long as the container runs, so whoever waited for it to end waited for
// ever. Linux says so in /proc/<pid>/stat. Elsewhere, and when /proc cannot be read, the signal's answer stands.
const fs = require('fs');

// The state letter in the text of /proc/<pid>/stat: `pid (name) S ppid …`, '' when it is not that. The name is whatever the
// process calls itself and can hold spaces, brackets and line breaks; nothing after it can hold a `)`.
const stateInStat = (text) => {
  const end = text.lastIndexOf(')');
  const found = end < 0 ? null : /^ (\S) /.exec(text.slice(end + 1));
  return found ? found[1] : '';
};

// Ended but not collected: Z (zombie) or X (dead). A /proc that was mounted for another pid namespace numbers other
// processes (its `self` is not our pid), so it is not believed.
const hasEnded = (pid, { platform = process.platform, read = fs.readFileSync, readlink = fs.readlinkSync } = {}) => {
  if (platform !== 'linux') return false;
  try {
    const state = stateInStat(read(`/proc/${pid}/stat`, 'utf8'));
    return (state === 'Z' || state === 'X') && readlink('/proc/self') === String(process.pid);
  } catch { return false; }
};

// EPERM: the process exists and is somebody else's. Only a positive whole number names one process: kill(0) and kill(-n) reach a whole group
// and succeed, so a damaged record with pid 0 would hold what it claims until its age limit.
const pidAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); } catch (e) { if (e.code !== 'EPERM') return false; }
  return !hasEnded(pid);
};

module.exports = { pidAlive, hasEnded, stateInStat };
