// GitHub Actions in floon: which repository each project has checked out,
// and what of it shows as marks and notices. See view.ts for the panel, and
// commands.ts for what the commands answer.

import { floon, type PluginMark, type ProjectId, type Workspace } from "floon";
import { rerun, status, why } from "./commands";
import { repositoryAt } from "./github";
import { type Checkout, Repository } from "./repository";
import { hasFailed, isRunning, toneOf, wordsFor } from "./runs";
import { type Folds, panel } from "./view";

const VIEW = "runs";
/** Commits of a repository that are marked. */
const MOST_MARKED = 25;

/** Where a project is on GitHub, or why it is not. */
type Place = { repository: Repository; folder: string } | { missing: string };

const repositories = new Map<string, Repository>();
const places = new Map<ProjectId, Place>();
/** Settled once it is known where a project is. */
const placed = new Map<ProjectId, Promise<void>>();

const repositoryOf = (project: ProjectId): Repository | undefined => {
  const place = places.get(project);
  return place && "repository" in place ? place.repository : undefined;
};

function repositoryNamed(name: string): Repository {
  const known = repositories.get(name);
  if (known) return known;
  const repository: Repository = new Repository(
    name,
    () => floon.openFor(VIEW).some((project) => repositoryOf(project) === repository),
    () => {
      floon.refresh(VIEW);
      void mark();
      void tell(repository);
    },
    () => [...repository.checkouts.keys()].some((project) => atWorkIn.has(project)),
  );
  repositories.set(name, repository);
  return repository;
}

/** Finds out what a project has checked out, and where that is on GitHub. */
async function place(project: ProjectId, root: string): Promise<void> {
  let next: Place;
  let checkout: Checkout = {};
  try {
    const { folder, branch, head, remotes } = await floon.call("git.describe", { repository: root });
    const name = remotes.map(({ address }) => repositoryAt(address)).find(Boolean);
    checkout = { branch: branch ?? undefined, head: head ?? undefined };
    next = name ? { repository: repositoryNamed(name), folder } : { missing: "This project is not on GitHub" };
  } catch {
    next = { missing: "This project has no git repository" };
  }
  if (!roots.has(project)) return;
  const known = places.get(project);
  const before = repositoryOf(project);
  places.set(project, next);
  if (before && before !== repositoryOf(project)) forget(project, before);
  if ("missing" in next) {
    if (!known || !("missing" in known) || known.missing !== next.missing) floon.refresh(VIEW);
    return;
  }
  const { repository } = next;
  const had = repository.checkouts.get(project);
  repository.checkouts.set(project, checkout);
  if (had && had.branch === checkout.branch && had.head === checkout.head) return;
  floon.refresh(VIEW);
  void mark();
  if (had) repository.expect();
  else repository.look();
}

function forget(project: ProjectId, repository: Repository): void {
  repository.checkouts.delete(project);
  if (repository.checkouts.size) return;
  repository.close();
  repositories.delete(repository.name);
}

/** The projects' folders. */
const roots = new Map<ProjectId, string>();

/** Takes the projects there are now. */
function follow(workspace: Workspace): void {
  const now = new Map(workspace.projects.map(({ id, root }) => [id, root]));
  for (const project of roots.keys()) {
    if (now.has(project)) continue;
    roots.delete(project);
    const repository = repositoryOf(project);
    places.delete(project);
    placed.delete(project);
    atWorkIn.delete(project);
    if (repository) forget(project, repository);
  }
  for (const [project, root] of now) {
    if (roots.get(project) === root) continue;
    roots.set(project, root);
    placed.set(project, place(project, root));
  }
}

floon.on("workspace.changed", ({ workspace }) => follow(workspace));

/** The panes of each project that do something, and its branch. */
let busy = new Map<ProjectId, string>();
/** The projects with such a pane: an agent may push long before it is done. */
const atWorkIn = new Set<ProjectId>();

floon.on("workspace.activity", async ({ activity }) => {
  const { workspace } = await floon.now("workspace.changed");
  const before = busy;
  busy = new Map();
  for (const { id, root, tabs } of workspace.projects) {
    const panes = tabs.flatMap((tab) => ("panes" in tab ? tab.panes : []));
    const works = panes.filter(({ id: pane }) => {
      const now = activity.panes[pane];
      return now?.agent ? now.agent.state === "working" : now?.busy;
    });
    const now = [activity.branches[id] ?? "", ...works.map(({ id: pane }) => pane)];
    busy.set(id, now.join(" "));
    if (works.length === 0) atWorkIn.delete(id);
    else if (!atWorkIn.has(id)) {
      atWorkIn.add(id);
      repositoryOf(id)?.hurry();
    }
    const was = before.get(id)?.split(" ");
    // Another branch, or something ended there: it may have committed or pushed.
    if (!was || (was[0] === now[0] && was.every((pane) => now.includes(pane)))) continue;
    await place(id, root);
    repositoryOf(id)?.expect();
  }
});

