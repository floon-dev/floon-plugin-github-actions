import { expect, test } from "bun:test";
import type { Run } from "./github";
import { ago, commitsOf, elsewhere, lasted, onBranch, stepsOf, titlesOf, toneOf, wordsFor } from "./runs";

let id = 0;
const run = (sha: string, name: string, conclusion: string | null, more: Partial<Run> = {}): Run => ({
  id: ++id,
  name,
  workflow_id: name.length,
  head_branch: "main",
  head_sha: sha,
  head_commit: { message: `Change ${sha}\n\nMore about it` },
  event: "push",
  status: conclusion ? "completed" : "in_progress",
  conclusion,
  run_attempt: 1,
  created_at: "2026-01-01T10:00:00Z",
  run_started_at: `2026-01-01T10:${String(id).padStart(2, "0")}:00Z`,
  updated_at: "2026-01-01T11:00:00Z",
  html_url: "",
  ...more,
});

test("runs are put by commit, the latest first, and what failed first", () => {
  const [b, a, ...more] = commitsOf([
    run("a", "CI", "success"),
    run("b", "Pages", "success"),
    run("b", "Lint", null),
    run("b", "CI", "failure"),
  ]);
  expect(more).toEqual([]);
  expect([a!.title, a!.tone, wordsFor(a!)]).toEqual(["Change a", "good", "Checks passed"]);
  expect(b!.runs.map(({ name }) => name)).toEqual(["CI", "Lint", "Pages"]);
  expect([b!.tone, wordsFor(b!)]).toEqual(["bad", "CI failed"]);
});

test("a workflow that ran again counts by its last run", () => {
  const [commit] = commitsOf([run("a", "CI", "failure"), run("a", "CI", "success")]);
  expect([commit!.runs.length, commit!.tone]).toEqual([1, "good"]);
});

test("one that was stopped, or waits, says so", () => {
  const words = (more: Partial<Run>) => wordsFor(commitsOf([run("a", "CI", null, more)])[0]!);
  expect(words({ status: "completed", conclusion: "cancelled" })).toBe("Cancelled");
  expect(words({ status: "queued" })).toBe("CI running");
  expect(words({ status: "waiting" })).toBe("CI waits for approval");
});

test("what is still to come looks unlike what was left out", () => {
  expect(toneOf({ status: "queued", conclusion: null })).toBe("plain");
  expect(toneOf({ status: "completed", conclusion: "skipped" })).toBe("quiet");
});

test("other branches show once, and not what is here already", () => {
  const commits = commitsOf([
    run("x", "CI", "success", { head_branch: "fix" }),
    run("y", "CI", "success", { head_branch: "fix" }),
    run("m", "CI", "success"),
    run("m", "Release", "success", { head_branch: "v1" }),
  ]);
  const here = onBranch(commits, { branch: "main" });
  expect(here.map(({ sha }) => sha)).toEqual(["m"]);
  expect(elsewhere(commits, here).map(([branch, { sha }]) => [branch, sha])).toEqual([["fix", "y"]]);
  // Without a branch, by the commit.
  expect(onBranch(commits, { head: "x" }).length).toBe(1);
});

test("only steps that say something show", () => {
  const step = (name: string, conclusion: string) => ({
    name, conclusion, status: "completed", number: 1, started_at: null, completed_at: null,
  });
  const steps = [step("Set up job", "success"), step("Test", "failure"), step("Deploy", "skipped"), step("Post Test", "success")];
  const job = { ...step("job", "failure"), id: 1, html_url: "", steps };
  expect(stepsOf(job).map(({ name }) => name)).toEqual(["Test"]);
  expect(stepsOf({ ...job, conclusion: "success" }).map(({ name }) => name)).toEqual(["Test"]);
});

test("jobs of a matrix begin with what differs", () => {
  const jobs = ["Test (linux, 1.2)", "Test (mac, 1.2)", "Build (all)", "Lint"].map((name) => ({ name }));
  expect(titlesOf(jobs)).toEqual(["linux, 1.2 · Test", "mac, 1.2 · Test", "Build (all)", "Lint"]);
});

test("times are short", () => {
  const at = Date.parse("2026-01-01T10:00:00Z");
  const after = (seconds: number) => lasted("2026-01-01T10:00:00Z", null, at + seconds * 1000);
  expect([after(5), after(200), after(180), after(3900)]).toEqual(["5s", "3m", "3m", "1h 05m"]);
  expect([30, 300, 7200, 200000].map((s) => ago(at, at + s * 1000))).toEqual(["now", "5m ago", "2h ago", "2d ago"]);
});
