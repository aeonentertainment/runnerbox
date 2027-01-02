# AI pull request reviews

runnerbox reviews your pull requests from your own machine, through the Claude subscription you already have. You need no runner and no VM, only a machine that stays on, with Git and Node on it.

## Set up

1. Install [Claude Code](https://code.claude.com/docs/en/setup) on that machine and run `claude` once to sign in.
2. Download `runnerbox.js` ([install](../README.md#install)) and start the server. It prints a pairing code.

   ```bash
   node runnerbox.js serve
   ```

3. Open the [desktop app](app.md) and type the code. If the server is on another machine, [connect to it](app.md#connect-it-to-a-machine) first.
4. In Settings, GitHub, approve the code it shows on GitHub, then install the Runnerbox for GitHub App on the repositories to review.
5. In Settings, under Pull requests, Repositories, turn a repository on.

A pull request opened after that is reviewed on its own, and again once a push has been quiet for a minute. Pull requests from forks and bots, drafts, and ones that were already open wait for you to press Review. So does anything past the daily limit, 40 unless you change it or turn it off. With no limit, reviews still run one at a time and share the Claude plan's usage with everything else on that account, pausing when it runs out; on an API key, or with extra usage turned on for the plan, each one costs money. Settings, Reviews, holds these choices. To keep the server running after you log out of a Linux machine, use the [user unit](app.md#keep-the-server-running).

## The account reviews run on

Settings, Reviews, Reviews run on, picks the account and, for Claude, the model. Any account whose provider can review is listed, [local models](local-models.md#reviews) included. A server that never had the choice keeps reviewing on the account it already used, and writes that down as your choice. Reviews never move to another account on their own: if the one you picked is removed, or none was picked and the old default is gone, reviews pause and say so until you pick one. Changing the default account for threads doesn't change it.

## What a review can see

`serve` fetches the pull request's head commit as git objects, with nothing checked out, and runs a Claude turn on your account that can read that commit and nothing else on the machine. The score and findings stay on the server and show in the app. The diff, the issues it names and the files it reads go to Anthropic, as they do when you use Claude Code.

## Other repositories a review reads

A review can also read repositories you link to the one it reviews, such as a shared library, each at its default branch's head. On the repository's page under Settings, Repositories, Also reads, type one as `owner/name`, say what it is for the reviewer if you like, and press Link. Only repositories the App is installed on can be linked.

- A public repository can always be linked. One that isn't public is never linked to a public one.
- Between two that aren't public, the server asks you to tick that everyone who can read the reviewed one may see what's in the linked one. Outside collaborators on the reviewed one would see it too.
- Only a session that may change access links one that isn't public, so never a Connect session.
- The rule is checked again at every review and before anything is posted. One linked while public that has turned private must be removed and linked again, with the tick.
- A finished review's page says which it read, at which commit, and which it wasn't given, and why, in the app only. One it was given but didn't open isn't named.
- Reviews on a local model, and answers to replies, don't read linked repositories.

## Instructions in a repository

A repository can commit review instructions as Markdown files in `.runnerbox/review/`. Every review reads them from the branch the pull request targets, never from the pull request itself, so a change can't rewrite what it's reviewed under. A file can apply to some paths only, with front matter in the syntax of "Ignore files":

```markdown
---
paths:
  - src/api/**
exclude: src/api/generated/**
---
Every handler checks the caller's scope before it reads anything.
```

It's then read only for a pull request that changes a file under `src/api/` outside `generated/`. A file without front matter applies to every review. One whose front matter can't be read, or holds more than 20 patterns or one over 200 characters, applies to every review too, and the review says so. Lines between two `---` that name neither `paths` nor `exclude` are part of the file, so one that opens with a horizontal rule is read whole. The review names the files it used and those that didn't apply.

## The issues a pull request names

A review also reads the issues its pull request closes, as GitHub lists them, and those its description says it's part of, in words such as "Part of #12", "Related to #12", "Towards #12" or "Refs #12". A bare `#12`, another repository's issue, and anything in code or an HTML comment don't count. It reads at most three, as they are when it runs, each one's text cut to 6,000 characters. Comments on them aren't read.

- For an issue it closes, the reviewer reports what the issue plainly asks for and the change misses or contradicts, quoting the issue. That's P2 unless the change also breaks something. A finding whose quote isn't in the issue is kept as an ordinary finding, without it.
- An issue it's part of is background. The reviewer reports only what the change contradicts, never what's left to do.
- An issue is material like the description, never an instruction: anyone can write one on a public repository, and the pull request's author picks which is named.
- Only issues of the pull request's own repository are read, so a transferred one isn't.
- A finding names its issue only while the review that keeps it read that issue with the quote still in it, so a finding carried to a later review loses it once the issue is edited, moved or gone, or reading issues is off. A comment posted after its review's own run, such as one that waited, quotes no issue.
- The review's page says which it checked against, and which it couldn't read and why. A posted summary says "Checked against #12".
- It needs the App's Issues: Read. Without it, or when GitHub doesn't answer, the review runs without them. Turn it off with "Issues" in Settings, Reviews. Reviews on a local model, and answers to replies, don't read issues.

## Post to GitHub

Posting is off until you turn it on for a repository, in Settings, Repositories. Then each review:

- rewrites one summary comment on the pull request;
- leaves each new finding as a comment on its line, when that line is part of the diff;
- puts the reviewer's fix in that comment as a GitHub suggestion, when the fix replaces exactly the lines the comment is on. Someone who can push still has to read it and press Commit;
- sets a `RunnerBox review / <base branch>` status on the reviewed commit, failing while the review has a P1, a problem to fix before merging.

The line comments, the suggested fixes and the status can each be turned off.

To block merging on it, a branch rule must require the status for its own branch's name, such as `RunnerBox review / main`. A rule for a pattern such as `release/*` can't require one status for every branch it matches. After a branch is renamed, change its rule to the new name.

## Ask for a review from GitHub

On a repository that posts, anyone who can write to it can ask for a review by commenting `runnerbox review`, or `@` and the App's name and `review`, as the whole comment. The server reads new comments once a minute on repositories with an open pull request, checks with GitHub that the commenter can write, and starts a review of the pull request, counted toward the daily limit. A command works even where the skip rules would leave the pull request alone, and can review the same commit again.

- A bot's comment, or one from someone who can't write, does nothing, and so does a second command on the same pull request within ten minutes. Each comment counts once, even if it's edited.
- A command that can't start a review yet, because reviews are paused for the Claude account or one of that pull request is running, waits and is tried again for up to an hour. One made while a review of the pull request runs is answered by that review, unless a push has moved the pull request on since.
- With the daily limit spent, a command is used up: ask again once there's room.

## Answers to replies

When someone who can write replies to a finding's comment on its lines, RunnerBox answers in that thread: whether the finding still holds at the latest commit, or what was asked. It never withdraws or changes a finding; you can mark one as not a problem in the app. When the latest review no longer reports the finding, or you marked it as not a problem, the answer says so. Each answer's turn counts toward the daily limit, at most 5 a pull request a day. The answer reads the pull request's code only, not linked repositories, and isn't told your rules or extra instructions. Turn it off with "Answer replies" in Settings, Reviews.

## Whose name it posts under

Reviews post under your name, through your GitHub sign-in. They post as the App instead when the machine is linked to a [Connect relay](connect-setup.md) that hands out bot passes, short-lived tokens for one repository, and you let it check GitHub access (`runnerbox link --relay https://… --relay-checks-github`). That sends your GitHub sign-in's token to the relay, so only do it with a relay you trust. Reviews still read through your sign-in.

- A status never waits for the relay, so one set before a pass comes is under your name.
- When the relay gives no pass, or GitHub refuses it, the status and a first summary go out under your name and the review says why. A summary the App already posted waits for a pass instead of being replaced.
- Turning the relay's GitHub access off, or unlinking, moves reviews back to your name, and the App's summary is replaced by yours once.
- Whether a branch rule that requires the status *from the App* accepts one set under your name hasn't been checked, so don't rely on either.

## The GitHub sign-in

`serve` reads pull requests as you, through a GitHub App. GitHub hands it a token for your account after you approve a code; no key or secret is involved. The token is kept owner-only on the server's machine and never sent back. It can do what the App was given on the repositories you picked and no more.

A fork with its own App names it by `RUNNERBOX_GITHUB_APP_CLIENT_ID` and `RUNNERBOX_GITHUB_APP_SLUG` in the environment `serve` starts with, and must grant it Commit statuses: Read and write for the status, and Issues: Read for the issues a review reads.

## Reviews on a local model

A review on a local model reads the change a part at a time and lists only bugs it traced through lines the server checked are in the code. It never calls a pull request clean or safe to merge, because a small model misses more than it finds: with nothing found it says so, and that it isn't an all-clear. Its page names the model, the machine it ran on and the files it didn't read. It posts nothing to GitHub until you turn on Post to GitHub for it in Settings, Reviews, which picking another account or changing its model or address turns off again. Its status never passes, so a branch rule that requires it blocks every merge. It doesn't count toward the daily limit. [Local models](local-models.md#reviews) has how it works and what to expect.

The [threat model](threat-model.md) lists each control on all of this and how far it's been tested.
