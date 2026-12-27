// The words of the push guard (lib/push-guard.js, TASK-532): which actions and which branches an owner's message approves, in Arabic or
// English. Words the check matches in the owner's text; nothing in here is shown to the owner. No dependencies.
//
// No magic word is asked for, so it follows how the owner writes: «انشر ci/batch-2026-12-27 وافتح طلب الدمج المسودة» approves a publish of
// that branch and a pull request; «ادمج #12» a merge of #12; «ممكن تنشر task-9؟» and "can you push it?" are requests and count.
// The message is read clause by clause (split at a line end, . , ، ; ! ? ؟). A clause approves nothing when it:
//   - asks: it holds a question word («ليه», «مين», «هل», «ايه», «امتى» …; an English one first: why, who, what, did, is …), or it ends
//     with ? or ؟ and is not a polite request («ممكن», «لو سمحت», «عايزك», can you, could you, please …);
//   - tells of the past: «نشرت», «رفعته», «اتدمجت», «تم الدمج», pushed, merged («550 اتدمجت»);
// and from a negation to the end of its clause nothing counts: «لا ترفع task-532», «مش لازم تنشر», «متنشرش», "don't push x", "no need to merge".
// «ارفع» counts as a push only next to something git has (a branch name, «الفرع», «الكود», github …) or with a pronoun («ارفعه»):
// «ارفع الحد الأقصى» raises a limit. «طلب الدمج» and "pull/merge request" are a pull request, not a merge. A branch, tag or PR named in an
// approving clause (one with an action word that counts) is recorded with it; a name alone approves nothing: «ابنِ TASK-532», «ابدأ 270»
// and «وصلت لفين في 530» are orders and questions about tasks.

