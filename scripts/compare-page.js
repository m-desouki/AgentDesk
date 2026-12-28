#!/usr/bin/env node
// Before a release: what did the published monitor page have that this one lacks? For maintainers; not in the plugin.
//   node scripts/compare-page.js [--published <tag or AgentDesk folder>] [--out <new or old folder>] [--accept <file>]
//                                [--widths 360,570,1400] [--languages ar,en]
// Both pages show the same made-up project (scripts/make-demo.js) in headless Chrome. A part is anything visible with an id or one of
// the data attributes below, named under the nearest id around it. Exit 0: nothing is missing; 1: something is, and it is not in the
// accepted list: the release stops; 2: could not look.
// The accepted list (default: .page-removals in this checkout, else in the main checkout; not in git): one removal a line, the part as
// printed, then " | ", where it is accepted ("*", or "en 1400 finished" with * for any field), " | " and the owner's answer.
// A line that starts with // is a comment. Words that differ are listed as warnings and stop nothing.
'use strict';
require('../plugin/monitor/lib/node-version').requireNode();

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { CHROME, startChrome } = require('../test/support/chrome');
const { forScript } = require('../test/support/for-script');

const REPO = path.join(__dirname, '..');
// Attributes that say what a part is. Those that carry a time, a measure or a row's whole state (data-since, data-key) are left out.
const NAMED = ['data-i18n', 'data-i18n-title', 'data-i18n-aria-label', 'data-i18n-placeholder', 'data-item', 'data-go', 'data-jump', 'data-view', 'data-fold',
  'data-cmd', 'data-type', 'data-target', 'data-line', 'data-kind', 'data-feed-kind', 'data-lang', 'data-grp', 'data-change', 'data-loose-phase', 'data-usage-period', 'data-report-kind'];
// Each is looked at on a freshly loaded page: the tabs, then what a button opens.
const VIEWS = [
  { name: 'now', click: [] }, { name: 'feed', click: ['#tabs [data-go="feed"]'] }, { name: 'team', click: ['#tabs [data-go="team"]'] },
  { name: 'finished', click: ['#since-toggle'] }, { name: 'waiting', click: ['#inbox-btn'] }, { name: 'ideas', click: ['#ideas-btn'] }, { name: 'settings', click: ['#gear'] },
  { name: 'all-tasks', click: ['#all-tasks-box > summary'] }, { name: 'archive', click: ['#archive-box > summary'] }, { name: 'search', click: ['#search-box > summary'] },
];

// ---- the comparison (no browser) ----
// found: Map of part -> Map of the places it was seen in ("en 570 now": language, width, view) -> the words it showed there.
// A second part of one name is "name (2)".
const missingParts = (published, candidate) => [...published].map(([part, places]) => ({ part, places: [...places.keys()].filter((place) => !candidate.get(part)?.has(place)) }))
  .filter((row) => row.places.length).sort((a, b) => a.part.localeCompare(b.part));

// What a second run changes by itself (clocks, commit names, estimates) is not a change of the page.
const steady = (text) => text.replace(/\b(?=[a-f]*\d)[0-9a-f]{7,10}\b/g, '#').replace(/\d+(:\d\d)+/g, '0:00').replace(/≈\s*\d+/g, '≈').replace(/\s+/g, '');
// One row for each part and language whose words differ where both pages show it.
const changedParts = (published, candidate) => {
  const rows = new Map();
  for (const [part, places] of published) {
    for (const [place, before] of places) {
      const after = candidate.get(part)?.get(place);
      if (after === undefined || steady(after) === steady(before)) continue;
      const key = `${part}\n${place.split(' ')[0]}`;
      if (!rows.has(key)) rows.set(key, { part, before, after, places: [] });
      rows.get(key).places.push(place);
    }
  }
  return [...rows.values()].sort((a, b) => a.part.localeCompare(b.part));
};

