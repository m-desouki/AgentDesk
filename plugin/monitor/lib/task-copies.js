// One task, several copies of its file: the project's own checkout ("main" below) and every worktree that holds one. What the page
// shows of it is decided field by field against the file as it was when the worktree's branch was cut (the merge base):
//   - a worktree's value counts only where that branch itself changed it. An old copy, or one where only another line was edited,
//     says nothing about the status;
//   - what main did not change since then takes the branch's value (two branches changed it: the one written last);
//   - what both changed is main's: status, title, texts. Ticked criteria and notes are joined instead, nobody's are lost;
//   - a task main archived, completed or removed has no live copy, whatever a worktree still holds.
// Where git knows no such file (a backlog that git ignores, a copy made by hand) main's values stand, and only the ticks and notes of a
// copy written later are added. A task that only a worktree has is shown as it is there. Pure: no files, no git. No dependencies.
const { timeOf } = require('./backlog-time');

// A copy is a doc: { created, updated, fields: { name: value }, lists: { name: [{ text, done }] }, notes }.
const stampOf = (doc) => timeOf(doc.updated) || timeOf(doc.created) || 0;
const plain = (value) => (value === undefined || value === null || (Array.isArray(value) && !value.length) ? '' : JSON.stringify(value));
const isSame = (a, b) => plain(a) === plain(b);
// Two branches can give the same number to two new tasks: only the same task's ticks and notes are joined.
const isSameTask = (a, b) => (a.created && b.created ? a.created === b.created : isSame(a.fields.title, b.fields.title));

// Each criterion with a name of its own: its text, and which one of that text it is.
const keyed = (list = []) => {
  const seen = new Map();
  return list.map((item) => { const n = (seen.get(item.text) || 0) + 1; seen.set(item.text, n); return { ...item, key: `${n}|${item.text}` }; });
};
const textsOf = (list) => list.map((item) => item.key).join('\n');

const joinLists = (main, copies, name) => {
  const mine = keyed(main.lists[name]);
  const theirs = copies.map(({ doc, base }) => ({ list: keyed(doc.lists[name]), base: base ? keyed(base.lists[name]) : null }));
  const rewritten = theirs.find(({ list, base }) => base && textsOf(base) === textsOf(mine) && textsOf(list) !== textsOf(base));
  const doneIn = (list, key) => (list || []).find((item) => item.key === key)?.done;
  return (rewritten ? rewritten.list : mine).map(({ key, text, done }) => {
    let value = doneIn(mine, key);
    for (const { list, base } of theirs) {
      const ticked = doneIn(list, key);
      const before = doneIn(base, key);
      if (ticked === undefined || ticked === before) continue;
      if (value !== undefined && value === before) { value = ticked; break; } // the branch changed it, main did not
      value = Boolean(value) || ticked;
    }
    return { text, done: value === undefined ? done : value };
  });
};

const joinNotes = (main, copies) => copies.reduce((notes, { doc, base }) => {
  const theirs = doc.notes || '';
  const before = base ? base.notes || '' : '';
  if (!theirs || (base && theirs === before) || notes.includes(theirs)) return notes;
  if (base && notes === before) return theirs; // only this branch wrote
  if (theirs.startsWith(notes)) return theirs;
  const added = before && theirs.startsWith(before) ? theirs.slice(before.length).trim() : theirs;
  return notes.includes(added) ? notes : [notes, added].filter(Boolean).join('\n\n');
}, main.notes || '');

// main: main's doc. copies: [{ doc, base, branch }] of the worktrees whose file differs from main's; base: the doc at the merge base,
// null when git knows none. Answers { doc, branch }: branch is the worktree that changed something last, '' when main says it all.
const joinCopies = (main, copies) => {
  const changed = copies
    .filter(({ doc, base }) => base || (isSameTask(main, doc) && stampOf(doc) > stampOf(main)))
    .sort((a, b) => stampOf(b.doc) - stampOf(a.doc));
  if (!changed.length) return { doc: main, branch: '' };
  const based = changed.filter(({ base }) => base);
  const contributors = new Set();
  const fields = { ...main.fields };
  for (const name of new Set(based.flatMap(({ doc, base }) => [...Object.keys(doc.fields), ...Object.keys(base.fields)]))) {
    const from = based.find(({ doc, base }) => !isSame(doc.fields[name], base.fields[name]) && isSame(main.fields[name], base.fields[name]));
    if (!from) continue;
    if (from.doc.fields[name] === undefined) delete fields[name]; else fields[name] = from.doc.fields[name];
    contributors.add(from);
  }
  const lists = Object.fromEntries(Object.keys(main.lists).map((name) => [name, joinLists(main, changed, name)]));
  const notes = joinNotes(main, changed);
  // whose ticks or notes made a difference: the copies that hold something main's file does not
  if (!isSame(lists, main.lists) || notes !== (main.notes || '')) for (const copy of changed) if (!isSame(copy.doc.lists, (copy.base || main).lists) || (copy.doc.notes || '') !== ((copy.base || main).notes || '')) contributors.add(copy);
  if (!contributors.size) return { doc: main, branch: '' };
  const last = changed.find((copy) => contributors.has(copy));
  return { doc: { ...main, fields, lists, notes, updated: stampOf(last.doc) > stampOf(main) ? last.doc.updated || last.doc.created : main.updated }, branch: last.branch };
};

// Was this file written for a task that did not exist yet when the other one of the same id was put away? Backlog.md gives the number of
// an archived task out again.
const isLaterTask = (doc, away) => timeOf(doc.created) > stampOf(away);

// The live task, or null. main: main's doc or null; away: the doc main keeps in its archive or completed folder, or null; copies as above, with
// `inBase` true when the branch was cut from a commit that has the task's file; mainUnread: main has the file and it cannot be read.
const settleTask = ({ main, away = null, copies = [], mainUnread = false }) => {
  if (main) {
    if (away && stampOf(main) <= stampOf(away) && !isLaterTask(main, away)) return null; // put away, and the live file came back with a merge
    return joinCopies(main, copies);
  }
  const own = copies.filter((copy) => (away ? isLaterTask(copy.doc, away) : mainUnread || !(copy.base || copy.inBase))).sort((a, b) => stampOf(b.doc) - stampOf(a.doc));
  return own.length ? { doc: own[0].doc, branch: own[0].branch } : null;
};

module.exports = { settleTask, joinCopies };
