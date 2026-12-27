// The words of the push guard (lib/push-guard.js, TASK-532): which actions an owner's message approves, in Arabic or English. Words the
// check matches in the owner's text; nothing in here is shown to the owner. No dependencies.
//
// No magic word is asked for, so it follows how the owner writes: «انشر ci/batch-2026-12-27 وافتح طلب الدمج المسودة» approves a publish
// and a pull request; «ادمج #12» a merge; «ارفع 1.8.0» and «أرفع نسخة جديدة على GitHub» a release too; «ارفع», «تمام ارفع» a push;
// «ممكن تنشر task-9؟», "can you push it?", "ok merge" count. When in doubt it approves nothing: a missed go-ahead costs one question, a
// wrong one a publish. Lines quoted with ">" and the items of a list of two or more approve nothing. The rest is read clause by clause
// (split at a line end, . , ، ; ! ? ؟), and a clause approves nothing when it:
//   - asks: a question word («ليه», «مين», «هل», «ايه», «امتى» …; an English one first: why, what, did, is …), or it ends with ? or ؟ and
//     is not a polite request («ممكن», «لو سمحت», «عايزك», can you, please …);
//   - tells of the past («نشرت», «اتدمجت», «تم الدمج», pushed) or of a failure («الدمج فشل», "merge conflict", "the push failed");
//   - holds anywhere a negation or a deferral («لا», «مش», «بعدين», «بكرة», «لما», «عشان», «لو», no, not, later, until, if …), a word
//     that closes or cancels («اغلق», «الغي», «وقف», close, cancel, revert …), reported speech («قال», «قلتلك», «حذرت», said, told …)
//     or a choice («او», «ولا», or, option …).
// In what is left, an Arabic action word counts only as an order («انشر», «وارفع», «ادمجه») or a request to "you" («تنشر»), never as
// another person, a future, a noun or a past («ينشر», «هنشر», «النشرة», «الاصدار الجديد»); a noun counts after «اعمل» («اعمل ريليز»).
// An English one counts at the start of its clause or after ok, yes, please, now, then, and, go ahead, can/could/would you, let's.
// «ارفع» is a push only with no object («تمام ارفع»), with a pronoun («ارفعها»), or beside something git has (a branch or version,
// «الفرع», «الكود», github …), and never «للمراجعة»: «ارفع الحد الأقصى», «ارفع الملف», «ارفع context لـ 1M» are not. A pull request
// («طلب الدمج», PR) is asked for only after «افتح», «اعمل», open, create, make, raise. «ارفع» or «انشر» beside a version (1.8.0, v1.9.0)
// or «نسخة» is a release too. A name (a branch, tag or PR) is recorded only from a clause that approves something.