// A line: "part | places | the owner's answer". places: "*", or "language width view" with * for any, more than one with commas.
const readAccepted = (text) => text.split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('//')).map((line) => {
  const fields = line.split(' | ').map((field) => field.trim());
  const why = fields.length > 2 ? fields.pop() : '';
  const places = why ? fields.pop() : '';
  const patterns = places.split(',').map((place) => (place.trim() === '*' ? ['*', '*', '*'] : place.trim().split(/\s+/)));
  if (!why || patterns.some((pattern) => pattern.length !== 3)) throw new Error(`accepted list: "${line}" is not "part | places | the owner's answer" (places: "*", or "language width view" with * for any, commas between)`);
  return { part: fields.join(' | '), places, patterns, why };
});
const covers = (entry, row, place) => entry.part === row.part && entry.patterns.some((pattern) => place.split(' ').every((value, i) => pattern[i] === '*' || pattern[i] === value));
// open: missing where no line accepts it. stale: lines that accept nothing that is missing.
const judge = (missing, accepted) => ({
  open: missing.map((row) => ({ part: row.part, places: row.places.filter((place) => !accepted.some((entry) => covers(entry, row, place))) })).filter((row) => row.places.length),
  used: accepted.filter((entry) => missing.some((row) => row.places.some((place) => covers(entry, row, place)))),
  stale: accepted.filter((entry) => !missing.some((row) => row.places.some((place) => covers(entry, row, place)))),
});

// ---- the browser ----
// A part's name can hold a path (data-cmd copies one), and each side runs from folders of its own: such a folder is given a name of
// its role, so one part is named the same on both sides. A folder is replaced as written and as resolved, the longest first.
const unplaced = (folders) => {
  const spellings = folders.flatMap(([folder, as]) => [...new Set([folder, fs.realpathSync(folder)])].map((spelling) => [spelling, as])).sort((a, b) => b[0].length - a[0].length);
  return (text) => spellings.reduce((out, [spelling, as]) => out.split(spelling).join(as), text);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (get, what, timeoutMs = 30000) => {
  for (const end = Date.now() + timeoutMs; ;) {
    const value = await Promise.resolve().then(get).catch(() => null);
    if (value) return value;
    if (Date.now() > end) throw new Error(`no answer: ${what}`);
    await sleep(100);
  }
};
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const connect = (url) => new Promise((resolve, reject) => {
  const ws = new WebSocket(url);
  let next = 0; const waiting = new Map();
  ws.onmessage = (event) => { const message = JSON.parse(event.data); const handler = waiting.get(message.id); if (typeof handler === 'function') handler(message); waiting.delete(message.id); };
  ws.onerror = () => reject(new Error('Chrome closed the connection'));
  ws.onopen = () => resolve({
    send: (method, params = {}) => new Promise((done, failed) => {
      const id = ++next;
      const timer = setTimeout(() => failed(new Error(`Chrome did not answer ${method}`)), 30000);
      waiting.set(id, (message) => { clearTimeout(timer); if (message.error) failed(new Error(`${method}: ${message.error.message}`)); else done(message.result); });
      ws.send(JSON.stringify({ id, method, params }));
    }),
    close: () => ws.close(),
  });
});

// --disk-cache-size=1: Chrome's disk cache in the profile was still being written after Chrome ended, so the folder could not be removed.
// The pages come from a local server: a cache gains nothing here.
const openChrome = async (profile, ends) => {
  const chrome = startChrome(profile, ['--disk-cache-size=1']);
  ends.push(() => new Promise((resolve) => { if (chrome.exitCode !== null || chrome.signalCode) return resolve(); chrome.once('exit', resolve); chrome.kill('SIGKILL'); }));
  const port = await until(() => fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0].trim(), 'Chrome to start');
  const target = await until(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.type === 'page'), 'a Chrome page');
  const session = await connect(target.webSocketDebuggerUrl);
  ends.push(() => session.close());
  const run = async (expression) => {
    const answer = await session.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (answer.exceptionDetails) throw new Error(answer.exceptionDetails.exception?.description || 'script failed');
    return answer.result.value;
  };
  let view = { width: 800, height: 600 };
  // a busy machine's Chrome now and then does not answer this one call: it is asked once more
  const metrics = (width, height) => {
    const ask = () => session.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    return ask().catch((error) => { if (!error.message.startsWith('Chrome did not answer')) throw error; return ask(); });
  };
  const size = (width, height) => { view = { width, height }; return metrics(width, height); };
  const go = async (url, ready) => { await session.send('Page.navigate', { url }); await until(() => run(ready), url); };
  // the window is made as large as the page: a capture beyond the window comes out shifted on a right-to-left page
  const picture = async () => {
    const { cssContentSize } = await session.send('Page.getLayoutMetrics');
    await metrics(Math.max(view.width, Math.ceil(cssContentSize.width)), Math.min(Math.max(view.height, Math.ceil(cssContentSize.height)), 8000));
    const { data } = await session.send('Page.captureScreenshot', { format: 'png' });
    await metrics(view.width, view.height);
    return Buffer.from(data, 'base64');
  };
  return { run, size, go, picture };
};

