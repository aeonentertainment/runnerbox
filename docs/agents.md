# Agents, monitors and alerts

Every inbox item and every run can have a thread: ask a question beside the evidence and an agent answers, confirming or correcting what the rules said. All of it needs [the server and the app](app.md).

## Threads

A thread runs the `claude` CLI on the server's machine, through the Claude Code login already there, or Codex, or a [model on your own hardware](local-models.md). runnerbox ships no Anthropic code and holds no model key unless you add an API account. It starts `claude` without the server's other environment variables, so an `ANTHROPIC_API_KEY` there isn't used.

The agent gets runnerbox's own tools and nothing else on the machine, with a token that lasts one turn. They read. Two can do more, and only after you've allowed it: with [approved changes](linux-runners.md#approved-changes) on, it can propose a change for you to approve, and while a [reproduce](linux-runners.md#reproduce-containers) you started runs, it can run commands in that container. A turn sends that item's evidence, including job and branch names, to Anthropic, to OpenAI on a Codex account, or only to your own model server on a local one, as the [threat model](threat-model.md) says. Threads are kept in the state directory. A session needs `threads:operate`, which pairing by address or SSH grants and Connect never does.

- **Model:** a turn runs on the composer's pick, then the account's model, then `RUNNERBOX_CLAUDE_MODEL` on the server, then the login's default.
- **Files:** a question can carry up to 5: PNG, JPEG, GIF or WebP images up to 10 MB, or text files up to 200 KB. They're kept owner-only under `.server/attachments`, 500 MB at most in all, and go with the thread when it's deleted.
- **References:** type `@` and a word to refer to up to 3 other threads or runs on the same server. The agent gets a thread's findings or a run's facts as data. It can't continue the other thread or act on it.
- **Queue:** while the agent works, one more question can wait and goes when the turn ends. Stop, Cancel or a server restart puts it back in the composer.
- **Delete thread** removes a thread and its files after asking.

## Accounts

Settings, Providers, adds more accounts to run threads as, each with its own model and, for API billing, its own key, which the server keeps owner-only and never sends back.

A Codex account runs on a Codex home of Runnerbox's own, which `runnerbox codex-login` signs in, or on your own Codex login (Use my Codex login, `~/.codex` by default).

- Runnerbox uses your login only by pointing Codex at your home, with your MCP servers and hooks turned off. Your global `AGENTS.md` may load but grants nothing.
- It never reads or copies your credential files, sends turns only to OpenAI's built-in provider, and won't use a home another user owns or can write to.
- Codex accounts take no API key. Turns are held to Runnerbox's tools by its own adapter and Codex's read-only sandbox, on Codex 0.167.2 or a later 0.167.

A local model's account is a server's address, a model and a context, found with Add a local model. [Local models](local-models.md) has the setup for each server and what it can't do yet.

## Monitors

Off by default, in Settings, Monitors. When a new item appears under "Needs you", the agent looks into it on its own, with the same read-only tools as a thread but no proposals or reproduce, and leaves what it found in that item's thread.

The server checks every 15 minutes. Turning monitors on doesn't look into what's already there. Each look uses the account you pick (its subscription, or money on an API key), on Haiku unless you name another model. A local model's account always looks on its own model. Looks are capped per day, 5 unless you change it (1 to 20); past the cap, new items are skipped until the server's next day. Settings shows today's looks and their estimated cost.

## Alerts

Settings, Alerts, holds rules about CI and reviews: a job failed, failed several times in a row, ran slow or waited long for a runner, or a review found a P1. The server checks them every minute. What fired shows under Needs you and in Settings, Alerts.

On a machine linked to [Connect](connect-setup.md), it also sends each alert's title through the relay to the Slack channel the account connected, if the relay's owner set Slack up. That's tested locally against a stand-in Slack and not yet deployed.

## Your own agent, over MCP

An agent you already run can read the same history and runner state. `runnerbox mcp-token` prints a token and the `claude mcp add` line that uses it. The token only reads, works only at `/mcp`, and can be revoked from the app.
