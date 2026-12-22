// The task files as they were when each worktree's branch was cut from main: what lib/task-copies.js compares a copy with.
// Git is asked only when something moved: one `merge-base` for a worktree when its commit or main's changed, one `ls-tree` for a merge base
// not seen before, one `cat-file --batch` for all the old files that are needed and not read yet. Nothing on a build where no commit
// moved. A file is known by its blob id, so a copy nobody touched is told from its content alone, without reading the old one.
const crypto = require('crypto');

const RETRY_MS = 60 * 1000; // a git that gave no answer is not asked again on every build
const TASK_FILE = /^task-(\d+(?:\.\d+)*)(?!\d)[^/]*\.md$/i;
const NO_FILES = new Map();

// The id git gives a file with this content.
const blobIdOf = (text) => { const body = Buffer.from(text, 'utf8'); return crypto.createHash('sha1').update(`blob ${body.length}\0`).update(body).digest('hex'); };

const taskIdOfFile = (name) => { const found = TASK_FILE.exec(name); return found ? `TASK-${found[1]}` : ''; };

// `git ls-tree -z` -> Map(TASK id -> [blob ids])
const parseTree = (text) => {
  const files = new Map();
  for (const line of String(text).split('\0')) {
    const [about, name = ''] = line.split('\t');
    const id = taskIdOfFile(name.split('/').pop());
    const [, kind, blob] = about.trim().split(/\s+/);
    if (id && kind === 'blob') files.set(id, [...(files.get(id) || []), blob]);
  }
  return files;
};

// `git cat-file --batch` output (bytes) -> Map(blob id -> text)
const parseBatch = (bytes) => {
  const texts = new Map();
  for (let at = 0; at < bytes.length;) {
    const end = bytes.indexOf(10, at);
    if (end < 0) break;
    const [blob, kind, size] = bytes.toString('utf8', at, end).split(' ');
    at = end + 1;
    if (kind === 'missing' || size === undefined) continue;
    texts.set(blob, bytes.toString('utf8', at, at + Number(size)));
    at += Number(size) + 1;
  }
  return texts;
};

// run(args, { input, raw }) -> { ok, out, code }; tasksPath: the tasks folder from where git runs; read(text) -> what is kept of a file.
const createTaskBases = ({ run, tasksPath, read, now = Date.now }) => {
  let bases = new Map(); // "main head|worktree head" -> { base, retryAt }
  let trees = new Map(); // merge base -> { files, retryAt }
  let rows = new Map(); // blob id -> what read() kept
  const isKnown = (entry) => Boolean(entry) && (!entry.retryAt || entry.retryAt > now());

  // Map(worktree head -> Map(TASK id -> [blob ids])), for these worktree heads; `forget`: drop the answers not asked for here.
  const filesAt = async (mainHead, heads, { forget = false } = {}) => {
    const wanted = [...new Set(heads)].filter((head) => head && mainHead);
    const nextBases = new Map();
    await Promise.all(wanted.map(async (head) => {
      const key = `${mainHead}|${head}`;
      if (isKnown(bases.get(key))) { nextBases.set(key, bases.get(key)); return; }
      if (head === mainHead) { nextBases.set(key, { base: head }); return; }
      const answer = await run(['merge-base', mainHead, head]);
      // exit 1: two histories with nothing in common, a real answer
      nextBases.set(key, answer.ok || answer.code === 1 ? { base: answer.ok ? answer.out : '' } : { base: '', retryAt: now() + RETRY_MS });
    }));
    const nextTrees = new Map();
    await Promise.all([...new Set([...nextBases.values()].map((entry) => entry.base).filter(Boolean))].map(async (base) => {
      if (isKnown(trees.get(base))) { nextTrees.set(base, trees.get(base)); return; }
      const answer = await run(['ls-tree', '-z', base, '--', `${tasksPath}/`]);
      nextTrees.set(base, answer.ok ? { files: parseTree(answer.out) } : { files: NO_FILES, retryAt: now() + RETRY_MS });
    }));
    bases = forget ? nextBases : new Map([...bases, ...nextBases]);
    trees = forget ? nextTrees : new Map([...trees, ...nextTrees]);
    return new Map(wanted.map((head) => [head, nextTrees.get(nextBases.get(`${mainHead}|${head}`).base)?.files || NO_FILES]));
  };

  // Map(blob id -> text), straight from git
  const readTexts = async (blobs) => {
    if (!blobs.length) return new Map();
    const answer = await run(['cat-file', '--batch'], { input: `${blobs.join('\n')}\n`, raw: true });
    return answer.ok ? parseBatch(answer.out) : new Map();
  };

  // Map(blob id -> what read() kept of that old file); `forget`: drop the ones not asked for here.
  const readBlobs = async (blobs, { forget = false } = {}) => {
    const wanted = [...new Set(blobs)];
    for (const [blob, text] of await readTexts(wanted.filter((blob) => !rows.has(blob)))) rows.set(blob, read(text));
    const found = new Map(wanted.filter((blob) => rows.has(blob)).map((blob) => [blob, rows.get(blob)]));
    if (forget) rows = found;
    return found;
  };
  return { filesAt, readBlobs, readTexts };
};

module.exports = { blobIdOf, taskIdOfFile, parseTree, parseBatch, createTaskBases };
