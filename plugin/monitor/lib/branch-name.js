// A value from a file (the config, a repository's refs) that is handed to git as a branch name. One that starts with "-" would be
// read as an option (`--output=<file>` makes `git log` write that file), so it must be a name git itself would accept for a
// branch: the rules of `git check-ref-format --branch`. No dependencies.
const FORBIDDEN = /[\x00-\x20\x7f~^:?*[\\]|\.\.|@\{|\/\/|^[-/]|[/.]$|(?:^|\/)\.|\.lock(?:\/|$)/;
const isBranchName = (name) => typeof name === 'string' && name !== '' && name !== '@' && !FORBIDDEN.test(name);

module.exports = { isBranchName };
