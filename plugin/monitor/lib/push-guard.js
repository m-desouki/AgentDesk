// Rules of the push guard (TASK-532): nothing is published without the owner's own word in the same turn. Used by the prompt hook
// (hooks/session-guard.js, which writes the ledger), by hooks/guard-push.js (PreToolUse, Bash) and by tests. The ledger and the setting
// are read in lib/push-approval.js, which the pre-push git hook carries too.
//
// What it guards: `git push` to a remote that is not a folder of this computer, `gh pr merge`, `gh pr create`, `gh release` (create,
// upload, edit, delete) and `npm|pnpm|yarn publish`. Not: --dry-run (git push -n too), `git stash push`, `gh release list|view|download`,
// a push to a local folder. The words are read as guard-branch.js reads git: the text of the command, so it guards against mistakes; it
// is not a security boundary.
//
// What approves it: the session's last prompt was typed by the owner and, in their own words, names the action (a branch, tag or PR
// name counts only beside such a word, for that action). The owner writes short Arabic or English and no magic word is asked for (the
// words: lib/push-words.js); in doubt nothing counts. Never the owner's: system reminders, cron and wake-up prompts, agent and other
// sessions' messages, task notifications (which leave the go-ahead before them), command output and a pasted block (only what is around
// it counts). The prompt text itself is never stored: only the kinds and the branch-like words it names, as hashes.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { isOwnerPrompt } = require('./finished-since');
const { simpleCommands, wordsOf, programWords } = require('./gate-command');
const { gitCalls, substitutions } = require('./checkout-guard');
const { homeOf, writeOwn } = require('./session-binding');
const approval = require('./push-approval');
const { approvalIn, ASK_EXAMPLE } = require('./push-words');

const MAX_NAMES = 20;
const KEEP_MS = 30 * 24 * 3600 * 1000;

// ---- the prompt ------------------------------------------------------------------------------------------------------------------------

