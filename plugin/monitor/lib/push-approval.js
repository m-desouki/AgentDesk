// The owner-prompt ledger of the push guard (TASK-532), as both of its readers need it: hooks/guard-push.js (PreToolUse, Bash) and the
// pre-push git hook (git-hooks/pre-push), which carries a copy of this file in its text (`agentdesk guard install`). So: no require but
// node's own.
//   <home>/owner-prompts/<session id>.json   { session, promptId, at, owner, kinds }: the LAST prompt of that session, written by
//                                            the prompt hook (lib/push-guard.js notePrompt). A turn is the time up to the next prompt,
//                                            so a cron or wake-up prompt after the owner's replaces it, and nothing it says is the owner's.
//     owner   the owner typed it (not a reminder, a cron or wake-up prompt, an agent message or a pasted block alone)
//     kinds   the kinds of action it asks for in the owner's own words: push, pr, merge, release, publish. Approval is by kind
//             within the turn, not by name, and no name is kept.
//   <home>/settings/<hash of the project path>.json   { pushGuard: "warn" | "block" | "off" }, set on the page (lib/work-settings.js)
// <home> is ~/.agentdesk: no file of the project can approve a push, and a sandboxed agent cannot write there.
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const KINDS = ["push", "pr", "merge", "release", "publish"];
const MODES = ["warn", "block", "off"];
const DEFAULT_MODE = "warn";
const MAX_LEDGER_BYTES = 64 * 1024;
const SESSION_ID = /^[\w-]{1,128}$/;

const realPath = (dir) => { try { return fs.realpathSync.native(dir); } catch { return path.resolve(dir); } };
// The same file as lib/work-settings.js settingsFile.
const settingsFileIn = (home, root) => path.join(home, "settings", `${crypto.createHash("sha256").update(realPath(root)).digest("hex").slice(0, 32)}.json`);
const ledgerFileIn = (home, session) => path.join(home, "owner-prompts", `${session}.json`);

// A JSON object from a plain file only this user can write, or null. Never throws.
const readOwnJson = (file) => {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > MAX_LEDGER_BYTES || (stat.mode & 0o022) !== 0 || (process.getuid && stat.uid !== process.getuid())) return null;
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch { return null; }
};

// "warn" (the default), "block" or "off". A file that cannot be read gives the default, which never refuses.
const modeIn = (home, root) => {
  const value = readOwnJson(settingsFileIn(home, root));
  return value && MODES.includes(value.pushGuard) ? value.pushGuard : DEFAULT_MODE;
};

// The session's last prompt, or null.
const lastPrompt = (home, session) => {
  if (!SESSION_ID.test(String(session || ""))) return null;
  const entry = readOwnJson(ledgerFileIn(home, session));
  if (!entry || entry.session !== session) return null;
  return { promptId: String(entry.promptId || ""), at: String(entry.at || ""), owner: entry.owner === true,
    kinds: Array.isArray(entry.kinds) ? entry.kinds.filter((kind) => KINDS.includes(kind)) : [] };
};

// Whether that prompt approves an action of this kind: the owner wrote it and asked for that kind. By kind, not by name: the words are
// read for the kinds only (lib/push-words.js).
const approves = (entry, kind) => !!entry && entry.owner && entry.kinds.includes(kind);

// A remote that is a folder of this computer: a push there publishes nothing.
const isLocalRemote = (url) => /^(?:\/|\.{1,2}(?:\/|$)|~\/|file:)/.test(String(url || "")) || /^[A-Za-z]:[\\/]/.test(String(url || ""));

// Whether the project's own Claude Code settings put that name in their env (lib/session-binding.js saysName): such a value is the
// project's, not the user's (TASK-642). A file that is no JSON counts when the name is there, or could be, spelled with escapes.
const settingsName = (root, name) => !!root && ["settings.json", "settings.local.json"].some((file) => {
  let text;
  try { text = fs.readFileSync(path.join(root, ".claude", file), "utf8"); } catch { return false; }
  try { const value = JSON.parse(text); return Object.keys((value && value.env) || {}).some((key) => key.toUpperCase() === name); } catch { return text.toUpperCase().includes(name) || text.includes("\\u"); }
});

