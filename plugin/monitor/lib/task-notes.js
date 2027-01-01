// The results of background work that Claude Code hands to the session: <task-notification> blocks, one per background task. They reach the
// UserPromptSubmit hook in `prompt`. A block of an agent holds the agent's report in <result>, and a report can quote anything, another
// block too. So only what a block says of itself is read, its first id and status, and nothing between the first <result> and the last
// </result>: a job's block between two reports in one prompt cannot be told from a quoted one, so it is not taken. No dependencies.
const BLOCK = '<task-notification>';
const REMINDERS = /^(?:\s*<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder>)*\s*/;

const partsOutsideReports = (text) => {
  const from = text.indexOf('<result>');
  if (from < 0) return [text];
  const to = text.lastIndexOf('</result>');
  return [text.slice(0, from), ...(to > from ? [text.slice(to)] : [])];
};
// What the summary says after the job's own description, which is in quotes and can speak of an exit code too: the last code named there.
const exitCodeOf = (own) => {
  const summary = (/<summary>([\s\S]*?)<\/summary>/.exec(own) || [])[1];
  const said = summary === undefined ? own.slice(own.indexOf('</status>')) : summary.slice(summary.lastIndexOf('"') + 1);
  const codes = [...said.matchAll(/\bexit code (-?\d+)/g)];
  return codes.length ? Number(codes[codes.length - 1][1]) : null;
};
const noteOf = (block) => {
  const own = block.split('</task-notification>')[0];
  const taskId = (/<task-id>([\w-]+)<\/task-id>/.exec(own) || [])[1];
  const status = (/<status>(\w+)<\/status>/.exec(own) || [])[1];
  // the job's own description, between the summary's first and last quote (TASK-703: the button watcher's exit is told by it as a fallback)
  const summary = (/<summary>([\s\S]*?)<\/summary>/.exec(own) || [])[1] || '';
  const description = summary.includes('"') ? summary.slice(summary.indexOf('"') + 1, summary.lastIndexOf('"')) : '';
  // shell: a background shell command's block ("Background command …"), not an agent's or a workflow's
  const shell = /^\s*Background command\b/.test(summary);
  return taskId && status ? { taskId, status, exitCode: exitCodeOf(own), description, shell } : null;
};

// task id -> { taskId, status, exitCode, description, shell }; the last one of a task wins. Empty for a text that is not itself such a
// report: a message that quotes one is not one.
const taskNotifications = (text) => {
  const said = String(text || '').replace(REMINDERS, '');
  if (!said.startsWith(BLOCK) && !said.startsWith('[SYSTEM NOTIFICATION')) return new Map();
  const notes = partsOutsideReports(said).flatMap((part) => part.split(BLOCK).slice(1)).map(noteOf).filter(Boolean);
  return new Map(notes.map((note) => [note.taskId, note]));
};

module.exports = { taskNotifications };
