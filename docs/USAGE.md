# Token usage per model

The monitor counts how many tokens each model used for the project, from the moment agentdesk was activated on it, and keeps counting.

It shows on the page (the "Model usage" panel on the Agents tab, and the Daily and Weekly token cells of the health strip), in `agentdesk usage`, and in the MCP tool `monitor_usage`. All three print the same numbers: per model, input / output / cache write / cache read / total, for today, the last 7 days (today included) and since activation.

## Where the numbers come from

Claude Code writes every session to a transcript, one JSON object per line:

| What | Where |
| --- | --- |
| Main sessions | `~/.claude/projects/<encoded project path>/<session id>.jsonl` |
| Subagents | `~/.claude/projects/<encoded project path>/<session id>/subagents/agent-<id>.jsonl` |
| Sessions opened in a sub-folder or a worktree | their own folder, whose name starts with the project's encoded path |

The encoded path is the project root with every character that is not a letter or a digit replaced by `-`. `CLAUDE_CONFIG_DIR` moves `~/.claude`; `MONITOR_TRANSCRIPTS_DIR` names the `projects` folder directly (tests).

Each line of type `assistant` carries `message.model` and `message.usage` (`input_tokens`, `output_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`). Those four numbers are what is counted. The transcripts are only read, never changed.

## Counting rules

- **One answer, once.** Claude Code writes one API answer as several lines (one per content block), each with the same `message.id` and the same usage. A resumed or forked session also copies earlier lines into its new file. An id is counted the first time it is seen, in any file. (On the first project, 43% of the assistant lines were such repeats, and about one answer in five in a file was a copy from another file. The repeats always carried the same usage.)
- **Only from activation on.** A line older than `activatedAt` is skipped. A transcript last written before the activation is not opened at all.
- **Only this project.** The folder name loses characters (`/a/b.c` and `/a/b/c` encode the same), so a transcript also has to say, in its own lines' `cwd`, that it ran inside the project root (or its `repo` / `worktreesDir`). Otherwise it is skipped.
- **Local "synthetic" answers** (model `<synthetic>`, no tokens) are skipped.
- **Days are local days** of the machine, so "today" is the owner's today.
- **Totals are running sums.** Claude Code deletes old transcripts after a while; the counts already made stay.

## Activation time

`activatedAt` is written once, on the first scan, and kept. For a project that already had a monitor before this feature, it is backfilled from the earliest creation time of the two things only agentdesk makes: `.claude/monitor.json` (`agentdesk init`) and `<stateDir>/run/` (`agentdesk start`). The state folder itself is not used, because a project may have brought it from an earlier monitor. With neither, activation is the first scan. `activatedFrom` in `usage.json` says which was used.

To change it by hand, stop the monitor, edit `activatedAt` in `<stateDir>/usage.json`, and run `agentdesk usage --reset`.

## What is stored

Two files in the project's state folder, and nothing else:

| File | Holds |
| --- | --- |
| `usage.json` | `activatedAt`, per day and model the five counters (input, output, cacheWrite, cacheRead, messages), and per transcript its inode and the byte offset already read |
| `usage-seen.txt` | the ids of the answers already counted, one per line (about 30 bytes each) |

No prompt, answer or tool text is ever stored.

A scan reads only the bytes added since the last one (a last line without its newline is still being written and waits for the next scan). The ids file is append-only; `usage.json` records how many of its bytes are valid, so a scan that died half-way is simply read again without counting anything twice. Scans take a lock, so the server's timer, the CLI and the MCP tool never overlap.

The server runs a scan at start and every 60 seconds, in a child process (`monitor/usage.js --scan`).

## Commands

```
agentdesk usage             # read what is new, print the tables
agentdesk usage --json      # the same numbers as JSON
agentdesk usage --no-scan   # print what is already counted
agentdesk usage --reset     # forget the counts and count again from the transcripts that still exist (keeps activatedAt)
```

`"usage": { "enabled": false }` in `.claude/monitor.json` turns the counting and the panel off.

## Estimated cost

The page shows tokens only: the Daily and Weekly cells of the health strip show today's and the last 7 days' total tokens (hover for input, output, cache write and cache read), and the Today table shows tokens per model. The estimated cost in US dollars, at Claude API list prices, is printed by `agentdesk usage` and returned by `monitor_usage`, per model and in total.

**It is an estimate, not a bill.** A Pro or Max subscription is not charged per token. An API account can have discounts, batch pricing, fast mode, data-residency multipliers or a cloud provider's own prices; none of those are known to the monitor.

Where the prices come from:

1. The built-in table, `plugin/monitor/lib/prices.js`: input, output, cache write and cache read per million tokens for each model, copied from [Anthropic's pricing page](https://platform.claude.com/docs/en/about-claude/pricing) on the date written in the file (the page and the commands show that date). Nothing is downloaded; when prices change, edit the table and the date.
2. `usage.pricesFile`, if set: a local file in the format of LiteLLM's `model_prices_and_context_window.json` (an object keyed by model id, with `input_cost_per_token`, `output_cost_per_token`, `cache_creation_input_token_cost` and `cache_read_input_token_cost` in USD per token; keys may carry an `anthropic/` prefix). Its entries win over the built-in table.
3. `pricing` in `.claude/monitor.json`: wins over both.
   ```json
   "pricing": { "claude-opus-5-5": { "input": 4, "output": 20, "cacheWrite": 5, "cacheRead": 0.2 } }
   ```
   US dollars per million tokens; all four numbers are required. `"pricing": false` turns the estimate off.

Rules:

- A model id with a context tag or a snapshot date (`claude-sonnet-5-5[1m]`, `claude-haiku-5-5-20261001`) uses the price of its base id.
- A model with no known price shows `—` (`-` in the command output), never a guess. A total that leaves such a model out is marked with `+`.
- Cache writes are priced at the 5-minute rate; a 1-hour write costs more, and the transcripts' two kinds are stored as one number.
- Claude Haiku 5.5 is priced at its rate for prompts up to 100,000 tokens; longer prompts cost more.

## Why not ccusage

[ccusage](https://github.com/ccusage/ccusage) (MIT) reads the same transcripts and was checked first. It was not used as a dependency:

- version 20 is a native binary per platform, installed from npm; agentdesk has no dependencies and installs nothing;
- its start filter (`--since`) is a date, not a time, so "since activation at 09:36" cannot be expressed;
- it reports from the transcripts that exist when it runs, while the monitor needs running totals in the project's own state folder: counts that stay after Claude Code deletes old transcripts, and a small file the page can read every few seconds.

(Read from its README and package manifest on 2026-11-19; the binary itself was not installed or run.)

The counting idea (one answer once, by message id) is the same as ccusage's. No code was copied.
