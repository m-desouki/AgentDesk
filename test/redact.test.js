// Secret masking (plugin/monitor/lib/redact.js) and the places that now run it: notes and steps written by agent.js, feed lines
// posted by feed.js (0.2.42). The fake tokens are built at run time so that no scanner takes this file for a leak.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeProject, runScript, readJson, cpuMs } = require('./helpers');
const { redact } = require('../plugin/monitor/lib/redact');

const ANTHROPIC = `sk-ant-api03-${'a1B2'.repeat(10)}`;
const GITHUB = `ghp_${'Z9y8'.repeat(9)}`;
const GITHUB_PAT = `github_pat_11${'Q'.repeat(20)}_${'r'.repeat(30)}`;
const AWS = `AKIA${'X7'.repeat(8)}`;

test('bare tokens are masked by their shape, with no name before them; the prefix stays', () => {
  assert.equal(redact(`use ${ANTHROPIC} for the call`), 'use sk-ant-*** for the call');
  assert.equal(redact(`git push https://${GITHUB}@example.invalid/x`), 'git push https://ghp_***@example.invalid/x');
  assert.equal(redact(`pat ${GITHUB_PAT}.`), 'pat github_pat_***.');
  assert.equal(redact(`aws ${AWS} id`), 'aws AKIA*** id');
  assert.equal(redact(`GITHUB_TOKEN=${GITHUB} npm publish`), 'GITHUB_TOKEN=ghp_*** npm publish');
  assert.equal(redact('curl -u admin:hunter2 https://x'), 'curl -u admin:*** https://x');
  assert.equal(redact('curl --user="admin:hunter2" https://x'), 'curl --user="admin:***" https://x');
  // left alone: short look-alikes and ordinary words
  for (const text of ['sk-ant-x', 'ghp_short', 'AKIA is a prefix', 'mysql -u root', 'the key idea is simple', 'TASK-12 review the diff']) assert.equal(redact(text), text);
  // in prose a short name before ": " is a heading; = still counts, and so do the long secret names
  assert.equal(redact('auth: fixed the redirect', { prose: true }), 'auth: fixed the redirect');
  assert.equal(redact('auth=abc123', { prose: true }), 'auth=***');
  assert.equal(redact('password: hunter2', { prose: true }), 'password: ***');
});

test('more bare tokens: OpenAI, Slack, Google and npm keys and a JSON web token; look-alike words stay', () => {
  const body = 'a1B2'.repeat(10);
  const jwt = `eyJ${'hbGciOiJIUzI1NiJ9'}.eyJ${'zdWIiOiIxMjM0NTY3ODkwIn0'}.${'SflKxwRJSMeKKF2QT4fwpM'}`;
  const cases = [
    [`key sk-${body} here`, 'key sk-*** here'],
    [`key sk-proj-${body}_x-y`, 'key sk-proj-***'],
    [`slack xoxb-1234-5678-${body}`, 'slack xoxb-***'],
    [`slack xoxp-${body}`, 'slack xoxp-***'],
    [`maps AIza${'Sy'.repeat(18)}`, 'maps AIza***'],
    [`npm npm_${body}`, 'npm npm_***'],
    [`Bearer-less ${jwt} sent`, 'Bearer-less eyJ*** sent'],
    [`gh gho_${body}`, 'gh gho_***'],
  ];
  for (const [text, expected] of cases) assert.equal(redact(text), expected);
  assert.equal(redact(`sk-${'abcd1234'.repeat(4)}`), 'sk-***', 'a lower-case key with no dash is still a key');
  assert.equal(redact(`sk-proj-${'aB3d-eF6h_'.repeat(4)}`), 'sk-proj-***', 'a key may hold dashes when it has capitals');
  const hex = (n) => '0a1b2c3d4e5f6789'.repeat(8).slice(0, n);
  for (const key of [`sk-or-v1-${hex(64)}`, `sk-proj-${hex(20)}-${hex(20)}`, `sk-live-${hex(24)}`]) assert.equal(redact(`key ${key} end`).includes(hex(20)), false, key);
  for (const text of ['sk-learn-models-are-fine-here', 'sk-refactor-payment-flow-2', 'sk-test-fixtures-for-phase-2', 'task sk-fix-the-login-page-v3 done', 'sk-short1', 'xoxb-1', 'AIza is a prefix', 'npm_config_cache', 'eyJ.x.y', 'node_modules/eyJabc']) assert.equal(redact(text), text);
});

