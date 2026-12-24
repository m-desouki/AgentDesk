// The start of the header in a real browser: the plugin's icon in place of the word AgentDesk, inside the page itself, and the one mark that
// says how the page is.
const test = require('node:test');
const assert = require('node:assert/strict');
const { SKIP, openPage } = require('./support/browser-page');

const BRAND = `(() => {
  const shown = (el) => el.getClientRects().length > 0, icon = document.querySelector('.brand img'), row = document.querySelector('.topbar .hrow');
  const status = row.querySelector('.statusrow').getBoundingClientRect();
  const isWhole = [...row.querySelectorAll('.statusrow > *')].every((el) => { const box = el.getBoundingClientRect(); return !box.width || (box.left >= status.left - 1 && box.right <= status.right + 1 && el.scrollWidth <= el.clientWidth + 1); });
  return { icon: shown(icon) && icon.getBoundingClientRect().width, name: shown(document.getElementById('brand-name')), isWhole };
})()`;

// The page as it is 70 seconds after the last answer; in one step with what is read, so that no answer from the server comes in between.
const LOSE = "lastOk = Date.now() - 70000; document.body.classList.remove('lost'); showFreshness()";

for (const language of ['en', 'ar']) {
  test(`the icon stands for the word AgentDesk at every width that has room for it (${language})`, { skip: SKIP, timeout: 120000 }, async (t) => {
    const { run, size, load } = await openPage(t, { language });
    await load();
    assert.deepEqual(await run("(() => { const icon = document.querySelector('.brand img'); return [icon.naturalWidth, icon.alt, icon.title, icon.src.startsWith('data:'), document.getElementById('brand-name').textContent]; })()"), [81, 'AgentDesk', 'AgentDesk', true, 'AgentDesk']);
    assert.match(await run('document.title'), /AgentDesk - /);
    // with the longest status, the lost connection
    const withLongStatus = `(() => { ${LOSE}; return ${BRAND}; })()`;
    for (const [width, icon] of [[320, false], [339, false], [340, 24], [379, 24], [380, 24], [479, 24], [480, 24], [519, 24], [520, 27], [570, 27], [700, 27], [900, 27], [1400, 27]]) {
      await size(width, 700);
      assert.deepEqual(await run(withLongStatus), { icon, name: false, isWhole: true }, `${width} px`);
    }
  });
}

test('the robot stands on the page itself, dark or light: nothing around it is painted, and the header is as high as without it', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run, size, load, session } = await openPage(t);
  for (const theme of ['dark', 'light']) {
    await session.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
    await load();
    const { clear, solid, hasEdge } = await run(`(async () => {
      const icon = document.getElementById('brand-icon'); await icon.decode();
      const canvas = document.createElement('canvas'), [w, h] = [icon.naturalWidth, icon.naturalHeight]; canvas.width = w; canvas.height = h;
      const pen = canvas.getContext('2d'); pen.drawImage(icon, 0, 0);
      const alpha = (x, y) => pen.getImageData(Math.floor(x * (w - 1)), Math.floor(y * (h - 1)), 1, 1).data[3];
      return { clear: [[0, 0], [1, 0], [0, 1], [1, 1], [0, .6], [1, .6], [.02, .2], [.98, .2]].map(([x, y]) => alpha(x, y)), solid: [[.5, .1], [.5, .35], [.5, .75], [.1, .85], [.9, .85], [.08, .35], [.92, .35]].map(([x, y]) => alpha(x, y)), hasEdge: getComputedStyle(icon).filter !== 'none' };
    })()`);
    assert.deepEqual(clear, clear.map(() => 0), 'the corners and beside the neck');
    assert.ok(solid.every((alpha) => alpha > 240), `head, body, hands and headset: ${solid}`);
    assert.equal(hasEdge, theme === 'light');
    for (const width of [400, 570, 1400]) {
      await size(width, 700);
      const [shown, without] = await run("(() => { const row = document.querySelector('.topbar .hrow'), icon = document.getElementById('brand-icon'), high = () => row.getBoundingClientRect().height; const all = high(); icon.style.display = 'none'; const rest = high(); icon.style.display = ''; return [all, rest]; })()");
      assert.equal(shown, without, `${width} px`);
    }
  }
});

test("a title of the project's own stays in words beside the icon", { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run, load } = await openPage(t, { title: 'Night shift' });
  await load();
  assert.deepEqual(await run(BRAND), { icon: 27, name: true, isWhole: true });
  assert.equal(await run("document.getElementById('brand-name').textContent"), 'Night shift');
});

test('one mark for the state of the page: healthy, the number of alerts, or disconnected with the time of the last update', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run, size, load } = await openPage(t);
  await size(570, 700); await load();
  const MARK = "(() => { const mark = document.getElementById('verdict'); return { text: mark.innerText.trim(), label: mark.getAttribute('aria-label'), tip: mark.dataset.tip, lost: document.body.classList.contains('lost') }; })()";
  const at = (time) => `lastOk = new Date(2026, 0, 2, ${time}).getTime()`;
  const FRESH = "Date.now = () => lastOk + 1000; showFreshness(); renderHealth()";
  assert.equal(await run("document.getElementById('live')"), null);
  const healthy = await run(`(() => { lastState.stateWarnings = []; lastState.machine = {}; ${at('14, 48, 5')}; ${FRESH}; const first = ${MARK}; lastOk += 5000; showFreshness(); return [first, ${MARK}]; })()`);
  assert.deepEqual(healthy[0], { text: 'Healthy', label: 'Healthy · Nothing needs attention', tip: 'Nothing needs attention · Last update from the monitor: 14:48:05', lost: false });
  // the next answer moves the time in the tooltip, and nothing that a screen reader reads out
  assert.deepEqual(healthy[1], { ...healthy[0], tip: healthy[0].tip.replace(':05', ':10') });
  const alerts = await run(`(() => { lastState.stateWarnings = ['decisions.json']; ${at('14, 48, 10')}; ${FRESH}; return ${MARK}; })()`);
  assert.equal(alerts.text, '1 alert');
  assert.match(alerts.tip, / · Last update from the monitor: 14:48:10$/);
  assert.doesNotMatch(alerts.label, /14:48/);
  const lose = `(() => { lastState.stateWarnings = []; ${at('14, 48, 10')}; ${FRESH}; Date.now = () => lastOk + 61000; showFreshness(); return ${MARK}; })()`;
  const lost = await run(lose);
  assert.deepEqual([lost.text, lost.label, lost.lost], ['Disconnected · last update 14:48', 'Disconnected · last update 14:48 · The monitor is not updating', true]);
  await size(479, 700); assert.equal((await run(lose)).text, 'Disconnected · 14:48');
  await size(379, 700);
  const narrow = await run(lose);
  assert.equal(narrow.text, 'Disconnected');
  assert.match(narrow.tip, /14:48:10$/);
  assert.equal((await run(`(() => { ${FRESH}; return ${MARK}; })()`)).text, 'Healthy', 'an answer brings it back');
});
