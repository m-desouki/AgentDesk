// A rejection by the owner stops the matter: another decision card for the same task is refused, by the MCP tool and by `card decision`,
// unless ownerAsked holds the owner's words (lib/rejected-card.js). And a card says what disappears: `removes` (lib/card-removes.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { CLI_FILE, PLUGIN_DIR, makeProject, needsBacklogCli, projectEnv, readJson, runScript } = require('./helpers');

const decisionFile = (n, status, title = 'New design') => `---\nid: decision-${n}\ntitle: ${title}\ndate: '2026-11-01 10:00'\nstatus: ${status}\n---\n`;
// cards: [number, status, details entry, title]
const projectOf = (cards = [], { language = 'en', requests = [] } = {}) => {
  const files = { 'backlog/config.yml': 'project_name: "temp"\nstatuses: ["To Do", "In Progress", "Done"]\nauto_commit: false\ncheck_active_branches: false\nremote_operations: false\n' };
  for (const [n, status, , title] of cards) files[`backlog/decisions/decision-${n} - T.md`] = decisionFile(n, status, title);
  const project = makeProject({ config: { language }, files });
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'details.json'), JSON.stringify(Object.fromEntries(cards.filter(([, , entry]) => entry).map(([n, , entry]) => [`decision-${n}`, entry]))));
  fs.writeFileSync(path.join(project.stateDir, 'requests.jsonl'), requests.map((row) => `${JSON.stringify(row)}\n`).join(''));
  return project;
};
const about = (task) => ({ summary: 's', options: [], task });
const rejected = (options) => projectOf([[1, 'rejected', about('TASK-9')]], options);
const ask = { title: 'Another design?', summary: 'A new look.', options: [{ label: 'Take it', effect: 'The page changes.' }, { label: 'Keep', effect: 'Nothing changes.' }], recommend: 'Take it: it is clearer.', task: 'TASK-9' };
const card = (project, input, verb = 'decision') => runScript(project, 'card.js', [verb, JSON.stringify(input)]);
const callTool = (project, args) => {
  const out = spawnSync(process.execPath, [path.join(PLUGIN_DIR, 'mcp', 'server.js')], { cwd: project.root, encoding: 'utf8', env: projectEnv(project, { CLAUDE_PROJECT_DIR: project.root }), timeout: 30000,
    input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'monitor_decision_create', arguments: args } })}\n` });
  return JSON.parse(out.stdout).result;
};
const decisionCount = (project) => { try { return fs.readdirSync(path.join(project.root, 'backlog', 'decisions')).length; } catch { return 0; } };
const detailsOf = (project, id) => readJson(path.join(project.stateDir, 'details.json'))[id];
const created = (out) => { assert.equal(out.status, 0, out.stderr); return /decision-\d+/.exec(out.stdout)[0]; };

// ---- a rejection holds ----
test('after a rejection another card for the task is refused, by the tool and by the CLI, and no file is made', () => {
  const click = { id: 'aaaaaaaa', type: 'decide', target: 'decision-1', choice: 'rejected', status: 'done', createdAt: '2026-11-02T08:30:00.000Z' };
  const project = rejected({ requests: [click] });
  const said = /decision-1.*New design.*TASK-9.*rejected.*2026-11-02T08:30.*stopped.*ownerAsked/;
  const result = callTool(project, ask);
  assert.equal(result.isError, true, result.content[0].text);
  assert.match(result.content[0].text, said);
  const out = spawnSync(process.execPath, [CLI_FILE, 'card', 'decision', JSON.stringify(ask)], { cwd: project.root, env: projectEnv(project), encoding: 'utf8' });
  assert.equal(out.status, 1, out.stdout);
  assert.match(out.stderr, said);
  assert.equal(decisionCount(project), 1);
});

test('the task may be named by a title alone, padded, or one of several; a rejection in the chat has no recorded time', () => {
  const project = projectOf([[1, 'declined', null, 'Design of TASK-009']]);
  for (const input of [ask, { ...ask, task: 'TASK-8, TASK-9' }, { ...ask, task: undefined, title: 'TASK-9 again?' }]) {
    const out = card(project, input);
    assert.equal(out.status, 1, out.stdout);
    assert.match(out.stderr, /decision-1.*asked on 2026-11-01 10:00/);
  }
});

test('a rejection holds after its explanation moved to the archive', () => {
  const project = projectOf([[1, 'rejected']]);
  fs.mkdirSync(path.join(project.root, '.monitor', 'archive'), { recursive: true });
  fs.writeFileSync(path.join(project.root, '.monitor', 'archive', 'details-pruned.jsonl'), `${JSON.stringify({ id: 'decision-1', entry: about('TASK-9') })}\n`);
  assert.match(card(project, ask).stderr, /decision-1/);
});

test('ownerAsked opens the card and is kept with its details, also when they are written again', needsBacklogCli(), () => {
  const project = rejected();
  const result = callTool(project, { ...ask, ownerAsked: ' Show me another one ' });
  assert.ok(!result.isError, result.content[0].text);
  const id = /decision-\d+/.exec(result.content[0].text)[0];
  assert.equal(detailsOf(project, id).ownerAsked, 'Show me another one');
  const again = card(project, { id, summary: 'Other words.' }, 'details');
  assert.equal(again.status, 0, again.stderr);
  assert.equal(detailsOf(project, id).ownerAsked, 'Show me another one');
});

test('a superseded, accepted or open card holds nothing, nor does a rejection on another task', needsBacklogCli(), () => {
  for (const status of ['superseded', 'accepted', 'proposed']) created(card(projectOf([[1, status, about('TASK-9')]]), ask));
  created(card(rejected(), { ...ask, task: 'TASK-90' }));
  created(card(rejected(), { ...ask, task: 'none' }));
  // its title only mentions the task: the card said it was about another one
  created(card(projectOf([[1, 'rejected', about('TASK-8'), 'Like TASK-9?']]), ask));
});

const click = (note) => ({ id: 'aaaaaaaa', type: 'decide', target: 'decision-1', choice: 'rejected', note, status: 'done', createdAt: '2026-11-02T08:30:00.000Z' });

test('a postponement, which the page sends as rejected, holds nothing', needsBacklogCli(), () => {
  for (const label of ['Later', 'Not now', 'Defer it', 'Postpone', 'تأجيل', 'أجّل', 'لاحقا', 'ليس الآن']) {
    created(card(projectOf([[1, `'rejected: ${label}'`, about('TASK-9')]]), ask));
  }
  // a Backlog.md that keeps no words in the status: the click names the option, and later the "Decision" section
  created(card(projectOf([[1, 'rejected', about('TASK-9')]], { requests: [click('Later')] }), ask));
  const project = projectOf([[1, 'rejected', { ...about('TASK-9'), options: [{ label: 'Later', effect: '' }] }]]);
  fs.appendFileSync(path.join(project.root, 'backlog', 'decisions', 'decision-1 - T.md'), '## Decision\n\n<!-- SECTION:DECISION:BEGIN -->\nLater\n<!-- SECTION:DECISION:END -->\n');
  created(card(project, ask));
});

test('an option that says no still holds, and a postponement hides no earlier rejection', () => {
  for (const cards of [[[1, "'rejected: Leave it'", about('TASK-9')]], [[1, 'rejected', about('TASK-9')], [2, "'rejected: Later'", about('TASK-9')]]]) {
    assert.match(card(projectOf(cards), ask).stderr, /decision-1 /);
  }
});

const withOption = (label, kind, status = `'rejected: ${label}'`) => [1, status, { ...about('TASK-9'), options: [{ label, effect: '', ...(kind ? { kind } : {}) }] }];

test('the kind of the taken option wins over its words: "no" holds, "later" holds nothing', needsBacklogCli(), () => {
  for (const label of ['لا ضرر من التأجيل', 'لا مشاكل لكن أجّل', 'Wait  for it']) {
    created(card(projectOf([withOption(label, 'later', `'rejected: ${label.replace(/\s+/g, ' ')}'`)]), ask));
    created(card(projectOf([withOption(label, 'later', 'rejected')], { requests: [click(label)] }), ask));
  }
  for (const label of ['Later', 'تأجيل الحذف نهائيا']) {
    assert.match(card(projectOf([withOption(label, 'no')]), ask).stderr, /decision-1 /, label);
    // an older card, with no kind: the words, as before
    created(card(projectOf([withOption(label)]), ask));
  }
  assert.match(card(projectOf([withOption('Keep it')]), ask).stderr, /decision-1 /);
});

const yes = (n, at) => ({ id: `bbbbbbb${n}`, type: 'decide', target: `decision-${n}`, choice: 'accepted', status: 'done', createdAt: at });
const askedFor = (task) => ({ ...about(task), ownerAsked: 'Show me another one' });

test('an accepted card asked for by the owner, or accepted after the rejecting click, lifts the rejection for its tasks only', needsBacklogCli(), () => {
  const no = [1, 'rejected', about('TASK-9')];
  created(card(projectOf([no, [2, 'accepted', askedFor('TASK-9')]]), ask));
  created(card(projectOf([no, [2, 'accepted', about('TASK-9')]], { requests: [click(), yes(2, '2026-11-03T08:00:00.000Z')] }), ask));
  const both = projectOf([[1, 'rejected', about('TASK-8')], no.with(0, 2), [3, 'accepted', askedFor('TASK-8, TASK-9')]]);
  created(card(both, { ...ask, task: 'TASK-8, TASK-9' }));
  for (const cards of [[no, [2, 'accepted', askedFor('TASK-8')]], [no, [2, 'accepted', about('TASK-9')]], [[1, 'accepted', askedFor('TASK-9')], [2, 'rejected', about('TASK-9')]]]) {
    assert.equal(card(projectOf(cards), ask).status, 1);
  }
});

test('two open cards: accepting the newer and then rejecting the older stops the matter', () => {
  const requests = [yes(2, '2026-11-02T08:00:00.000Z'), click()];
  const project = projectOf([[1, 'rejected', about('TASK-9')], [2, 'accepted', about('TASK-9')]], { requests });
  assert.match(card(project, ask).stderr, /decision-1 /);
});

test('an ownerAsked card accepted before the older one was rejected does not lift it, with the clicks live or archived', () => {
  const cards = [[1, 'rejected', about('TASK-9')], [2, 'accepted', askedFor('TASK-9')]];
  const clicks = [yes(2, '2026-11-02T08:00:00.000Z'), click()];
  assert.match(card(projectOf(cards, { requests: clicks }), ask).stderr, /decision-1 /);
  const project = projectOf(cards);
  fs.mkdirSync(path.join(project.root, '.monitor', 'archive'), { recursive: true });
  fs.writeFileSync(path.join(project.root, '.monitor', 'archive', 'requests-2026-11.jsonl'), clicks.map((row) => `${JSON.stringify(row)}\n`).join(''));
  assert.match(card(project, ask).stderr, /decision-1 .*2026-11-02T08:30/);
});

// ---- what disappears is said ----
test('removes: a line of its own above the summary and in the recommended option, in the language of the project', needsBacklogCli(), () => {
  for (const [language, line] of [['en', 'This removes: the filter, the export button'], ['ar', 'سيختفي: the filter، the export button']]) {
    const project = projectOf([], { language });
    const id = created(card(project, { ...ask, removes: ['the filter', ' the export button '] }));
    const saved = detailsOf(project, id);
    assert.equal(saved.summary, `${line}\n\nA new look.`);
    assert.deepEqual(saved.options.map((option) => option.effect), [`${line}\n\nThe page changes.`, 'Nothing changes.']);
    // the explanation written again keeps the line, once
    for (const summary of ['Other words.', `${line}\n\nOther words.`]) {
      const out = card(project, { id, summary }, 'details');
      assert.equal(out.status, 0, out.stderr);
      assert.equal(detailsOf(project, id).summary, `${line}\n\nOther words.`);
    }
  }
});

test('card details replaces or takes off the list, and the old line goes with it', needsBacklogCli(), () => {
  const project = projectOf();
  const id = created(card(project, { ...ask, removes: ['the filter'] }));
  const written = detailsOf(project, id);
  const rewrite = (removes) => {
    const out = card(project, { id, summary: written.summary, options: written.options, recommend: written.recommendation, removes }, 'details');
    assert.equal(out.status, 0, out.stderr);
    return detailsOf(project, id);
  };
  const off = rewrite([]);
  assert.equal(off.summary, 'A new look.');
  assert.equal(off.options[0].effect, 'The page changes.');
  assert.equal('removes' in off, false);
  card(project, { id, summary: written.summary, options: written.options, recommend: written.recommendation, removes: ['the filter'] }, 'details');
  const other = rewrite(['the button']);
  assert.equal(other.summary, 'This removes: the button\n\nA new look.');
  assert.equal(other.options[0].effect, 'This removes: the button\n\nThe page changes.');
});

test('without removes the text stays as it was written', needsBacklogCli(), () => {
  const project = projectOf();
  const saved = detailsOf(project, created(card(project, ask)));
  assert.equal(saved.summary, 'A new look.');
  assert.equal('removes' in saved || 'ownerAsked' in saved, false);
});

test('bad input is refused, and no decision file is made', () => {
  const project = projectOf();
  const bad = {
    ownerAsked: ['', 'ab', '  a  ', 'x'.repeat(301), 7, true],
    removes: ['the filter', [], [''], ['a', 7], ['two\nlines'], ['x'.repeat(101)], Array(21).fill('a')],
  };
  for (const [field, values] of Object.entries(bad)) {
    for (const value of values) {
      const out = card(project, { ...ask, [field]: value });
      assert.equal(out.status, 2, `${field} ${JSON.stringify(value)}: ${out.stdout}${out.stderr}`);
      assert.match(out.stderr, new RegExp(`"${field}" must be`));
    }
  }
  assert.equal(callTool(project, { ...ask, removes: 'the filter' }).isError, true);
  assert.equal(decisionCount(project), 0);
});

test('the tool tells the coordinator when removes is required and what an acceptance covers', () => {
  const out = spawnSync(process.execPath, [path.join(PLUGIN_DIR, 'mcp', 'server.js')], { encoding: 'utf8', env: projectEnv(projectOf()), timeout: 30000, input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n` });
  const tool = JSON.parse(out.stdout).result.tools.find(({ name }) => name === 'monitor_decision_create');
  assert.match(tool.description, /`removes` is required whenever anything the owner can see or use goes away.*covers only what the title and that line say/);
});