const REMINDERS = /<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder>/g;
const PASTED = /<pasted_content\b[^>]*>[\s\S]*?<\/pasted_content>|\[Pasted text #\d+[^\]]*\]|\[Image #\d+\]/g;
// Prompts that the harness or a schedule sends, beyond those lib/finished-since.js already knows.
const NOT_TYPED = /^\s*(?:<<autonomous-loop|<scheduled-task\b|<cron\b|\[Scheduled|Background \(from the session that started this one\)|<command-message>|Start the coordinator monitor of the project)/;
// What the harness may say about where a prompt came from (the transcript has origin, promptSource and hostSaysNotTyped): a prompt it marks
// as not typed by a human is not the owner's, whatever its text.
const markedNotTyped = (event) => {
  const origin = event.origin && typeof event.origin === 'object' ? event.origin.kind : event.origin;
  const turn = event.turn_origin || event.turnOrigin;
  return (origin !== undefined && origin !== 'human') || (turn !== undefined && turn !== 'human')
    || event.host_says_not_typed === true || event.hostSaysNotTyped === true || ['system'].includes(event.prompt_source || event.promptSource);
};

// Output of commands the owner ran in the app (! commands, local slash commands), which the prompt carries: not their words.
const COMMAND_OUTPUT = /<(bash-stdout|bash-stderr|local-command-stdout|local-command-stderr)\b[^>]*>[\s\S]*?<\/\1>/g;
const AGENT_DONE = /^\s*<task-notification\b/;
// The owner's own words: without reminders, pasted blocks and command output.
const ownWords = (prompt) => String(prompt || '').replace(REMINDERS, ' ').replace(PASTED, ' ').replace(COMMAND_OUTPUT, ' ');

// A prompt that a program wrote: claude -p and the Agent SDK set CLAUDE_CODE_ENTRYPOINT to sdk-cli, sdk-ts, sdk-py (the desktop app: claude-desktop).
const fromProgram = (env) => /^sdk/i.test(String(env.CLAUDE_CODE_ENTRYPOINT || ''));

// { owner, kinds, names } of one prompt event: the actions and the branch, tag or PR names (lower case) its approving clauses hold
// (lib/push-words.js).
const readPrompt = (event, env = process.env) => {
  const prompt = String(event.prompt || '');
  const own = ownWords(prompt);
  const owner = isOwnerPrompt(prompt) && !NOT_TYPED.test(prompt.replace(REMINDERS, '')) && !markedNotTyped(event) && !fromProgram(env) && own.trim() !== '';
  if (!owner) return { owner, kinds: [], names: [] };
  const { kinds, names } = approvalIn(own);
  return { owner, kinds, names: names.slice(0, MAX_NAMES) };
};

// Writes the session's last prompt (UserPromptSubmit). Throws when it cannot: the caller logs it, and the guard then finds the prompt
// before, or none.
const notePrompt = (event, env = process.env, now = Date.now()) => {
  const session = String(event.session_id || '');
  if (!approval.SESSION_ID.test(session)) return null;
  const { owner, kinds, names } = readPrompt(event, env);
  // An agent that finishes reaches the session as a prompt (<task-notification>): it is nobody's word, and the owner's go-ahead given
  // before it (a publish word, then the build agent hands back, then the push) stays.
  if (!owner && AGENT_DONE.test(String(event.prompt || '').replace(REMINDERS, ''))) {
    const before = approval.lastPrompt(homeOf(env), session);
    if (before && before.owner) return null;
  }
  const promptId = typeof event.prompt_id === 'string' && event.prompt_id ? event.prompt_id.slice(0, 128) : `p-${now.toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
  // the names as hashes only: the ledger holds no words of the prompt
  const entry = { session, promptId, at: new Date(now).toISOString(), owner, kinds, nameHashes: kinds.flatMap((kind) => names.map((name) => approval.hashName(kind, name))) };
  const file = approval.ledgerFileIn(homeOf(env), session);
  writeOwn(file, entry);
  // the records of sessions without a prompt for 30 days go
  try {
    for (const name of fs.readdirSync(path.dirname(file))) {
      const other = path.join(path.dirname(file), name);
      if (/^[\w-]+\.json$/.test(name) && now - fs.lstatSync(other).mtimeMs > KEEP_MS) fs.rmSync(other, { force: true });
    }
  } catch { /* kept until the next prompt */ }
  return entry;
};

// ---- the command -----------------------------------------------------------------------------------------------------------------------

const git = (dir, ...words) => execFileSync('git', ['-C', dir, ...words], { encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const orEmpty = (read) => { try { return read(); } catch { return ''; } };
const plainOf = (words, withValue = []) => words.filter((word, at) => !word.startsWith('-') && !withValue.includes(words[at - 1]));
const unquote = (word) => word.replace(/^['"]|['"]$/g, '');

// --force-with-lease takes its value only after = (one word)
const PUSH_WITH_VALUE = ['-o', '--push-option', '--repo', '--receive-pack', '--exec'];
// [{ kind, text, targets }] for one `git push`, or [] when it publishes nothing.
const pushOf = ({ rest, dir }) => {
  const args = rest.map(unquote);
  if (args.some((word) => word === '--dry-run' || /^-[ufqvdn]*n[ufqvdn]*$/.test(word))) return [];
  const words = plainOf(args, PUSH_WITH_VALUE);
  const known = !/[$`]/.test(dir) && fs.existsSync(dir);
  const current = known ? orEmpty(() => git(dir, 'symbolic-ref', '--short', '-q', 'HEAD')) : '';
  const remote = words[0] || (current && orEmpty(() => git(dir, 'config', '--get', `branch.${current}.pushRemote`))) || (current && orEmpty(() => git(dir, 'config', '--get', `branch.${current}.remote`))) || 'origin';
  const url = known ? orEmpty(() => git(dir, 'remote', 'get-url', '--push', remote)) : '';
  if (approval.isLocalRemote(url || remote)) return [];
  const refs = words.slice(1);
  const targets = refs.length ? refs.flatMap((ref) => ref.replace(/^\+/, '').split(':')).map((ref) => ref.replace(/^refs\/(?:heads|tags)\//, '')).map((ref) => (['HEAD', '@'].includes(ref) ? current : ref)) : [current];
  return [{ kind: 'push', text: `git push ${args.join(' ')}`.trim(), targets: [...new Set(targets.filter(Boolean))] }];
};

const GH_RELEASE_WRITES = new Set(['create', 'upload', 'edit', 'delete', 'delete-asset']);
// [{ kind, text, targets }] for gh, npm, pnpm and yarn words.
const otherOf = (words, dir) => {
  const [program, ...args] = words.map(unquote);
  const name = path.basename(program || '');
  if (name === 'gh') {
    const [group, verb, ...rest] = plainOf(args, ['-R', '--repo', '-t', '--title', '-b', '--body', '-B', '--base', '-H', '--head']);
    const text = `gh ${args.join(' ')}`;
    if (group === 'pr' && verb === 'merge') return [{ kind: 'merge', text, targets: rest }];
    if (group === 'pr' && verb === 'create') {
      const headAt = args.findIndex((word) => word === '--head' || word === '-H');
      const joined = args.find((word) => word.startsWith('--head='));
      const head = headAt >= 0 ? args[headAt + 1] : joined ? joined.slice('--head='.length) : '';
      const current = !/[$`]/.test(dir) && fs.existsSync(dir) ? orEmpty(() => git(dir, 'symbolic-ref', '--short', '-q', 'HEAD')) : '';
      return [{ kind: 'pr', text, targets: [head || current].filter(Boolean) }];
    }
    if (group === 'release' && GH_RELEASE_WRITES.has(verb)) return [{ kind: 'release', text, targets: rest.slice(0, 1) }];
    return [];
  }
  if (['npm', 'pnpm', 'yarn'].includes(name) && plainOf(args)[0] === 'publish' && !args.includes('--dry-run')) return [{ kind: 'publish', text: `${name} ${args.join(' ')}`, targets: [] }];
  return [];
};

const otherCalls = (command, depth = 0) => {
  const inner = depth < 6 ? substitutions(command).flatMap(({ body }) => otherCalls(body, depth + 1)) : [];
  return [...inner, ...simpleCommands(command).map((segment) => programWords(wordsOf(segment))).filter((words) => words.length)];
};

// Every publishing action of a Bash command: [{ kind, text, targets }].
const actionsIn = (command, cwd) => {
  const text = String(command || '');
  if (!/push|publish|gh\b/.test(text)) return [];
  const pushes = /push/.test(text) ? gitCalls(text, cwd).filter((call) => call.subcommand === 'push').flatMap(pushOf) : [];
  const all = [...pushes, ...otherCalls(text).flatMap((words) => otherOf(words, cwd))];
  return all.filter((action, at) => all.findIndex((other) => other.kind === action.kind && other.text === action.text) === at); // `sh -c "..."` is read twice

};

// ---- the verdict -----------------------------------------------------------------------------------------------------------------------

// { mode, actions, missing, entry }: missing are the actions the session's last prompt does not approve.
const judge = ({ command, cwd, session, root, env = process.env }) => {
  const home = homeOf(env);
  const mode = approval.modeIn(home, root);
  if (mode === 'off') return { mode, actions: [], missing: [], entry: null };
  const actions = actionsIn(command, cwd);
  if (!actions.length) return { mode, actions, missing: [], entry: null };
  const entry = approval.lastPrompt(home, session);
  return { mode, actions, missing: actions.filter((action) => !approval.approves(entry, action.kind, action.targets)), entry };
};

const shortText = (text) => (text.length > 120 ? `${text.slice(0, 117)}...` : text);
const whyNot = (entry) => (!entry ? 'no message of the owner is on record for this session'
  : !entry.owner ? 'the last message of this turn was not typed by the owner (a reminder, a schedule, an agent or a pasted block)'
    : 'the owner\'s last message does not name this action');
const ASK = `Ask the owner in chat for a typed go-ahead that names the action (for example ${ASK_EXAMPLE}), then run it again in that turn.`;

const warnText = ({ missing, entry }) => `Warning from the AgentDesk push guard (warn mode, nothing was refused): ${missing.map((action) => `\`${shortText(action.text)}\``).join(', ')} publishes, and ${whyNot(entry)}. Once blocking is switched on on the page this is refused. ${ASK}`;
const denyText = ({ missing, entry }) => `Refused by the AgentDesk push guard: ${missing.map((action) => `\`${shortText(action.text)}\``).join(', ')} publishes, and ${whyNot(entry)}. ${ASK} The guard is switched on the page (gear, "Push guard").`;
const logLine = ({ mode, missing, entry }, { session, agent = '', at = new Date() }) => `${at.toISOString()} push-guard ${mode === 'block' ? 'refused' : 'would refuse'}: ${missing.map((action) => action.text).join(' ; ').slice(0, 300)} | session ${session || '-'}${agent ? ` agent ${agent}` : ''} | prompt ${entry ? `${entry.promptId} owner=${entry.owner} kinds=${entry.kinds.join(',') || '-'}` : 'none'}\n`;

module.exports = { readPrompt, notePrompt, actionsIn, judge, warnText, denyText, logLine };