test('agent.js masks a token in the note and the step; feed.js masks it in the line', () => {
  const project = makeProject();
  const set = runScript(project, 'agent.js', ['exec-1', 'executor', 'working', 'TASK-7', `deploy with ${ANTHROPIC}`]);
  assert.equal(set.status, 0, set.stderr);
  const step = runScript(project, 'agent.js', ['exec-1', '--progress', '20', '--step', `pushing with ${GITHUB}`]);
  assert.equal(step.status, 0, step.stderr);
  const saved = fs.readFileSync(path.join(project.stateDir, 'agents.json'), 'utf8');
  assert.ok(!saved.includes(ANTHROPIC) && !saved.includes(GITHUB));
  const row = readJson(path.join(project.stateDir, 'agents.json'))['exec-1'];
  assert.deepEqual([row.note, row.step], ['deploy with sk-ant-***', 'pushing with ghp_***']);
  const posted = runScript(project, 'feed.js', ['--kind', 'warn', '--', `key ${AWS} leaked; auth: rotated`]);
  assert.equal(posted.status, 0, posted.stderr);
  const feed = fs.readFileSync(path.join(project.stateDir, 'feed.jsonl'), 'utf8');
  assert.ok(!feed.includes(AWS));
  assert.equal(JSON.parse(feed.trim().split('\n').pop()).text, 'key AKIA*** leaked; auth: rotated');
});

test('(0.2.42) in prose a plain value after "name: " stays readable; a value shaped like a secret is still masked; uid:gid is not a password', () => {
  for (const text of ['tokens: 1200 used', 'token: refresh works now', 'secret: the plan', 'credentials: updated the docs']) assert.equal(redact(text, { prose: true }), text);
  assert.equal(redact('password: "hunter2"', { prose: true }), 'password: ***');
  assert.equal(redact('api_key: sk9Xa83kLmQ2', { prose: true }), 'api_key: ***');
  assert.equal(redact('token=abc', { prose: true }), 'token=***');
  assert.equal(redact('docker run -u 1000:1000 img'), 'docker run -u 1000:1000 img');
  assert.equal(redact('curl -u bob:pw1 x'), 'curl -u bob:*** x');
});

test('masking takes time in proportion to the text: one unbroken run of 400,000 characters is quick', () => {
  const runs = ['a', '-', 'a-', '-a', 'a.', 'secret-', 'token', 'key ', 'a://', 'key="', ' -u ', '/abc', ' ', 'sk-', 'sk-a', 'eyJ', 'eyJaaaaaaaaa.', '-eyJ', '-eyJaaaaaaaa', '-sk-a1', 'xoxb-', 'AIza', 'npm_'];
  const ms = cpuMs(() => { for (const run of runs) for (const prose of [false, true]) redact(run.repeat(Math.floor(400000 / run.length)), { prose }); });
  assert.ok(ms < 3000, '80,000 characters used to take up to 18 s');
  // the names are still found wherever the word stands in them
  assert.equal(redact('MY-long_token-name=abc --db-password x1 the my-key=v'), 'MY-long_token-name=*** --db-password *** the my-key=***');
  assert.equal(redact('see .https://bob:pw@host and git+ssh://bob:pw@host'), 'see .https://bob:***@host and git+ssh://bob:***@host');
});

