// The panel: the commits of the branch checked out, with what ran for each
// down to the lines that say why it failed; then the other branches.

import type { Action, Row, Shown } from "floon";
import { type Job, type Run, Refused, change, commitPage, limits } from "./github";
import type { Repository } from "./repository";
import {
  type Commit,
  ago,
  elsewhere,
  failedSoFar,
  hasFailed,
  isIncomplete,
  isRunning,
  lacksMachine,
  lasted,
  stepsOf,
  titlesOf,
  toneOf,
} from "./runs";

const MOST_COMMITS = 12;
const MOST_BRANCHES = 8;

/** Of what GitHub gave up on, as none was free. */
const NO_MACHINE = "no machine available";

const goTo = (address: string): Action => () => ({ open: address });

/** What the user opened and closed, by what it is. */
export type Folds = Map<string, boolean>;

/** What a panel is of, and what is open in it. */
interface Panel {
  repository: Repository;
  folds: Folds;
}

/** Says what a project's panel shows. */
export function panel(repository: Repository, project: string, folds: Folds): Shown {
  const at: Panel = { repository, folds };
  const { problem } = repository;
  if (!repository.known) return problem && { type: "text", text: sorry(problem), tone: "warning" };
  const here = repository.here(project);
  const others = elsewhere(repository.commits, here).slice(0, MOST_BRANCHES);
  const branch = repository.checkouts.get(project)?.branch ?? "No branch";
  const none = repository.runs.length ? "Nothing ran for this branch yet" : "No workflow ran here yet";
  return [
    problem && { type: "text", text: sorry(problem), tone: "warning" },
    { type: "heading", icon: "branch", text: branch },
    {
      type: "list",
      rows: here.slice(0, MOST_COMMITS).flatMap((commit, index) => ofCommit(at, commit, commit.title, index === 0)),
      empty: none,
    },
    others.length > 0 && [
      { type: "heading", text: "Other branches" },
      { type: "list", rows: others.flatMap(([name, commit]) => ofCommit(at, commit, name, false)) },
    ],
    !limits.signedIn && {
      type: "text",
      text: "You are not signed in to GitHub, so news comes slowly. Run `gh auth login` in a terminal.",
      tone: "quiet",
    },
  ];
}

export function sorry(problem: Error): string {
  if (!(problem instanceof Refused)) return "GitHub cannot be reached";
  if (problem.status !== 404) return problem.message;
  return limits.signedIn
    ? "GitHub does not know this repository, or hides it from your account"
    : "GitHub does not know this repository. If it is private, run `gh auth login` in a terminal.";
}

/**
 * A row that opens and closes. What failed and what runs of the latest commit
 * is open by itself.
 */
function fold({ folds }: Panel, key: string, byItself: boolean): Pick<Row, "action" | "expanded"> {
  const expanded = folds.get(key) ?? byItself;
  return { expanded, action: () => void folds.set(key, !expanded) };
}

function ofCommit(at: Panel, commit: Commit, title: string, isLatest: boolean): Row[] {
  const { repository } = at;
  const folds = fold(at, `${title} ${commit.sha}`, isLatest);
  // A workflow alone says no more than its commit.
  const [only, ...more] = commit.runs;
  const alone = more.length === 0 ? only : undefined;
  // While something runs, its sign says that: what failed already is told beside it.
  const failed = failedSoFar(commit);
  const row: Row = {
    title,
    ...(failed ? { detail: `${failed} failed`, detail_tone: "bad" } : { detail: ago(commit.at, Date.now()) }),
    status: commit.tone,
    ...folds,
    actions: {
      "Open on GitHub": goTo(alone?.html_url ?? commitPage(repository.name, commit.sha)),
      ...(alone && changes(repository, alone)),
    },
  };
  if (!folds.expanded) return [row];
  if (alone) return [row, ...ofJobs(at, alone, isLatest, 1)];
  return [row, ...commit.runs.flatMap((run) => ofRun(at, run, isLatest))];
}

