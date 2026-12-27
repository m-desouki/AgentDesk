#!/usr/bin/env node
// Adds the coordinator's role line to plugin/monitor/index.html: its element above «Ready now», its styles and its drawing.
// Run once from the repository root; it stops without writing when an anchor is not found exactly once, or the row is already there.
const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', 'plugin', 'monitor', 'index.html');
let page = fs.readFileSync(file, 'utf8');
if (page.includes('id="roleline"')) { console.log('already there'); process.exit(0); }
const insert = (anchor, text, { after = false } = {}) => {
  if (page.split(anchor).length !== 2) throw new Error(`anchor not found exactly once: ${anchor}`);
  page = page.replace(anchor, () => (after ? `${anchor}${text}` : `${text}${anchor}`));
};

insert('<div id="sched" hidden></div></section>', '<div id="roleline" hidden></div>');

insert('  .sg svg { width: 14px; height: 14px; }\n', `  /* The coordinator's role line: one thin row over «Ready now»; red once the session did work itself. */
  .rl { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 6px; min-height: 30px; padding: 4px 10px; border-top: 1px solid var(--line); font-size: 12px; color: var(--muted); }
  .rl svg { width: 14px; height: 14px; flex: none; }
  .rl .num { color: var(--text); }
  .rl.bad { color: var(--red); font-weight: 600; background: color-mix(in srgb, var(--red) 7%, transparent); }
  .rl.bad .num { color: var(--red); }
  .rl-show { padding: 0; border: 0; background: none; box-shadow: none; color: inherit; font: inherit; text-decoration: underline; cursor: pointer; }
  .rl-list { margin: 0; padding: 2px 10px 6px; list-style: none; max-height: 168px; overflow-y: auto; font-size: 11.5px; }
  .rl-list li { display: flex; align-items: baseline; gap: 8px; min-height: 20px; }
  .rl-list .rl-file { min-width: 0; overflow-wrap: anywhere; color: var(--text); }
  .rl-list .rl-mark { flex: none; color: var(--amber); }
  .rl-list .rl-more { color: var(--muted); }
`);

insert('const renderState = (s) => {\n', `// The coordinator's role line: the counts of the current coordinator session (lib/role-line.js); the list opens in place.
let roleLine = null;
let roleOpen = false;
let rolePainted = '';
const roleRowHtml = (row) => \`<li>\${num(schedClock(row.at))}<span class="en">\${esc(row.tool)}</span><bdi class="rl-file en" dir="ltr">\${esc(row.file)}</bdi>\${row.refused ? \`<span class="rl-mark">\${esc(tx('role.refused'))}</span>\` : ''}</li>\`;
const roleLineHtml = (line) => {
  const own = line.own > 0;
  const words = esc(tx('role.line', { handed: '{handed}', own: '{own}' })).replace('{handed}', num(Number(line.handed))).replace('{own}', num(Number(line.own)));
  const show = own ? \`<span aria-hidden="true">·</span><button type="button" class="rl-show" id="rl-show" aria-expanded="\${roleOpen}">\${esc(roleOpen ? tx('role.hide') : tx('role.show'))}</button>\` : '';
  const older = line.own - line.list.length;
  const list = own && roleOpen ? \`<ul class="rl-list">\${line.list.map(roleRowHtml).join('')}\${older > 0 ? \`<li class="rl-more">\${esc(tx('role.older', { n: older }))}</li>\` : ''}</ul>\` : '';
  return \`<div class="rl\${own ? ' bad' : ''}">\${ico('user')}<span>\${words}</span>\${show}</div>\${list}\`;
};
const renderRoleLine = (line) => {
  roleLine = line || null;
  const box = $('roleline');
  const html = roleLine ? roleLineHtml(roleLine) : '';
  box.hidden = !html;
  if (html === rolePainted) return;
  const focused = document.activeElement?.id === 'rl-show';
  box.innerHTML = rolePainted = html;
  if (focused) $('rl-show')?.focus();
};
$('roleline').addEventListener('click', (e) => { if (e.target.closest('#rl-show')) { roleOpen = !roleOpen; renderRoleLine(roleLine); } });

`);

insert('  followCreditWork(s);\n', '  renderRoleLine(s.roleLine);\n', { after: true });
fs.writeFileSync(file, page);
console.log('added');