let atWork: Record<string, string> = {};

floon.on("git.busy", ({ busy }) => {
  const ended = Object.entries(atWork).filter(([folder]) => !(folder in busy));
  atWork = busy;
  for (const [folder, action] of ended) {
    for (const [project, place_] of places) {
      if (!("repository" in place_) || place_.folder !== folder) continue;
      if (action === "push") place_.repository.expect();
      void place(project, roots.get(project)!);
    }
  }
});

let marked = "";

/** Marks the projects by their latest commit, and the commits. */
async function mark(): Promise<void> {
  const marks: PluginMark[] = [];
  for (const repository of repositories.values()) {
    for (const project of repository.checkouts.keys()) {
      const [latest] = repository.here(project);
      // A sign says there is something to look at: none while all is well.
      if (!latest || ["good", "quiet"].includes(latest.tone)) continue;
      marks.push({ at: { project }, text: wordsFor(latest), tone: latest.tone, sign: true, panel: VIEW });
    }
    for (const commit of repository.commits.slice(0, MOST_MARKED)) {
      marks.push({ at: { commit: commit.sha }, text: wordsFor(commit), tone: commit.tone, panel: VIEW });
    }
  }
  const now = JSON.stringify(marks);
  if (now === marked) return;
  marked = now;
  await floon.marks(marks);
}

/** How each workflow ended last on a branch, so that only news is told. */
const ended = new Map<string, { run: string; failed: boolean }>();
const heard = new Set<Repository>();

/** Tells when a workflow failed on a branch checked out, and when it passes again. */
async function tell(repository: Repository): Promise<void> {
  if (!repository.known) return;
  const isNews = heard.has(repository);
  heard.add(repository);
  const { notices } = await floon.settings<{ notices: boolean }>();
  const branches = new Set([...repository.checkouts.values()].map(({ branch }) => branch));
  const seen = new Set<string>();
  for (const run of repository.runs) {
    const of = `${repository.name} ${run.workflow_id} ${run.head_branch}`;
    const tone = toneOf(run);
    if (isRunning(run) || !["good", "bad"].includes(tone) || seen.has(of)) continue;
    seen.add(of);
    const now = { run: `${run.id} ${run.run_attempt}`, failed: hasFailed(run) };
    const before = ended.get(of);
    ended.set(of, now);
    if (!isNews || !notices || before?.run === now.run || !branches.has(run.head_branch ?? "")) continue;
    if (now.failed) await floon.notify(`${run.name} failed on ${run.head_branch}`, "bad");
    else if (before?.failed) await floon.notify(`${run.name} passes again on ${run.head_branch}`, "good");
  }
}

// A project may get a repository, or a remote, at any time.
setInterval(() => {
  for (const project of floon.openFor(VIEW)) {
    const root = roots.get(project);
    if (root && !repositoryOf(project)) void place(project, root);
  }
}, 5000);

/** For floon before 0.5.0, which keeps nothing for a view. */
const folds = new Map<ProjectId, Folds>();

floon.view(VIEW, async ({ project, keep }) => {
  // It may be asked before it was told of the projects.
  follow((await floon.now("workspace.changed")).workspace);
  await placed.get(project);
  const at = places.get(project);
  if (!at || "missing" in at) return at?.missing;
  // Just opened, it is not to wait as long as while nobody saw it.
  at.repository.hurry();
  await at.repository.ready;
  const open = (keep as typeof keep | undefined)?.<Folds>(() => new Map()) ?? folds.get(project) ?? new Map();
  folds.set(project, open);
  return panel(at.repository, project, open);
});

for (const [id, answer] of Object.entries({ status, why, rerun })) {
  floon.command(id, async ({ project }) => {
    const { workspace } = await floon.now("workspace.changed");
    const root = workspace.projects.find(({ id }) => id === project)?.root;
    if (!project || !root) throw new Error("Choose a project first");
    follow(workspace);
    // Something may have been committed a moment ago.
    await place(project, root);
    const at = places.get(project);
    if (!at || "missing" in at) throw new Error(at?.missing ?? "Choose a project first");
    return answer(at.repository, project);
  });
}