// The server of one side on its own made-up project, with its own home: nothing of the person who runs this is read.
const startSide = async (code, language, dir, ends) => {
  const port = await freePort();
  const project = path.join(dir, 'my-app');
  const env = { PATH: process.env.PATH, HOME: path.join(dir, 'home'), TMPDIR: os.tmpdir(), SystemRoot: process.env.SystemRoot };
  fs.mkdirSync(env.HOME, { recursive: true });
  // the demo of the candidate for both sides: the same state, whatever the published demo held
  execFileSync(process.execPath, [path.join(REPO, 'scripts', 'make-demo.js'), project, '--port', String(port), '--language', language], { env, stdio: 'pipe' });
  // a quiet machine: a high load changes what the page shows
  const calm = path.join(REPO, 'test', 'support', 'calm-load.js');
  let log = '';
  const server = spawn(process.execPath, ['--require', calm, path.join(code, 'plugin', 'monitor', 'server.js')], {
    cwd: project, env: { ...env, AGENTDESK_HOME: `${fs.realpathSync(project)}-desk`, AGENTDESK_CONFIG: path.join(project, '.claude', 'monitor.json') }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = new Promise((resolve) => server.once('exit', resolve));
  server.stdout.on('data', (chunk) => { log += chunk; });
  server.stderr.on('data', (chunk) => { log += chunk; });
  ends.push(() => { server.kill('SIGTERM'); return exited; });
  const url = `http://127.0.0.1:${port}/`;
  await until(async () => server.exitCode === null && (await fetch(`${url}api/state`)).ok, `the server of ${code}`).catch((error) => { throw new Error(`${error.message}\n${log.slice(-2000)}`); });
  return url;
};

const COLLECT = `(() => {
  document.querySelectorAll('.fold.collapsed').forEach((el) => el.classList.remove('collapsed'));
  document.querySelectorAll('details:not(.arch)').forEach((el) => { el.open = true; });
  const named = ${JSON.stringify(NAMED)};
  const parts = new Map();
  const seen = new Map();
  // the words of a part are those no named part inside it holds
  const holder = '[id],' + named.map((name) => '[' + name + ']').join(',');
  const words = new Map();
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node; (node = texts.nextNode());) {
    const at = node.parentElement;
    const text = node.data.trim();
    if (!text || !at.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
    const owner = at.closest(holder);
    if (owner) words.set(owner, (words.has(owner) ? words.get(owner) + ' ' : '') + text);
  }
  // the second part of one name is another part: two cells that lead to one section, say
  const add = (name, el) => {
    const nth = (seen.get(name) || 0) + 1;
    seen.set(name, nth);
    parts.set(nth > 1 ? name + ' (' + nth + ')' : name, (words.get(el) || '').replace(/\\s+/g, ' '));
  };
  for (const el of document.body.querySelectorAll('*')) {
    const names = named.filter((name) => el.hasAttribute(name)).map((name) => '[' + name + (el.getAttribute(name) ? '=' + el.getAttribute(name) : '') + ']');
    if (!el.id && !names.length) continue;
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
    const around = el.parentElement.closest('[id]');
    const under = around ? '#' + around.id + ' ' : '';
    if (el.id) add('#' + el.id, el);
    for (const name of names) add(under + name, el);
  }
  return [...parts];
})()`;

// Everything one side shows: parts, the places it looked at, and a picture of each.
const lookAt = async (code, { languages, widths }, work, ends) => {
  const found = new Map(); const pictures = new Map();
  const chrome = await openChrome(path.join(work, 'profile'), ends);
  for (const language of languages) {
    const url = await startSide(code, language, path.join(work, language), ends);
    const name = unplaced([[path.join(work, language), '<demo>'], [code, '<agentdesk>']]);
    for (const width of widths) {
      await chrome.size(width, width >= 1000 ? 1400 : 900);
      for (const view of VIEWS) {
        const place = `${language} ${width} ${view.name}`;
        await chrome.go('about:blank', 'location.href === "about:blank"');
        await chrome.go(url, "typeof lastState !== 'undefined' && !!lastState && !!document.querySelector('#hcells > *')");
        await sleep(200);
        let there = true;
        for (const selector of view.click) there = there && await chrome.run(`(() => { const el = document.querySelector(${forScript(selector)}); if (!el || !el.checkVisibility()) return false; el.click(); return true; })()`);
        if (!there) continue; // no such button here: what it opens is then missing, and so is the button
        if (view.click.length) await sleep(400);
        for (const [spelled, text] of await chrome.run(COLLECT)) {
          const part = name(spelled);
          if (!found.has(part)) found.set(part, new Map());
          found.get(part).set(place, text);
        }
        pictures.set(place, await chrome.picture());
      }
    }
  }
  if (!found.size) throw new Error(`nothing seen on the page of ${code}`);
  return { found, pictures, chrome };
};

const sideBySide = async (chrome, work, out, place, names, pictures) => {
  const column = (name, png) => `<figure><figcaption>${name} · ${place}</figcaption>${png ? `<img src="data:image/png;base64,${png.toString('base64')}">` : '<p>no such view</p>'}</figure>`;
  const page = path.join(work, 'pair.html');
  fs.writeFileSync(page, `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#888;font:14px sans-serif;width:max-content}div{display:flex;gap:16px;align-items:flex-start;padding:8px}figure{margin:0}figcaption{background:#000;color:#fff;padding:4px 8px}img{display:block}</style><div>${names.map((name, i) => column(name, pictures[i])).join('')}</div>`);
  await chrome.size(300, 300);
  await chrome.go(`file://${page}`, 'document.readyState === "complete" && location.protocol === "file:"');
  const file = path.join(out, `${place.replace(/ /g, '-')}.png`);
  fs.writeFileSync(file, await chrome.picture());
  return file;
};

// A tag becomes a detached worktree in the temp folder; a folder is taken as it is.
const publishedCode = (wanted, work, ends) => {
  if (wanted && fs.existsSync(path.join(wanted, 'plugin', 'monitor', 'server.js'))) return { name: path.basename(path.resolve(wanted)), code: path.resolve(wanted) };
  const git = (...args) => execFileSync('git', ['-C', REPO, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const tag = wanted || git('tag', '--list', 'v*', '--sort=-v:refname').split('\n')[0];
  if (!tag) throw new Error('no release tag here (git fetch --tags), and no --published');
  const code = path.join(work, 'published');
  git('worktree', 'add', '--detach', code, tag);
  ends.push(() => git('worktree', 'remove', '--force', code));
  return { name: tag, code };
};

const acceptedFile = (named) => {
  if (named) return path.resolve(named);
  const here = path.join(REPO, '.page-removals');
  if (fs.existsSync(here)) return here;
  try { return path.join(path.dirname(execFileSync('git', ['-C', REPO, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()), '.page-removals'); } catch { return here; }
};

const main = async (argv) => {
  const options = {};
  for (let i = 0; i < argv.length; i += 2) {
    const name = /^--(published|candidate|out|accept|widths|languages)$/.exec(argv[i])?.[1];
    if (!name || argv[i + 1] === undefined) throw new Error(`unknown or unfinished option: ${argv[i]}`);
    options[name] = argv[i + 1];
  }
  if (!CHROME) throw new Error('no Chrome here (set CHROME_PATH)');
  const what = { widths: (options.widths || '360,570,1400').split(',').map(Number), languages: (options.languages || 'ar,en').split(',') };
  const listFile = acceptedFile(options.accept);
  if (options.accept && !fs.existsSync(listFile)) throw new Error(`no such file: ${listFile}`);
  const accepted = fs.existsSync(listFile) ? readAccepted(fs.readFileSync(listFile, 'utf8')) : [];

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'agentdesk-compare-'));
  const out = path.resolve(options.out || path.join(work, 'out'));
  fs.mkdirSync(out, { recursive: true });
  const ends = [];
  let ended = false;
  const end = async () => { if (ended) return; ended = true; for (const close of ends.reverse()) await Promise.resolve().then(close).catch((error) => console.error(`compare-page: ${error.message}`)); };
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => end().then(() => process.exit(2)));
  try {
    const published = publishedCode(options.published, work, ends);
    const candidate = path.resolve(options.candidate || REPO);
    const old = await lookAt(published.code, what, path.join(work, 'old'), ends);
    const now = await lookAt(candidate, what, path.join(work, 'new'), ends);
    const missing = missingParts(old.found, now.found);
    const added = missingParts(now.found, old.found);
    const changed = changedParts(old.found, now.found);
    const { open, used, stale } = judge(missing, accepted);

    // a picture of the first page at each size, and of the first place of every other view that lost something
    const wanted = new Set(what.languages.flatMap((language) => what.widths.map((width) => `${language} ${width} now`)));
    for (const row of open) wanted.add(row.places.find((place) => old.pictures.has(place)));
    for (const place of wanted) if (old.pictures.has(place)) await sideBySide(now.chrome, work, out, place, [`published ${published.name}`, 'candidate'], [old.pictures.get(place), now.pictures.get(place)]);

    // long words are cut to the stretch where the two part ways
    const shown = (text, other) => {
      let same = 0;
      while (same < text.length && text[same] === other[same]) same += 1;
      const from = Math.max(0, same - 20);
      return JSON.stringify(`${from ? '…' : ''}${text.slice(from, from + 60)}${text.length > from + 60 ? '…' : ''}`);
    };
    const where = (places) => (places.length > 3 ? `${places.slice(0, 3).join('; ')}; and ${places.length - 3} more` : places.join('; '));
    const lines = [
      `published ${published.name} against ${candidate}: ${what.languages.join(', ')} at ${what.widths.join(', ')} px`,
      `missing: ${open.length}; accepted lines: ${used.length}; changed: ${changed.length}; new: ${added.length}`,
      ...open.map((row) => { const showed = old.found.get(row.part).get(row.places[0]); return `MISSING  ${row.part}  (${where(row.places)})${showed ? `  showed: ${showed.slice(0, 40)}` : ''}`; }),
      ...used.map((entry) => `accepted ${entry.part} | ${entry.places} | ${entry.why}`),
      ...stale.map((entry) => `note: accepts nothing that is missing, take it out of the list: ${entry.part} | ${entry.places}`),
      ...(changed.length ? ['warnings, words that differ (they do not stop the release):'] : []),
      ...changed.map((row) => `CHANGED  ${row.part}  (${where(row.places)})  ${shown(row.before, row.after)} -> ${shown(row.after, row.before)}`),
      ...added.map((row) => `new      ${row.part}  (${where(row.places)})`),
      `pictures: ${out}`,
    ];
    fs.writeFileSync(path.join(out, 'report.txt'), `${lines.join('\n')}\n`);
    console.log(lines.join('\n'));
    return open.length ? 1 : 0;
  } finally {
    await end();
    cleanUp(work, out);
  }
};

// What was made here goes; the pictures stay when they are inside. A folder that cannot be removed is a warning: it never changes the result.
const cleanUp = (work, out) => {
  const warn = (at, error) => console.error(`compare-page: warning: could not remove ${at}: ${error.message}`);
  if (!process.env.AGENTDESK_KEEP_TEMP) {
    let names = [];
    try { names = fs.readdirSync(work); } catch (error) { warn(work, error); }
    for (const name of names) {
      const at = path.join(work, name);
      if (at === out) continue;
      try { fs.rmSync(at, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (error) { warn(at, error); }
    }
  }
  try { if (!fs.readdirSync(work).length) fs.rmdirSync(work); } catch (error) { warn(work, error); } // --out elsewhere: nothing is left to keep
};

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => { console.error(`compare-page: could not look: ${error.message}`); process.exitCode = 2; });
}

module.exports = { missingParts, changedParts, readAccepted, judge };
