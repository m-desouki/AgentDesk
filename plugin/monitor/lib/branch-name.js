// A value from a file (the config, a repository's refs) that is handed to git as a branch name. One that starts with "-" would be
// read as an option (`--output=<file>` makes `git log` write that file), so it must be a name git itself would accept for a
// branch: the rules of `git check-ref-format --branch`. No dependencies.
const FORBIDDEN = /[\x00-\x20\x7f~^:?*[\\]|\.\.|@\{|\/\/|^[-/]|[/.]$|(?:^|\/)\.|\.lock(?:\/|$)/;
const isBranchName = (name) => typeof name === 'string' && name !== '' && name !== '@' && !FORBIDDEN.test(name);

// "protectedBranches" of a parsed monitor.json -> the short names, ["main"] when it is not set. One parse for `agentdesk merge` and for
// the git guard (`guard install` writes this file's text into the hook). An empty list would protect nothing, and "refs/heads/main"
// would name the branch refs/heads/refs/heads/main: both are refused, like anything that is not a branch name.
const protectedBranchesIn = (raw) => {
  const names = raw.protectedBranches === undefined ? ['main'] : raw.protectedBranches;
  const usable = (name) => isBranchName(name) && !/^(?:refs|heads)\//i.test(name);
  if (!Array.isArray(names) || !names.length || !names.every(usable)) throw new Error('"protectedBranches" must be a list of one or more names of git branches, such as "main" (without refs/heads/)');
  return names;
};

module.exports = { isBranchName, protectedBranchesIn };