test('(TASK-669) a secret written as JSON is masked: the quote after the name may stand before : or =', () => {
  const cases = [
    ['{"password":"hunter2abc"}', '{"password":***}'],
    ['"token": "abc123def456"', '"token": ***'],
    ['"password" : "two words", "user": "bob"', '"password" : ***, "user": "bob"'],
    ["'api_key':'AbC123dEf456'", "'api_key':***"],
    ["{'secret': 'a b c', 'id': 7}", "{'secret': ***, 'id': 7}"],
    ['"secret": \'single in double\'', '"secret": ***'],
    ['"password"="hunter2abc"', '"password"=***'],
    ['"access_key": AbC123dEf456 end', '"access_key": *** end'],
    ['{"github_token": "ghx-1", "name": "repo"}', '{"github_token": ***, "name": "repo"}'],
    ['{"MY-long_private-key-name":"v1","n":1}', '{"MY-long_private-key-name":***,"n":1}'],
    ['{"auth":"abc123","pwd":"x1"}', '{"auth":***,"pwd":***}'],
    // an escaped quote does not end the value, and an escaped backslash before the closing quote does not hide that quote
    ['{"password":"hun\\"ter2abc","id":7}', '{"password":***,"id":7}'],
    ['{"token":"a\\"b\\"c"} done', '{"token":***} done'],
    ["{'token':'it\\'s here','id':7}", "{'token':***,'id':7}"],
    ['{"password":"abc\\\\","id":"x"}', '{"password":***,"id":"x"}'],
    // a backslash before the last quote of the text: the plain form still closes the value, as before
    ['password="abc\\"', 'password=***'],
  ];
  for (const [text, expected] of cases) assert.equal(redact(text), expected, text);
  // the forms without the quote are masked as before
  assert.equal(redact('password=hunter2abc token: "a b" --api-key \'x y\''), 'password=*** token: *** --api-key ***');
  // prose: a password whatever it looks like, another long name when the value is quoted or shaped like a secret; a heading stays
  assert.equal(redact('{"password": "hunter2"}', { prose: true }), '{"password": ***}');
  assert.equal(redact('sent "api_key": "AbC123dEf456" by mistake', { prose: true }), 'sent "api_key": *** by mistake');
  for (const text of ['"key": the cache', '"token": 1200 used', '{"key":"Enter","code":13}', '"auth": "fixed the redirect"', '"token": "1200 used"']) assert.equal(redact(text, { prose: true }), text, text);
  assert.equal(redact('"auth": "see password=hunter2 here"', { prose: true }), '"auth": "see password=*** here"', 'a readable value is still read for names');
  // a masked value is not masked again
  for (const text of ['"token": ***', "'api_key':***", '"password"=*** next']) assert.equal(redact(text), text, text);
});

test('(TASK-669) text in JSON with no secret in it stays as it is', () => {
  const texts = [
    '{"name":"repo","count":3,"path":"a/b","note":"say \\"hi\\" to them"}',
    '{"monkey":"banana","keys":["a","b"],"keyboard":"us","author":"Jane"}',
    "{'title': 'the key idea', 'done': true}",
    '"status": "merged", "branch": "task-669"',
    'he said "hello": then left',
  ];
  for (const text of texts) for (const prose of [false, true]) assert.equal(redact(text, { prose }), text, text);
});

