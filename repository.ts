// What is known of a repository on GitHub, and when to look again: often
// while something runs, seldom while nothing does.

import { type Job, type Run, Refused, jobsOf, limits, logOf, runsOf } from "./github";
import { reason } from "./log";
import { type Commit, commitsOf, gotNoMachine, hasFailed, isRunning, lastEnded, onBranch } from "./runs";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** After a push GitHub takes a moment until something runs. */
const AFTER_PUSH = [2 * SECOND, 5 * SECOND, 10 * SECOND, 20 * SECOND, 40 * SECOND];
/** So that several reasons to look at once are one. */
const APART = 2 * SECOND;
/** How many runs are kept of each branch checked out, and of all others. */
const MOST_HERE = 60;
const MOST_ELSEWHERE = 100;
/** How many of the latest runs that failed are looked into. */
const MOST_JUDGED = 12;

/** What of a repository a project has checked out. */
export interface Checkout {
  branch?: string;
  head?: string;
}

/** Why a job failed: undefined while it is fetched. */
export type Why = { text?: string; hidden?: boolean };

export class Repository {
  runs: Run[] = [];
  commits: Commit[] = [];
  /** Whether GitHub answered yet with runs. */
  known = false;
  /** Settled once it answered at all, or could not be reached. */
  readonly ready: Promise<void>;
  #isReady = (): void => {};
  /** Why it did not the last time. */
  problem?: Refused | Error;
  /** By project: several may have the same repository checked out. */
  readonly checkouts = new Map<string, Checkout>();

  #etag?: string;
  /** By run, with how the run was then. */
  #jobs = new Map<number, { of: string; jobs?: Job[] }>();
  #whys = new Map<number, Why>();
  /** By run that failed, whether it only got no machine, and in which attempt. */
  #judged = new Map<number, { attempt: number; noMachine: boolean }>();
  /** When branches were looked for on their own. */
  #sought = new Map<string, number>();
  #timer?: Timer;
  /** When it looks next. */
  #due = Infinity;
  #looking?: Promise<void>;
  #last = 0;
  #after: number[] = [];

  constructor(
    readonly name: string,
    /** Whether somebody sees it. */
    private readonly isSeen: () => boolean,
    /** Something changed. */
    private readonly changed: () => void,
    /** Whether something is at work there that may push. */
    private readonly isAtWork: () => boolean = () => false,
  ) {
    this.ready = new Promise((resolve) => (this.#isReady = resolve));
  }

  close(): void {
    clearTimeout(this.#timer);
    this.#after = [];
  }

  /** Looks now, or as soon as it makes sense. */
  look(): void {
    if (!this.#looking) this.#in(Math.max(0, this.#last + APART - Date.now()));
  }

  /** Somebody sees it now, or works there: does not wait as long as before. */
  hurry(): void {
    if (this.#isHeld()) return;
    const due = Math.max(Date.now(), this.#last + this.#pace());
    if (!this.#looking && due < this.#due) this.#in(due - Date.now());
  }

  /** Something may have been pushed: looks until it shows. */
  expect(): void {
    this.#after = [...AFTER_PUSH];
    this.look();
  }

  /** Looks, unless it did a moment ago; settles once GitHub answered. */
  async latest(): Promise<void> {
    if (this.#looking) return this.#looking;
    const waits = this.problem instanceof Refused && this.problem.until > Date.now();
    if (waits || Date.now() - this.#last < APART) return;
    clearTimeout(this.#timer);
    return this.#start();
  }

  /** What the jobs of a run are fetched for: again once this is another. */
  #stateOf(run: Run): string {
    return `${run.run_attempt} ${run.status} ${isRunning(run) ? this.#last : ""}`;
  }

  /** The jobs of a run; undefined while they are fetched. */
  jobs(run: Run): Job[] | undefined {
    const of = this.#stateOf(run);
    const known = this.#jobs.get(run.id);
    // What could not be fetched is tried again with the next look.
    if (known?.of !== of && known?.of !== `failed ${this.#last}`) {
      this.#jobs.set(run.id, { of, jobs: known?.jobs });
      void this.#fetch(async () => {
        try {
          this.#jobs.set(run.id, { of, jobs: await jobsOf(this.name, run.id) });
        } catch (error) {
          this.#jobs.set(run.id, { of: `failed ${this.#last}`, jobs: known?.jobs });
          throw error;
        }
      });
    }
    return known?.jobs;
  }

  /** Why a job failed. */
  why(job: Job): Why | undefined {
    const known = this.#whys.get(job.id);
    if (!known || (known.hidden && limits.signedIn)) {
      this.#whys.set(job.id, {});
      void this.#fetch(async () => {
        try {
          this.#whys.set(job.id, { text: reason(await logOf(this.name, job.id)) ?? "The log does not say why" });
        } catch (error) {
          const hidden = error instanceof Refused && !limits.signedIn;
          this.#whys.set(job.id, { hidden, text: hidden ? undefined : "The log cannot be read" });
        }
      });
    }
    return this.#whys.get(job.id);
  }

  async #fetch(work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      console.error(`${this.name}:`, error);
      this.problem = error as Error;
    }
    this.changed();
  }

  #in(wait: number): void {
    clearTimeout(this.#timer);
    this.#due = Date.now() + wait;
    this.#timer = setTimeout(() => void this.#start(), wait);
  }

  #start(): Promise<void> {
    this.#looking = this.#look().finally(() => {
      this.#looking = undefined;
      if (this.checkouts.size) this.#in(this.#wait());
    });
    return this.#looking;
  }

