// What the commands answer, about the latest commit of the branch checked out:
// for the user, and for an agent that asks in a terminal.

import { type Run, change, jobsOf, logOf } from "./github";
import { reason } from "./log";
import type { Checkout, Repository } from "./repository";
import { type Commit, ago, hasFailed, isIncomplete, titlesOf, wordsFor } from "./runs";
import { sorry } from "./view";

/** Failed jobs whose logs are read. */
const MOST_LOGS = 5;

/** How the branch does, in a line. */
export function wordsOf([latest]: Commit[], { branch, head }: Checkout, now = Date.now()): string {
  const where = branch ?? "This commit";
  if (!latest) return `${where}: nothing ran yet`;
  const words = `${where}: ${wordsFor(latest)}, for "${latest.title}" ${ago(latest.at, now)}`;
  // Not pushed, or GitHub did not begin yet.
  return head && latest.sha !== head ? `${words}. Nothing ran for the commit checked out yet` : words;
}

/** The latest commit, as GitHub has it now. */
async function here(repository: Repository, project: string): Promise<Commit[]> {
  await repository.latest();
  if (repository.problem) throw new Error(sorry(repository.problem));
  return repository.here(project);
}

export async function status(repository: Repository, project: string): Promise<string> {
  return wordsOf(await here(repository, project), repository.checkouts.get(project) ?? {});
}

/** The runs that `failed`, or says why there is none. */
async function those(failed: (run: Run) => boolean, repository: Repository, project: string): Promise<Run[]> {
  const commits = await here(repository, project);
  const runs = commits[0]?.runs.filter(failed) ?? [];
  if (!runs.length) throw new Error(`Nothing failed. ${wordsOf(commits, repository.checkouts.get(project) ?? {})}`);
  return runs;
}

/** Why the jobs failed, by the lines of their logs that say it. */
export async function why(repository: Repository, project: string): Promise<{ message: string; copy: string }> {
  const runs = await those(hasFailed, repository, project);
  const jobs = await Promise.all(
    runs.map(async (run) => {
      const jobs = await jobsOf(repository.name, run.id);
      const titles = titlesOf(jobs);
      return jobs.map((job, at) => ({ job, title: `${run.name} › ${titles[at]}` })).filter(({ job }) => hasFailed(job));
    }),
  );
  const all = jobs.flat();
  const texts = await Promise.all(
    all.slice(0, MOST_LOGS).map(async ({ job, title }) => {
      const step = job.steps?.findLast(hasFailed)?.name;
      const said = await logOf(repository.name, job.id).then(reason).catch(() => "The log cannot be read");
      return `${title}${step ? ` › ${step}` : ""}\n${said ?? "The log does not say why"}\n${job.html_url}`;
    }),
  );
  if (all.length > texts.length) texts.push(`and ${all.length - texts.length} more`);
  const names = all.map(({ title }) => title).join(", ") || runs.map(({ name }) => name).join(", ");
  return { message: `Failed: ${names}`, copy: texts.join("\n\n") || runs.map(({ html_url }) => html_url).join("\n") };
}

/** Runs again what failed or got no machine. floon asks the user before each. */
export async function rerun(repository: Repository, project: string): Promise<string> {
  const runs = await those(isIncomplete, repository, project);
  for (const { id, name } of runs) {
    await change(repository.name, `runs/${id}/rerun-failed-jobs`, `Run the failed jobs of ${name} again`);
  }
  repository.expect();
  return `Running again: ${runs.map(({ name }) => name).join(", ")}`;
}
