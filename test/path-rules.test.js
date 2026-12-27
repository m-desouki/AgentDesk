// lib/path-rules.js as Windows runs it, on every system: loaded with path.win32 and a made-up file system.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'lib', 'path-rules.js'), 'utf8');

// Nothing exists for realpath; `links` maps a full path to what the link there names.
const onWindows = (links = {}) => {
  const fakeFs = {
    realpathSync: () => { throw new Error('ENOENT'); },
    readlinkSync: (at) => { if (at in links) return links[at]; throw new Error('EINVAL'); },
  };
  const loaded = { exports: {} };
  new Function('require', 'module', SOURCE)((name) => ({ fs: fakeFs, path: path.win32 }[name]), loaded);
  return loaded.exports;
};

test('Windows: a path that does not exist yet keeps one drive', () => {
  const { realTarget, leadsOutside, confinedProblem } = onWindows();
  assert.strictEqual(realTarget('C:\\work\\project\\new\\file.json'), 'C:\\work\\project\\new\\file.json');
  assert.strictEqual(realTarget('\\\\server\\share\\new\\file'), '\\\\server\\share\\new\\file');
  assert.strictEqual(leadsOutside('C:\\work\\project', 'C:\\work\\project\\backlog'), false);
  assert.strictEqual(confinedProblem('C:\\work\\project', 'tasks', 'C:\\work\\project\\backlog'), '');
});

test('Windows: a link to a full path is followed to that path, and one that leads out is seen', () => {
  const { realTarget, leadsOutside } = onWindows({ 'C:\\work\\project\\out': 'D:\\elsewhere' });
  assert.strictEqual(realTarget('C:\\work\\project\\out\\new'), 'D:\\elsewhere\\new');
  assert.strictEqual(leadsOutside('C:\\work\\project', 'C:\\work\\project\\out\\new'), true);
});
