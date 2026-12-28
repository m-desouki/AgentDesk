// The agents cell of the health strip with work on Console credit: two halves, each an icon, a number and a bar, in words for the tooltip
// and a screen reader, and nothing cut or overlapping at any width. The credit's key store, the windows of the system and claude are stand-ins.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeTools } = require('./support/credit-tools');
const { SKIP, openPage, CUT_OFF_CREDIT_READS } = require('./support/browser-page');
const i18n = require('../plugin/monitor/i18n');

const KEY = `sk-ant-api03-${'Fake_Key-0123456789abcdef'.repeat(3)}`;
const taskFile = (n) => [`backlog/tasks/task-${n} - Fix.md`, `---\nid: TASK-${n}\ntitle: Fix the total ${n}\nstatus: To Do\nlabels:\n  - credit-ok\n---\n\n## Description\n\n<!-- SECTION:DESCRIPTION:BEGIN -->\nThe total is wrong.\n<!-- SECTION:DESCRIPTION:END -->\n`];
const open = async (t, language) => {
  let tools;
  const page = await openPage(t, { net: false, language }, {
    files: Object.fromEntries([taskFile(7)]), preload: ['credit-tools.js'],
    moreEnv: (dir) => { const at = path.join(dir, 'tools'); fs.mkdirSync(at); tools = makeTools(at); return { CREDIT_TOOLS: JSON.stringify({ platform: 'darwin', programs: tools.mac, claude: tools.claude, fakePlan: 'hang' }) }; },
  });
  await page.load();
  return { ...page, tools };
};
const click = (selector) => `document.querySelector('${selector}').click()`;
const CELL = `document.querySelector('#hcells .hc[data-jump="now-sec"]')`;
// Each half: its number, how full its bar is, and whether it is dimmed.
const HALVES = `[...${CELL}.querySelectorAll('.ag')].map((half) => [half.querySelector('.num, .m').textContent, half.querySelector('.ag-bar i').style.width, half.classList.contains('zero')])`;
const read = `[${HALVES}, ${CELL}.title, ${CELL}.getAttribute('aria-label')]`;

test('two halves while the yes holds, and the running task is named', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run, eventually, tools } = await open(t, 'ar');
  const ar = (name, vars) => i18n.translate('ar', name, vars);
  const plural = (name, n) => i18n.plural('ar', name, n);
  const asBefore = async (why) => assert.deepEqual(await run(`[${CELL}.querySelector('.v').textContent, ${CELL}.querySelectorAll('.ag').length, ${CELL}.querySelectorAll('.bdg svg').length]`), ['—', 0, 1], why);
  await asBefore('credit off');
  tools.plan({ typed: KEY, confirm: 'yes' });
  await run(click('#gear')); await run(click('#credit-open'));
  await run(click('#credit-add')); await eventually("!$('credit-switch').disabled", 'the key');
  const off = () => eventually(`${CELL}.querySelector('.ag.off') && true`, 'the key half, off');
  const offHalves = [['0', '0%', true], [i18n.translate('ar', 'ops').creditOff, '0%', true]];
  await off();
  assert.deepEqual(await run(HALVES), offHalves, 'a key alone is not a yes: its half is there, off');
  await run(click('#credit-switch'));
  await eventually(`${CELL}.querySelectorAll('.ag .num')[1]?.textContent === '1'`, 'the task on the credit');
  const [halves, tip, spoken] = await run(read);
  assert.deepEqual(halves, [['0', '0%', true], ['1', '33%', false]], 'no agent on the subscription: a dimmed 0; one of three on the credit');
  const words = [ar('ops.planNone'), plural('ops.creditWorking', 1), plural('ops.creditLimit', 3)];
  for (const said of words) { assert.ok(tip.includes(said), `tooltip: ${said}`); assert.ok(spoken.includes(said), `name: ${said}`); }
  for (const text of [tip, spoken]) assert.match(text, /TASK-7 · Fix the total 7/);
  await run(click('#creditbar-stop'));
  await off();
  assert.deepEqual(await run(HALVES), offHalves, 'stopped: the yes is gone, the card keeps its shape');
});