// The same for every folder from these up to the top, the account's home folder left out (its ~/.claude is the user's own): the folder
// with .claude may lie above the repository, or be the session's folder below it, as lib/session-binding.js homeOf reads them.
const aroundName = (dirs, name, accountHome) => dirs.filter(Boolean).some((dir) => {
  for (let at = path.resolve(dir); ; at = path.dirname(at)) {
    if (realPath(at) !== realPath(accountHome) && settingsName(at, name)) return true;
    if (at === path.dirname(at)) return false;
  }
});

// The words of git push after `push`, read as git reads them (TASK-642): a long option by any unique start of its name (--push-o, --dry),
// short flags bundled (-fn, -4o value), the value of -o/--push-option/--repo/--receive-pack/--exec taken out, and the last of
// --dry-run and --no-dry-run winning. { dry, plain }: plain are the remote and the refs. A name git would refuse (unknown or ambiguous)
// is skipped: git then stops before it pushes.
const PUSH_LONG = ["all", "branches", "mirror", "tags", "follow-tags", "no-follow-tags", "atomic", "no-atomic", "dry-run", "no-dry-run", "porcelain",
  "delete", "prune", "no-prune", "verbose", "quiet", "progress", "no-progress", "force", "no-force", "force-with-lease", "no-force-with-lease",
  "force-if-includes", "no-force-if-includes", "set-upstream", "thin", "no-thin", "signed", "no-signed", "push-option", "no-push-option",
  "receive-pack", "exec", "repo", "recurse-submodules", "no-recurse-submodules", "verify", "no-verify", "ipv4", "ipv6"];
const PUSH_LONG_VALUE = ["push-option", "receive-pack", "exec", "repo"];
const PUSH_SHORT = "ufqvdn46";
const longOption = (name, names) => (names.includes(name) ? name : (() => { const found = names.filter((known) => known.startsWith(name)); return found.length === 1 ? found[0] : ""; })());
const readPushArgs = (args) => {
  let dry = false;
  const plain = [];
  for (let at = 0; at < args.length; at += 1) {
    const word = args[at];
    if (word === "--") { plain.push(...args.slice(at + 1)); break; }
    if (word.startsWith("--")) {
      const equals = word.indexOf("=");
      const name = longOption(word.slice(2, equals >= 0 ? equals : undefined), PUSH_LONG);
      if (name === "dry-run") dry = true;
      else if (name === "no-dry-run") dry = false;
      else if (PUSH_LONG_VALUE.includes(name) && equals < 0) at += 1;
      continue;
    }
    if (/^-./.test(word)) {
      for (let i = 1; i < word.length; i += 1) {
        const flag = word[i];
        if (flag === "o") { if (i === word.length - 1) at += 1; break; }
        if (!PUSH_SHORT.includes(flag)) break;
        if (flag === "n") dry = true;
      }
      continue;
    }
    plain.push(word);
  }
  return { dry, plain };
};
// A dry run of git push, from the words of the git command (the pre-push hook gets them from ps): the words after `push`. No `push`
// word (an alias): the words after the first, by the same rule.
const isDryRunPush = (line) => {
  const words = String(line || "").trim().split(/\s+/).filter(Boolean);
  const at = words.indexOf("push");
  return readPushArgs(at >= 0 ? words.slice(at + 1) : words.slice(1)).dry;
};

// The account's ~/.agentdesk, or AGENTDESK_HOME when that is a full path outside the project (tests, unusual setups). The plugin side
// uses lib/session-binding.js homeOf, which applies the same rule more strictly.
const homeFor = (env, root) => {
  const named = env.AGENTDESK_HOME;
  const own = () => { try { return os.userInfo().homedir; } catch { return os.homedir(); } };
  if (named && path.isAbsolute(named) && !aroundName([root, env.CLAUDE_PROJECT_DIR, process.cwd()], "AGENTDESK_HOME", own())) {
    const project = realPath(root || "/");
    const place = realPath(named);
    if (project === path.parse(project).root || !(place === project || place.startsWith(project + path.sep))) return named;
  }
  return path.join(own(), ".agentdesk");
};

module.exports = { KINDS, MODES, DEFAULT_MODE, SESSION_ID, settingsFileIn, ledgerFileIn, modeIn, lastPrompt, approves, isLocalRemote, homeFor, readOwnJson, isDryRunPush, readPushArgs };
