import { FactoryError } from "../lib/errors.ts";
import { RUN_ID_FORM } from "../run/args.ts";

/**
 * A decision board's count (spec 13.4, rulings R78, R79): `tally.md` read into its questions, and
 * each question's outcome. The file holds labels and votes only, never prose: the options' text is
 * in the board's brief, and the guard reads everything under `reviews/` as hidden text.
 */

/** One seat's row: its run, its role, its votes, and its rank of each option by how easy it is to undo. */
export interface Seat {
  run: string;
  role: string;
  round1: string;
  round2?: string;
  undo: Map<string, number>;
}

/** One question the board decides: a contested finding, or the decision itself when there is one. */
export interface Question {
  finding?: string;
  options: string[];
  seats: Seat[];
}

export type Outcome = { winner: string; votes: number[]; dissent: string[] } | { paused: true; why: "tie" };

/** The seats a board of each size has, by role (spec 13.4): seats 4 and 5 are a second risk and architecture seat. */
const BOARDS: ReadonlyMap<number, ReadonlyMap<string, number>> = new Map([
  [3, new Map([["board-product", 1], ["board-architecture", 1], ["board-risk", 1]])],
  [5, new Map([["board-product", 1], ["board-architecture", 2], ["board-risk", 2]])],
]);
const ARCHITECTURE = "board-architecture";

/** A board role, and a finding id (letters, digits and hyphens, as `ARCH-M2-1`), as pattern sources. */
const ROLE_SOURCE = "board-(?:product|architecture|risk)";
const FINDING_SOURCE = "[A-Za-z0-9][A-Za-z0-9-]*";

const TITLE = /^# (D\d{4,}) tally$/;
const OPTIONS = /^options: (.*)$/;
const LABEL = /^[A-Z]$/;
const FINDING = new RegExp(`^## (${FINDING_SOURCE})$`);
const HEADER = /^\|\s*seat\s*\|\s*round 1\s*\|\s*round 2\s*\|\s*undo ranks\s*\|$/;
const RULE = /^\|(?:\s*:?-{3,}:?\s*\|){4}$/;
const ROLE = new RegExp(`^${ROLE_SOURCE}$`);
const NO_VOTE = "—";

/** A line the tool itself writes (`resultLine`), which `readTally` skips at the file's end (PF26). */
const RESULT_LINE = new RegExp(
  `^(?:${FINDING_SOURCE}: )?result: ` +
    `(?:[A-Z] — votes \\d+(?:–\\d+)*, dissent: (?:none|${ROLE_SOURCE}(?:, ${ROLE_SOURCE})*)|paused \\(tie\\))$`,
);

function format(why: string, line?: number): FactoryError {
  return new FactoryError("tally-format", line === undefined ? why : `line ${line}: ${why}`, 65);
}

/**
 * The file's lines, LF, without its trailing result lines and the blank lines around them: what
 * the coordinator wrote, which `withResults` keeps as it is.
 */
function body(text: string): string[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let end = lines.length;
  while (end > 0) {
    const line = lines[end - 1] ?? "";
    if (line.trim() !== "" && !RESULT_LINE.test(line)) break;
    end--;
  }
  return lines.slice(0, end);
}

/** `A1 B2 C3`: each option once, the ranks 1 to the number of options (PF11). */
function readRanks(cell: string, options: string[], n: number): Map<string, number> {
  const undo = new Map<string, number>();
  for (const token of cell.split(/\s+/)) {
    const m = /^([A-Z])(\d+)$/.exec(token);
    if (m?.[1] === undefined || m[2] === undefined) {
      throw format(`an undo rank isn't a label and a number, as A1: ${token}`, n);
    }
    if (!options.includes(m[1])) throw format(`an undo rank names no option: ${m[1]}`, n);
    if (undo.has(m[1])) throw format(`option ${m[1]} is ranked twice`, n);
    undo.set(m[1], Number(m[2]));
  }
  if (undo.size !== options.length) throw format(`the undo ranks must rank every option, ${options.join(", ")}`, n);
  const ranks = [...undo.values()].sort((a, b) => a - b);
  if (ranks.some((rank, i) => rank !== i + 1)) {
    throw format(`the undo ranks must be 1 to ${options.length}, each once`, n);
  }
  return undo;
}