// Puts the state on the page and draws the strip with all its cells. What is measured of it goes in the same evaluation (drawn): the page's
// own reads of the state and the schedule would put the server's answer back between two, and the drawn state would be gone.
const DRAW = ({ agents, limit, runs, atOnce }, on = true) => `(() => {
  lastState.work = { parallel: true, agents: ${limit}, paused: false };
  lastState.workers = Array.from({ length: ${agents} }, (_, i) => ({ name: 'exec-' + i, active: true, model: 'sonnet', role: 'executor' }));
  credit = ${on} ? { enabled: true, isReady: true, atOnce: ${atOnce}, key: { saved: true, mode: 'keychain' }, runs: Array.from({ length: ${runs} }, (_, i) => ({ id: 'r' + i, task: 'TASK-' + i, title: 'x', model: 'sonnet', phase: 'working' })), totalUsd: 0 } : { enabled: false, key: { saved: true }, totalUsd: 0, runs: [] }; // a key in both: the usage cell is the same
  renderHealth();
})()`;
// Drawn, given two frames to lay out, and drawn again with the measure: a first layout after a new width can still be half the old one.
const drawn = (run, state, then, on) => run(`(async () => {
  ${DRAW(state, on)};
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  return [${DRAW(state, on)}, ${then}][1];
})()`);
// The new width reaches the page after the call for it has returned, on a busy machine also after two frames: the page is waited for.
const resize = async ({ size, eventually }, width) => {
  await size(width, 900);
  await eventually(`innerWidth === ${width}`, `the width of ${width}px`);
};
// The strip follows a container query on its own width, and a classic scrollbar (Linux, Windows) takes 15 px of it once the page is taller
// than the window: hidden, the width a test names is the layout width on every system.
const NO_SCROLLBAR = "document.head.insertAdjacentHTML('beforeend', '<style>html { scrollbar-width: none; }</style>')";
// What is wrong with the agents cell as drawn.
const CHECK = `(() => {
  const cell = ${CELL}, value = cell.querySelector('.v'), box = value.getBoundingClientRect(), outer = cell.getBoundingClientRect(), wrong = [];
  const parts = [...value.querySelectorAll('.ag-n svg, .ag-n .num, .ag-bar')].map((el) => [el.getAttribute('class') || 'icon', el.getBoundingClientRect()]);
  for (const [name, r] of parts) if (!r.width || r.left < box.left - .5 || r.right > box.right + .5 || r.bottom > box.bottom + .5 || r.left < outer.left || r.right > outer.right) wrong.push('outside: ' + name);
  for (const [i, [name, a]] of parts.entries()) for (const [other, b] of parts.slice(i + 1)) if (a.left < b.right - .5 && b.left < a.right - .5 && a.top < b.bottom - .5 && b.top < a.bottom - .5) wrong.push('overlap: ' + name + ' ' + other);
  const [one, two] = [...value.querySelectorAll('.ag')].map((half) => half.getBoundingClientRect().width);
  if (Math.abs(one - two) > 1) wrong.push('halves ' + one + ' ' + two);
  if (value.scrollWidth > value.clientWidth) wrong.push('cut by ' + (value.scrollWidth - value.clientWidth));
  const size = (el) => getComputedStyle(el).fontSize, other = document.querySelector('#hcells .hc:not(:first-child) .v .num');
  if (size(value.querySelector('.num')) !== size(other)) wrong.push('number size ' + size(value.querySelector('.num')));
  return { wrong, width: Math.round(box.width), heights: [...new Set([...document.querySelectorAll('#hcells .hc')].map((c) => Math.round(c.getBoundingClientRect().height)))], cells: document.querySelectorAll('#hcells .hc').length };
})()`;
// How far each of the other cells is cut, values and labels: some are at the tightest widths anyway, and this cell must not add to it.
const OTHERS = `[...document.querySelectorAll('#hcells .hc:not(:first-child) .v, #hcells .hc:not(:first-child) .kt')].map((el) => Math.max(0, el.scrollWidth - el.clientWidth))`;
// The labels as a wider Arabic font draws them: scaled until the agents label is WIDE_LABEL px (about 55 px on a Mac; the Linux font of
// the test machines draws it about 61 px).
const WIDE_LABEL = 70;
const WIDEN = `(() => {
  const label = ${CELL}.querySelector('.kt'), range = document.createRange();
  range.selectNodeContents(label);
  const size = parseFloat(getComputedStyle(label).fontSize) * ${WIDE_LABEL} / range.getBoundingClientRect().width;
  const style = document.head.appendChild(document.createElement('style'));
  style.id = 'wide-labels';
  style.textContent = '.hc .k { font-size: ' + size + 'px !important; }';
})()`;
const WIDTHS = [320, 340, 360, 440, 441, 480, 520, 570, 700, 701, 768, 999, 1000, 1400];
const STATES = { one: { agents: 2, limit: 4, runs: 1, atOnce: 3 }, two: { agents: 12, limit: 12, runs: 10, atOnce: 10 } };