// One form for Arabic letters: no marks or tatweel, one alef, ى as ي, ة as ه; lower case.
const normalized = (text) => String(text || '').replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').toLowerCase();
const PUNCTUATION = /^[«»"'()[\]{}<>`*_~]+|[«»"'()[\]{}<>`*_~:]+$/g;
const CONJUNCTION = /^(?:و|ف)(?=.{3})/; // «وافتح»، «فانشر»

// Arabic verbs, as an order (alef first) or a request to "you" (ت first), with an optional pronoun or plural.
const VERBS = [
  { stem: 'نشر', kinds: ['push', 'pr', 'release', 'publish'] },
  { stem: 'رفع', kinds: ['push', 'pr'], needsGit: true },
  { stem: 'دمج', kinds: ['merge'] },
];
const verbOf = (word) => {
  for (const verb of VERBS) {
    const match = new RegExp(`^[ات]${verb.stem}(ه|ها|هم|هوم|وا|ي|يه|يها)?$`).exec(word);
    if (match) return { ...verb, pronoun: Boolean(match[1]) && !['وا', 'ي'].includes(match[1]) };
  }
  return /^اصدر(?:ه|ها)?$/.test(word) ? { stem: 'اصدر', kinds: ['release'] } : null;
};
// Nouns that are an action only after «اعمل» («اعمل ريليز 1.9.0», «اعمل push»).
const NOUNS = new Map([['نشر', VERBS[0].kinds], ['النشر', VERBS[0].kinds], ['رفع', ['push', 'pr']], ['دمج', ['merge']], ['الدمج', ['merge']], ['اصدار', ['release']], ['ريليز', ['release']]]);
const MAKE = new Set(['اعمل', 'اعملي', 'اعملوا', 'سوي']);

const ENGLISH = new Map([
  ['publish', ['push', 'pr', 'release', 'publish']], ['push', ['push', 'pr']], ['upload', ['push', 'pr']], ['merge', ['merge']], ['release', ['release']],
]);
// The words after which an English action word is an order: "ok push", "can you push it", "go ahead and merge", "let's release".
const ENGLISH_LEAD = new Set(['ok', 'okay', 'yes', 'yeah', 'yep', 'sure', 'please', 'pls', 'now', 'then', 'and', 'ahead', 'you', 'let\'s', 'lets', 'just']);
const OPEN = new Set(['افتح', 'اعمل', 'اعملي', 'open', 'create', 'make', 'raise', 'cut']);
const ARTICLES = new Set(['a', 'an', 'the', 'new', 'draft']);

const ENGLISH_PAST = /^(?:pushed|merged|published|released|uploaded)$/;
const FAILURE = new Set(['فشل', 'فشلت', 'فاشل', 'مشكله', 'ايرور', 'غلط', 'conflict', 'conflicts', 'failed', 'fails', 'failing', 'failure', 'error', 'broke', 'broken', 'rejected']);
const VOIDING = new Set([
  // negation and deferral; «لو», "if": a condition is no go-ahead
  'لا', 'ما', 'مش', 'مو', 'بلاش', 'بدون', 'غير', 'ممنوع', 'بعدين', 'بكره', 'لما', 'عشان', 'علشان', 'مستني', 'بعد', 'قبل', 'لو', 'اذا', 'استني', 'لسه',
  'no', 'not', 'don\'t', 'dont', 'doesn\'t', 'never', 'without', 'won\'t', 'shouldn\'t', 'later', 'after', 'until', 'till', 'when', 'if', 'before', 'wait', 'unless',
  // closing and cancelling
  'اغلق', 'اقفل', 'قفل', 'الغي', 'الغاء', 'وقف', 'اوقف', 'بطل', 'كفايه', 'close', 'cancel', 'revert', 'abort', 'stop', 'undo',
  // reported speech and choices
  'قال', 'قالت', 'قالك', 'قالي', 'قلت', 'قلتلك', 'قلتلي', 'كتبت', 'حذرت', 'حذرتك', 'said', 'wrote', 'told', 'asked',
  'او', 'ولا', 'or', 'either', 'خيار', 'الخيار', 'خيارات', 'الخيارات', 'option', 'options',
]);
// Egyptian negation wraps the verb: متنشرش، مترفعش، ماتنشرش.
const isWrappedNegation = (word) => /^م.+ش$/.test(word) && word.length > 3;

const ARABIC_QUESTIONS = new Set(['ليه', 'لماذا', 'لمه', 'ليش', 'مين', 'هل', 'ايه', 'ايش', 'امتي', 'متي', 'فين', 'اين', 'ازاي', 'كيف', 'كام', 'انهي']);
const ENGLISH_QUESTIONS = new Set(['why', 'who', 'whom', 'whose', 'what', 'what\'s', 'whats', 'when', 'where', 'how', 'which', 'did', 'didn\'t', 'does', 'do', 'is', 'are', 'was', 'were', 'has', 'have', 'hasn\'t', 'haven\'t', 'isn\'t']);
const POLITE = new Set(['ممكن', 'سمحت', 'فضلك', 'ياريت', 'عايزك', 'عاوزك', 'محتاجك', 'تقدر', 'can', 'could', 'would', 'will', 'please', 'pls']);
const GIT_WORDS = new Set(['فرع', 'الفرع', 'الفروع', 'برانش', 'البرانش', 'الكود', 'التغييرات', 'التعديلات', 'المسوده', 'مسوده', 'الريموت', 'جيت', 'جيتهاب', 'github', 'git', 'origin', 'remote', 'branch', 'commits', 'الكوميتات', 'npm']);
const RELEASE_WORDS = new Set(['نسخه', 'النسخه', 'اصدار', 'الاصدار', 'ريليز', 'version', 'release']);
// Words around an order that are not its object: «تمام ارفع», «ايوه ارفع دلوقتي».
const FILLER = new Set(['تمام', 'ايوه', 'ايوا', 'اوك', 'اوكي', 'يلا', 'طيب', 'خلاص', 'دلوقتي', 'دلوقت', 'الان', 'حالا', 'بقي', 'نعم', 'ok', 'okay', 'yes', 'now', 'please']);
const isForReview = (word) => /^(?:لل|ل)?مراجعه$/.test(word) || word === 'review';

// A word only git has: a branch, tag or version (ci/batch-2026-12-27, task-7, 1.8.0, v1.9.0); not 1M, 403, 5.
const isGitName = (word) => (/^[A-Za-z0-9][\w./-]*\w$/.test(word) && /[/.-]/.test(word)) || /^v\d+(?:\.\d+)*$/i.test(word);
const isVersion = (word) => /^v?\d+(?:\.\d+)+$/i.test(word);
// A word that names a branch, tag or PR: those, and #12, 532.
const isNameWord = (word) => word.length <= 100 && (isGitName(word) || /^#?\d+$/.test(word));

const LIST_ITEM = /^\s*(?:\d+[.)-]|[-*•])\s+/;
// The lines that can approve: not quoted with ">", and not the items of a list of two or more.
const ownLines = (text) => {
  const lines = String(text || '').split('\n').filter((line) => !/^\s*>/.test(line));
  const isList = lines.filter((line) => LIST_ITEM.test(line)).length >= 2;
  return lines.filter((line) => !(isList && LIST_ITEM.test(line))).join('\n');
};

// The clauses of a text: [{ text, asks }] where asks: it ends with a question mark.
const clausesOf = (text) => [...ownLines(text).matchAll(/((?:[^\n!?؟;،,.]|\.(?!\s|$))+)([\n!?؟;،,.]*)/g)]
  .map(([, body, end]) => ({ text: body, asks: /[?؟]/.test(end) }));

const isVoid = (raw, words, plain, asks) => {
  const polite = plain.some((word) => POLITE.has(word));
  if (plain.some((word) => ARABIC_QUESTIONS.has(word)) || ENGLISH_QUESTIONS.has(plain[0]) || (asks && !polite)) return true;
  if (words.some((word, at) => VOIDING.has(word) || VOIDING.has(plain[at]) || isWrappedNegation(word) || FAILURE.has(word) || ENGLISH_PAST.test(word))) return true;
  // the past of an Arabic verb: «نشرت», «رفعته», «اتدمجت», «اترفعت», «تم الدمج»
  return plain.some((word) => /^ات(?:نشر|رفع|دمج)/.test(word) || /^(?:نشر|رفع|دمج)ت/.test(word) || word === 'تم');
};

// The actions one clause asks for: { kinds, names }, or null.
const clauseApproval = (clause) => {
  const raw = clause.text.split(/\s+/).map((word) => word.replace(PUNCTUATION, '')).filter(Boolean);
  const words = raw.map(normalized);
  const plain = words.map((word) => word.replace(CONJUNCTION, ''));
  if (isVoid(raw, words, plain, clause.asks)) return null;
  const kinds = new Set();
  const actionAt = new Set(); // the words that are actions, not objects
  let raise = null; // «ارفع»: decided once its objects are known
  plain.forEach((word, at) => {
    if (actionAt.has(at)) return; // «الدمج» of «طلب الدمج»
    const before = plain[at - 1];
    const verb = verbOf(word);
    if (verb) {
      actionAt.add(at);
      if (verb.needsGit) raise = verb;
      else verb.kinds.forEach((kind) => kinds.add(kind));
      return;
    }
    if (MAKE.has(before) && NOUNS.has(word)) { actionAt.add(at); NOUNS.get(word).forEach((kind) => kinds.add(kind)); return; }
    // a pull request, after «افتح», «اعمل», open … (an article between): «افتح طلب الدمج», "open a PR"; elsewhere it names one
    const pair = (word === 'طلب' && /^(?:ال)?دمج$/.test(plain[at + 1] || '')) || (['pull', 'merge'].includes(word) && plain[at + 1] === 'request');
    if (pair || word === 'pr' || word === 'prs') {
      actionAt.add(at);
      if (pair) actionAt.add(at + 1);
      let lead = at - 1;
      while (lead >= 0 && ARTICLES.has(plain[lead])) lead -= 1;
      if (OPEN.has(plain[lead])) ['pr', 'push'].forEach((kind) => kinds.add(kind));
      return;
    }
    if (ENGLISH.has(word) && (at === 0 || ENGLISH_LEAD.has(before) || MAKE.has(before) || FILLER.has(before))) {
      actionAt.add(at);
      ENGLISH.get(word).forEach((kind) => kinds.add(kind));
    }
  });
  if (raise) {
    const objects = plain.filter((word, at) => !actionAt.has(at) && !FILLER.has(word));
    const hasGit = raw.some(isGitName) || plain.some((word) => GIT_WORDS.has(word) || RELEASE_WORDS.has(word));
    if ((!objects.length || raise.pronoun || hasGit) && !plain.some(isForReview)) raise.kinds.forEach((kind) => kinds.add(kind));
  }
  if (!kinds.size) return null;
  // «ارفع 1.8.0», «انشر النسخة»: a release too
  if ((kinds.has('push') || kinds.has('publish')) && (raw.some(isVersion) || plain.some((word) => RELEASE_WORDS.has(word)))) kinds.add('release');
  return { kinds: [...kinds], names: raw.filter(isNameWord).map((word) => word.replace(/^#/, '').toLowerCase()) };
};

// { kinds, names } a text approves: kinds sorted, names in lower case, only from the clauses that approve something.
const approvalIn = (text) => {
  const kinds = new Set();
  const names = new Set();
  for (const clause of clausesOf(text)) {
    const found = clauseApproval(clause);
    if (!found) continue;
    found.kinds.forEach((kind) => kinds.add(kind));
    found.names.forEach((name) => names.add(name));
  }
  return { kinds: [...kinds].sort(), names: [...names].slice(0, 20) };
};

// How the guard's message to the session shows a go-ahead it can ask the owner for.
const ASK_EXAMPLE = '«انشر <branch>» or "push <branch>"';

module.exports = { approvalIn, ASK_EXAMPLE };
