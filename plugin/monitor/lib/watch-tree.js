// Watches a folder and everything below it.
// macOS and Windows do that natively. On Linux, Node's recursive fs.watch puts a watch on every FILE, and a file replaced by
// rename (how git, most editors and this monitor's own writers save) is a new file nobody watches: the first save is seen, every
// later one is lost until the server's 30-second refresh. A watch on the FOLDER sees each file in it by name, whichever file has the
// name now, so on Linux this watches each folder instead, and follows folders that appear, go, or are replaced.
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const NATIVE = process.platform === 'darwin' || process.platform === 'win32';

// Events: 'change' (eventType, path relative to root), 'error' (the root cannot be watched any more), 'close'.
class FolderWatcher extends EventEmitter {
  constructor(root) {
    super();
    this.root = root;
    this.folders = new Map(); // relative path -> { ino, watcher }
    this.closed = false;
    this.add('', false); // throws when the root is missing, as fs.watch does
  }

  add(rel, announce) {
    const dir = path.join(this.root, rel);
    const watcher = fs.watch(dir, (type, name) => this.seen(rel, type, name));
    watcher.on('error', () => (rel ? this.drop(rel) : this.fail(new Error(`${dir} cannot be watched any more`))));
    let ino;
    try { ino = fs.statSync(dir).ino; } catch (e) { watcher.close(); throw e; } // gone since the watch was set
    this.folders.set(rel, { ino, watcher });
    // read after the watch is set, so nothing created in between is missed
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const child = path.join(rel, entry.name);
      if (entry.isDirectory()) this.tryAdd(child, announce);
      else if (announce) this.emit('change', 'rename', child); // it came with a new folder: no event of its own
    }
  }

  // A folder below the root that is gone again, or not readable, is not the end of the watch.
  tryAdd(rel, announce) { try { this.add(rel, announce); } catch { this.drop(rel); } }

  seen(rel, type, name) {
    if (this.closed) return;
    if (!name) { this.emit('change', type, rel); return; }
    const child = path.join(rel, String(name));
    if (type === 'rename') this.refresh(child);
    if (type === 'rename' && !fs.existsSync(this.root)) { this.fail(new Error(`${this.root} is gone`)); return; }
    this.emit('change', type, child);
  }

  refresh(rel) {
    let stat = null;
    try { stat = fs.lstatSync(path.join(this.root, rel)); } catch { /* gone */ }
    const isFolder = Boolean(stat) && stat.isDirectory();
    const known = this.folders.get(rel);
    if (known && isFolder && known.ino === stat.ino) return;
    if (known) this.drop(rel);
    if (isFolder) this.tryAdd(rel, true);
  }

  drop(rel) {
    for (const [key, { watcher }] of this.folders) {
      if (key !== rel && !key.startsWith(`${rel}${path.sep}`)) continue;
      this.folders.delete(key);
      watcher.close();
    }
  }

  fail(error) { if (!this.closed) this.emit('error', error); }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const { watcher } of this.folders.values()) watcher.close();
    this.folders.clear();
    this.emit('close');
  }
}

// onEvent(eventType, relativePath). Returns an object with on('error' | 'close') and close(), like fs.watch.
const watchTree = (dir, onEvent, { native = NATIVE } = {}) => {
  if (native) return fs.watch(dir, { recursive: true }, onEvent);
  const watcher = new FolderWatcher(dir);
  watcher.on('change', onEvent);
  return watcher;
};

module.exports = { watchTree };
