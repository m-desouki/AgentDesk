// The words of the push guard (lib/push-guard.js, TASK-532): which kinds of action an owner's message approves, in Arabic or English.
// Words the check matches in the owner's text; nothing in here is shown to the owner. No dependencies.
//
// No magic word is asked for, so it follows how the owner writes: «انشر ci/nightly-41 واعمل طلب دمج مسودة» approves a push and
// a pull request; «ادمج #12», "LGTM merge it" a merge; «ارفع», «تمام ارفع», «ارفعلي الفرع», «اعمل بوش», "ship it" a push; «ارفع 1.8.0»,
// «أرفع إصدار جديد على GitHub» a release too; «انشر 1.9.0 على npm» an npm publish too. «ممكن تنشر task-9؟» and "can you push it?" count.
// When in doubt it approves nothing: a missed go-ahead costs one question, a wrong one a publish.
//
// Lines quoted with ">", lines inside ``` fences, indented lines and the items of a list of two or more are not read. The rest is read
// clause by clause (split at a line end, . , ، ; ! ? ؟), and a clause approves nothing when it:
//   - asks: a question word («ليه», «مين», «هل», «ايه», «امتى» …; an English one first: why, what, did, is …), or it ends with ? or ؟ and
//     is not a polite request («ممكن», «لو سمحت», «عايزك», can you, please …);
//   - tells of the past or reports («نشرت», «اتدمجت», «تم الدمج», «الدمج فشل», pushed, "push done", "merge conflict", "Next: merge …");
//   - holds anywhere a negation, a prohibition or a deferral («لا», «مش», «اوعى», «إياك», «حاسب», «بعدين», «بكرة», «لما», «لو», no, not,
//     later, until, if …), a word that closes or cancels («اغلق», «الغي», «وقف», close, cancel, revert …), reported speech («قال»,
//     «قلتلك», «كتب», «بيقول», said, says, told …) or a choice («او», «ولا», or, option …).
// A clause with a negation or a deferral takes back the whole message: «انشر، لا», «انشر الفرع. لا استنى», "push it. no wait", «لا، انشر».
//
// In what is left, an Arabic action word counts only as an order («انشر», «وارفع», «ادمجه», «ارفعلي») or as a request to "you" («تنشر»)
// at the start of its clause or in a polite one; never as another person, a future, a noun, a past or a statement («ينشر», «هنشر»,
// «النشرة», «انت تنشر كتير»). A noun counts after «اعمل» («اعمل ريليز», «اعمل بوش»). An English action word counts at the start of its
// clause or after ok, yes, sure, please, now, then, and, lgtm, go ahead, can/could/would you, let's — and not before a noun or a report
// ("push notifications", "merge order", "release notes", "push ok"). «انشر», «ارفع», push, publish, upload, ship and release need no
// object; an object they have must be something git has (a branch or version name, «الفرع», «الكود», «التعديلات», «الشغل», «كله», «لقطة»,
// «الريبو», github, the remote, a snapshot, the repo, it): «ارفع الحد الأقصى», «ارفع الملف على جيت», «انشر التقرير», "push the deadline", "release the lock", "push it to 5
// agents" are not, and «للمراجعة» never. A merge word likewise needs no object, one singular pronoun alone («ادمجه», "merge it") or a git object (a
// pull request, «طلب الدمج» or «طلب 20», #12, task-532, 532, a branch name, «الفرع», main): «ادمج الملفين», «ادمج دول», «ادمجهم», "merge the two files",
// "merge them", and two pronouns ("merge this into that", "merge it with that") are no git merge, and neither are two names joined by «و», «مع», and, into, with («ادمج 270 و 271», "merge
// TASK-1 into TASK-2"). A pull request («طلب الدمج», PR, «بي ار») is asked for only after
// «افتح», «اعمل», «ابعت», open, create, make, raise.
//
// What each word approves: «انشر», «ارفع», publish, push, upload, ship: a push and a pull request; beside a version (1.8.0, v1.9.0),
// «نسخة» or release a release too; beside npm an npm publish too. «ادمج», merge: a merge. «اصدر», «ريليز», release: a release.
// «أطلق», «إطلاق»: a release, only beside a version («أطلق v1.8.1»; «أطلق النار» none); «أطلق» at the start of its clause or after «و», «ثم»,
// «إطلاق» at the start of the message, after «اعمل», in a polite clause or after a clause that asked for something. Two actions joined by
// «و», «ثم», and, then or a comma each count; the words after the later action word are its objects, checked by it, not by the merge
// («ادمج طلب 20 وأطلق v1.8.1»), where the merge names its own object or that action passed its check («ادمج وارفع الملفين» merges nothing).

