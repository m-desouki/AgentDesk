# Token usage per model

The monitor counts how many tokens each model used for the project, from the moment agentdesk was activated on it, and keeps counting.

It shows on the page (the "Model usage" panel on the Agents tab, and the **Usage** line at the top of the Work tab), in `agentdesk usage`, and in the MCP tool `monitor_usage`. All three print the same numbers: per model, input / output / cache write / cache read / total, for today, the last 7 days (today included) and since activation.

## Where the numbers come from

Claude Code tells the plugin. The plugin has a module, `plugin/hooks/record-tokens.mjs` (Claude Code calls such a module a mod), that Claude Code loads by itself and calls around each request to the model: of the main session and of its agents. The answer comes with four token counts (`input_tokens`, `output_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`) and the model that gave it. The module takes those, adds the time and an id, and hands them to `plugin/hooks/record-tokens.js`, which adds them to the project's totals.

It takes nothing else. It does not look at the text of a prompt or an answer, and it changes nothing about a request. A fault in it costs a count, never an answer. **No session transcript is read**, here or anywhere in the plugin.

Claude Code calls the module in every project where the plugin is on. In one without a monitor the numbers are dropped at once and stored nowhere.

It needs **Claude Code 2.1.287 or later in the terminal, 2.1.286 in the desktop app** (the versions its documentation names). Tried in the terminal and with `claude -p`. Claude Code's documentation says that plugin modules also run in the Code tab of the desktop app and in the VS Code extension; the counting was not tried there yet. With an older one nothing new is counted, the totals so far stay, and the Model usage panel and `agentdesk usage` say in one line which version is needed. An earlier version may send counts all the same (seen with 2.1.286 in the terminal): they are counted, and the line goes with the first of them.

## Counting rules

- **One answer, once.** The id is the turn's id and the number of the answer in it. A resumed or forked session does not report earlier answers again.
- **Only this project.** Tokens count for the folder the session is open in, or the project around it: a sub-folder and a worktree of the project count for the project.
- **A retried request** counts once, when the answer comes. A request that failed has no counts.
- **An answer you interrupt** counts with what Claude Code reports for it at the end of the turn, which can be less than what was on screen.
- **Days are local days** of the machine, so "today" is the owner's today.
- **Totals are running sums.** What a version up to 1.1.0 counted from the transcripts stays in them.

## What is not counted

- The tokens of `/compact` itself, or of an automatic compaction: the summary it asks for. Versions that read the transcripts did not count it either.
- Sessions in which Claude Code does not run a plugin's module: with `disableAllHooks`, `--bare` or `--safe-mode`, where an organization allows only its own hooks or mods, and in the desktop app's SSH and WSL sessions.
- The last answers of a session that was killed. The module writes at the end of each turn, and during a long turn at most every 15 seconds. When a session ends normally it waits for the last write, one second at most.
- An answer that could not be written for more than a day. The module keeps up to 1,000 answers while writing fails and tries again; when it succeeds, the ones older than a day are left out, and nothing says so.
- A session that was open during the update from a version up to 1.1.0, until you type `/reload-plugins` in it or restart it.

## Activation time

`activatedAt` is written once, when the monitor starts or at the first answer, and kept. For a project that already had a monitor before this feature, it is backfilled from the earliest creation time of the two things only agentdesk makes: `.claude/monitor.json` (`agentdesk init`) and `<stateDir>/run/` (`agentdesk start`). The state folder itself is not used, because a project may have brought it from an earlier monitor. With neither, activation is the first count. `activatedFrom` in `usage.json` says which was used.

## What is stored

One file in the project's state folder, `usage.json`: `activatedAt`, per day and model the five counters (input, output, cacheWrite, cacheRead, messages), the ids of the last 2,500 answers, so that one sent twice counts once (about 115 KB when full), and in `countedBy` the last 10 Claude Code versions that sent counts. An answer whose numbers make no sense, or whose time is more than a day off, is not counted. No prompt, answer or tool text is ever stored.

**After the update from a version up to 1.1.0** its server may still run for a while and read transcripts every minute. As long as it does, a new answer waits in `pending`, with its counts and its time, and is dropped if that server has counted it, so nothing counts twice. The fields `scannedAt`, `files` and `seenBytes` and the file `usage-seen.txt` are from those versions. Nothing uses the last three any more. If you go back to such a version, it reads the transcripts from where it had stopped and counts the time since the update again: run `agentdesk usage --reset` there once.

**If `usage.json` cannot be read**, the last good copy beside it is used. With no good copy the counting starts again from now, the broken file is kept as `usage.json.corrupt-…`, and the feed and `agentdesk usage` say that the earlier counts are lost.

## Commands

```
agentdesk usage             # print the tables
agentdesk usage --json      # the same numbers as JSON
agentdesk usage --reset     # forget the counts and start again from now
```

Two options are left from the versions that read transcripts: `--no-scan` changes nothing, and `--scan` only says what replaced it.

`"usage": { "enabled": false }` in `.claude/monitor.json` turns the counting and the panel off.

## Estimated cost

On the page, the **Usage** line at the top of the Work tab shows the project's tokens without cache reads since activation and, with a Console key, the dollars spent from that key. The **Model usage** panel shows the tokens per model for today, the last 7 days and since activation. The page puts no price on the tokens of your sessions: their estimated cost in US dollars, at Claude API list prices, is printed by `agentdesk usage` and returned by `monitor_usage`, per model and in total.

**It is an estimate, not a bill.** A Pro or Max subscription is not charged per token. An API account can have discounts, batch pricing, fast mode, data-residency multipliers or a cloud provider's own prices; none of those are known to the monitor.

Where the prices come from:

1. The built-in table, `plugin/monitor/lib/prices.js`: input, output, cache write and cache read per million tokens for each model, copied from [Anthropic's pricing page](https://platform.claude.com/docs/en/about-claude/pricing) on the date written in the file (the page and the commands show that date). Nothing is downloaded; when prices change, edit the table and the date.
2. `usage.pricesFile`, if set: a local file in the format of LiteLLM's `model_prices_and_context_window.json` (an object keyed by model id, with `input_cost_per_token`, `output_cost_per_token`, `cache_creation_input_token_cost` and `cache_read_input_token_cost` in USD per token; keys may carry an `anthropic/` prefix). Its entries win over the built-in table.
3. `pricing` in `.claude/monitor.json`: wins over both, for the dated ids of the model too.
   ```json
   "pricing": { "claude-opus-5-5": { "input": 4, "output": 20, "cacheWrite": 5, "cacheRead": 0.2 } }
   ```
   US dollars per million tokens; all four numbers are required. `"pricing": false` turns the estimate off.

The note under the costs names which of the three were used. A `usage.pricesFile` that cannot be read is said there with the reason, and the other prices are used.

Rules:

- A model id with a context tag or a snapshot date (`claude-sonnet-5-5[1m]`, `claude-haiku-5-5-20261001`) uses the price of its base id.
- A model with no known price shows `—` (`-` in the command output), never a guess. A total that leaves such a model out is marked with `+`.
- Cache writes are priced at the 5-minute rate; a 1-hour write costs more, and both kinds are stored as one number.
- Claude Haiku 5.5 is priced at its rate for prompts up to 100,000 tokens; longer prompts cost more.
