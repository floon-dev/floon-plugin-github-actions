// The lines of a job's log that say why it failed.

const MOST_LINES = 6;
const MOST_COLUMNS = 240;

/** How lines begin that say what went wrong, in the tools people use. */
const TELLS = [
  /\n  at |panicked at/,
  /^\s*(\S+: )?(fatal |syntax |type)?error(\[\w+\])?:/i,
  /\berror TS\d+:/,
  /^\s*(✗|✕|✘|×|●|FAIL\b|--- FAIL|not ok\b)/,
  /^E\s{2,}/,
  /^Traceback \(most recent call last\)/,
  /\b(AssertionError|Exception|SyntaxError|TypeError|ReferenceError)\b/,
  /:\d+(:\d+)?: error\b/,
];

/** Lines that say nothing about it: also where a test runner called the test. */
const NOISE =
  /^(##\[|note: run with `RUST_BACKTRACE|error: test failed, to rerun|test at \S+:\d+$|\s*at .*(\(|\s)(node:|\S*node_modules\/))/;
/** After it come the tests that failed, each with why: what is before is all of them. */
const FAILED_TESTS = /^✖ failing tests:$/;
/** After these it only says again what failed. */
const AGAIN = /^(failures:|test result: )/;

/** A line without its time and its colors. */
function clean(line: string): string {
  return line
    .replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, "")
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
    // The test comes first and then the place, not which thread it ran in.
    .replace(/^thread '(.+?)'(?: \(\d+\))? panicked at (.+?):?$/, "$1\n  at $2")
    // How long a test took is not why it failed.
    .replace(/^(\s*)✖ (.+) \([\d.]+ms\)$/, "$1$2")
    // The repository's folder on GitHub's computers.
    .replace(/(file:\/\/)?\/(home|Users)\/runner\/work\/([^/\s]+)\/\3\//g, "")
    .replaceAll("\t", "  ")
    .trimEnd();
}

/** Whether a line names what the next ones are about, such as "1) cart adds up:". */
const isTitle = (line = ""): boolean => /^\s*\S.*:$/.test(line);

/** `lines` without the indentation they share: room is short. */
function dedented(lines: string[]): string[] {
  const indents = lines.map((line) => line.search(/\S/));
  const shared = Math.min(...indents);
  return lines.map((line) => line.slice(shared));
}

/** Why the job with this log failed, in a few lines; undefined where it does not say. */
export function reason(log: string): string | undefined {
  const lines = log.split("\n").map(clean);
  const said = lines.findIndex((line) => line.startsWith("##[error]"));
  const end = said < 0 ? lines.length : said;
  // What the step printed: after what it ran and with which settings.
  const start = lines.lastIndexOf("##[endgroup]", end - 1) + 1;
  const printed = lines.slice(start, end).filter((line) => line.trim() && !NOISE.test(line));
  const listed = printed.findIndex((line) => FAILED_TESTS.test(line)) + 1;
  const first = listed || printed.findIndex((line) => TELLS.some((tells) => tells.test(line)));
  // The line before often names the test.
  const from = first < 0 ? Math.max(0, printed.length - MOST_LINES) : !listed && isTitle(printed[first - 1]) ? first - 1 : first;
  const again = printed.findIndex((line, at) => at > first && AGAIN.test(line));
  const until = first < 0 || again < 0 ? printed.length : again;
  const all = printed.slice(from, until).join("\n").split("\n").slice(0, MOST_LINES);
  const shown = listed ? [...dedented(all.slice(0, 1)), ...dedented(all.slice(1))] : dedented(all);
  // That a program ended with an error is known: only what else it says.
  const error = said < 0 ? "" : lines[said]!.slice("##[error]".length);
  if (error && !/^Process completed with exit code/.test(error)) shown.unshift(error);
  const cut = shown.map((line) => (line.length > MOST_COLUMNS ? `${line.slice(0, MOST_COLUMNS)}…` : line));
  return cut.join("\n").trim() ? cut.join("\n") : undefined;
}