test('the bar is the running ones of the most at once, full beyond it, and a 0 is dimmed; the colors are those of the theme', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run, session } = await open(t, 'en');
  assert.deepEqual(await drawn(run, { agents: 6, limit: 4, runs: 0, atOnce: 3 }, HALVES), [['6', '100%', false], ['0', '0%', true]]);
  for (const value of ['dark', 'light']) {
    await session.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
    const [used, tokens] = await drawn(run, STATES.one, `(() => {
      const probe = document.body.appendChild(document.createElement('i'));
      const token = (name) => { probe.style.color = 'var(' + name + ')'; return getComputedStyle(probe).color; };
      const of = (selector, property) => getComputedStyle(${CELL}.querySelector(selector))[property];
      const found = [[of('.ag svg', 'color'), of('.ag .ag-bar i', 'backgroundColor'), of('.ag-credit svg', 'color'), of('.ag-credit .ag-bar i', 'backgroundColor')], [token('--blue'), token('--blue'), token('--amber'), token('--amber')]];
      probe.remove(); return found;
    })()`);
    assert.deepEqual(used, tokens, value);
  }
});

test('the key half: its count while on, the word for off with a saved key, and no half without a key', { skip: SKIP, timeout: 120000 }, async (t) => {
  for (const language of ['ar', 'en']) {
    const { run } = await open(t, language);
    const word = i18n.translate(language, 'ops').creditOff;
    assert.equal(word, { ar: 'مقفول', en: 'off' }[language]);
    const state = { agents: 2, limit: 4, runs: 1, atOnce: 3 };
    assert.deepEqual(await drawn(run, state, HALVES), [['2', '50%', false], ['1', '33%', false]], 'on');
    // the number running alone, with no total and no slash; the total is in the tooltip and the screen-reader label
    const [shown, title, label] = await drawn(run, state, `[[...${CELL}.querySelectorAll('.ag')].map((half) => half.textContent), ${CELL}.title, ${CELL}.getAttribute('aria-label')]`);
    assert.deepEqual(shown, ['2', '1']);
    for (const said of [i18n.translate(language, 'ops.planOf', { n: 2, max: 4 }), i18n.translate(language, 'ops.creditOf', { n: 1, max: 3 })]) assert.ok(title.includes(said) && label.includes(said), said);
    const line = i18n.translate(language, 'ops.creditIsOff');
    for (const [why, patch] of [['not enabled', 'enabled: false'], ['not ready', 'isReady: false'], ['a problem', "problem: 'x'"]]) {
      const [halves, tip, spoken] = await drawn(run, state, `[(Object.assign(credit, { ${patch} }), renderHealth(), ${HALVES}), ${CELL}.title, ${CELL}.getAttribute('aria-label')]`);
      assert.deepEqual(halves, [['2', '50%', false], [word, '0%', true]], why);
      assert.ok(tip.includes(line) && spoken.includes(line), why);
    }
    assert.deepEqual(await drawn(run, state, `(credit.key = { saved: false }, renderHealth(), ${HALVES})`, false), [['2', '50%', false]], 'no key');
  }
});