  async #look(): Promise<void> {
    this.#last = Date.now();
    try {
      const latest = await runsOf(this.name, { etag: this.#etag });
      if (latest) {
        this.#etag = latest.etag;
        // More ran since than one answer holds: some may be missing.
        const known = new Set(this.runs.map(({ id }) => id));
        if (!latest.runs.some(({ id }) => known.has(id))) this.#sought.clear();
        this.#take(latest.runs);
      }
      await this.#seek();
      this.known = true;
      // Before anybody is told that it failed.
      await this.#judge(this.#told());
      this.problem = undefined;
    } catch (error) {
      if (!(error instanceof Refused)) console.error(`${this.name}:`, error);
      this.problem = error as Error;
    }
    this.#isReady();
    this.changed();
    // The others matter less: not at the cost of the few requests without a sign-in.
    const others = this.#unjudged(this.runs.filter(hasFailed).slice(0, MOST_JUDGED));
    if (limits.signedIn && !this.problem && others.length) void this.#fetch(() => this.#judge(others));
  }

  /** The runs that marks and notices are about. */
  #told(): Run[] {
    const latest = [...this.checkouts.keys()].flatMap((project) => this.here(project)[0]?.runs ?? []);
    const branches = new Set([...this.checkouts.values()].map(({ branch }) => branch));
    const ended = lastEnded(this.runs).filter((run) => branches.has(run.head_branch ?? undefined));
    return [...new Set([...latest, ...ended])];
  }

  /** Those that failed of which it is not known whether they only got no machine. */
  #unjudged(runs: Run[]): Run[] {
    return runs.filter((run) => run.conclusion === "failure" && this.#judged.get(run.id)?.attempt !== run.run_attempt);
  }

