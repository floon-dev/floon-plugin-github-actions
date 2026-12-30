# GitHub Actions for floon

See how your commits do on GitHub Actions without leaving
[floon](https://floon.dev), and why one failed.

- **On your commits:** ✓ or ✗ in the commit history and beside the branch in
  the Git panel. Click one to open the panel.
- **On your projects:** a spinner while something runs for the latest commit of
  the branch, and ✗ if it failed once all is done. Nothing while all is well.
  Point at it to see what failed, click it to open the panel.
- **The CI panel**, beside Files, Git and Database: the commits of your branch, with
  their workflows, jobs and steps. A job that failed shows the lines of its
  log that say why. Other branches are below.
- **No machine is not a failure:** where GitHub had none free for a job and gave
  up, it says – and "no machine available", though GitHub says that the run failed.
- **Notices:** when a workflow fails on the branch you are on, and when it
  passes again. Turn them off in the plugin's settings.
- **In a row's menu** (right-click): open it on GitHub, run failed jobs or all
  jobs again, or cancel a run.

## Add it

In floon, open **Plugins › Discover** and choose GitHub Actions. Or in a
terminal:

```sh
floon plugin add github-actions
```

It needs floon 0.4.0 or newer.

## From the command line

For you and your agents: push, ask how it does, and see why it failed.

```sh
floon plugin run github-actions status   # how the latest commit of the branch does
floon plugin run github-actions why      # the jobs that failed, and the lines of their logs that say why
floon plugin run github-actions rerun    # run what failed again; floon asks you first
```

They are in a project's menu and in the list (Alt+X) too. With floon 0.5.0 or
newer, `why` copies what it found, and `floon plugin guide --agents on` has your
agents know about it.

## Nothing to set up

The repository comes from the project's git remotes, and the sign-in is the
one git or `gh` already has. floon adds it to the requests: the plugin never
sees it. If you are not signed in, public repositories work too, but news
comes slowly, as GitHub answers strangers only 60 times an hour.

## What it may do

- See your projects and tabs, to know which repositories to look at
- Read git, for the branch, the commit and the remotes
- Read github.com with your sign-in. floon asks you each time before it runs
  something again or cancels it.

## Working on it

```sh
floon plugin add .          # from this folder: it restarts on each change
floon plugin check          # manifest and types
bun test
```

| File | What is in it |
|---|---|
| `main.ts` | Which repository each project has checked out; marks and notices |
| `repository.ts` | What is known of a repository, and when to ask for news |
| `github.ts` | GitHub's API |
| `runs.ts` | What the runs mean, by commit |
| `log.ts` | The lines of a log that say why |
| `view.ts` | The panel |
| `commands.ts` | What the commands answer |

MIT licensed.
