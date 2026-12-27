// The key of the row icons of the operations list (TASK-505): each sign a row can show and each icon of its "who" place has an entry with a
// short word in every language, drawn by the code that draws the rows, on its own line under the counts and never one item alone on a line.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { SKIP, openPage } = require('./support/browser-page');
const i18n = require('../plugin/monitor/i18n');

const page = fs.readFileSync(path.join(__dirname, '../plugin/monitor/index.html'), 'utf8');
const literal = (name) => new Function(`return ${page.match(new RegExp(`const ${name} = (\\{[^\\n]*?\\}|\\[[^\\n]*?\\]);`))[1]}`)();
const ST_ICON = literal('ST_ICON');
const SIGNS = literal('ICON_LEGEND_SIGNS');
const LANES = [...page.match(/const LANE_ICON = \{([\s\S]*?)\n\};/)[1].matchAll(/^ {2}(\w+): '/gm)].map((m) => m[1]);
const KEYS = [...SIGNS, 'bug', ...LANES, 'deploy', 'host', 'none'];

test('every icon of a row sign (ST_ICON) and of a gate lane (LANE_ICON) has an entry in the key', () => {
  const covered = new Set(SIGNS.map((kind) => ST_ICON[kind]));
  for (const [kind, icon] of Object.entries(ST_ICON)) assert.ok(covered.has(icon), `the sign ${kind} (${icon}) has no entry`);
  for (const kind of SIGNS) assert.ok(kind === 'run' || ST_ICON[kind], `the entry ${kind} is no sign of a row`);
  assert.equal(new Set(SIGNS.map((kind) => ST_ICON[kind] || kind)).size, SIGNS.length, 'one entry per icon');
  assert.deepEqual(LANES.sort(), ['fast', 'full']);
  assert.match(page, /\/\^deploy-\/\.test\(a\.id\) \? DEPLOY_WHO\(\)/, 'the deploy of the key is the one of the rows');
});

test('the key has a short word and a title for each entry, in both languages', () => {
  for (const language of ['ar', 'en']) {
    const words = i18n.translate(language, 'ilegend.word'), tips = i18n.translate(language, 'ilegend.tip');
    assert.deepEqual(Object.keys(words).sort(), [...KEYS].sort(), language);
    assert.deepEqual(Object.keys(tips).sort(), [...KEYS].sort(), language);
    for (const key of KEYS) {
      assert.ok(words[key] && words[key].split(' ').length <= 2, `${language} ${key}: one or two words`);
      assert.ok(!tips[key].startsWith(words[key]), `${language} ${key}: the title does not say the word again`);
      assert.ok(tips[key] || LANES.includes(key), `${language} ${key}: a title, so the icon is still told where its word is hidden (narrow page)`);
    }
    assert.ok(i18n.translate(language, 'ilegend.title'));
  }
});

for (const language of ['ar', 'en']) {
  test(`the key stands under the counts of the operations list, one item per entry, and no wrapped line holds one item (${language})`, { skip: SKIP, timeout: 120000 }, async (t) => {
    const checksWidths = process.platform === 'darwin'; // the fonts of macOS
    if (!checksWidths) t.diagnostic('text widths depend on macOS fonts');
    const opened = await openPage(t, { language });
    await opened.load();
    const { run, size } = opened;
    await run('renderNow(lastState)');
    const words = i18n.translate(language, 'ilegend.word');
    const items = await run("[...document.querySelectorAll('#now-sec > .ph > #icon-legend > [data-legend]')].map((el) => ({ key: el.dataset.legend, word: el.querySelector('.mn').textContent, title: el.title, named: el.querySelectorAll('[title], [aria-label]').length, drawn: !!el.querySelector('svg, .dot, .ox-dash') }))");
    assert.deepEqual(items.map((item) => item.key), ['run', 'bug', ...SIGNS.slice(1), 'full', 'fast', 'deploy', 'host', 'none']);
    for (const item of items) {
      assert.equal(item.word, words[item.key]);
      assert.equal(item.named, 0, `${item.key}: the icon says nothing of its own`);
      assert.ok(item.drawn, `${item.key}: drawn`);
      assert.ok(item.title && item.title !== item.word, `${item.key}: a title of its own`);
    }
    assert.equal(items.find((item) => item.key === 'full').title, i18n.translate(language, 'lane.tip').full);
    assert.equal(await run("document.querySelectorAll('#icon-legend [data-legend=\"host\"] .hdot').length"), await run("pickWhereOs(lastState?.machine?.platform) === 'linux' ? 1 : 2"), 'a background job of this machine and of the server');
    // where this machine is Linux, as the server is, the two draw the same icon: it stands once
    assert.equal(await run("(() => { const was = lastState.machine; lastState.machine = { ...was, platform: 'linux' }; renderNow(lastState); const n = document.querySelectorAll('#icon-legend [data-legend=\"host\"] .hdot').length; lastState.machine = was; renderNow(lastState); return n; })()"), 1);
    const below = await run("(() => { const h = document.querySelector('#now-sec > .ph > h2').getBoundingClientRect(), k = document.getElementById('icon-legend').getBoundingClientRect(); return k.top >= h.bottom - 1; })()");
    assert.ok(below, 'on its own line under the title and the counts');
    for (const width of [1280, 1600, 900]) {
      await size(width, 900);
      const lines = await run("Object.values([...document.querySelectorAll('#icon-legend > [data-legend]')].reduce((at, el) => { const top = Math.round(el.getBoundingClientRect().top); at[top] = (at[top] || 0) + 1; return at; }, {}))");
      if (checksWidths) assert.ok(lines.every((n) => n >= 2), `${width}px: ${lines.join(' + ')}`);
    }
  });
}