  /** Finds out which of `runs` only got no machine: their jobs say it, and never change. */
  async #judge(runs: Run[]): Promise<void> {
    const unjudged = this.#unjudged(runs);
    if (!unjudged.length) return;
    await Promise.all(
      unjudged.map(async (run) => {
        let noMachine = false;
        try {
          const jobs = await jobsOf(this.name, run.id);
          this.#jobs.set(run.id, { of: this.#stateOf(run), jobs });
          noMachine = gotNoMachine(jobs);
        } catch (error) {
          // It may be asked later. Else it stays as GitHub says.
          if (!(error instanceof Refused) || error.until) throw error;
        }
        this.#judged.set(run.id, { attempt: run.run_attempt, noMachine });
      }),
    );
    this.#put(this.runs);
  }

  /** Has `runs` as what is known, with what was found out of them. */
  #put(runs: Run[]): void {
    this.runs = runs.map((run) => {
      const judged = this.#judged.get(run.id);
      return judged?.noMachine && judged.attempt === run.run_attempt && !isRunning(run) ? { ...run, noMachine: true } : run;
    });
    this.commits = commitsOf(this.runs);
  }

  /** Keeps `runs`, in place of what was known of them. */
  #take(runs: Run[]): void {
    const all = new Map([...this.runs, ...runs].map((run) => [run.id, run]));
    const here = new Set([...this.checkouts.values()].map(({ branch }) => branch));
    const kept = new Map<string | undefined, number>();
    const latest = [...all.values()].sort((a, b) => b.id - a.id).filter(({ head_branch: branch }) => {
      const of = branch && here.has(branch) ? branch : undefined;
      const count = (kept.get(of) ?? 0) + 1;
      kept.set(of, count);
      return count <= (of ? MOST_HERE : MOST_ELSEWHERE);
    });
    this.#put(latest);
    for (const id of this.#jobs.keys()) if (!all.has(id)) this.#jobs.delete(id);
    for (const id of this.#judged.keys()) if (!all.has(id)) this.#judged.delete(id);
  }

  /**
   * Looks for each branch checked out on its own: once, as others may fill the
   * latest runs, and again while those have nothing of it.
   */
  async #seek(): Promise<void> {
    for (const { branch } of this.checkouts.values()) {
      if (!branch) continue;
      const latest = this.runs.slice(0, 30);
      const running = this.runs.some((run) => run.head_branch === branch && isRunning(run));
      const there = latest.some((run) => run.head_branch === branch);
      const sought = this.#sought.get(branch);
      if (sought !== undefined && (there || (!running && Date.now() - sought < 10 * MINUTE))) continue;
      const found = await runsOf(this.name, { branch });
      this.#sought.set(branch, Date.now());
      if (found) this.#take(found.runs);
    }
  }

  /** How long until the next look: sooner than its pace after a push. */
  #wait(): number {
    const pace = this.#pace();
    if (this.#isHeld() || !limits.signedIn) return pace;
    const pushed = [...this.checkouts.values()].every(({ head }) => this.runs.some((run) => run.head_sha === head));
    if (pushed) this.#after = [];
    return Math.min(this.#after.shift() ?? pace, pace);
  }

  /** Whether GitHub takes no request for now. */
  #isHeld(): boolean {
    const until = this.problem instanceof Refused ? this.problem.until : 0;
    return until > Date.now() || (limits.left < 5 && limits.resets > Date.now());
  }

  /** How long to leave between two looks, as things are. */
  #pace(): number {
    const until = this.problem instanceof Refused ? this.problem.until : 0;
    if (until > Date.now()) return until - Date.now() + SECOND;
    // Without a sign-in, GitHub takes 60 requests in an hour.
    if (limits.left < 5 && limits.resets > Date.now()) return limits.resets - Date.now() + SECOND;
    const seen = this.isSeen();
    const running = this.runs.some(isRunning);
    if (!limits.signedIn) return running && seen ? 2 * MINUTE : 10 * MINUTE;
    if (this.problem) return this.problem instanceof Refused ? 5 * MINUTE : MINUTE;
    if (running) return seen ? 5 * SECOND : 15 * SECOND;
    // Asked again for what did not change, GitHub does not count it.
    if (seen) return 15 * SECOND;
    return this.isAtWork() ? 30 * SECOND : 3 * MINUTE;
  }

  /** The commits of what a project has checked out, the latest first. */
  here(project: string): Commit[] {
    return onBranch(this.commits, this.checkouts.get(project) ?? {});
  }
}