function readSeat(line: string, options: string[], n: number): Seat {
  if (!line.endsWith("|")) throw format("a table row must end with |", n);
  const cells = line.slice(1, -1).split("|").map((cell) => cell.trim());
  if (cells.length !== 4) throw format(`a table row has 4 cells, not ${cells.length}`, n);
  const [seat = "", r1 = "", r2 = "", ranks = ""] = cells;
  const [run = "", role = "", ...more] = seat.split(/\s+/);
  if (!RUN_ID_FORM.test(run) || !ROLE.test(role) || more.length > 0) {
    throw format("a seat is a run id and a board role, as r0012 board-risk", n);
  }
  if (!options.includes(r1)) throw format(`a round 1 vote is one option's label: ${r1}`, n);
  if (r2 !== NO_VOTE && !options.includes(r2)) {
    throw format(`a round 2 vote is one option's label, or ${NO_VOTE}: ${r2}`, n);
  }
  const s: Seat = { run, role, round1: r1, undo: readRanks(ranks, options, n) };
  if (r2 !== NO_VOTE) s.round2 = r2;
  return s;
}

/** What the caller knows a tally must hold. */
export interface TallyExpected {
  /** The decision's id, `D<NNNN>`, as its folder names it: the title's must be the same. */
  id?: string;
  /** The board's size, `board.size`: every table holds that many seats. */
  size?: number;
}

/** A board of 3 or 5 seats (`size` of them, when given), each run once, with its size's roles (`BOARDS`). */
function checkBoard(seats: Seat[], n: number, size: number | undefined): void {
  if (size !== undefined && seats.length !== size) {
    throw format(`board.size is ${size}, but the table holds ${seats.length} seats`, n);
  }
  const roles = BOARDS.get(seats.length);
  if (roles === undefined) throw format(`a board has 3 or 5 seats, not ${seats.length}`, n);
  if (new Set(seats.map((s) => s.run)).size !== seats.length) throw format("a run id is given twice", n);
  for (const [role, count] of roles) {
    if (seats.filter((s) => s.role === role).length !== count) {
      throw format(`a board of ${seats.length} has ${count} ${role} seat(s)`, n);
    }
  }
}

/** A table's seats, as one string of its sorted `<run> <role>` pairs. */
function seatKeys(seats: Seat[]): string {
  return seats
    .map((s) => `${s.run} ${s.role}`)
    .sort()
    .join("\n");
}

/**
 * The questions of a `tally.md` (R79): a `# D<NNNN> tally` title, an `options: A, B, …` line, then
 * one table per finding, each under its `## <finding id>`, or one table under none for a single
 * question. Blank lines may stand between them, and the tool's own result lines may follow (PF26).
 * Each table is `| seat | round 1 | round 2 | undo ranks |`, its rule line, and a row per seat,
 * `| <run-id> <role> | <label> | <label>|— | A1 B2 C3 |`. Throws `tally-format` (65) for anything
 * else: a label repeated on the options line (two added options would count as one), a board that
 * isn't 3 or 5 seats of its size's roles, a vote for no option, a seat that doesn't rank every
 * option from 1 to their number, each rank once, a table whose seats aren't the first table's (one
 * board takes every finding), or any other line. With `expected`, it refuses too a title whose id
 * isn't `expected.id`, and a board of other than `expected.size` seats.
 */
