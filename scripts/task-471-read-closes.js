#!/usr/bin/env node
// Makes «Read» on an answer in the inbox list also close the list, in plugin/monitor/index.html.
// Run once from the repository root; it stops without writing when an anchor is not found exactly once, or the change is already there.
const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', 'plugin', 'monitor', 'index.html');
let page = fs.readFileSync(file, 'utf8');
if (page.includes('data-close-list')) { console.log('already there'); process.exit(0); }
const replace = (anchor, text) => {
  if (page.split(anchor).length !== 2) throw new Error(`anchor not found exactly once: ${anchor}`);
  page = page.replace(anchor, () => text);
};

replace('class="act" data-read-answer="', `class="act"\${n.closed ? '' : ' data-close-list'} data-read-answer="`);
replace('It shows at once and is taken back when it fails.\nconst readAnswer = async (target, fp) => {', 'It shows at once and is taken back when it fails.\n// From the inbox list, a "Read" that arrived also closes the list, as an option click does.\nconst readAnswer = async (target, fp, inList) => {');
replace("showToast(tx('send.fail', { error })); redraw(); }\n  tick(true);", "showToast(tx('send.fail', { error })); redraw(); }\n  else if (inList && dockOpen === 'inbox') {\n    const here = document.activeElement === document.body || $('inbox-sec').contains(document.activeElement);\n    setDock(null);\n    if (here) $('inbox-btn').focus();\n  }\n  tick(true);");
replace('readAnswer(read.dataset.target, read.dataset.readAnswer); return;', `readAnswer(read.dataset.target, read.dataset.readAnswer, read.matches('#inbox-sec [data-close-list]')); return;`);
fs.writeFileSync(file, page);
console.log('changed');
