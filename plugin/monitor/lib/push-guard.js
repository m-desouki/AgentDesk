// Rules of the push guard (TASK-532): nothing is published without the owner's own word in the same turn. Used by the prompt hook
// (hooks/session-guard.js, which writes the ledger), by hooks/guard-push.js (PreToolUse, Bash) and by tests. The ledger and the setting
// are read in lib/push-approval.js, which the pre-push git hook carries too.
//
// What it guards: `git push` to a remote that is not a folder of this computer, `gh pr merge`, `gh pr create`, `gh release` (create,
// upload, edit, delete), `gh repo create --push`, `gh api` writes to repos/… and GraphQL mutations, and `npm|pnpm|yarn publish` (`npm pub`). Not: --dry-run (git push -n too), `git stash push`, `gh release list|view|download`,
// a push to a local folder. The words are read as guard-branch.js reads git: the text of the command, so it guards against mistakes; it
// is not a security boundary.
//
// What approves it: the session's last prompt was typed by the owner and, in their own words, asks for that kind of action (push, pull
// request, merge, release, npm publish). Approval is by kind within the turn, not by name: a publish word with ci/batch allows a push of task-999 too.
// The owner writes short Arabic or English and no magic word is asked for (the words: lib/push-words.js); in doubt nothing counts. Never
// the owner's: system reminders, cron and wake-up prompts, agent and other sessions' messages, task notifications and agent hand-backs
// (which leave the go-ahead before them), command output and a pasted block (only what is around it counts). The prompt text itself is
// never stored: only the kinds it asks for.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { isOwnerPrompt, cutTagged } = require('./finished-since');
const { redact } = require('./redact');
const { quotedCommands, quotedWords, programWords } = require('./gate-command');
const { programPath } = require('./program-path');
const { gitCalls, substitutions } = require('./checkout-guard');
const { homeOf, writeOwn } = require('./session-binding');
const approval = require('./push-approval');
const { approvalIn, ASK_EXAMPLE } = require('./push-words');

const KEEP_MS = 30 * 24 * 3600 * 1000;

// ---- the prompt ------------------------------------------------------------------------------------------------------------------------

