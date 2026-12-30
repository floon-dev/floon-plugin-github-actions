import { expect, mock, test } from "bun:test";
import type { Commit } from "./runs";

const answers: Record<string, unknown> = {};
const changed: string[] = [];
mock.module("floon", () => ({
  floon: {
    fetch: async (address: string, init: { method?: string; why?: string }) => {
      const path = address.split("/actions/")[1]!.split("?")[0]!;
      if (init.method) changed.push(`${path}: ${init.why}`);
      const answer = answers[path] ?? {};
      return Object.assign(new Response(typeof answer === "string" ? answer : JSON.stringify(answer)), { signedIn: true });
    },
  },
}));

const { rerun, status, why, wordsOf } = await import("./commands");
const { Repository } = await import("./repository");

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const run = (id: number, name: string, conclusion: string) => ({
  id, name, workflow_id: id, head_branch: "main", head_sha: "b", head_commit: { message: "Fix it\n\nMore" }, event: "push",
  status: "completed", conclusion, run_attempt: 1, created_at: ago(5), run_started_at: ago(5), updated_at: ago(4), html_url: `https://x/${id}`,
});
const at = (runs: unknown[]) => {
  answers.runs = { workflow_runs: runs };
  const repository = new Repository("a/b", () => false, () => {});
  repository.checkouts.set("p", { branch: "main", head: "b" });
  return repository;
};

test("the status is that of the latest commit, and says when it is not the one checked out", async () => {
  const repository = at([run(1, "CI", "success")]);
  expect(await status(repository, "p")).toBe('main: Checks passed, for "Fix it" 5m ago');
  await expect(why(repository, "p")).rejects.toThrow("Nothing failed. main: Checks passed");
  repository.close();
  const commit = { sha: "a", title: "Old", tone: "good", runs: [], at: 0 } as unknown as Commit;
  expect(wordsOf([commit], { branch: "main", head: "b" }, 0)).toContain("Nothing ran for the commit checked out yet");
  expect(wordsOf([], { branch: "main" })).toBe("main: nothing ran yet");
});

test("why it failed comes from the logs, and only what failed runs again", async () => {
  const repository = at([run(2, "CI", "failure"), run(1, "Pages", "success")]);
  answers["runs/2/jobs"] = {
    jobs: [
      { id: 7, name: "lint", status: "completed", conclusion: "failure", html_url: "https://x/7", steps: [{ name: "Run clippy", status: "completed", conclusion: "failure" }] },
      { id: 8, name: "test", status: "completed", conclusion: "success", html_url: "https://x/8" },
    ],
  };
  answers["jobs/7/logs"] = "##[endgroup]\nerror: unused variable\n##[error]Process completed with exit code 1.";
  expect(await why(repository, "p")).toEqual({
    message: "Failed: CI › lint",
    copy: "CI › lint › Run clippy\nerror: unused variable\nhttps://x/7",
  });
  expect(await rerun(repository, "p")).toBe("Running again: CI");
  expect(changed).toEqual(["runs/2/rerun-failed-jobs: Run the failed jobs of CI again"]);
  repository.close();
});

test("what got no machine did not fail, and can run again", async () => {
  const repository = at([run(3, "CI", "failure")]);
  answers["runs/3/jobs"] = { jobs: [{ id: 9, name: "mac", status: "completed", conclusion: "cancelled", runner_id: 0, steps: [] }] };
  expect(await status(repository, "p")).toBe('main: CI got no machine, for "Fix it" 5m ago');
  await expect(why(repository, "p")).rejects.toThrow("Nothing failed. main: CI got no machine");
  expect(await rerun(repository, "p")).toBe("Running again: CI");
  repository.close();
});
