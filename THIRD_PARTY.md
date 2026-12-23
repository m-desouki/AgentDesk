# Third-party notes

AgentDesk itself is MIT-licensed (see `LICENSE`). It has no runtime dependencies and nothing is installed from a package registry.

## Included in this repository

### Lucide icons (ISC)

The inline SVG icons in `plugin/monitor/index.html` (the bell, layers, light bulb, hand, house, cloud and the other small line icons) are path data from [Lucide](https://lucide.dev), copied into the page so it needs no network. The licence text below is the one in the [Lucide repository](https://github.com/lucide-icons/lucide)'s `LICENSE` file.

```
ISC License

Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
```

### Tabler Icons (MIT)

The Apple, Ubuntu and Windows marks of the "where" chip in `plugin/monitor/index.html` (the `WHERE_OS_ICONS` table) are path data from the outline set of [Tabler Icons](https://github.com/tabler/tabler-icons) (`brand-apple`, `brand-ubuntu`, `brand-windows`):

```
MIT License

Copyright (c) 2020-2026 Paweł Kuna

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

The Apple, Ubuntu and Windows names and logos belong to their owners. The marks only tell which operating system the monitor's machine runs; they do not mean AgentDesk is affiliated with or endorsed by those companies.

### Feather (MIT)

Some Lucide icons are derived from the Feather project, which is MIT-licensed (Lucide's own LICENSE file lists which):

```
The MIT License (MIT)

Copyright (c) 2013-present Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

## Loaded at run time by the example map page (not included)

`examples/demo/map.html` (an example of an optional `/map` page, not part of the plugin) loads these from cdnjs with subresource-integrity hashes. No copy of them is in this repository.

| Library | Version | Licence |
| --- | --- | --- |
| [Leaflet](https://leafletjs.com) | 1.9.4 | BSD-2-Clause, Copyright (c) 2010-2023 Volodymyr Agafonkin, (c) 2010-2011 CloudMade |
| [Leaflet.draw](https://github.com/Leaflet/Leaflet.draw) | 1.0.4 | MIT, Copyright 2012-2017 Jacob Toye and Leaflet |

The page shows map tiles from OpenStreetMap (data © OpenStreetMap contributors, ODbL); the attribution is on the map.

## Ideas, not code

Before building the hook recorder we looked at how three existing projects capture subagent lifecycle. We reused ideas, not code:

| Project | Licence | What we took (ideas only) |
| --- | --- | --- |
| simple10/agents-observe | MIT, Copyright (c) 2025 Joe Johnston | Which hook events exist. The observation that `SubagentStop` events with an empty `agent_type` are background ticks, not real subagents, so they must be ignored. Hooks should return fast and always exit 0. |
| hoangsonww/Claude-Code-Agent-Monitor | MIT, Copyright (c) 2026 Son Nguyen | Taking the description from `PreToolUse` on the `Agent` tool; that `PostToolUse` of a background agent fires at launch and does not mean it finished; that a missing handler should be a silent no-op. Its transcripts use `agentId` to link parent and child, which pointed us to `tool_response.agentId`. |
| disler/claude-code-hooks-multi-agent-observability | No licence (all rights reserved) | Nothing copied. Only the general idea of which hook events exist. |

Neither MIT project keys the description to the agent id, so the matching in `plugin/hooks/record-agent.js` (oldest waiting launch of the same type, corrected by `PostToolUse`'s `tool_use_id` → `agentId`) is our own.

If code from either MIT project is ever copied in, add its full copyright and permission notice to this file.

The token usage counter (`plugin/monitor/lib/usage.js`) read Claude Code's transcripts up to version 1.1.0. Before building it we looked at ccusage, which reads them too:

| Project | Licence | What we took (ideas only) |
| --- | --- | --- |
| ccusage/ccusage | MIT, © @ryoppippi | That usage can be read from the `message.usage` of the assistant lines in `~/.claude/projects/**/*.jsonl`, and that one API answer must be counted once (its lines repeat). Its optional prices come from LiteLLM's model price list; our optional `usage.pricesFile` reads a local file in that same format. |

No ccusage code is included and it is not a dependency. No LiteLLM price data is included either; a project that wants a cost estimate supplies its own file.

## Used alongside, not included

| Project | Licence | How AgentDesk relates to it |
| --- | --- | --- |
| [Backlog.md](https://github.com/MrLesk/Backlog.md) | MIT | Optional. AgentDesk reads its task, decision and draft files and calls its `backlog` command to create decisions and promote drafts. No Backlog.md code is included |
| Claude Code | Anthropic's terms | AgentDesk is a plugin for it. AgentDesk is an independent project, not affiliated with or endorsed by Anthropic |

## Images

The plugin icon (`plugin/.claude-plugin/icon.png`) and the scene at the top of the READMEs (`docs/images/agentdesk-scene.webp`) were generated with Google Gemini, then cropped and adjusted.

## Documentation

`CODE_OF_CONDUCT.md` is adapted from the [Contributor Covenant](https://www.contributor-covenant.org), version 2.1, which is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
