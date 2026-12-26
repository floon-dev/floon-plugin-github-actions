import { expect, test } from "bun:test";
import { reason } from "./log";

const log = (...lines: string[]) => lines.map((line) => `2026-01-01T10:00:00.1234567Z ${line}`).join("\n");

test("it starts where something went wrong, without times and colors", () => {
  const said = reason(
    log(
      "##[group]Run cargo test",
      "error: only an example",
      "##[endgroup]",
      "running 2 tests",
      "test a ... ok",
      "",
      "thread 'b' (123) panicked at src/lib.rs:5:",
      "\x1b[1m\x1b[91massertion failed\x1b[0m",
      "##[error]Process completed with exit code 101.",
      "Post job cleanup.",
      "error: not this one",
    ),
  );
  expect(said).toBe("b\n  at src/lib.rs:5\nassertion failed");
});

test("what cargo says again is left out", () => {
  const said = reason(
    log(
      "test left ... FAILED",
      "failures:",
      "---- left stdout ----",
      "thread 'left' (7) panicked at tests/join.rs:558:5:",
      "assertion `left == right` failed",
      "error: test failed, to rerun pass `-p guest --test join`",
      "  left: [1]",
      " right: []",
      "failures:",
      "    left",
      "test result: FAILED. 8 passed; 1 failed",
      "##[error]Process completed with exit code 101.",
    ),
  );
  expect(said).toBe("left\n  at tests/join.rs:558:5\nassertion `left == right` failed\n  left: [1]\n right: []");
});

test("without such a line it is the end", () => {
  const lines = Array.from({ length: 20 }, (_, n) => `line ${n}`);
  expect(reason(log(...lines, "##[error]Process completed with exit code 1."))!.split("\n")).toEqual(lines.slice(-6));
});

test("what the error itself says comes first", () => {
  expect(reason(log("Working", "##[error]Unable to resolve action"))).toBe("Unable to resolve action\nWorking");
  expect(reason("")).toBeUndefined();
});

test("the test is named, and the indentation shared is gone", () => {
  const said = reason(log("  1 failing", "", "  1) adds up:", "", "     AssertionError: 41", "       at a.js:1"));
  expect(said).toBe("1) adds up:\n   AssertionError: 41\n     at a.js:1");
});