// One form for Arabic letters: no marks or tatweel, one alef, ى as ي; lower case.
const normalized = (text) => String(text || '').replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').toLowerCase();
const PUNCTUATION = /^[«»"'()[\]{}<>`*_~]+|[«»"'()[\]{}<>`*_~:]+$/g;

const ARABIC_STEMS = [
  { stem: 'نشر', kinds: ['push', 'pr', 'release', 'publish'] },
  { stem: 'رفع', kinds: ['push', 'pr'], needsGit: true },
  { stem: 'دمج', kinds: ['merge'] },
  { stem: 'اصدار', kinds: ['release'] },
  { stem: 'اصدر', kinds: ['release'] },
  { stem: 'ريليز', kinds: ['release'] },
];
const ENGLISH = new Map([
  ['publish', ['push', 'pr', 'release', 'publish']], ['push', ['push', 'pr']], ['upload', ['push', 'pr']], ['pr', ['pr', 'push']], ['prs', ['pr', 'push']],
  ['merge', ['merge']], ['release', ['release']], ['npm', ['publish']],
]);
const ENGLISH_PAST = /^(?:pushed|merged|published|released|uploaded)$/;
const CONJUNCTION = /^(?:و|ف)(?=.{3})/; // «وافتح»، «فانشر»
const PRONOUN = /(?:ه|ها|هم|هوم)$/;

const NEGATIONS = new Set(['لا', 'ما', 'مش', 'مو', 'بلاش', 'بدون', 'غير', 'ممنوع', 'don\'t', 'dont', 'doesn\'t', 'not', 'never', 'no', 'without', 'won\'t', 'shouldn\'t', 'stop']);
// Egyptian negation wraps the verb: متنشرش، مترفعش، متدمجهاش.
const isWrappedNegation = (word) => /^م.+ش$/.test(word) && word.length > 3;

const ARABIC_QUESTIONS = new Set(['ليه', 'لماذا', 'لمه', 'ليش', 'مين', 'هل', 'ايه', 'اية', 'ايش', 'امتي', 'متي', 'فين', 'اين', 'ازاي', 'كيف', 'كام', 'انهي']);
const ENGLISH_QUESTIONS = new Set(['why', 'who', 'whom', 'whose', 'what', 'what\'s', 'whats', 'when', 'where', 'how', 'which', 'did', 'didn\'t', 'does', 'do', 'is', 'are', 'was', 'were', 'has', 'have', 'hasn\'t', 'haven\'t', 'isn\'t']);
const POLITE = new Set(['ممكن', 'سمحت', 'فضلك', 'ياريت', 'عايزك', 'عاوزك', 'محتاجك', 'تقدر', 'can', 'could', 'would', 'will', 'please', 'pls']);
const GIT_WORDS = new Set(['فرع', 'الفرع', 'الفروع', 'برانش', 'البرانش', 'الكود', 'التغييرات', 'التعديلات', 'المسوده', 'المسودة', 'مسودة', 'الريموت', 'جيت', 'جيتهاب', 'github', 'git', 'origin', 'remote', 'branch', 'commits', 'الكوميتات']);

// A word that names a branch, tag or PR: ci/batch-2026-12-27, task-485-draft, v1.9.0, #12.
const NAME = /^#?[A-Za-z0-9][\w./-]*\w$|^#?\d$/;
const isNameWord = (word) => NAME.test(word) && word.length <= 100 && /[/.\-#]|\d/.test(word);
const isBareNumber = (word) => /^#?\d+$/.test(word);

// The action word a normalized word is, with its kinds: { kinds, past, needsGit } or null.
const actionOf = (word, before, after) => {
  if (ENGLISH_PAST.test(word)) return { kinds: [], past: true };
  if (ENGLISH.has(word)) return { kinds: word === 'merge' && after === 'request' ? ['pr', 'push'] : ENGLISH.get(word) };
  if (word === 'request' && before === 'pull') return { kinds: ['pr', 'push'] };
  const bare = word.replace(CONJUNCTION, '');
  for (const { stem, kinds, needsGit } of ARABIC_STEMS) {
    const at = bare.indexOf(stem);
    if (at < 0) continue;
    if (stem === 'دمج' && before === 'طلب') return { kinds: ['pr', 'push'] };
    const head = bare.slice(0, at);
    const tail = bare.slice(at + stem.length);
    // the past: «نشرت», «رفعته», «دمجتها», «اتدمجت», «اترفع», «تم الدمج»; a plural «نشروا» without the alef of an order too
    const past = head === 'ات' || (head === '' && /^ت/.test(tail)) || (head === '' && tail === 'وا') || before === 'تم';
    return { kinds, past, needsGit: Boolean(needsGit) && !PRONOUN.test(tail) };
  }
  return null;
};

// The clauses of a text: [{ text, asks }] where asks: it ends with a question mark.
const clausesOf = (text) => [...String(text || '').matchAll(/((?:[^\n!?؟;،,.]|\.(?!\s|$))+)([\n!?؟;،,.]*)/g)]
  .map(([, body, end]) => ({ text: body, asks: /[?؟]/.test(end) }));

// { kinds, names } a text approves: kinds sorted, names in lower case.
const approvalIn = (text) => {
  const kinds = new Set();
  const names = new Set();
  for (const clause of clausesOf(text)) {
    const raw = clause.text.split(/\s+/).map((word) => word.replace(PUNCTUATION, '')).filter(Boolean);
    const words = raw.map(normalized);
    const plain = words.map((word) => word.replace(CONJUNCTION, ''));
    const polite = plain.some((word) => POLITE.has(word));
    const asks = plain.some((word) => ARABIC_QUESTIONS.has(word)) || ENGLISH_QUESTIONS.has(plain[0]) || (clause.asks && !polite);
    if (asks) continue;
    const negatedAt = words.findIndex((word, at) => NEGATIONS.has(word) || NEGATIONS.has(plain[at]) || isWrappedNegation(word));
    const counted = negatedAt < 0 ? words : words.slice(0, negatedAt);
    const actions = counted.map((word, at) => actionOf(word, words[at - 1], words[at + 1])).filter(Boolean);
    if (actions.some((action) => action.past)) continue;
    const clauseNames = raw.slice(0, counted.length).filter(isNameWord).map((word) => word.replace(/^#/, '').toLowerCase());
    const hasGit = clauseNames.some((name) => !isBareNumber(name)) || plain.some((word) => GIT_WORDS.has(word));
    const approving = actions.filter((action) => !action.needsGit || hasGit);
    for (const action of approving) action.kinds.forEach((kind) => kinds.add(kind));
    // a name alone approves nothing («ابنِ TASK-532», «ابدأ 270»): only beside an approving action word of its clause
    if (approving.length) clauseNames.forEach((name) => names.add(name));
  }
  return { kinds: [...kinds].sort(), names: [...names].slice(0, 20) };
};

// How the guard's message to the session shows a go-ahead it can ask the owner for.
const ASK_EXAMPLE = '«انشر <branch>» or "push <branch>"';

module.exports = { approvalIn, ASK_EXAMPLE };