function ofRun(at: Panel, run: Run, isLatest: boolean): Row[] {
  const { repository } = at;
  const folds = fold(at, `run ${run.id}`, isLatest && (isIncomplete(run) || run.status === "in_progress"));
  const from = run.event === "push" ? "" : ` · ${run.event.replaceAll("_", " ")}`;
  // Once open, the job without one says it.
  const ended = run.noMachine && !folds.expanded ? NO_MACHINE : took(run, run.run_started_at, run.updated_at);
  const row: Row = {
    title: run.name + from,
    detail: ended,
    status: toneOf(run),
    level: 1,
    ...folds,
    actions: { "Open on GitHub": goTo(run.html_url), ...changes(repository, run) },
  };
  return folds.expanded ? [row, ...ofJobs(at, run, isLatest, 2)] : [row];
}

function ofJobs(at: Panel, run: Run, isLatest: boolean, level: number): Row[] {
  const { repository } = at;
  const jobs = repository.jobs(run);
  if (!jobs) return [{ title: "Loading…", level }];
  const titles = titlesOf(jobs);
  const named = jobs.map((job, at) => ({ job, title: titles[at]! }));
  // What failed first; else as the workflow has them.
  named.sort((a, b) => Number(hasFailed(b.job)) - Number(hasFailed(a.job)));
  return named.flatMap(({ job, title }) => ofJob(at, job, title, isLatest, level, run.noMachine));
}

function ofJob(at: Panel, job: Job, title: string, isLatest: boolean, level: number, noMachine = false): Row[] {
  const { repository } = at;
  const folds = fold(at, `job ${job.id}`, isLatest && (hasFailed(job) || job.status === "in_progress"));
  const row: Row = {
    title,
    detail: noMachine && lacksMachine(job) ? NO_MACHINE : took(job, job.started_at, job.completed_at),
    status: toneOf(job),
    level,
    ...folds,
    actions: {
      "Open on GitHub": goTo(job.html_url),
      ...(!isRunning(job) && {
        "Run this job again": changed(repository, `jobs/${job.id}/rerun`, `Run ${job.name} again`),
      }),
    },
  };
  return folds.expanded ? [row, ...ofSteps(repository, job, level + 1)] : [row];
}

function ofSteps(repository: Repository, job: Job, level: number): Row[] {
  const steps = stepsOf(job);
  const last = steps.at(-1);
  return steps.map((step) => {
    const row: Row = {
      title: step.name.replace(/^Run /, ""),
      detail: isRunning(step) ? undefined : lasted(step.started_at, step.completed_at, Date.now()),
      status: toneOf(step),
      level,
      action: goTo(`${job.html_url}#step:${step.number}:1`),
    };
    if (!hasFailed(step) || step !== last) return row;
    const why = repository.why(job);
    if (why?.text) row.output = why.text;
    else row.detail = why?.hidden ? "sign in to see why" : "loading…";
    return row;
  });
}

/** How long it took, or that it did not come to an end. */
function took({ status, conclusion }: Pick<Run, "status" | "conclusion">, from: string | null, to: string | null) {
  if (status !== "completed") return status === "in_progress" ? lasted(from, null, Date.now()) : status;
  return conclusion === "cancelled" || conclusion === "skipped" ? conclusion : lasted(from, to, Date.now());
}

/** What can be done with a run. */
function changes(repository: Repository, run: Run): Record<string, Action> {
  const at = `runs/${run.id}`;
  if (isRunning(run)) return { "Cancel it": changed(repository, `${at}/cancel`, `Cancel ${run.name}`) };
  return {
    ...(isIncomplete(run) && {
      "Run failed jobs again": changed(repository, `${at}/rerun-failed-jobs`, `Run the failed jobs of ${run.name} again`),
    }),
    "Run all jobs again": changed(repository, `${at}/rerun`, `Run ${run.name} again`),
  };
}

function changed(repository: Repository, what: string, why: string): Action {
  return async () => {
    await change(repository.name, what, why);
    repository.expect();
  };
}
