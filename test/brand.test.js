// The start of the header in a real browser: the plugin's icon in place of the word AgentDesk, inside the page itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const { SKIP, openPage } = require('./support/browser-page');

const BRAND = `(() => {
  const shown = (el) => el.getClientRects().length > 0, icon = document.querySelector('.brand img'), row = document.querySelector('.topbar .hrow');
  const status = row.querySelector('.statusrow').getBoundingClientRect();
  const isWhole = [...row.querySelectorAll('.statusrow > *')].every((el) => { const box = el.getBoundingClientRect(); return !box.width || (box.left >= status.left - 1 && box.right <= status.right + 1); });
  return { icon: shown(icon) && icon.getBoundingClientRect().width, name: shown(document.getElementById('brand-name')), isWhole };
})()`;

for (const language of ['en', 'ar']) {
  test(`the icon stands for the word AgentDesk at every width that has room for it (${language})`, { skip: SKIP, timeout: 120000 }, async (t) => {
    const { run, size, load } = await openPage(t, { language });
    await load();
    assert.deepEqual(await run("(() => { const icon = document.querySelector('.brand img'); return [icon.naturalWidth, icon.alt, icon.title, icon.src.startsWith('data:'), document.getElementById('brand-name').textContent]; })()"), [84, 'AgentDesk', 'AgentDesk', true, 'AgentDesk']);
    assert.match(await run('document.title'), /AgentDesk - /);
    // the longest word that the status can show, in one step, so that no state from the server comes in between
    const withLongStatus = `(() => { document.getElementById('verdict').textContent = tx('verdict.lost'); return ${BRAND}; })()`;
    for (const [width, icon] of [[320, false], [399, false], [400, 24], [519, 24], [520, 28], [570, 28], [700, 28], [900, 28], [1400, 28]]) {
      await size(width, 700);
      assert.deepEqual(await run(withLongStatus), { icon, name: false, isWhole: true }, `${width} px`);
    }
  });
}

test("a title of the project's own stays in words beside the icon", { skip: SKIP, timeout: 120000 }, async (t) => {
  const { run, load } = await openPage(t, { title: 'Night shift' });
  await load();
  assert.deepEqual(await run(BRAND), { icon: 28, name: true, isWhole: true });
  assert.equal(await run("document.getElementById('brand-name').textContent"), 'Night shift');
});
