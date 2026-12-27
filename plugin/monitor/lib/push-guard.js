// Rules of the push guard (TASK-532): nothing is published without the owner's own word in the same turn. Used by the prompt hook
// (hooks/session-guard.js, which writes the ledger), by hooks/guard-push.js (PreToolUse, Bash) and by tests. The ledger and the setting
// are read in lib/push-approval.js, which the pre-push git hook carries too.
//
// What it guards: `git push` to a remote that is not a folder of this computer, `gh pr merge`, `gh pr create`, `gh release` (create,
// upload, edit, delete) and `npm|pnpm|yarn publish`. Not: --dry-run (git push -n too), `git stash push`, `gh release list|view|download`,
// a push to a local folder. The words are read as guard-branch.js reads git: the text of the command, so it guards against mistakes; it
// is not a security boundary.
//
// What approves it: the session's last prompt was typed by the owner and, in their own words, names the action or the branch, tag or PR it
// acts on. The owner writes short Arabic or English and no magic word is asked for: «انشر ci/batch-2026-12-27 وافتح طلب الدمج المسودة»
// approves the push of that branch and the draft PR; «ادمج» a merge; «push it» a push. A word under a negation («لا تنشر», «متنشرش»,
// "don't push") does not count. Never the owner's: system reminders, cron and wake-up prompts, agent and other sessions' messages, task
// notifications, and a pasted block (only what is around it counts). The prompt text itself is never stored: only the kinds and the
// branch-like words it names.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { isOwnerPrompt } = require('./finished-since');
const { simpleCommands, wordsOf, programWords } = require('./gate-command');
const { gitCalls, substitutions } = require('./checkout-guard');
const { homeOf, writeOwn } = require('./session-binding');
const approval = require('./push-approval');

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

// The owner's own words: without reminders and pasted blocks, one form for Arabic letters (no marks, one alef), lower case.
const ownWords = (prompt) => String(prompt || '').replace(REMINDERS, ' ').replace(PASTED, ' ')
  .replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').toLowerCase();

// The stems of each kind, matched inside a word (Arabic takes prefixes and suffixes: انشر، ينشر، النشر، ارفعه، ادمجها).
const STEMS = [
  // publish: also a push, a PR, a release and an npm publish
  { kinds: ['push', 'pr', 'release', 'publish'], test: /نشر|^publish/ },
  { kinds: ['push', 'pr'], test: /رفع|^push|^upload/ },
  { kinds: ['pr', 'push'], test: /^pr$|^prs$|^pull-request/ },
  { kinds: ['merge'], test: /دمج|^merge/ },
  { kinds: ['release'], test: /اصدار|اصدر|^release|ريليز/ },
  { kinds: ['publish'], test: /^npm$/ },
];
// «طلب الدمج» and "pull/merge request" are a PR, not a merge.
const PR_PHRASE = /طلب\s+(?:ال)?دمج|(?:pull|merge)\s+request/g;
const NEGATIONS = new Set(['لا', 'ما', 'مش', 'بلاش', 'بدون', 'متنساش', 'don\'t', 'dont', 'do not', 'not', 'never', 'no', 'without']);
// Egyptian negation wraps the verb: متنشرش، مترفعش، متدمجهاش.
const isWrappedNegation = (word) => /^م.+ش$/.test(word) && word.length > 3;

const kindsIn = (text) => {
  const kinds = new Set();
  const plain = text.replace(PR_PHRASE, ' pull-request ').replace(/do not/g, 'don\'t');
  const words = plain.split(/[\s،,.!?؟:;()"«»]+/).filter(Boolean);
  words.forEach((word, at) => {
    if (NEGATIONS.has(words[at - 1]) || isWrappedNegation(word)) return;
    const bare = word.replace(/^(?:و|ف)(?=.{3})/, ''); // «وافتح»، «فانشر»
    for (const { kinds: found, test } of STEMS) if (test.test(bare) || test.test(word)) found.forEach((kind) => kinds.add(kind));
  });
  return [...kinds].sort();
};

// Branch-like words: ci/batch-2026-12-27, task-485-draft, v1.9.0, #12 (a PR). As written: a match is exact.
const namesIn = (prompt) => {
  const text = String(prompt || '').replace(REMINDERS, ' ').replace(PASTED, ' ');
  const found = text.match(/#?[A-Za-z0-9][\w./-]*[\w]/g) || [];
  return [...new Set(found.filter((word) => word.length <= 100 && /[/.\-#]|\d/.test(word)).map((word) => word.replace(/^#/, '')))].slice(0, MAX_NAMES);
};

// { owner, kinds, names } of one prompt event.
const readPrompt = (event) => {
  const prompt = String(event.prompt || '');
  const own = ownWords(prompt);
  const owner = isOwnerPrompt(prompt) && !NOT_TYPED.test(prompt.replace(REMINDERS, '')) && !markedNotTyped(event) && own.trim() !== '';
  return { owner, kinds: owner ? kindsIn(own) : [], names: owner ? namesIn(prompt) : [] };
};

// Writes the session's last prompt (UserPromptSubmit). Throws when it cannot: the caller logs it, and the guard then finds the prompt
// before, or none.
const notePrompt = (event, env = process.env, now = Date.now()) => {
  const session = String(event.session_id || '');
  if (!approval.SESSION_ID.test(session)) return null;
  const { owner, kinds, names } = readPrompt(event);
  const promptId = typeof event.prompt_id === 'string' && event.prompt_id ? event.prompt_id.slice(0, 128) : `p-${now.toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
  const entry = { session, promptId, at: new Date(now).toISOString(), owner, kinds, names };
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

const PUSH_WITH_VALUE = ['-o', '--push-option', '--repo', '--receive-pack', '--exec', '--force-with-lease'];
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
      const head = args[args.findIndex((word) => word === '--head' || word === '-H') + 1];
      const current = !/[$`]/.test(dir) && fs.existsSync(dir) ? orEmpty(() => git(dir, 'symbolic-ref', '--short', '-q', 'HEAD')) : '';
      return [{ kind: 'pr', text, targets: [head && args.includes(head) ? head : current].filter(Boolean) }];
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
    : 'the owner\'s last message does not name this action or its branch');
const ASK = 'Ask the owner in chat for a typed go-ahead that names the action or the branch (for example «انشر <branch>» or "push <branch>"), then run it again in that turn.';

const warnText = ({ missing, entry }) => `Warning from the AgentDesk push guard (warn mode, nothing was refused): ${missing.map((action) => `\`${shortText(action.text)}\``).join(', ')} publishes, and ${whyNot(entry)}. Once blocking is switched on on the page this is refused. ${ASK}`;
const denyText = ({ missing, entry }) => `Refused by the AgentDesk push guard: ${missing.map((action) => `\`${shortText(action.text)}\``).join(', ')} publishes, and ${whyNot(entry)}. ${ASK} The guard is switched on the page (gear, "Push guard").`;
const logLine = ({ mode, missing, entry }, { session, agent = '', at = new Date() }) => `${at.toISOString()} push-guard ${mode === 'block' ? 'refused' : 'would refuse'}: ${missing.map((action) => action.text).join(' ; ').slice(0, 300)} | session ${session || '-'}${agent ? ` agent ${agent}` : ''} | prompt ${entry ? `${entry.promptId} owner=${entry.owner} kinds=${entry.kinds.join(',') || '-'}` : 'none'}\n`;

module.exports = { readPrompt, kindsIn, namesIn, notePrompt, actionsIn, judge, warnText, denyText, logLine };