// One form for Arabic letters: no marks or tatweel, one alef, ى as ي, ة as ه; lower case.
const normalized = (text) => String(text || '').replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/[\u2018\u2019]/g, '\'').toLowerCase(); // ’ as in "don’t" (TASK-642)
const PUNCTUATION = /^[«»"'()[\]{}<>`*_~]+|[«»"'()[\]{}<>`*_~:]+$/g;
const CONJUNCTION = /^(?:و|ف)(?=.{3})/; // «وافتح»، «فانشر»

const PUSH = ['push', 'pr'];
// Arabic verbs, as an order (alef first) or a request to "you" (ت first), with an optional pronoun, «لي» or plural.
const VERBS = [
  { stem: 'نشر', kinds: PUSH, needsObject: true },
  { stem: 'رفع', kinds: PUSH, needsObject: true },
  { stem: 'دمج', kinds: ['merge'] },
  // «أطلق v1.8.1», «وأطلق», «تطلق»: a release, only with a version in its clause («أطلق النار», «أطلق سراحه» are none)
  // «أطلق» is also the past and «I release»: as an order only at the start of its clause or after a filler, «و» or «ثم» («جيتهاب أطلق v1.8.1» none)
  { stem: 'طلق', kinds: ['release'], needsVersion: true, atStart: true },
];
const ENDINGS = '(ه|ها|هم|هوم|وا|ي|يه|يها|لي|هالي|هولي|ولي|هلي|هملي|لنا|هالنا|هملنا)?';
// The endings that are "it" (one pronoun) and "them" (a plural one): «ادمجه» a merge, «ادمجهم» none.
const SINGULAR_ENDING = /^(?:ه|ها|يه|يها|هالي|هلي|هالنا)$/;
const PLURAL_ENDING = /^(?:هم|هوم|هولي|هملي|هملنا)$/;
const verbOf = (word) => {
  for (const verb of VERBS) {
    const match = new RegExp(`^([ات])${verb.stem}${ENDINGS}$`).exec(word);
    if (match) return { ...verb, request: match[1] === 'ت', ending: match[2] || '' };
  }
  // «إطلاق v1.8.1»: the noun, as an order only at the start of the message, after «اعمل», in a polite clause or in a clause after one that
  // already asked for something («ادمج 20، إطلاق v1.8.1»), and with a version; never a line of a plan («فاضل حاجه واحده، إطلاق v1.8.1»)
  if (/^(?:ال)?اطلاق$/.test(word)) return { stem: 'اطلاق', kinds: ['release'], needsVersion: true, noun: true, ending: '' };
  return /^اصدر(?:ه|ها)?$/.test(word) ? { stem: 'اصدر', kinds: ['release'] } : null;
};
// Nouns that are an action only after «اعمل» («اعمل ريليز 1.9.0», «اعمل push», «اعمل بوش»).
const NOUNS = new Map([['نشر', PUSH], ['النشر', PUSH], ['رفع', PUSH], ['بوش', PUSH], ['دمج', ['merge']], ['الدمج', ['merge']], ['ميرج', ['merge']],
  ['اصدار', ['release']], ['ريليز', ['release']], ['push', PUSH], ['merge', ['merge']], ['release', ['release']]]);
const MAKE = new Set(['اعمل', 'اعملي', 'اعملوا', 'سوي']);

const ENGLISH = new Map([['publish', PUSH], ['push', PUSH], ['upload', PUSH], ['ship', PUSH], ['merge', ['merge']], ['release', ['release']]]);
// The words after which an English action word is an order: "ok push", "can you push it", "go ahead and merge", "LGTM merge it".
const ENGLISH_LEAD = new Set(['ok', 'okay', 'yes', 'yeah', 'yep', 'sure', 'please', 'pls', 'now', 'then', 'and', 'ahead', 'you', 'let\'s', 'lets', 'just', 'lgtm']);
// Words after an English action word that make it a noun or a report: "push notifications", "merge order", "release notes", "push ok".
// The only words an English action word may follow when no other action word comes before it in its clause: "go ahead and push it",
// "can you just push it"; not "I saw you push it", "it would be wrong to just release 1.8.2" (TASK-642).
const ENGLISH_BEFORE = new Set(['go', 'can', 'could', 'would', 'will']);
const ENGLISH_NOUN_AFTER = new Set(['ok', 'okay', 'notes', 'note', 'order', 'date', 'notification', 'notifications', 'button', 'status', 'time', 'log',
  'logs', 'step', 'job', 'queue', 'list', 'access', 'rights', 'permission', 'is', 'was', 'has', 'had', 'went', 'works', 'worked', 'looks']);
const OPEN = new Set(['افتح', 'اعمل', 'اعملي', 'ابعت', 'ابعتلي', 'open', 'create', 'make', 'raise', 'cut', 'send']);
const ARTICLES = new Set(['a', 'an', 'the', 'new', 'draft']);

const ENGLISH_PAST = /^(?:pushed|merged|published|released|uploaded|shipped)$/;
const REPORTS = new Set(['فشل', 'فشلت', 'فاشل', 'مشكله', 'ايرور', 'غلط', 'conflict', 'conflicts', 'failed', 'fails', 'failing', 'failure', 'error', 'broke',
  'broken', 'rejected', 'done', 'succeeded', 'success', 'successful', 'successfully', 'finished', 'complete', 'completed', 'next', 'nothing']);
// A negation, a prohibition or a deferral: it voids its clause and takes back the clauses before it.
const RETRACTING = new Set([
  'لا', 'ما', 'مش', 'مو', 'بلاش', 'بدون', 'غير', 'ممنوع', 'مفيش', 'اوعي', 'اوعا', 'اياك', 'حاسب', 'بعدين', 'بكره', 'امبارح', 'لما', 'عشان', 'علشان', 'مستني',
  'بعد', 'قبل', 'لو', 'اذا', 'بشرط', 'استني', 'لسه',
  'no', 'nope', 'not', 'don\'t', 'dont', 'doesn\'t', 'never', 'without', 'won\'t', 'shouldn\'t', 'cannot', 'cant', 'nobody', 'none', 'neither', 'nor', 'later', 'after', 'until', 'till', 'when', 'once', 'if',
  'before', 'wait', 'unless', 'tomorrow', 'yesterday', 'actually', 'hold', 'nevermind', 'nvm', 'nah',
]);
// A clause that only calls off what was said before («وقف», "cancel that", "scratch the push"): it takes the message back too. A cancelling
// word with an object of its own ("close the ticket", "cancel the old job") voids its clause alone (VOIDING).
const CANCELLING = new Set(['cancel', 'stop', 'abort', 'revert', 'undo', 'scratch', 'الغي', 'الغيه', 'الغاء', 'وقف', 'وقفه', 'اوقف', 'اوقفه', 'بطل', 'كفايه']);
const CALLED_OFF = new Set(['it', 'that', 'this', 'the', 'all', 'everything', 'ده', 'دي', 'كله', 'الكل', 'النشر', 'الرفع', 'الدمج', 'البوش', 'الامر']);
// Other words that void their clause only.
const VOIDING = new Set([
  // closing and cancelling
  'اغلق', 'اقفل', 'قفل', 'الغي', 'الغاء', 'وقف', 'اوقف', 'بطل', 'كفايه', 'close', 'cancel', 'revert', 'abort', 'stop', 'undo',
  // reported speech
  'قال', 'قالت', 'قالك', 'قالي', 'قاله', 'قالها', 'قلت', 'قلتلك', 'قلتلي', 'كتب', 'كتبت', 'بيكتب', 'يكتب', 'بيقول', 'بتقول', 'يقول', 'تقول', 'حذرت', 'حذرتك',
  'said', 'says', 'say', 'wrote', 'writes', 'told', 'tells', 'asked', 'wants', 'wanted', 'saw', 'seen', 'watched', 'noticed',
  // choices
  'او', 'ولا', 'or', 'either', 'خيار', 'الخيار', 'خيارات', 'الخيارات', 'option', 'options',
]);
// Egyptian negation wraps the verb: متنشرش، مترفعش، ماتنشرش.
// English: any word that ends in n't (can't, couldn't, didn't, mustn't, isn't, wasn't …) (TASK-642).
const isWrappedNegation = (word) => (/^م.+ش$/.test(word) && word.length > 3) || /n't$/.test(word);

const ARABIC_QUESTIONS = new Set(['ليه', 'لماذا', 'لمه', 'ليش', 'مين', 'هل', 'ايه', 'ايش', 'امتي', 'متي', 'فين', 'اين', 'ازاي', 'كيف', 'كام', 'انهي']);
const ENGLISH_QUESTIONS = new Set(['why', 'who', 'whom', 'whose', 'what', 'what\'s', 'whats', 'when', 'where', 'how', 'which', 'did', 'didn\'t', 'does', 'do', 'is', 'are', 'was', 'were', 'has', 'have', 'hasn\'t', 'haven\'t', 'isn\'t', 'should', 'shall', 'may']);
const POLITE = new Set(['ممكن', 'سمحت', 'فضلك', 'ياريت', 'عايزك', 'عاوزك', 'محتاجك', 'تقدر', 'can', 'could', 'would', 'will', 'please', 'pls']);
// The objects «انشر» and «ارفع» may have: what git has, all of the work, a version, a place on the remote.
const OBJECTS = new Set(['لقطه', 'اللقطه', 'snapshot', 'ريبو', 'الريبو', 'repo', 'فرع', 'الفرع', 'الفروع', 'برانش', 'البرانش', 'الكود', 'التغييرات', 'التعديلات', 'المسوده', 'مسوده', 'الريموت', 'جيت', 'جيتهاب',
  'github', 'git', 'origin', 'remote', 'branch', 'commits', 'الكوميتات', 'npm', 'main', 'الشغل', 'شغلي', 'كله', 'كلها', 'الكل', 'كل', 'اللي', 'عملته',
  'عملتها', 'تاني', 'كمان', 'work', 'نسخه', 'النسخه', 'اصدار', 'الاصدار', 'ريليز', 'version', 'release', 'tag', 'جديده', 'الجديده', 'جديد', 'الجديد',
  'علي', 'في', 'ل', 'الي', 'to', 'it', 'them', 'this', 'that', 'the', 'changes', 'code', 'commit', 'everything', 'all', 'again', 'tags', 'my', 'your', 'our']);
const RELEASE_WORDS = new Set(['نسخه', 'النسخه', 'اصدار', 'الاصدار', 'ريليز', 'version', 'release', 'tag']);
// Words around an order that are not its object: «تمام ارفع», «ايوه ارفع دلوقتي», «ادمج و ارفع».
const FILLER = new Set(['تمام', 'ايوه', 'ايوا', 'اوك', 'اوكي', 'يلا', 'طيب', 'طب', 'ماشي', 'حلو', 'كده', 'خلصنا', 'خلاص', 'دلوقتي', 'دلوقت', 'الان', 'حالا',
  'بقي', 'نعم', 'و', 'شكرا', 'ok', 'okay', 'yes', 'yeah', 'sure', 'now', 'please', 'lgtm', 'and', 'thanks', 'thx']);
// The objects a merge word may have, besides a pull request, #12, task-532, 532 or a branch name: what else is a git merge.
const MERGE_OBJECTS = new Set(['الفرع', 'فرع', 'المسوده', 'مسوده', 'draft', 'البرانش', 'برانش', 'branch', 'main', 'origin', 'it', 'this', 'that', 'the', 'in', 'into', 'to',
  'في', 'علي', 'ل', 'الي']);
// After a merge word one pronoun is a git object ("merge it", «ادمجه»); a plural one or two are cards made one ("merge them", "merge this into that").
const PRONOUNS = new Set(['it', 'this', 'that', 'them', 'these', 'those', 'ده', 'دي', 'دول', 'هو', 'هي', 'هم']);
const PLURAL_PRONOUNS = new Set(['them', 'these', 'those', 'دول', 'هم']);
// Two names joined by these are two tasks or cards made one («ادمج 270 و 271», "merge TASK-1 into TASK-2").
const JOINERS = new Set(['و', 'مع', 'and', 'into', 'with']);
const isForReview = (word) => /^(?:لل|ل)?مراجعه$/.test(word) || word === 'review';

// A word only git has: a branch, tag or version (ci/nightly-41, task-7, 1.8.0, v1.9.0, #12); not 1M or 403.
const isGitName = (word) => (/^[A-Za-z0-9][\w./-]*\w$/.test(word) && /[/.-]/.test(word)) || /^v\d+(?:\.\d+)*$/i.test(word) || /^#\d+$/.test(word);
const isVersion = (word) => /^v?\d+(?:\.\d+)+$/i.test(word);

const LIST_ITEM = /^\s*(?:\d+[.)-]|[-*•])\s+/;
// The lines that can approve: not quoted with ">", not inside ``` fences, not indented, not the items of a list of two or more.
const ownLines = (text) => {
  let fenced = false;
  const lines = String(text || '').split('\n').filter((line) => {
    if (/^\s*```/.test(line)) { fenced = !fenced; return false; }
    return !fenced && !/^\s*>/.test(line) && !/^(?: {4}|\t)/.test(line);
  });
  const isList = lines.filter((line) => LIST_ITEM.test(line)).length >= 2;
  return lines.filter((line) => !(isList && LIST_ITEM.test(line))).join('\n');
};

// The clauses of a text: [{ text, asks }] where asks: it ends with a question mark.
const clausesOf = (text) => [...ownLines(text).matchAll(/((?:[^\n!?؟;،,.]|\.(?!\s|$))+)([\n!?؟;،,.]*)/g)]
  .map(([, body, end]) => ({ text: body, asks: /[?؟]/.test(end) }));

// 'retract' (a negation or a deferral), 'void' (asks, reports, cancels, quotes, offers a choice) or '' for one clause.
const voidOf = (words, plain, asks) => {
  if (words.some((word, at) => RETRACTING.has(word) || RETRACTING.has(plain[at]) || isWrappedNegation(word))) return 'retract';
  const said = plain.map((word, at) => (CANCELLING.has(words[at]) ? words[at] : word)).filter((word) => !FILLER.has(word));
  if (said.some((word) => CANCELLING.has(word)) && said.every((word) => CANCELLING.has(word) || CALLED_OFF.has(word) || ENGLISH.has(word))) return 'retract';
  const polite = plain.some((word) => POLITE.has(word));
  // a question is read from the first word that is no filler: "ok should I …". "so" is skipped here only: in FILLER, "so push it" would be an order
  const lead = plain.findIndex((word) => !FILLER.has(word) && word !== 'so');
  // "can I …", "could I …" ask for leave; "can you …" is a polite request
  const asksLeave = (plain[lead] === 'can' || plain[lead] === 'could') && plain[lead + 1] === 'i';
  if (plain.some((word) => ARABIC_QUESTIONS.has(word)) || ENGLISH_QUESTIONS.has(plain[lead]) || asksLeave || (asks && !polite)) return 'void';
  if (words.some((word, at) => VOIDING.has(word) || VOIDING.has(plain[at]) || REPORTS.has(word) || ENGLISH_PAST.test(word))) return 'void';
  // the past of an Arabic verb: «نشرت», «رفعته», «اتدمجت», «اترفعت», «انشرت», «تم الدمج»
  if (plain.some((word) => (/^ا?ت(?:نشر|رفع|دمج|طلق)/.test(word) && !verbOf(word)) || /^ا?(?:نشر|رفع|دمج|طلق)ت/.test(word) || word === 'تم')) return 'void';
  return '';
};

const namesRelease = (raw, plain) => raw.some(isVersion) || plain.some((word) => RELEASE_WORDS.has(word));
const isMergeWord = (word) => word === 'merge' || verbOf(word)?.stem === 'دمج';
const isActionWord = (word) => Boolean(word) && (ENGLISH.has(word) || Boolean(verbOf(word)));
// «ادمج 18 وبعدين ارفع 1.8.0», «ثم ارفع», "merge 18 then release 1.8.0": an order of steps, not a deferral; read as "and". Only between
// a merge word and an action word, in a clause that names a release: «وبعدين» anywhere else still takes the message back.
const isThen = (words, plain, at) => (plain[at] === 'then' || plain[at] === 'ثم' || words[at] === 'وبعدين' || (words[at] === 'بعدين' && words[at - 1] === 'و'))
  && isActionWord(plain[at + 1]) && plain.slice(0, at).some(isMergeWord);

// Where the order of a clause starts: after the last and / then / ثم / و (alone, or on the verb: «وادمجه») before its first action word,
// or 0. Only when the step before it starts with a known imperative (TASK-642): "run the tests and push it", «أعد فحص Linux ثم ادمجه»;
// anything else ("you could test and merge it", «نفسي اراجع وادمجه», "rule: test and merge it") approves nothing. Not before the noun
// «إطلاق», which opens an order only at the start (below).
const STEP_JOINERS = new Set(['and', 'then', 'ثم', 'و', 'وبعدين']);
// The steps that are orders themselves: a known imperative first, after filler words only ("please", «تمام»), or an action word.
const IMPERATIVES = new Set(['run', 'rerun', 'fix', 'test', 'retest', 'check', 'recheck', 'rebase', 'review', 'build', 'rebuild', 'update', 'commit', 'squash',
  'go', 'verify', 'lint', 'format', 'finish', 'add', 'pull', 'fetch', 'sync', 'bump', 'tag',
  'اعد', 'راجع', 'صلح', 'شغل', 'افحص', 'اختبر', 'حدث', 'جهز', 'كمل', 'نضف', 'تمام']);
const stepIsOrder = (words, plain, end) => {
  let lead = 0;
  while (lead < end && FILLER.has(plain[lead])) lead += 1;
  if (lead >= end) return true; // "ok and push it", «تمام وادمجه»
  return IMPERATIVES.has(plain[lead]) || isActionWord(plain[lead]);
};
const orderStart = (words, plain) => {
  const first = plain.findIndex((word) => isActionWord(word) || MAKE.has(word));
  if (first <= 0 || verbOf(plain[first])?.noun) return 0;
  let cut = 0;
  if (words[first] !== plain[first] && /^و/.test(words[first])) cut = first;
  else for (let at = first - 1; at > 0; at -= 1) if (STEP_JOINERS.has(plain[at]) || STEP_JOINERS.has(words[at])) { cut = at + 1; break; }
  if (!cut) return 0;
  const joinerAt = cut === first && words[first] !== plain[first] ? first : cut - 1;
  return stepIsOrder(words, plain, joinerAt) ? cut : 0;
};

// The kinds one clause asks for (a Set), 'retract', 'void', or null.
const clauseKinds = (clause, { opening = true } = {}) => {
  const written = clause.text.split(/\s+/).map((word) => word.replace(PUNCTUATION, '')).filter(Boolean);
  const writtenWords = written.map(normalized);
  const writtenPlain = writtenWords.map((word) => word.replace(CONJUNCTION, ''));
  const releasing = namesRelease(written, writtenPlain);
  const then = writtenPlain.map((word, at) => releasing && isThen(writtenWords, writtenPlain, at));
  const [allRaw, allWords, allPlain] = [written, writtenWords, writtenPlain].map((list) => list.map((word, at) => (then[at] ? 'and' : word)));
  // the whole clause is judged for negations, questions and reports first
  const why = voidOf(allWords, allPlain, clause.asks);
  if (why) return why;
  // "run the tests and push it", «أعد فحص Linux لطلب 21 ثم ادمجه»: an order after and / then / ثم / و starts a clause of its own, and the
  // words before it are another step, not its objects (TASK-642)
  const start = orderStart(allWords, allPlain);
  const [raw, words, plain] = [allRaw, allWords, allPlain].map((list) => list.slice(start));
  const polite = plain.some((word) => POLITE.has(word));
  const firstWord = plain.findIndex((word) => !FILLER.has(word));
  const kinds = new Set();
  const used = new Set(); // the words that are actions or forms of address, not objects
  let needsObject = null; // «انشر», «ارفع»: decided once their objects are known
  let needsObjectAt = -1;
  let needsVersion = null; // «أطلق», «إطلاق»: decided once their objects are known, and only with a version
  let needsVersionAt = -1;
  const passed = new Set(); // the action words that passed their own object check
  const english = []; // [at, kinds] of English action words: decided once the words after them are known
  const actions = []; // where each action word stands, to tell which words belong to which
  const merges = []; // [at, pronouns, plural] of each merge word: its verb ending counts as a pronoun
  plain.forEach((word, at) => {
    if (used.has(at)) return;
    const before = plain[at - 1];
    if (word === 'يا' || before === 'يا') { used.add(at); return; } // «ارفع يا باشا»
    const verb = verbOf(word);
    if (verb) {
      used.add(at);
      if (verb.noun && MAKE.has(before)) used.add(at - 1); // «اعمل إطلاق v1.8.1»
      else if (verb.noun && !polite && !(opening && at === firstWord)) return; // «ملاحظات إطلاق», «موضوع تاني. إطلاق v1.8.1»
      else if (verb.request && !polite && at !== firstWord && !FILLER.has(before)) return; // «انت تنشر كتير»
      else if (verb.atStart && !verb.request && at !== firstWord && !FILLER.has(before) && before !== 'ثم' && words[at] === word) return; // «اللي أطلق»
      actions.push(at);
      if (verb.kinds.includes('merge')) merges.push([at, SINGULAR_ENDING.test(verb.ending) ? 1 : 0, PLURAL_ENDING.test(verb.ending)]);
      if (verb.needsObject) { needsObject = verb; needsObjectAt = at; }
      else if (verb.needsVersion) { needsVersion = verb; needsVersionAt = at; }
      else verb.kinds.forEach((kind) => kinds.add(kind));
      return;
    }
    if (MAKE.has(before) && NOUNS.has(word)) {
      used.add(at); used.add(at - 1); actions.push(at);
      if (NOUNS.get(word).includes('merge')) merges.push([at, 0, false]);
      NOUNS.get(word).forEach((kind) => kinds.add(kind));
      return;
    }
    // «ادمج طلب 20», «ادمج الطلب #20»: a pull request by its number, the object of a merge (a pull request is opened only below)
    // not «وطلب 21»: a second request joined on is two names, which the merge check below must see
    if (/^(?:ال)?طلب$/.test(word) && words[at] === word && /^#?\d+$/.test(raw[at + 1] || '')) { used.add(at); return; }
    // a pull request, after «افتح», «اعمل», «ابعت», open … (an article between): «افتح طلب الدمج», «افتح بي ار», "open a PR"
    const pair = (word === 'طلب' && /^(?:ال)?دمج$/.test(plain[at + 1] || '')) || (['pull', 'merge'].includes(word) && plain[at + 1] === 'request')
      || (word === 'بي' && plain[at + 1] === 'ار');
    if (pair || word === 'pr' || word === 'prs') {
      used.add(at);
      if (pair) used.add(at + 1);
      let lead = at - 1;
      while (lead >= 0 && ARTICLES.has(plain[lead])) lead -= 1;
      if (OPEN.has(plain[lead])) { used.add(lead); PUSH.forEach((kind) => kinds.add(kind)); }
      return;
    }
    const onlyLeadsBefore = actions.length > 0 || plain.slice(0, at).every((other, i) => used.has(i) || FILLER.has(other) || POLITE.has(other) || ENGLISH_LEAD.has(other) || MAKE.has(other) || ENGLISH_BEFORE.has(other));
    if (ENGLISH.has(word) && (at === firstWord || ENGLISH_LEAD.has(before) || MAKE.has(before)) && onlyLeadsBefore && !ENGLISH_NOUN_AFTER.has(plain[at + 1])) {
      used.add(at);
      actions.push(at);
      english.push([at, ENGLISH.get(word)]);
      if (word === 'merge') merges.push([at, 0, false]);
    }
  });
  // the action word a word belongs to: the last one before it
  const actionBefore = (at) => actions.filter((from) => from < at).pop();
  const afterMerge = (at) => merges.some(([from]) => from === actionBefore(at));
  // «ادمج 18 وارفع 1.8.0», «ادمج طلب 20 وارفع الشغل»: the merge's number is no object of the «ارفع» (only where a release is named or
  // the «ارفع» has an object of its own: «ادمج 18 وارفع» stays a merge alone)
  const pushHasObject = needsObjectAt >= 0 && plain.some((word, at) => at > needsObjectAt && !used.has(at) && !FILLER.has(word) && !POLITE.has(word));
  const fits = (word, at) => used.has(at) || FILLER.has(word) || POLITE.has(word) || OBJECTS.has(word) || isGitName(raw[at]) || isVersion(word)
    || ((releasing || pushHasObject) && /^#?\d+$/.test(word) && afterMerge(at));
  if (needsObject && plain.every(fits) && !plain.some(isForReview)) { needsObject.kinds.forEach((kind) => kinds.add(kind)); passed.add(needsObjectAt); }
  if (needsVersion && raw.some(isVersion) && plain.every(fits)) { needsVersion.kinds.forEach((kind) => kinds.add(kind)); passed.add(needsVersionAt); }
  for (const [from, found] of english) {
    // a merge has its own check below; the others: the words after them must be what git has ("push it", "publish to npm", "release 1.9.0")
    if (found.includes('merge') || plain.every((word, at) => at <= from || fits(word, at))) { found.forEach((kind) => kinds.add(kind)); passed.add(from); }
  }
  if (kinds.has('merge')) {
    const isName = (at) => isGitName(raw[at]) || /^#?\d+$/.test(raw[at]);
    // a version after another action word is what that one releases or pushes, not a second name to merge
    const names = plain.filter((word, at) => isName(at) && !(isVersion(word) && actionBefore(at) !== undefined && !afterMerge(at))).length;
    // whether a merge word names its own object before the next action word: a name or number, one pronoun, «ادمجه»
    const ownObject = ([from, pronouns]) => {
      const next = actions.find((at) => at > from) ?? plain.length;
      return pronouns > 0 || plain.slice(from + 1, next).some((word, i) => isName(from + 1 + i) || PRONOUNS.has(word));
    };
    const mergeBefore = (at) => merges.filter(([from]) => from < at).pop();
    // «ادمج 18 وارفع النسخة», "merge PR 20 and push the work", «ادمج وارفع الشغل»: the words after a later action word are its objects,
    // judged by its own check above, not the merge's; but only where the merge named its own object or that action passed its check:
    // «ادمج وارفع الملفين», "merge and push the two files" stay no merge, and a plural pronoun anywhere ("merge and push them", «ادمجه وارفع دول»)
    // is cards made one, as before
    const ownedByLater = (at) => {
      const action = actionBefore(at);
      if (action === undefined || afterMerge(at)) return false;
      const merge = mergeBefore(action);
      return passed.has(action) || (merge !== undefined && ownObject(merge));
    };
    const gitObject = (word, at) => used.has(at) || FILLER.has(word) || POLITE.has(word) || MERGE_OBJECTS.has(word) || isName(at)
      || (RELEASE_WORDS.has(word) && actionBefore(at) !== undefined && !afterMerge(at)) || (ownedByLater(at) && !PLURAL_PRONOUNS.has(word));
    // the pronouns after each merge word, up to the next action word: «ادمجه وارفعه», "merge it and push it" have one each
    const manyPronouns = merges.some(([from, pronouns, plural]) => {
      const next = actions.find((at) => at > from) ?? plain.length;
      const after = plain.slice(from + 1, next);
      return plural || after.some((word) => PLURAL_PRONOUNS.has(word)) || pronouns + after.filter((word) => PRONOUNS.has(word)).length >= 2;
    });
    if (!plain.every(gitObject) || manyPronouns || (names >= 2 && plain.some((word) => JOINERS.has(word)))) kinds.delete('merge');
  }
  if (!kinds.size) return null;
  if (kinds.has('push')) {
    // «ارفع 1.8.0», «انشر النسخة», "push the release": a release too; «انشر على npm»: an npm publish too
    if (releasing) kinds.add('release');
    if (plain.includes('npm')) kinds.add('publish');
  }
  return kinds;
};

// { kinds } a text approves, sorted. A clause that takes back voids the whole message.
const approvalIn = (text) => {
  const kinds = new Set();
  for (const [index, clause] of clausesOf(text).entries()) {
    // the noun «إطلاق» opens an order only in the first clause or after a clause that asked for something
    const found = clauseKinds(clause, { opening: index === 0 || kinds.size > 0 });
    if (found === 'retract') return { kinds: [] };
    if (found instanceof Set) found.forEach((kind) => kinds.add(kind));
  }
  return { kinds: [...kinds].sort() };
};

// How the guard's message to the session shows a go-ahead it can ask the owner for.
const ASK_EXAMPLE = '«انشر <branch>» or "push <branch>"';

module.exports = { approvalIn, ASK_EXAMPLE };