test('(TASK-669) a password glued to -p is masked in a MySQL or MariaDB command, and -p stays', () => {
  const cases = [
    ['mysql -pS3cret db', 'mysql -p*** db'],
    ['mysql -u root -pS3cret', 'mysql -u root -p***'],
    ['/usr/bin/mysqldump -h db -p"two words" shop | gzip > x.gz', '/usr/bin/mysqldump -h db -p*** shop | gzip > x.gz'],
    ["mariadb -p'pw' -e 'select 1'", "mariadb -p*** -e 'select 1'"],
    ['cd x && mariadb-dump -proot shop; mkdir -p out', 'cd x && mariadb-dump -p*** shop; mkdir -p out'],
    // a quoted part belongs to the word, also when it holds ; | or &, and the whole word is masked
    ['mysql -p"a;b" db', 'mysql -p*** db'],
    ["mysql -p'p|ss' db", 'mysql -p*** db'],
    ['mysql -p"a&b"', 'mysql -p***'],
    ['mysql -pS3"cr"et db', 'mysql -p*** db'],
    // a backslash before the line end goes on with the command; a quote left open ends at the line end
    ['mysql -h db \\\n  -pS3cret shop', 'mysql -h db \\\n  -p*** shop'],
    ['mysql -p"open\nmkdir -pv x', 'mysql -p***\nmkdir -pv x'],
    ['sudo /usr/bin/mysqldump -u r -pX db > f; ls -pa', 'sudo /usr/bin/mysqldump -u r -p*** db > f; ls -pa'],
    // a command inside a quoted word, $( ), ( ) or backticks
    ['bash -c "mysql -pS3cret db"', 'bash -c "mysql -p*** db"'],
    ["sh -c 'mysql -u r -pX db; ls -pa'", "sh -c 'mysql -u r -p*** db; ls -pa'"],
    ['ssh host "mysql -pX shop"', 'ssh host "mysql -p*** shop"'],
    ['x=$(mysql -pX -e "s")', 'x=$(mysql -p*** -e "s")'],
    ['`mysql -pX db`', '`mysql -p*** db`'],
    ['(mysql -pX db)', '(mysql -p*** db)'],
    ['sudo -u mysql mysql -pX', 'sudo -u mysql mysql -p***'],
  ];
  for (const [text, expected] of cases) assert.equal(redact(text), expected, text);
  // -p with nothing glued asks for the password; -P is a port; outside these tools, or before the tool's word, -p means something else
  const kept = ['mysql -p shop', 'mysql -h db -P3306 --protocol=tcp', 'mkdir -pv out', 'git log -p1', 'psql -p5432 -U bob', 'mysql -p*** db',
    'mkdir -pv /var/lib/mysql', 'cp -pr mysql backup', 'tar -pxzf mysql backups', 'ssh -p2222 host mysql -e "x"', 'docker run -d -p3306:3306 mysql',
    'mysql x\n-pfoo', 'mysql x | grep -pfoo',
    'find / -name mysql -prune', 'docker run --name mysql -p3306:3306 img', 'echo "mkdir -pv mysql"', 'bash -c "cp -pr mysql x"'];
  for (const text of kept) assert.equal(redact(text), text, text);
  // a quote left open after -p swallows no other secret: the patterns run first, the -p scanner last
  for (const text of ["mysql -p'S3cret db; export TOKEN='abc def'", "mysql -p'x -H 'Authorization: token abc123' y", 'mysql -p"x --password=\'a b\' y']) {
    const masked = redact(text);
    for (const secret of ['S3cret', 'abc', 'def', 'a b']) assert.ok(!masked.includes(secret), `${text} -> ${masked}`);
  }
  // prose is not read as a command: "the mysql -people page" stays
  for (const text of ['the mysql -people page', ...cases.map(([text]) => text)]) assert.equal(redact(text, { prose: true }), text, text);
});

test('(TASK-669) a URL password that holds @ is masked up to the last @ before the host', () => {
  assert.equal(redact('git clone https://user:p@ss@host/x'), 'git clone https://user:***@host/x');
  assert.equal(redact('DATABASE_URL=postgres://bob:p@ss@db:5432/x'), 'DATABASE_URL=postgres://bob:***@db:5432/x');
  assert.equal(redact('https://a:b@c.com?to=x@y.com'), 'https://a:***@c.com?to=x@y.com', 'an @ after ? is not in the password');
  for (const text of ['https://host:8080/a@b', 'mailto:x@y.com', 'user:p@ss@host']) assert.equal(redact(text), text, text); // no scheme: not masked
  // the password ends where a URL in JSON, a list or markdown ends: an address after it keeps its @ and the host stays
  const cases = [
    ['{"repo":"https://u:p@github.com","author":"a@b.com"}', '{"repo":"https://u:***@github.com","author":"a@b.com"}'],
    ["{'repo':'https://u:p@ss@github.com','by':'a@b.com'}", "{'repo':'https://u:***@github.com','by':'a@b.com'}"],
    ['https://u:p@host,me@x.com', 'https://u:***@host,me@x.com'],
    ['<https://u:p@host>,<me@x.com>', '<https://u:***@host>,<me@x.com>'],
    ['`https://u:p@host` and me@x.com', '`https://u:***@host` and me@x.com'],
    ['[x](https://u:p@host);me@x.com', '[x](https://u:***@host);me@x.com'],
    ['https://u:p@host;me@x.com', 'https://u:***@host;me@x.com'],
    ['https://u:p@host|me@x.com', 'https://u:***@host|me@x.com'],
    ['https://u:p@host)me@x.com', 'https://u:***@host)me@x.com'],
    ['https://u:p@host:8080&to=me@x.com', 'https://u:***@host:8080&to=me@x.com'],
    // a password that holds one of those characters is still masked to the first @, as before
    ['https://u:pa,ss@host/x', 'https://u:***@host/x'],
    ['postgres://bob:a,b@db:5432/x', 'postgres://bob:***@db:5432/x'],
    ['https://u:pa#ss@host/x', 'https://u:***@host/x'],
    ['https://u:p"q;r@host/x', 'https://u:***@host/x'],
  ];
  for (const [text, expected] of cases) assert.equal(redact(text), expected, text);
  for (const text of ['<https://host/x>,<me@x.com>', '{"home":"https://github.com/x","author":"a@b.com"}']) assert.equal(redact(text), text, text);
});

