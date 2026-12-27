#!/usr/bin/env node
// Adds the line of the two checks to plugin/monitor/index.html, under the coordinator's role line: the last commit that passed the full
// gate, and how many tasks are open, with the cap when one is set (lib/phase0-status.js). It takes the styles of the role line.
//   node scripts/phase0-status-line.js [file]      the file is for the tests; without it, the page itself
// It stops without writing when an anchor is not found exactly once, or the line is already there.
const fs = require('fs');
const path = require('path');

const file = process.argv[2] || path.join(__dirname, '..', 'plugin', 'monitor', 'index.html');
let page = fs.readFileSync(file, 'utf8');
if (page.includes('id="phase0line"')) { console.log('already there'); process.exit(0); }
const insert = (anchor, text, { after = false } = {}) => {
  if (page.split(anchor).length !== 2) throw new Error(`anchor not found exactly once: ${anchor}`);
  page = page.replace(anchor, () => (after ? `${anchor}${text}` : `${text}${anchor}`));
};

insert('<div id="roleline" hidden></div>', '<div id="phase0line" hidden></div>', { after: true });

insert('const renderState = (s) => {\n', `// The last commit that passed the full gate, and the open tasks, with the cap when one is set (lib/phase0-status.js).
let phase0Painted = '';
const phase0Time = (iso) => { const d = new Date(iso); return \`\${d.getFullYear()}-\${String(d.getMonth() + 1).padStart(2, '0')}-\${String(d.getDate()).padStart(2, '0')} \${clockOf(d)}\`; };
const phase0Html = ({ gate, open, cap }) => {
  const ltr = (text) => \`<bdi class="en" dir="ltr">\${esc(text)}</bdi>\`;
  const said = gate ? esc(tx('phase0.gate', { commit: '{commit}', time: '{time}' })).replace('{commit}', ltr(gate.commit.slice(0, 12))).replace('{time}', ltr(phase0Time(gate.at))) : esc(tx('phase0.noGate'));
  const counted = cap == null ? esc(tx('phase0.tasksNoCap', { n: '{n}' })) : esc(tx('phase0.tasks', { n: '{n}', cap: '{cap}' })).replace('{cap}', num(Number(cap)));
  const tasks = counted.replace('{n}', num(Number(open)));
  return \`<div class="rl">\${ico('flask')}<span>\${said}</span><span aria-hidden="true">·</span><span>\${tasks}</span></div>\`;
};
const renderPhase0 = (line) => {
  const html = line ? phase0Html(line) : '';
  $('phase0line').hidden = !html;
  if (html !== phase0Painted) $('phase0line').innerHTML = phase0Painted = html;
};

`);

insert('  renderRoleLine(s.roleLine);\n', '  renderPhase0(s.phase0);\n', { after: true });
fs.writeFileSync(file, page);
console.log('added');
