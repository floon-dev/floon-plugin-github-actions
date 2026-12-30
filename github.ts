// GitHub's API, as far as Actions need it. Every request is made by floon,
// signed in as git is.

import { floon } from "floon";

const HOST = "github.com";
const API = `https://api.${HOST}`;

export interface Run {
  id: number;
  name: string;
  workflow_id: number;
  /** The branch, or the tag, it runs for. */
  head_branch: string | null;
  head_sha: string;
  head_commit: { message: string } | null;
  event: string;
  status: string;
  conclusion: string | null;
  run_attempt: number;
  created_at: string;
  run_started_at: string;
  updated_at: string;
  html_url: string;
  /**
   * Not from GitHub, which says such a run failed: none of its jobs did, but
   * there was no machine for one. See `gotNoMachine`.
   */
  noMachine?: boolean;
}

export interface Step {
  name: string;
  status: string;
  conclusion: string | null;
  number: number;
  started_at: string | null;
  completed_at: string | null;
}

export interface Job extends Omit<Step, "number"> {
  id: number;
  html_url: string;
  /** What it runs on: none while it waits for one. */
  runner_id?: number | null;
  steps?: Step[];
}

/** Why GitHub did not say what it was asked. */
export class Refused extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** When it may be asked again, in milliseconds since the epoch. */
    readonly until = 0,
  ) {
    super(message);
  }
}

/** What is known of how GitHub takes requests. */
export const limits = { signedIn: true, left: Infinity, resets: 0 };

async function ask(path: string, init: Parameters<typeof floon.fetch>[1] = {}): Promise<Response> {
  const headers = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", ...init.headers };
  const answer = await floon.fetch(`${API}/repos/${path}`, { ...init, headers });
  limits.signedIn = answer.signedIn;
  const left = answer.headers.get("x-ratelimit-remaining");
  if (left !== null) {
    limits.left = Number(left);
    limits.resets = Number(answer.headers.get("x-ratelimit-reset")) * 1000;
  }
  if (answer.ok || answer.status === 304) return answer;
  const waits = Number(answer.headers.get("retry-after")) * 1000;
  if (left === "0" || waits > 0) {
    throw new Refused("GitHub takes no more requests for now", answer.status, waits ? Date.now() + waits : limits.resets);
  }
  const { message } = (await answer.json().catch(() => ({}))) as { message?: string };
  throw new Refused(message ?? `GitHub says ${answer.status}`, answer.status);
}

/** The latest runs, or undefined if they are those the `etag` stands for. */
export async function runsOf(
  repository: string,
  { branch, etag }: { branch?: string; etag?: string } = {},
): Promise<{ runs: Run[]; etag?: string } | undefined> {
  const query = new URLSearchParams({ per_page: "30", exclude_pull_requests: "true" });
  if (branch) query.set("branch", branch);
  const headers: Record<string, string> = etag ? { "if-none-match": etag } : {};
  const answer = await ask(`${repository}/actions/runs?${query}`, { headers });
  if (answer.status === 304) return undefined;
  const { workflow_runs: runs } = (await answer.json()) as { workflow_runs: Run[] };
  return { runs, etag: answer.headers.get("etag") ?? undefined };
}

export async function jobsOf(repository: string, run: number): Promise<Job[]> {
  const answer = await ask(`${repository}/actions/runs/${run}/jobs?filter=latest&per_page=100`);
  return ((await answer.json()) as { jobs: Job[] }).jobs;
}

export async function logOf(repository: string, job: number): Promise<string> {
  return (await ask(`${repository}/actions/jobs/${job}/logs`)).text();
}

/** What can be done with runs: floon asks the user before each, and shows `why`. */
export async function change(repository: string, what: string, why: string): Promise<void> {
  await ask(`${repository}/actions/${what}`, { method: "POST", why });
}

/** `owner/name` of the repository at `address`, if it is on GitHub. */
export function repositoryAt(address: string): string | undefined {
  const at = /^(?:https?:\/\/|ssh:\/\/(?:[^@/]+@)?|[^@/]+@)([^/:]+)(?::\d+)?[/:]([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(address);
  return at?.[1]?.toLowerCase() === HOST ? at[2] : undefined;
}

/** Where a commit's page is. */
export const commitPage = (repository: string, commit: string): string =>
  `https://${HOST}/${repository}/commit/${commit}/checks`;
