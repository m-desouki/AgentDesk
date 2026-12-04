# Demo project files

Made-up files for a project called `my-app`. Nothing here comes from a real project.

| File | What it is |
| --- | --- |
| `monitor.json` | A filled-in `.claude/monitor.json` with every common key. Copy it to `<project>/.claude/monitor.json` and change the name, port and commands. |
| `test-names.json` | A readable name per test file, for the test panel (`gate.testNames`). |
| `map.html` | An optional extra page served at `/map` (`pages.map`): an area drawn on a map. It loads Leaflet from a CDN, so it is the one file here that talks to the network, and only in your browser. |
| `shims/` | One-line wrappers for projects that want `node monitor/feed.js …` style commands of their own. |

To see the monitor with made-up data instead, run `node scripts/make-demo.js /tmp/agentdesk-demo` from the repository root and follow what it prints.
