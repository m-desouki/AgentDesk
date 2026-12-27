// A decision option carries what choosing it means (kind: yes, no, later): card.js stores it, the MCP tool offers it, and the
// server gives it to the page. A card without kinds is stored and sent as before. The page's side is in page.test.js, the
// rejection's in rejected-card.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawnSync } = require('child_process');
const { PLUGIN_DIR, makeProject, projectEnv, readJson, runScript, startScript, waitFor } = require('./helpers');

const card = (project, input) => runScript(project, 'card.js', ['details', JSON.stringify({ id: 'decision-1', summary: 's', ...input })]);
const stored = (project) => readJson(path.join(project.stateDir, 'details.json'))['decision-1'];
const newProject = (config) => {
  const project = makeProject({ config, files: { 'backlog/decisions/decision-1 - a.md': "---\nid: decision-1\ntitle: Pick\ndate: '2026-11-19'\nstatus: proposed\n---\n\nbody\n" } });
  fs.mkdirSync(project.stateDir, { recursive: true });
  return project;
};

test('card.js stores a given kind, leaves an absent one out, and refuses another word', () => {
  const project = newProject();
  const options = [{ label: 'A', effect: 'x', kind: 'yes' }, { label: 'B', kind: 'no' }, { label: 'C', kind: 'later' }, { label: 'D' }, { label: 'E', kind: null }, { label: 'F', kind: '' }];
  assert.equal(card(project, { options }).status, 0);
  assert.deepEqual(stored(project).options, [{ label: 'A', effect: 'x', kind: 'yes' }, { label: 'B', effect: '', kind: 'no' }, { label: 'C', effect: '', kind: 'later' }, { label: 'D', effect: '' }, { label: 'E', effect: '' }, { label: 'F', effect: '' }]);
  // the line of "removes" leaves the kind where it is
  assert.equal(card(project, { options: options.slice(0, 2), recommend: 'B', removes: ['the old list'] }).status, 0);
  assert.deepEqual(stored(project).options.map((o) => o.kind), ['yes', 'no']);
  for (const kind of ['maybe', 'Yes', 1, false]) {
    const out = card(project, { options: [{ label: 'A', kind }] });
    assert.equal(out.status, 2, out.stdout);
    assert.match(out.stderr, /"kind" must be yes, no, later/);
  }
});

test('the decision tools offer kind on an option, and do not require it', () => {
  const project = newProject();
  const out = spawnSync(process.execPath, [path.join(PLUGIN_DIR, 'mcp', 'server.js')], { cwd: project.root, encoding: 'utf8', env: projectEnv(project, { CLAUDE_PROJECT_DIR: project.root }), timeout: 30000,
    input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n` });
  const tools = JSON.parse(out.stdout).result.tools;
  for (const name of ['monitor_decision_create', 'monitor_card_details']) {
    const item = tools.find((tool) => tool.name === name).inputSchema.properties.options.items;
    assert.deepEqual(item.properties.kind.enum, ['yes', 'no', 'later'], name);
    assert.deepEqual(item.required, ['label'], name);
  }
});

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

test('the state gives the page the kinds by label, only where a card has them, and a changed kind is a changed card', async (t) => {
  const port = await freePort();
  const project = newProject({ port });
  const details = path.join(project.stateDir, 'details.json');
  const write = (kind) => fs.writeFileSync(details, JSON.stringify({ 'decision-1': { summary: 's', options: [{ label: ' Wait ', effect: '', ...(kind ? { kind } : {}) }, { label: 'Go', effect: '' }] } }));
  write();
  const server = startScript(project, 'server.js');
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const decision = async () => { try { return (await (await fetch(`http://127.0.0.1:${port}/api/state`)).json()).decisions[0]; } catch { return undefined; } };
  const plain = await waitFor(decision, { what: 'the server to answer', timeoutMs: 15000 });
  assert.deepEqual([plain.options, 'kinds' in plain], [['Wait', 'Go'], false]);
  write('later');
  const later = await waitFor(async () => { const d = await decision(); return d?.kinds && d; }, { what: 'the kinds in the state' });
  assert.deepEqual(later.kinds, { Wait: 'later' });
  assert.notEqual(later.fp, plain.fp);
});
