// The words of the push guard (lib/push-guard.js, TASK-532): which actions an owner's message names, in Arabic or English. Words the check
// matches in the owner's text; nothing in here is shown to the owner. No magic word is asked for, so it follows how the owner writes:
// «انشر ci/batch-2026-12-27 وافتح طلب الدمج المسودة» names a publish and a pull request; «ادمج» a merge; "push it" a push. A word under a
// negation («لا تنشر», «متنشرش», "don't push") does not count. No dependencies.

// One form for Arabic letters: no marks or tatweel, one alef; lower case.
const normalized = (text) => String(text || '').replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').toLowerCase();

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
const NEGATIONS = new Set(['لا', 'ما', 'مش', 'بلاش', 'بدون', 'don\'t', 'dont', 'not', 'never', 'no', 'without']);
// Egyptian negation wraps the verb: متنشرش، مترفعش، متدمجهاش.
const isWrappedNegation = (word) => /^م.+ش$/.test(word) && word.length > 3;
const SEPARATORS = /[\s،,.!?؟:;()"«»]+/;
const CONJUNCTION = /^(?:و|ف)(?=.{3})/; // «وافتح»، «فانشر»

// The kinds of action a normalized text names: push, pr, merge, release, publish (sorted).
const kindsIn = (text) => {
  const kinds = new Set();
  const words = normalized(text).replace(PR_PHRASE, ' pull-request ').replace(/do not/g, 'don\'t').split(SEPARATORS).filter(Boolean);
  words.forEach((word, at) => {
    if (NEGATIONS.has(words[at - 1]) || isWrappedNegation(word)) return;
    const bare = word.replace(CONJUNCTION, '');
    for (const { kinds: found, test } of STEMS) if (test.test(bare) || test.test(word)) found.forEach((kind) => kinds.add(kind));
  });
  return [...kinds].sort();
};

// How the guard's message to the session shows a go-ahead it can ask the owner for.
const ASK_EXAMPLE = '«انشر <branch>» or "push <branch>"';

module.exports = { kindsIn, ASK_EXAMPLE };