for (const language of ['ar', 'en']) {
  test(`the two halves are whole at every width, with two digits and a wider font (${language})`, { skip: SKIP, timeout: 120000 }, async (t) => {
    const page = await open(t, language);
    const { run } = page;
    await run(NO_SCROLLBAR);
    const worse = {};
    for (const font of ['system', 'wider']) {
      if (font === 'wider') await run("document.head.insertAdjacentHTML('beforeend', '<style id=wide-numbers>.hc .v .num { font-size: 16px !important; }</style>')");
      for (const [digits, state] of Object.entries(STATES)) {
        for (const width of WIDTHS) {
          const at = `${font}, ${digits} digits, ${width}px`;
          await resize(page, width);
          const before = await drawn(run, state, OTHERS, false);
          const [found, others] = await drawn(run, state, `[${CHECK}, ${OTHERS}]`);
          assert.equal(found.cells, 5);
          assert.deepEqual(found.wrong, [], at);
          if (width > 440) assert.equal(found.heights.length, 1, at);
          others.forEach((by, i) => { if (by > before[i]) (worse[`${font}-${digits}`] ||= []).push(`${width}: ${i} ${before[i]} to ${by}`); });
        }
      }
    }
    t.diagnostic(JSON.stringify(worse));
    assert.deepEqual(worse['system-one'] || [], [], 'one digit: no other cell loses anything');
    // Where the row is narrowest, a label wider than its column must not widen this cell's column at the cost of the others.
    await run("$('wide-numbers').remove()");
    for (const width of [441, 480]) {
      await resize(page, width);
      const before = await drawn(run, STATES.one, `[${WIDEN}, ${OTHERS}][1]`, false);
      const [others, { wrong }] = await drawn(run, STATES.one, `[${OTHERS}, ${CHECK}]`);
      assert.deepEqual([others.filter((by, i) => by > before[i]), wrong], [[], []], `wide labels, ${width}px`);
      await run("$('wide-labels').remove()");
    }
  });
}

// Five cards in one row from the narrowest width they fit in, never three and two; below it two, two and one.
test('the strip is one row or the phone layout, and no card is cut in either', { skip: SKIP, timeout: 120000 }, async (t) => {
  const checksWidths = process.platform === 'darwin'; // the fonts of macOS
  if (!checksWidths) t.diagnostic('text widths depend on macOS fonts');
  for (const language of ['ar', 'en']) {
    const page = await open(t, language);
    const { run } = page;
    await run(NO_SCROLLBAR);
    for (const width of [360, 559, 560, 570, 643, 768, 1000, 1178, 1280]) {
      await resize(page, width);
      const [rows, cut, layout] = await drawn(run, STATES.two, `(() => {
        const cards = [...document.querySelectorAll('#hcells .hc')];
        const cut = [...document.querySelectorAll('#hcells :is(.kt, .v)')].filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent);
        const strip = document.querySelector('.panel.health').getBoundingClientRect().width; // said when it fails
        return [cards.map((c) => Math.round(c.getBoundingClientRect().top)).reduce((all, top) => ({ ...all, [top]: (all[top] || 0) + 1 }), {}), cut, \`window \${innerWidth}, layout \${document.documentElement.clientWidth}, strip \${strip}, columns \${getComputedStyle(document.getElementById('hcells')).gridTemplateColumns}\`];
      })()`);
      assert.deepEqual(Object.values(rows), width < 560 ? [2, 2, 1] : [5], `${language} ${width}px: ${layout}`);
      if (checksWidths && width >= 560) assert.deepEqual(cut, [], `${language} ${width}px: ${layout}`);
      // the usage card's two figures stay on one line in the one row
      if (checksWidths && width >= 560) assert.equal(await drawn(run, STATES.two, `new Set([...document.querySelectorAll('#hcells .fig')].map((f) => Math.round(f.getBoundingClientRect().top))).size`), 1, `${language} ${width}px`);
    }
  }
});