// Reminders and pasted blocks: an opening tag with an id ends at the closing tag with the same id (lib/finished-since.js cutTagged); a
// tag left without its other half makes the prompt not typed (TASK-642).
const PASTED_MARKS = /\[Pasted text #\d+[^\]]*\]|\[Image #\d+\]/g;
const withoutReminders = (prompt) => cutTagged(prompt, 'system-reminder');
const withoutBlocks = (prompt) => {
  let unpaired = false;
  let text = String(prompt || '');
  for (const tag of ['system-reminder', 'pasted_content', 'bash-input', 'bash-stdout', 'bash-stderr', 'local-command-stdout', 'local-command-stderr']) {
    const cut = cutTagged(text, tag);
    text = cut.text;
    unpaired = unpaired || cut.unpaired;
  }
  return { text: text.replace(PASTED_MARKS, ' '), unpaired };
};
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

// Commands the owner ran in the app (! commands: bash-input) and their output (and of local slash commands), which the prompt carries: not
// their words.
// They are cut out in withoutBlocks above, and a message that holds one approves nothing (readPrompt).
const COMMAND_BLOCK = /<\/?(?:bash-input|bash-stdout|bash-stderr|local-command-stdout|local-command-stderr)\b/;
// An agent that finished: a task notification, or a subagent's hand-back that reaches the session as another session's message.
const AGENT_DONE = /^\s*(?:<task-notification\b|Another Claude session sent a message:\s*<agent-message\b[^>]*>\s*\[Subagent hand-back\])/;
// The owner's own words: without reminders, pasted blocks and command output.
const ownWords = (prompt) => withoutBlocks(String(prompt || '')).text;

// A prompt that a program wrote: claude -p and the Agent SDK set CLAUDE_CODE_ENTRYPOINT to sdk-cli, sdk-ts, sdk-py (the desktop app: claude-desktop).
const fromProgram = (env) => /^sdk/i.test(String(env.CLAUDE_CODE_ENTRYPOINT || ''));

// { owner, kinds } of one prompt event: the kinds of action the owner's words ask for (lib/push-words.js).
const readPrompt = (event, env = process.env) => {
  const prompt = String(event.prompt || '');
  const own = ownWords(prompt);
  const owner = isOwnerPrompt(prompt) && !withoutBlocks(prompt).unpaired && !NOT_TYPED.test(withoutReminders(prompt).text) && !markedNotTyped(event) && !fromProgram(env) && own.trim() !== '';
  if (!owner) return { owner, kinds: [] };
  // a command the owner ran in the app and its output: those tags carry no id, so a closing tag inside the output cannot be told from the
  // real one, and the message approves nothing at all (TASK-642)
  if (COMMAND_BLOCK.test(prompt)) return { owner, kinds: [] };
  return { owner, kinds: approvalIn(own).kinds };
};

// Takes away the go-ahead on record: a non-owner entry over it, or no file when even that cannot be written.
const dropApproval = (file, session, now) => {
  try { writeOwn(file, { session, promptId: `p-failed-${now.toString(36)}`, at: new Date(now).toISOString(), owner: false, kinds: [] }); } catch {
    try { fs.rmSync(file, { force: true }); } catch { /* the guard then reads what is there */ }
  }
};

// Writes the session's last prompt (UserPromptSubmit). Throws when it cannot (the caller logs it); the go-ahead of the prompt before
// is taken away first, so a prompt that could not be read or recorded never leaves it standing.
const notePrompt = (event, env = process.env, now = Date.now()) => {
  const session = String(event.session_id || '');
  if (!approval.SESSION_ID.test(session)) return null;
  const file = approval.ledgerFileIn(homeOf(env), session);
  let read;
  try { read = readPrompt(event, env); } catch (error) { dropApproval(file, session, now); throw error; }
  const { owner, kinds } = read;
  // An agent that finishes reaches the session as a prompt (a task notification, a hand-back): it is nobody's word and adds no kind,
  // and the owner's go-ahead given before it (a publish word, then the build agent hands back, then the push) stays.
  // A prompt of system reminders only is the harness's too: it adds no kind and leaves the go-ahead ([Request interrupted does not).
  const bare = withoutReminders(String(event.prompt || '')).text;
  if (!owner && (AGENT_DONE.test(bare) || (bare.trim() === '' && /<system-reminder\b/.test(String(event.prompt || ''))))) {
    const before = approval.lastPrompt(homeOf(env), session);
    if (before && before.owner) return null;
  }
  const promptId = typeof event.prompt_id === 'string' && event.prompt_id ? event.prompt_id.slice(0, 128) : `p-${now.toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
  // no words of the prompt: whether the owner typed it and the kinds it asks for
  const entry = { session, promptId, at: new Date(now).toISOString(), owner, kinds };
  try { writeOwn(file, entry); } catch (error) { dropApproval(file, session, now); throw error; }
  // the records of sessions without a prompt for 30 days go
  try {
    for (const name of fs.readdirSync(path.dirname(file))) {
      const other = path.join(path.dirname(file), name);
      if (/^[\w-]+\.json$/.test(name) && now - fs.lstatSync(other).mtimeMs > KEEP_MS) fs.rmSync(other, { force: true });
    }
  } catch { /* kept until the next prompt */ }
  return entry;
};

// notePrompt for the prompt hook, before it reads the config: where a monitor's config file is found for the session (valid or not, or a
// binding that cannot be followed), or the session already has a ledger (its folder left the project). Elsewhere nothing is written.
const notePromptWhereGuarded = (event, env = process.env, now = Date.now()) => {
  let guarded = false;
  try {
    const session = String(event.session_id || '');
    guarded = approval.SESSION_ID.test(session) && fs.existsSync(approval.ledgerFileIn(homeOf(env), session));
    if (!guarded) guarded = !!require('./config').locateConfigFile({ cwd: event.cwd || process.cwd(), env, forHook: true, session: event.session_id }).file;
  } catch { guarded = true; }
  return guarded ? notePrompt(event, env, now) : null;
};

// ---- the command -----------------------------------------------------------------------------------------------------------------------

const git = (dir, ...words) => execFileSync(programPath('git'), ['-C', dir, ...words], { windowsHide: true, encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const orEmpty = (read) => { try { return read(); } catch { return ''; } };
const plainOf = (words, withValue = []) => words.filter((word, at) => !word.startsWith('-') && !withValue.includes(words[at - 1]));
const unquote = (word) => word.replace(/^['"]|['"]$/g, '');

// [{ kind, text, targets }] for one `git push`, or [] when it publishes nothing.
const pushOf = ({ rest, dir }) => {
  const args = rest.map(unquote);
  // read as git reads them: abbreviations, bundles, option values, the last of --dry-run / --no-dry-run (lib/push-approval.js, TASK-642)
  const { dry, plain: words } = approval.readPushArgs(args);
  if (dry) return [];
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
const GH_WITH_VALUE = ['-R', '--repo', '-t', '--title', '-b', '--body', '-B', '--base', '-H', '--head'];
const GH_REPO_CREATE_WITH_VALUE = ['-s', '--source', '-r', '--remote', '-d', '--description', '-h', '--homepage', '-g', '--gitignore', '-l', '--license', '-p', '--template', '-t', '--team'];

// The words of `gh api …` after `api`, read as gh reads them (TASK-642): short flags bundled (-iX PUT, -iXPUT), the last -X/--method
// winning, the fields (-f/-F/--field/--raw-field) and --input. { method, fields: [values], input, endpoint }.
const API_SHORT_VALUE = 'XHfFqtp';
const API_LONG_VALUE = { '--method': 'X', '--header': 'H', '--field': 'F', '--raw-field': 'f', '--jq': 'q', '--template': 't', '--preview': 'p', '--hostname': '', '--cache': '', '--input': 'input' };
const readApiArgs = (args) => {
  const found = { method: '', fields: [], input: false, endpoint: '' };
  const take = (flag, value) => {
    if (flag === 'X') found.method = String(value || '').toUpperCase();
    else if (flag === 'f' || flag === 'F') found.fields.push({ flag, value: String(value || '').replace(/^([\w.[\]-]*=)(["'])([\s\S]*)\2$/, '$1$3') });
    else if (flag === 'input') found.input = true;
  };
  for (let at = 0; at < args.length; at += 1) {
    const word = args[at];
    if (word.startsWith('--')) {
      const equals = word.indexOf('=');
      const name = equals >= 0 ? word.slice(0, equals) : word;
      if (name in API_LONG_VALUE) { const value = equals >= 0 ? word.slice(equals + 1) : args[(at += 1)]; take(API_LONG_VALUE[name], value); }
      continue;
    }
    if (/^-./.test(word)) {
      for (let i = 1; i < word.length; i += 1) {
        if (!API_SHORT_VALUE.includes(word[i])) continue; // -i, -q's neighbours: flags without a value
        take(word[i], i < word.length - 1 ? word.slice(i + 1) : args[(at += 1)]);
        break;
      }
      continue;
    }
    if (!found.endpoint) found.endpoint = word;
  }
  return found;
};
// The kind of a `gh api` call that writes (a method other than GET, or fields or --input without one), or ''. Any write to repos/… or to
// graphql publishes unless it is known to read: a GraphQL body that cannot be read here (-F query=@file, --input) counts as a write.
const MUTATION_KINDS = [[/merge|enqueuePullRequest/i, 'merge'], [/createPullRequest|reopenPullRequest/i, 'pr'], [/Release/, 'release']];
// What a shell or gh fills in later ($EP, "$(cat f)", `…`): not known here.
const UNKNOWN = /[$`]/;
// A GraphQL body has $ of its own ($endCursor): it is unknown only when it starts with $ or a backtick, or holds $( or a backtick.
const unknownBody = (body) => /^\s*[$`]/.test(body) || /\$\(|`/.test(body);
// The endpoint as gh sends it: a full URL (https://api.github.com/…, a GitHub Enterprise host's /api/v3/…) and ./ or / in front taken
// off, repositories/<id>/… read as repos/… (TASK-642).
const endpointPath = (endpoint) => endpoint.replace(/^https?:\/\/[^/]+\/(?:api\/v3\/|api\/(?=graphql\b))?/i, '').replace(/^(?:\.?\/)+/, '').replace(/^repositories\/\d+\//, 'repos/');
const apiKind = (args) => {
  const { method, fields, input, endpoint } = readApiArgs(args);
  const path = endpointPath(endpoint);
  const writes = method ? method !== 'GET' && method !== 'HEAD' : fields.length > 0 || input;
  if (UNKNOWN.test(endpoint)) return writes ? 'push' : ''; // an endpoint in a variable: a write counts
  if (path === 'graphql') {
    const query = fields.find((field) => /^query=/.test(field.value));
    const body = query ? query.value.slice('query='.length) : '';
    if (input || !query || (query.flag === 'F' && body.startsWith('@')) || unknownBody(body)) return input || query ? 'push' : '';
    if (!/\bmutation\b/.test(body)) return /^\s*(?:query\b|\{)/.test(body) ? '' : 'push'; // anything else is not read here
    const kind = MUTATION_KINDS.find(([pattern]) => pattern.test(body));
    return kind ? kind[1] : 'push';
  }
  if (!writes) return '';
  if (!/^repos\//.test(path)) return '';
  if (/\/merges?(?:$|[/?])/.test(path)) return 'merge';
  if (/\/pulls\/?(?:$|\?)/.test(path)) return 'pr';
  if (/\/releases(?:$|[/?])/.test(path)) return 'release';
  return 'push';
};

// npm's dry run, read as npm reads it: --dry-run, --dry-run true|false, --dry-run=false, --no-dry-run, and any start of those names npm
// takes (--dry, --dry-r, --no-dry); the last one wins (TASK-642).
const npmDryName = (word) => {
  const name = word.slice(2).split('=')[0];
  const negated = name.startsWith('no-');
  const rest = negated ? name.slice(3) : name;
  return rest.length >= 2 && 'dry-run'.startsWith(rest) ? (negated ? 'no' : 'yes') : '';
};
const npmDryRun = (args) => {
  let dry = false;
  args.forEach((word, at) => {
    const which = word.startsWith('--') ? npmDryName(word) : '';
    if (!which) return;
    if (which === 'no') { dry = false; return; }
    const value = word.includes('=') ? word.slice(word.indexOf('=') + 1) : /^(?:true|false)$/i.test(args[at + 1] || '') ? args[at + 1] : 'true';
    dry = !/^false$/i.test(value);
  });
  return dry;
};
// npm takes any start of a command that names one: `npm pu`, `npm pub`, `npm publis` publish. Read only where npm reads its command: a
// plain word with nothing before it but options and their values (`npm --registry https://x --tag beta pub`), not `npm install pub`.
const npmPublishes = (args) => {
  if (args.some((word) => word === 'publish')) return true;
  for (let at = 0; at < args.length; at += 1) {
    const word = args[at];
    if (word.startsWith('-')) continue;
    if ((args[at - 1] || '').startsWith('-') && !(word.length >= 2 && 'publish'.startsWith(word))) continue; // an option's value
    return word.length >= 2 && 'publish'.startsWith(word);
  }
  return false;
};

// [{ kind, text, targets }] for gh, npm, pnpm and yarn words.
const otherOf = (words, dir) => {
  const [program, ...args] = words.map(unquote);
  const name = path.basename(program || '');
  if (name === 'gh') {
    const [group, verb, ...rest] = plainOf(args, GH_WITH_VALUE);
    const text = `gh ${args.join(' ')}`;
    if (group === 'api') { const kind = apiKind(args.slice(args.indexOf('api') + 1)); return kind ? [{ kind, text, targets: [] }] : []; }
    if (group === 'repo' && verb === 'create' && args.some((word) => word === '--push' || /^--push=(?:true|1|t)$/i.test(word))) return [{ kind: 'push', text, targets: plainOf(args, [...GH_WITH_VALUE, ...GH_REPO_CREATE_WITH_VALUE]).slice(2, 3) }];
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
  // publish anywhere among the plain words: `pnpm --filter x publish`, `npm --tag beta publish`, `yarn npm publish` (TASK-642)
  const publishes = name === 'npm' ? npmPublishes(args) : ['pnpm', 'yarn'].includes(name) && plainOf(args).includes('publish');
  if (publishes && !npmDryRun(args)) return [{ kind: 'publish', text: `${name} ${args.join(' ')}`, targets: [] }];
  return [];
};

const otherCalls = (command, depth = 0) => {
  const inner = depth < 6 ? substitutions(command).flatMap(({ body }) => otherCalls(body, depth + 1)) : [];
  return [...inner, ...quotedCommands(command).map((segment) => programWords(quotedWords(segment))).filter((words) => words.length)];
};

// Every publishing action of a Bash command: [{ kind, text, targets }].
const actionsIn = (command, cwd) => {
  const text = String(command || '');
  // a quick look first, with backslashes and quotes taken out: the shell runs `pu\sh` and `pu"s"h` as push
  const loose = text.replace(/\\\n/g, '').replace(/[\\'"]/g, ''); // also a line continuation inside a word (pu\<newline>sh)
  if (!/push|publish|gh\b|\bnpm\b/.test(loose)) return [];
  const pushes = /push/.test(loose) ? gitCalls(text, cwd).filter((call) => call.subcommand === 'push').flatMap(pushOf) : [];
  const all = [...pushes, ...otherCalls(text).flatMap((words) => otherOf(words, cwd))];
  return all.filter((action, at) => all.findIndex((other) => other.kind === action.kind && other.text === action.text) === at); // `sh -c "..."` is read twice

};

// ---- the verdict -----------------------------------------------------------------------------------------------------------------------

// { mode, actions, missing, entry }: missing are the actions the session's last prompt does not approve.
// mode: as the caller read it (hooks/guard-push.js takes the strictest of the monitors around), else the one of root.
const judge = ({ command, cwd, session, root, env = process.env, mode: given }) => {
  const home = homeOf(env);
  const mode = given || approval.modeIn(home, root);
  if (mode === 'off') return { mode, actions: [], missing: [], entry: null };
  const actions = actionsIn(command, cwd);
  if (!actions.length) return { mode, actions, missing: [], entry: null };
  const entry = approval.lastPrompt(home, session);
  return { mode, actions, missing: actions.filter((action) => !approval.approves(entry, action.kind)), entry };
};

// Every text of a command that is shown or written: masked first (lib/redact.js), so a token in a push URL reaches no log or feed (TASK-642).
const shownText = (action) => redact(action.text);
const shortText = (text) => (text.length > 120 ? `${text.slice(0, 117)}...` : text);
const whyNot = (entry) => (!entry ? 'no message of the owner is on record for this session'
  : !entry.owner ? 'the last message of this turn was not typed by the owner (a reminder, a schedule, an agent or a pasted block)'
    : 'the owner\'s last message does not name this action');
const ASK = `Ask the owner in chat for a typed go-ahead that names the action (for example ${ASK_EXAMPLE}), then run it again in that turn.`;

const warnText = ({ missing, entry }) => `Warning from the AgentDesk push guard (warn mode, nothing was refused): ${missing.map((action) => `\`${shortText(shownText(action))}\``).join(', ')} publishes, and ${whyNot(entry)}. Once blocking is switched on on the page this is refused. ${ASK}`;
const denyText = ({ missing, entry }) => `Refused by the AgentDesk push guard: ${missing.map((action) => `\`${shortText(shownText(action))}\``).join(', ')} publishes, and ${whyNot(entry)}. ${ASK} The guard is switched on the page (gear, "Push guard").`;
const logLine = ({ mode, missing, entry }, { session, agent = '', at = new Date() }) => `${at.toISOString()} push-guard ${mode === 'block' ? 'refused' : 'would refuse'}: ${missing.map(shownText).join(' ; ').slice(0, 300)} | session ${session || '-'}${agent ? ` agent ${agent}` : ''} | prompt ${entry ? `${entry.promptId} owner=${entry.owner} kinds=${entry.kinds.join(',') || '-'}` : 'none'}\n`;

module.exports = { readPrompt, notePrompt, notePromptWhereGuarded, actionsIn, judge, warnText, denyText, logLine, shownText };
