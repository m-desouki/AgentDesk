// A second, harder pass over an error message that lib/problem-report.js already cleaned, for the diagnostics text: that text is
// pasted whole into a public page, so what cannot be recognised as harmless is replaced. `names` are the words this project is
// known by (branches, agents, titles ...). Best effort by pattern: a private word on its own, that is none of those, stays.
const MAX_MESSAGE = 240;
const MIN_NAME = 4;

const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isPublicWord = (word) => /^(?:TASK-\d+(?:\.\d+)*|MAIN|main|master|HEAD|agentdesk)$/i.test(word);

// One pattern for all the names, the longest first; null when there is none.
const namesPattern = (names) => {
  const words = [...new Set([...names].filter((name) => typeof name === 'string').map((name) => name.normalize('NFC').replace(/\s+/g, ' ').trim()))]
    .filter((word) => [...word].length >= MIN_NAME && !isPublicWord(word)).sort((a, b) => b.length - a.length);
  return words.length ? new RegExp(`(?<![\\p{L}\\p{N}<])(?:${words.map(escapeRe).join('|')})(?![\\p{L}\\p{N}>])`, 'giu') : null;
};

// The files of the state folder that carry a fixed name. The others are named after a task, a gate or an agent.
const STATE_FILE = /^(?:(?:logs|run)\/)?(?:agents|checks|deploy|details|user-actions|usage|gate-runs|gate-tally|gate-cache|hook-nudges|hook-launches|owner-seen|task-waits|page-last-good|ready-log|janitor-claims|janitor-worktrees|feed|requests|hooks|server|janitor|janitor-watch)\.(?:jsonl?|log)(?:\.prev|\.lock)?(?=$|[.\s:;,)])/;
const CODE_FILE = /\.(?:js|json|jsonl|log|md|sh|html|ya?ml|txt|tmp|lock|prev)$/i;

const QUOTE_OPENS = '(?:["`\\u201c\\u201e\\u00ab\\u2018]|(?<![\\p{L}\\p{N}])\')';
const QUOTED = new RegExp(`${QUOTE_OPENS}[^]*["'\`\\u201c\\u201d\\u00bb\\u2019]`, 'u');
const UNCLOSED = new RegExp(`${QUOTE_OPENS}[^]*$`, 'u');
const isOdd = (text, mark) => text.split(mark).length % 2 === 0;

// From the first quote to the last one, whatever kind they are: quotes inside quotes leave nothing behind.
const withoutQuotes = (text) => (isOdd(text, '"') || isOdd(text, '`') ? text.replace(UNCLOSED, '<text>') : text.replace(QUOTED, '<text>').replace(UNCLOSED, '<text>'));

const strictClean = (message, pattern = null) => {
  let out = String(message ?? '').normalize('NFC');
  if (pattern) out = out.replace(pattern, '<name>');
  out = out
    // its arguments can be anything, also after a command named by its path (/opt/homebrew/bin/gh, or <path> once cleaned): only a known
    // command's name stays (TASK-692: a gh call's --title held the owner's text)
    .replace(/\bCommand failed:(?: *(?:<\w+>[\\/]?|[^\s<>]*[\\/])?(git|node|npm|ps|lsof|backlog|ping|gh)(?![\w.<>-]))?.*$/i, (_all, command) => `Command failed: ${command || 'other'}`)
    .replace(/(['"`])(<(?:state|plugin|project|path)>(?:\/[^\s'"`]*)?)\1/g, '$2'); // these marks say which file failed
  out = withoutQuotes(out)
    .replace(/(?:[\p{L}\p{N}_@.-]*[@_.-])?<(?:user|host|project|name)>(?:[_.-]+[\p{L}\p{N}_][\p{L}\p{N}_.-]*)?/gu, (all) => (/^<\w+>$/.test(all) ? all : '<name>')) // the rest of a word that held a name
    .replace(/<state>\/(\S+)/g, (_all, file) => { const known = STATE_FILE.exec(file); return known ? `<state>/${known[0]}` : '<state>/<path>'; })
    .replace(/(?<![\p{L}\p{N}_<>/.@-])(?!\d+\/\d+(?![\p{L}\p{N}_/-]))[\p{L}\p{N}_.@-]+(?:\/[\p{L}\p{N}_.@<>-]+)+\/?/gu, '<path>')
    .replace(/(?<![\p{L}\p{N}_])@[\p{L}\p{N}_-]+/gu, '<name>')
    .replace(/(?<![\w:.])(?:[0-9a-f]{0,4}:){2,}[0-9a-f]{0,4}(?![\w:])/gi, '<ip>')
    // a dotted word is a host or a file, unless it is code ("rows.map is not a function")
    .replace(/(?<![\p{L}\p{N}_<>/.-])[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*\.\p{L}[\p{L}\p{N}_-]*(?![\p{L}\p{N}_>/-])(?! is not (?:a|an|defined|iterable)\b)/gu, (word) => (CODE_FILE.test(word) ? '<path>' : '<host>'))
    .replace(/(?<![\p{L}\p{N}_<>/.-])(?=[\p{L}\p{N}_+=-]*\d)(?=[\p{L}\p{N}_+=-]*\p{L})[\p{L}\p{N}_+=-]{20,}/gu, '***')
    .replace(/(?<![\p{L}\p{N}_<>/.-])(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,}(?![\p{L}\p{N}_])/gu, '<id>')
    .replace(/(?<![\p{L}\p{N}_<>/.-])[\p{L}\p{N}_]+(?:-[\p{L}\p{N}_]+){2,}/gu, '<name>'); // agent rows and branches look like this
  const chars = [...out];
  return chars.length > MAX_MESSAGE ? `${chars.slice(0, MAX_MESSAGE - 1).join('')}…` : out;
};

module.exports = { strictClean, namesPattern, MAX_MESSAGE };
