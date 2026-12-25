# Contributing

Bug reports and small fixes are the most useful thing right now. For anything larger, open an issue first so we can agree on the shape.

## Run it

```bash
pnpm install
pnpm runnerbox report --repo owner/name
```

You need Node 22.19 or newer from nodejs.org or a version manager. Some distro builds can't run TypeScript directly.

To see the whole app with made-up data and no GitHub, Claude or runner:

```bash
mkdir /tmp/rb && node apps/server/src/testing/serve-fake.ts /tmp/rb   # prints a pairing code
pnpm --filter @runnerbox/web dev                                       # in another terminal: open it and type the code
```

## Before you open a pull request

```bash
pnpm typecheck && pnpm test && pnpm build && pnpm leak-check
```

- One concern per pull request, with a [conventional](https://www.conventionalcommits.org) title in plain language.
- Say what was wrong, what you changed, and what you checked.
- Test behavior someone relies on.
- If you change a security control, change its row in the [threat model](docs/threat-model.md) too, with the status it really has.
- If you change how the app looks, add screenshots from the made-up data above, before and after.
- No real organization, repository, host or person in code, tests or docs. Use `owner/name` and `example`.

[AGENTS.md](AGENTS.md) has the layout and code rules, for people and agents alike.

Security problems go to [SECURITY.md](SECURITY.md), not an issue.