export function readTally(text: string, expected: TallyExpected = {}): Question[] {
  const lines = body(text);
  let i = 0;
  const skipBlank = (): void => {
    while (i < lines.length && (lines[i] ?? "").trim() === "") i++;
  };
  skipBlank();
  const id = TITLE.exec(lines[i] ?? "")?.[1];
  if (id === undefined) throw format("the first line is the title, as # D0001 tally", i + 1);
  if (expected.id !== undefined && id !== expected.id) {
    throw format(`the title names ${id}, but the file is in ${expected.id}'s folder`, i + 1);
  }
  i++;
  skipBlank();
  const listed = OPTIONS.exec(lines[i] ?? "")?.[1];
  if (listed === undefined) throw format("the options line, as options: A, B, C, follows the title", i + 1);
  const options = listed.split(",").map((label) => label.trim());
  for (const label of options) {
    if (!LABEL.test(label)) throw format(`an option is a capital letter, as B: ${label}`, i + 1);
  }
  if (new Set(options).size !== options.length) throw format("a label is given twice on the options line", i + 1);
  if (options.length < 2) throw format("a decision has two options or more", i + 1);
  i++;

  const questions: Question[] = [];
  let headed: boolean | undefined;
  for (skipBlank(); i < lines.length; skipBlank()) {
    const start = i + 1;
    const finding = FINDING.exec(lines[i] ?? "")?.[1];
    if (finding !== undefined) {
      i++;
      skipBlank();
    }
    // A table under no heading is the file's one table.
    if (headed === false || (headed === true && finding === undefined)) {
      throw format("every table is under a ## <finding id> heading, or there is one table and no heading", start);
    }
    headed = finding !== undefined;
    if (finding !== undefined && questions.some((q) => q.finding === finding)) {
      throw format(`finding ${finding} is given twice`, start);
    }
    if (!HEADER.test(lines[i] ?? "")) {
      throw format("a table's header is | seat | round 1 | round 2 | undo ranks |", i + 1);
    }
    if (!RULE.test(lines[i + 1] ?? "")) throw format("the table's header is followed by its |---| line", i + 2);
    i += 2;
    const seats: Seat[] = [];
    for (; i < lines.length && (lines[i] ?? "").startsWith("|"); i++) {
      seats.push(readSeat(lines[i] ?? "", options, i + 1));
    }
    checkBoard(seats, start, expected.size);
    const first = questions[0]?.seats;
    if (first !== undefined && seatKeys(seats) !== seatKeys(first)) {
      throw format("every table holds the same seats, the first table's", start);
    }
    questions.push(finding === undefined ? { options, seats } : { finding, options, seats });
  }
  if (questions.length === 0) throw format("there is no table of votes");
  return questions;
}

/**
 * The outcome of one question (spec 13.4), by these rules in order. A unanimous round 1 with no
 * round 2 decides. Otherwise each seat's final vote is its round 2, which every seat must have
 * (`tally-format`, 65). A majority of the final votes wins, its dissent the seats that voted
 * otherwise. Without one, only the options tied for the most votes are candidates, and the one with
 * the lowest sum of the `board-architecture` seats' undo ranks wins. A tie there too is paused, for
 * the owner. `votes` is each voted option's count, most first.
 */
export function tally(q: Question): Outcome {
  const { seats, options } = q;
  const first = seats[0]?.round1;
  const withRound2 = seats.filter((s) => s.round2 !== undefined).length;
  if (withRound2 === 0 && first !== undefined && seats.every((s) => s.round1 === first)) {
    return { winner: first, votes: [seats.length], dissent: [] };
  }
  if (withRound2 !== seats.length) {
    const which = q.finding === undefined ? "" : `${q.finding}: `;
    // With none, round 1 can't be unanimous, or it would have decided.
    const why =
      withRound2 === 0
        ? "round 1 isn't unanimous, so every seat needs its round 2 vote"
        : "every seat needs its round 2 vote, since some have one";
    throw format(`${which}${why}`);
  }
  const final = seats.map((s) => s.round2 ?? s.round1);
  const count = (label: string): number => final.filter((vote) => vote === label).length;
  const votes = options.map(count).filter((c) => c > 0).sort((a, b) => b - a);
  const most = votes[0] ?? 0;
  let candidates = options.filter((label) => count(label) === most);
  if (most * 2 <= seats.length) {
    const architecture = seats.filter((s) => s.role === ARCHITECTURE);
    const undoSum = (label: string): number => architecture.reduce((sum, s) => sum + (s.undo.get(label) ?? 0), 0);
    const lowest = Math.min(...candidates.map(undoSum));
    candidates = candidates.filter((label) => undoSum(label) === lowest);
  }
  const winner = candidates[0];
  if (candidates.length > 1 || winner === undefined) return { paused: true, why: "tie" };
  return { winner, votes, dissent: seats.filter((s) => s.round2 !== winner).map((s) => s.role) };
}

/**
 * `[<finding>: ]result: <label> — votes <a>–<b>…, dissent: <roles>|none`, or
 * `[<finding>: ]result: paused (tie)`.
 */
export function resultLine(q: Question, o: Outcome): string {
  const prefix = q.finding === undefined ? "" : `${q.finding}: `;
  if ("paused" in o) return `${prefix}result: paused (tie)`;
  const dissent = o.dissent.length === 0 ? "none" : o.dissent.join(", ");
  return `${prefix}result: ${o.winner} — votes ${o.votes.join("–")}, dissent: ${dissent}`;
}

/** `text` with its trailing result lines replaced by `results`, after one blank line (PF26). */
export function withResults(text: string, results: string[]): string {
  return `${body(text).join("\n")}\n\n${results.join("\n")}\n`;
}