test('(TASK-669) JSON whose quotes are escaped (curl -d "{\\"password\\":\\"x\\"}") is masked', () => {
  const cases = [
    [String.raw`curl -d "{\"password\":\"hunter2abc\"}" x`, String.raw`curl -d "{\"password\":***}" x`],
    [String.raw`{\"token\": \"abc123\"}`, String.raw`{\"token\": ***}`],
    [String.raw`{\"api_key\":\"a\\\"b\",\"id\":1}`, String.raw`{\"api_key\":***,\"id\":1}`], // \\\" is a quote inside the value
    [String.raw`{\"password\":\"x\\\\\",\"id\":1}`, String.raw`{\"password\":***,\"id\":1}`], // \\\\ is a backslash, then \" closes
    [String.raw`password=\"two words\" next`, 'password=*** next'],
  ];
  for (const [text, expected] of cases) for (const prose of [false, true]) assert.equal(redact(text, { prose }), expected, text);
  const plain = String.raw`{\"name\":\"repo\",\"count\":3}`;
  assert.equal(redact(plain), plain);
});

test('(TASK-669) a bare JSON value ends at , } or ], so the rest of the object stays', () => {
  assert.equal(redact('{"max_tokens": 4096, "model": "x"}'), '{"max_tokens": ***, "model": "x"}');
  assert.equal(redact('{"max_tokens": 4096, "model": "x"}', { prose: true }), '{"max_tokens": 4096, "model": "x"}');
  assert.equal(redact('{"password":null}'), '{"password":***}');
  assert.equal(redact('["token":abc123,"x"]'), '["token":***,"x"]');
  // prose: a bare value after a quoted name is read on, so a name in it is still found
  assert.equal(redact('"token":password=hunter2 and "auth": pwd=x1', { prose: true }), '"token":password=*** and "auth": pwd=***');
  // a list or an object is not taken for the value
  for (const text of ['{"tokens":[1,2],"n":3}', '"token": {"a":1}', "{'secret': [\"x\"]}"]) for (const prose of [false, true]) assert.equal(redact(text, { prose }), text, text);
  assert.equal(redact(String.raw`{\"max_tokens\": 4096, \"m\": 1}`), String.raw`{\"max_tokens\": ***, \"m\": 1}`);
  // with no quote before the separator a value is no JSON: a comma may be part of the password
  assert.equal(redact('--set password=ab,cd'), '--set password=***');
});

