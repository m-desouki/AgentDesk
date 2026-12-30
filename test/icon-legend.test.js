// The key of the row icons of the operations list (TASK-505): each sign that does not speak for itself has an entry with a short word in
// every language, drawn by the code that draws the rows; the full sentence shows on hover and on keyboard focus, and the model clouds with
// their names close the row (TASK-271).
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
const KEYS = [...SIGNS, ...LANES];
const PLAIN = ['run', 'next', 'wait', 'ok', 'fail', 'k-warn', 'k-info']; // these are left out, as are the bug, a deploy and a job's machine

test('every row sign (ST_ICON) and gate lane (LANE_ICON) is in the key or is one that says itself', () => {
  const covered = new Set([...SIGNS, ...PLAIN].map((kind) => ST_ICON[kind]));
  for (const [kind, icon] of Object.entries(ST_ICON)) assert.ok(covered.has(icon), `the sign ${kind} (${icon}) has no entry`);
  for (const kind of SIGNS) assert.ok(ST_ICON[kind] && !PLAIN.includes(kind), `the entry ${kind}`);
  assert.equal(new Set(SIGNS.map((kind) => ST_ICON[kind])).size, SIGNS.length, 'one entry per icon');
  assert.deepEqual(LANES.sort(), ['fast', 'full']);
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
  test(`the key stands under the counts of the operations list, a word beside each icon, then the model clouds (${language})`, { skip: SKIP, timeout: 120000 }, async (t) => {
    const opened = await openPage(t, { language });
    await opened.load();
    const { run, size } = opened;
    await run('renderNow(lastState)');
    const words = i18n.translate(language, 'ilegend.word');
    const items = await run("[...document.querySelectorAll('#now-sec > .ph > #icon-legend > [data-legend]')].map((el) => ({ key: el.dataset.legend, word: el.querySelector('.mn').textContent, title: el.title, label: el.getAttribute('aria-label'), wordWidth: el.querySelector('.mn').getBoundingClientRect().width, named: el.querySelectorAll('[title], [aria-label]').length, drawn: !!el.querySelector('svg') }))");
    assert.deepEqual(items.map((item) => item.key), [...SIGNS, 'full', 'fast']);
    for (const item of items) {
      assert.equal(item.word, words[item.key]);
      assert.equal(item.named, 0, `${item.key}: the icon says nothing of its own`);
      assert.ok(item.drawn, `${item.key}: drawn`);
      assert.ok(item.title.startsWith(`${item.word} · `), `${item.key}: the title says the word and the sentence`);
      assert.equal(item.label, item.title, `${item.key}: the same words as its accessible name`);
      assert.ok(item.wordWidth > 1, `${item.key}: the word is on the screen`);
    }
    assert.equal(items.find((item) => item.key === 'full').title, `${words.full} · ${i18n.translate(language, 'lane.tip').full}`);
    const models = await run("[...document.querySelectorAll('#icon-legend > .il-models:last-child > [data-model]')].map((el) => { const dot = el.querySelector('.mdot'); return [el.dataset.model, el.textContent, dot.className, getComputedStyle(dot).width, getComputedStyle(dot).maskImage.startsWith('url'), el.lastElementChild.getBoundingClientRect().width > 1]; })");
    assert.deepEqual(models, ['fable', 'opus', 'sonnet', 'haiku'].map((m) => [m, m[0].toUpperCase() + m.slice(1), `mdot m-${m}`, '14px', true, true]), 'the cloud of the model column, each with its name');
    assert.equal(await run("getComputedStyle(document.querySelector('#icon-legend > .il-models'), '::before').width"), '1px', 'the divider belongs to the clouds, so it never ends a line alone');
    await size(1440, 900); // one row: where the group stands can be told
    // the order on the screen: Fable to Haiku from left to right, each cloud left of its name; in Arabic the group stands at the strip's far left
    const at = await run("(() => { const x = (el) => el.getBoundingClientRect().left, k = document.getElementById('icon-legend'), g = k.querySelector('.il-models'), m = [...g.querySelectorAll('[data-model]')]; return { lefts: m.map(x), clouds: m.every((el) => x(el.querySelector('.mdot')) < x(el.lastElementChild)), strip: x(k), group: x(g), end: g.getBoundingClientRect().right, signs: [...k.querySelectorAll(':scope > [data-legend]')].map(x) }; })()");
    assert.deepEqual(at.lefts, [...at.lefts].sort((a, b) => a - b), 'Fable, Opus, Sonnet, Haiku from left to right');
    assert.ok(at.clouds, 'each cloud left of its name');
    if (language === 'ar') {
      assert.ok(at.group - at.strip < 1, `at the far left of the strip, ${at.group - at.strip}px from it`);
      assert.ok(at.signs.every((left) => left >= at.end), 'every sign to the right of the group');
    } else assert.ok(at.signs.every((left) => left < at.group), 'in English the group still closes the row');
    assert.equal(await run("document.querySelectorAll('#now-sec > .ph > :not(#icon-legend) .mdot, #model-legend').length"), 0, 'no model colours in the heading line');
    // the dash of the model column says for itself what the key once said
    const none = i18n.translate(language, 'model.none');
    assert.deepEqual(await run("(() => { const box = document.createElement('div'); box.innerHTML = NO_MODEL; const el = box.firstElementChild; return [el.textContent, el.title, el.getAttribute('aria-label')]; })()"), ['—', none, none]);
    // by the keyboard itself: Tab from the item before
    await run("document.querySelector('#icon-legend [data-legend=\"stop\"]').focus()");
    await opened.key('Tab', 9);
    const focused = await run("[document.activeElement.dataset.legend, getComputedStyle(document.activeElement, '::after').content]");
    assert.deepEqual(focused, ['send', `"${words.send} · ${i18n.translate(language, 'ilegend.tip').send}"`], 'keyboard focus shows the word and the tip');
    const below = await run("(() => { const h = document.querySelector('#now-sec > .ph > h2').getBoundingClientRect(), k = document.getElementById('icon-legend').getBoundingClientRect(); return k.top >= h.bottom - 1; })()");
    assert.ok(below, 'on its own line under the title and the counts');
    for (const width of [1280, 1440, 1600, 1920, 1100, 1024]) {
      await size(width, 900);
      const lines = await run("new Set([...document.querySelectorAll('#icon-legend > *')].filter((el) => el.getClientRects().length).map((el) => { const r = el.getBoundingClientRect(); return Math.round((r.top + r.bottom) / 2 / 8); })).size");
      // the fonts differ between machines: one row is owed from 1280 up, below that the clouds may take a second one
      if (width >= 1280) {
        assert.equal(lines, 1, `${width}px: one row`);
        // the model clouds stand on the icons' own line, not under them
        assert.ok(await run("(() => { const mid = (el) => { const r = el.getBoundingClientRect(); return (r.top + r.bottom) / 2; }; return Math.abs(mid(document.querySelector('#icon-legend > [data-legend]')) - mid(document.querySelector('#icon-legend > .il-models'))) < 4; })()"), `${width}px: the clouds share the icons' row`);
      } else assert.ok(lines <= 2, `${width}px: two rows at most, got ${lines}`);
      assert.equal(await run("new Set([...document.querySelectorAll('#icon-legend [data-model]')].map((el) => Math.round(el.getBoundingClientRect().top))).size"), 1, `${width}px: the four clouds stay together`);
      const spill = await run("(() => { const k = document.getElementById('icon-legend'), box = k.getBoundingClientRect(), panel = document.getElementById('now-sec').getBoundingClientRect(); return [k.scrollWidth - k.clientWidth > 0, box.left < panel.left || box.right > panel.right, [...k.querySelectorAll(':scope > *, [data-model]')].filter((el) => el.getClientRects().length).filter((el) => { const r = el.getBoundingClientRect(); return r.left < box.left - 1 || r.right > box.right + 1 || r.bottom > box.bottom + 1; }).length]; })()");
      assert.deepEqual(spill, [false, false, 0], `${width}px: nothing is clipped or runs over`);
    }
    for (const width of [1024, 1100]) {
      await size(width, 900);
      const out = await run(`[...document.querySelectorAll('#icon-legend > [data-legend]')].filter((el) => {
        el.blur(); el.focus();
        const tip = getComputedStyle(el, '::after'), panel = document.getElementById('now-sec').getBoundingClientRect();
        const left = el.getBoundingClientRect().left + parseFloat(tip.left);
        const wide = tip.boxSizing === 'border-box' ? parseFloat(tip.width) : ['width', 'paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'].reduce((sum, key) => sum + parseFloat(tip[key]), 0);
        return tip.content === 'none' || !(left >= panel.left && left + wide <= panel.right);
      }).map((el) => el.dataset.legend)`);
      assert.deepEqual(out, [], `${width}px: every icon's focus words stay inside the panel`);
    }
  });
}
