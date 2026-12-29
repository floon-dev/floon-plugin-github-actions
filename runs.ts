// What GitHub says of runs, put the way people think of it: by commit.

import type { PluginTone } from "floon";
import type { Job, Run, Step } from "./github";

/** A commit and what ran for it. */
export interface Commit {
  sha: string;
  /** The first line of its message. */
  title: string;
  branches: Set<string>;
  /** The latest of each workflow, what needs a look first. */
  runs: Run[];
  tone: PluginTone;
  /** When the last of it began, in milliseconds since the epoch. */
  at: number;
}

const FAILED = new Set(["failure", "timed_out", "startup_failure"]);
const WAITING = new Set(["queued", "pending", "requested"]);

/** How a run, a job or a step stands. */
export function toneOf({ status, conclusion }: Pick<Step, "status" | "conclusion">): PluginTone {
  if (status === "waiting" || conclusion === "action_required") return "warning";
  if (status !== "completed") return WAITING.has(status) ? "plain" : "busy";
  if (conclusion === "success") return "good";
  return FAILED.has(conclusion ?? "") ? "bad" : "quiet";
}

export const isRunning = ({ status }: Pick<Run, "status">): boolean => status !== "completed";
export const hasFailed = (one: Pick<Step, "status" | "conclusion">): boolean => toneOf(one) === "bad";

/** A run that waits still counts as under way for its commit. */
const toneOfRun = (run: Run): PluginTone => (WAITING.has(run.status) ? "busy" : toneOf(run));

const FIRST: PluginTone[] = ["bad", "warning", "busy", "good", "quiet", "plain"];
const worst = (tones: PluginTone[]): PluginTone => FIRST.find((tone) => tones.includes(tone)) ?? "quiet";

/** The commits `runs` are of, the latest first. */
export function commitsOf(runs: Run[]): Commit[] {
  const commits = new Map<string, Commit>();
  const latest = new Set<string>();
  for (const run of runs.toSorted((a, b) => b.id - a.id)) {
    let commit = commits.get(run.head_sha);
    if (!commit) {
      const title = run.head_commit?.message.split("\n", 1)[0] || run.head_sha.slice(0, 7);
      commit = { sha: run.head_sha, title, branches: new Set(), runs: [], tone: "quiet", at: 0 };
      commits.set(run.head_sha, commit);
    }
    if (run.head_branch) commit.branches.add(run.head_branch);
    commit.at = Math.max(commit.at, Date.parse(run.run_started_at));
    // Once a workflow ran again for it, what it said before counts no more.
    const of = `${run.head_sha} ${run.workflow_id} ${run.event}`;
    if (!latest.has(of)) commit.runs.push(run);
    latest.add(of);
  }
  const rank = (run: Run): number => FIRST.indexOf(toneOfRun(run));
  for (const commit of commits.values()) {
    commit.runs.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    commit.tone = worst(commit.runs.map(toneOfRun));
  }
  return [...commits.values()].sort((a, b) => b.at - a.at);
}

/** Those of a branch, or of the commit checked out, the latest first. */
export function onBranch(commits: Commit[], { branch, head }: { branch?: string; head?: string }): Commit[] {
  return commits.filter(({ sha, branches }) => sha === head || (branch !== undefined && branches.has(branch)));
}

/** The latest commit of each other branch. */
export function elsewhere(commits: Commit[], here: Commit[]): [branch: string, Commit][] {
  const known = new Set(here.flatMap(({ branches }) => [...branches]));
  const others: [string, Commit][] = [];
  for (const commit of commits.filter((commit) => !here.includes(commit))) {
    for (const branch of commit.branches) {
      if (known.has(branch)) continue;
      known.add(branch);
      others.push([branch, commit]);
    }
  }
  return others;
}

/** In a few words how a commit does. */
export function wordsFor({ runs, tone }: Commit): string {
  const same = runs.filter((run) => toneOfRun(run) === tone);
  const which = same.length === 1 ? same[0]!.name : String(same.length);
  switch (tone) {
    case "bad":
      return `${which} failed`;
    case "warning":
      return `${which} ${same.length === 1 ? "waits" : "wait"} for approval`;
    case "busy":
      return `${which} running`;
    case "good":
      return "Checks passed";
    default:
      return runs.every(({ conclusion }) => conclusion === "skipped") ? "Skipped" : "Cancelled";
  }
}

/** Steps worth showing: not those GitHub adds, unless they are why it failed. */
export function stepsOf(job: Job): Step[] {
  const steps = job.steps ?? [];
  if (hasFailed(job)) return steps.filter(hasFailed);
  const added = /^(Set up job|Complete job|Post |Pre )/;
  return steps.filter((step) => !added.test(step.name) && step.conclusion !== "skipped");
}

const SECOND = 1000;

/**
 * What jobs are called. Those of a matrix differ at the end, which a narrow
 * panel cuts off: what differs comes first.
 */
export function titlesOf(jobs: Pick<Job, "name">[]): string[] {
  const parts = jobs.map(({ name }) => /^(.+?) \((.+)\)$/.exec(name));
  return jobs.map(({ name }, at) => {
    const [, base, values] = parts[at] ?? [];
    const same = parts.filter((part) => part?.[1] === base).length;
    return base && same > 1 ? `${values} · ${base}` : name;
  });
}

/** How long something took, or has taken so far: `45s`, `3m`, `1h 05m`. */
export function lasted(from: string | null, to: string | null, now: number): string | undefined {
  if (!from) return undefined;
  const seconds = Math.max(0, Math.round(((to ? Date.parse(to) : now) - Date.parse(from)) / SECOND));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** How long ago something was, in one unit: not to be taken for how long it took. */
export function ago(at: number, now: number): string {
  const minutes = Math.floor((now - at) / (60 * SECOND));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h ago`;
  const days = Math.floor(minutes / (24 * 60));
  return days < 60 ? `${days}d ago` : `${Math.floor(days / 30)}mo ago`;
}