test('(TASK-669) masking a JSON secret takes time in proportion to the text: one line of a million characters is quick', () => {
  const size = 1000000;
  const runs = ['"password":"', '"key":', "'token':'", '"token": "\\"', 'key":"\\', 'key"', "key'", '"key" ', '\\"', '\\', '"', "'",
    // escaped JSON, bare JSON values, glued -p, URL passwords with @
    '\\"password\\":\\"', 'key\\":\\"\\\\', '\\\\\\"', '\\\\', '"key": 1', '"key":1,', ',', '}',
    'mysql ', '/mysql', 'mysql -p', ' -p"', " -p'", ' -pa', 'a|', 'mysql -pa|',
    'a://b:', 'a://b:@', 'a://b:p@', ':@', '@', 'a://b:p@ss',
    // round 2: URLs in compact JSON and lists, -p words with quotes and continuations, JSON lists and objects as values
    '"https://u:p@h","a":"b@c",', 'a://b:p@h,c@d', '<a://b:p@h>,', 'mysql -p"a;b" ', "mysql -p'|' ", 'mysql -pS3"c"t ', 'mysql \\\n', '\\\n -pa', 'mysql x -p" ', 'mysql -p"\n',
    '"tokens":[', '"token": {', 'mysql', '\\', 'x"',
    // round 3: URL passwords holding stop characters, commands in quotes, $( ) and backticks, -name mysql
    'a://b:p,', 'a://b:p,@', 'a://b:p@h;c@', 'a://b:p#q@h)', 'bash -c "mysql -pa ', 'bash -c "mysql -pa" ', "sh -c 'x y' ", 'x=$(mysql -pa ', '`mysql -pa` ', '"a b"', '-name mysql -pa '];
  const lines = runs.map((run) => run.repeat(Math.floor(size / run.length)));
  // a quoted value that never closes: plain, all escaped quotes, all escaped backslashes, and both quotes in turn
  for (const tail of ['a', '\\"', '\\\\', "\\'", '"password":\'']) for (const head of ['"password":"', "'token': '"]) lines.push(head + tail.repeat(Math.floor(size / tail.length)));
  // an escaped JSON value that never closes, a mysql command with a quoted -p that never closes, a URL password with no host
  for (const tail of ['a', '\\\\', '\\\\\\"', '\\\\\\\\', ' ']) lines.push(`{\\"password\\":\\"${tail.repeat(Math.floor(size / tail.length))}`);
  for (const head of ['mysql -p"', "mysql -p'", 'mysql -u root -p', 'https://bob:', 'mysql x -p"', 'mysql -pa"']) lines.push(head + 'a@'.repeat(size / 2));
  for (const head of ['mysql -p"', "mysql -p'", 'mysql ', 'bash -c "mysql ', "sh -c 'mysql "]) for (const tail of [';', '|', '\\"', ' -pa"', ' -pa']) lines.push(head + tail.repeat(Math.floor(size / tail.length)));
  for (const head of ['https://u:', 'bash -c "']) for (const tail of [',', 'p,', ',@', '@;']) lines.push(head + tail.repeat(Math.floor(size / tail.length)));
  const ms = cpuMs(() => { for (const line of lines) for (const prose of [false, true]) redact(line, { prose }); });
  // about 35 ms a line here; a pattern that went back over the text would take minutes on one of these lines
  assert.ok(ms < lines.length * 100, `${lines.length} lines of ${size} characters took ${ms} ms`);
  // a long value is still masked whole
  const long = redact(`{"password":"${'x\\"'.repeat(300000)}","id":7}`);
  assert.equal(long, '{"password":***,"id":7}');
});

test('a secret is masked before the text is cut, so half of one never shows', () => {
  const project = makeProject();
  const half = `${'x'.repeat(3990)} ${ANTHROPIC}`; // the cut at 4000 falls inside it
  assert.equal(runScript(project, 'agent.js', ['exec-1', 'executor', 'working', 'TASK-7', half]).status, 0);
  assert.ok(!readJson(path.join(project.stateDir, 'agents.json'))['exec-1'].note.includes('api03'));
  const { describePreflight } = require('../plugin/monitor/lib/gate-preflight');
  const said = describePreflight({ status: 1, stderr: `password=${'hunter2'.repeat(20)} ${'y'.repeat(560)}` }); // the start of the line is cut off
  assert.doesNotMatch(said, /hunter2/);
});

test('(TASK-692) in prose a plain word after bearer or basic stays readable; any other value is masked, as the report window does', () => {
  for (const [text, want] of [
    ['Basic dXNlcjpwYXNz', 'Basic ***'],
    ['Authorization: Basic dXNlcjpwYXNz', 'Authorization: Basic ***'],
    ['Bearer abcdefghijklmnopqrstuvwxyzABCDEF', 'Bearer ***'],
    ['Bearer 1234567890', 'Bearer ***'],
    ['Bearer abc.def-ghi_jkl~mno', 'Bearer ***'],
  ]) {
    assert.equal(redact(text, { prose: true }), want, text);
    assert.notEqual(redact(text), text, `${text} (not prose)`);
  }
  for (const text of ['basic authentication', 'basic configuration', 'Bearer authentication fails', 'bearer certificate', 'Basic knowledge of it']) assert.equal(redact(text, { prose: true }), text, text);
});
