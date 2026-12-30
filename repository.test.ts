import { afterEach, beforeEach, expect, jest, mock, test } from "bun:test";

let runs: unknown[] = [];
let jobs: unknown[] = [];
let asked = 0;
let askedForJobs = 0;
let signedIn = true;
/** For how many seconds GitHub takes no more requests. */
let refuses = 0;
mock.module("floon", () => ({
  floon: {
    fetch: async (address: string) => {
      asked += 1;
      const ofJobs = address.includes("/jobs");
      if (ofJobs) askedForJobs += 1;
      if (refuses) {
        const headers = { "retry-after": String(refuses) };
        return Object.assign(new Response("{}", { status: 429, headers }), { signedIn });
      }
      return Object.assign(new Response(JSON.stringify(ofJobs ? { jobs } : { workflow_runs: runs })), { signedIn });
    },
  },
}));

const { Repository } = await import("./repository");
const { limits } = await import("./github");

const run = (id: number, sha: string, status: string) => {
  const now = new Date().toISOString();
  return {
    id, name: "CI", workflow_id: 1, head_branch: "main", head_sha: sha, head_commit: { message: sha }, event: "push", status,
    conclusion: status === "completed" ? "success" : null, run_attempt: 1, created_at: now, run_started_at: now, updated_at: now, html_url: "",
  };
};

/** One that GitHub says failed, as one of its jobs, `jobs`, did not pass. */
const failure = (id: number, sha: string) => ({ ...run(id, sha, "completed"), conclusion: "failure" });

/** Lets time pass, with what is asked in it answered. */
async function pass(seconds: number): Promise<void> {
  for (let second = 0; second < seconds; second++) {
    jest.advanceTimersByTime(1000);
    for (let turn = 0; turn < 30; turn++) await Promise.resolve();
  }
}

const how = { seen: false, atWork: false };

/** A repository nothing runs in, looked at a while ago. */
async function quiet() {
  runs = [run(1, "old", "completed")];
  const repository = new Repository("a/b", () => how.seen, () => {}, () => how.atWork);
  repository.checkouts.set("p", { branch: "main", head: "old" });
  repository.look();
  await pass(20);
  return repository;
}

/** Seconds until what was pushed shows. */
async function untilShown(repository: InstanceType<typeof Repository>): Promise<number> {
  for (let seconds = 0; seconds < 300; seconds++) {
    if (repository.commits.some(({ sha }) => sha === "new")) return seconds;
    await pass(1);
  }
  return Infinity;
}

beforeEach(() => {
  jest.useFakeTimers();
  Object.assign(how, { seen: false, atWork: false });
  signedIn = true;
  refuses = 0;
});
afterEach(() => {
  jest.useRealTimers();
  Object.assign(limits, { signedIn: true });
});

test("opened after a push, it shows the run at once", async () => {
  const repository = await quiet();
  runs = [run(2, "new", "queued"), ...runs];
  await pass(40);
  expect(repository.commits.map(({ sha }) => sha)).toEqual(["old"]);
  how.seen = true;
  repository.hurry();
  expect(await untilShown(repository)).toBeLessThanOrEqual(1);
  repository.close();
});

test("a push of an agent still at work shows soon, seen or not", async () => {
  for (const seen of [true, false]) {
    how.atWork = false;
    how.seen = seen;
    const repository = await quiet();
    how.atWork = true;
    repository.hurry();
    runs = [run(2, "new", "queued"), ...runs];
    expect(await untilShown(repository)).toBeLessThanOrEqual(seen ? 15 : 30);
    repository.close();
  }
});

test("drawn over and over, it does not ask more often", async () => {
  how.seen = true;
  const repository = await quiet();
  const before = asked;
  for (let second = 0; second < 60; second++) {
    repository.hurry();
    await pass(1);
  }
  expect(asked - before).toBeLessThanOrEqual(5);
  repository.close();
});

test("without a sign-in, opening it does not use up the few requests there are", async () => {
  signedIn = false;
  const repository = await quiet();
  const before = asked;
  how.seen = true;
  for (let second = 0; second < 300; second++) {
    repository.hurry();
    await pass(1);
  }
  expect(asked - before).toBe(0);
  repository.close();
});

test("when GitHub takes no more requests, opening it waits as long as GitHub says", async () => {
  refuses = 100;
  const repository = await quiet();
  const before = asked;
  how.seen = true;
  for (let second = 0; second < 75; second++) {
    repository.hurry();
    await pass(1);
  }
  expect(asked - before).toBe(0);
  refuses = 0;
  await pass(10);
  expect(asked - before).toBeGreaterThan(0);
  repository.close();
});

test("one that only got no machine is never told as failed, and is looked into once", async () => {
  jobs = [
    { id: 1, name: "mac", status: "completed", conclusion: "cancelled", runner_id: 0, steps: [] },
    { id: 2, name: "linux", status: "completed", conclusion: "success", runner_id: 7, steps: [{}] },
  ];
  runs = [failure(3, "new"), failure(2, "old")];
  const told: unknown[] = [];
  const repository: InstanceType<typeof Repository> = new Repository("a/b", () => true, () => {
    told.push(repository.commits[0]?.tone);
  });
  repository.checkouts.set("p", { branch: "main", head: "new" });
  askedForJobs = 0;
  repository.look();
  await pass(60);
  expect(new Set(told)).toEqual(new Set(["quiet"]));
  expect(repository.commits.map(({ tone }) => tone)).toEqual(["quiet", "quiet"]);
  expect(askedForJobs).toBe(2);
  // Run again, it is what it is then.
  jobs = [{ id: 3, name: "mac", status: "completed", conclusion: "failure", runner_id: 8, steps: [{}] }];
  runs = [{ ...failure(3, "new"), run_attempt: 2 }, failure(2, "old")];
  await pass(20);
  expect(repository.commits.map(({ tone }) => tone)).toEqual(["bad", "quiet"]);
  expect(askedForJobs).toBe(3);
  repository.close();
});
