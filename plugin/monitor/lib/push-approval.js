// The owner-prompt ledger of the push guard (TASK-532), as both of its readers need it: hooks/guard-push.js (PreToolUse, Bash) and the
// pre-push git hook (git-hooks/pre-push), which carries a copy of this file in its text (`agentdesk guard install`). So: no require but
// node's own.
//   <home>/owner-prompts/<session id>.json   { session, promptId, at, owner, kinds, nameHashes }: the LAST prompt of that session, written by
//                                            the prompt hook (lib/push-guard.js notePrompt). A turn is the time up to the next prompt,
//                                            so a cron or wake-up prompt after the owner's replaces it, and nothing it says is the owner's.
//     owner   the owner typed it (not a reminder, a cron or wake-up prompt, an agent message or a pasted block alone)
//     kinds   the actions it names in the owner's own words: push, pr, merge, release, publish
//     nameHashes  hashes of the branch, tag and PR names its approving clauses hold (ci/batch-2026-12-27, task-485-draft, 12), in any
//             letter case, each one beside an action word of its clause. The names themselves are not kept.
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
    kinds: Array.isArray(entry.kinds) ? entry.kinds.filter((kind) => KINDS.includes(kind)) : [],
    nameHashes: Array.isArray(entry.nameHashes) ? entry.nameHashes.filter((name) => typeof name === "string") : [] };
};

// A name with the action it was named for, as the ledger keeps it: lower case, without "#" or the "v" of a version (v1.8.0 is 1.8.0), hashed.
const hashName = (kind, name) => crypto.createHash("sha256")
  .update(`${kind}:${String(name).replace(/^#/, "").replace(/^v(?=\d)/i, "").toLowerCase()}`).digest("hex").slice(0, 32);

// Whether that prompt approves an action of this kind on these targets (branch names, a release tag): the owner wrote it, and it names
// the action, or one of the targets for this action.
const approves = (entry, kind, targets = []) => !!entry && entry.owner
  && (entry.kinds.includes(kind) || targets.some((target) => target && entry.nameHashes.includes(hashName(kind, target))));

// A remote that is a folder of this computer: a push there publishes nothing.
const isLocalRemote = (url) => /^(?:\/|\.{1,2}(?:\/|$)|~\/|file:)/.test(String(url || "")) || /^[A-Za-z]:[\\/]/.test(String(url || ""));

// The account's ~/.agentdesk, or AGENTDESK_HOME when that is a full path outside the project (tests, unusual setups). The plugin side
// uses lib/session-binding.js homeOf, which applies the same rule more strictly.
const homeFor = (env, root) => {
  const named = env.AGENTDESK_HOME;
  const own = () => { try { return os.userInfo().homedir; } catch { return os.homedir(); } };
  if (named && path.isAbsolute(named)) {
    const project = realPath(root || "/");
    const place = realPath(named);
    if (project === path.parse(project).root || !(place === project || place.startsWith(project + path.sep))) return named;
  }
  return path.join(own(), ".agentdesk");
};

module.exports = { hashName, KINDS, MODES, DEFAULT_MODE, SESSION_ID, settingsFileIn, ledgerFileIn, modeIn, lastPrompt, approves, isLocalRemote, homeFor, readOwnJson };
