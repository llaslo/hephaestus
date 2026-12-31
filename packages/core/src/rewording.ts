/**
 * Rewording: putting a person's own words in place of the ones that stopped the work.
 * Nothing here needs a database or Node, so the web page can run the same code as the worker:
 * the text a person is shown before they send is exactly the text the worker will use.
 */

/** Where a quote sits in a text. */
export interface Span {
  start: number;
  end: number;
}

/** One change: new words for the problem at this position in the explanation's list. */
export interface Replacement {
  problem: number;
  text: string;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Where the quote first appears in the text. Spacing and line breaks do not count, as in the check an
 * explanation must pass: the words, in their order, do. Null when it is empty or not there.
 */
export function findQuote(text: string, quote: string): Span | null {
  const words = quote.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const found = new RegExp(words.map(escape).join("\\s+")).exec(text);
  return found ? { start: found.index, end: found.index + found[0].length } : null;
}

/** A run of text, and the problem whose quote it is, if any. */
export interface Segment {
  text: string;
  problem: number | null;
}

/**
 * The text cut into runs for highlighting. Where two quotes share words, the problem listed first keeps
 * them and the other is marked on what is left of its quote, so every word belongs to at most one mark.
 */
export function markQuotes(text: string, quotes: string[]): Segment[] {
  const owner: (number | null)[] = Array.from({ length: text.length }, () => null);
  quotes.forEach((quote, problem) => {
    const span = findQuote(text, quote);
    if (!span) return;
    for (let i = span.start; i < span.end; i++) owner[i] ??= problem;
  });
  const out: Segment[] = [];
  for (let i = 0; i < text.length; i++) {
    const last = out.at(-1);
    if (last && last.problem === owner[i]) last.text += text[i];
    else out.push({ text: text[i]!, problem: owner[i]! });
  }
  return out;
}

/** A run of the reworded text: the person's new wording for a problem, or text that was left as it was. */
export interface Part {
  text: string;
  /** The problem this wording replaces or answers. Null for text left as it was. */
  problem: number | null;
}

/**
 * The text with each replacement in place of its problem's quote, as the runs it is made of. A problem with
 * no quote is about something missing, so its replacement is added at the end. Returns what is wrong
 * instead, worded for the person, when a change cannot be applied.
 */
export function rewordParts(text: string, quotes: string[], replacements: Replacement[]): { parts: Part[] } | { problems: string[] } {
  const problems: string[] = [];
  if (new Set(replacements.map((r) => r.problem)).size !== replacements.length) problems.push("Give one new wording for each problem, not two.");
  const placed: (Span & { text: string; problem: number })[] = [];
  const added: Part[] = [];
  for (const r of replacements) {
    const quote = quotes[r.problem];
    if (quote === undefined) {
      problems.push("One of the changes is for a problem that is not on this page. Reload the page and try again.");
      continue;
    }
    if (!quote.trim()) {
      added.push({ text: r.text.trim(), problem: r.problem });
      continue;
    }
    const span = findQuote(text, quote);
    if (!span) problems.push(`The words "${quote.trim().slice(0, 80)}" are no longer in the text. Reload the page and try again.`);
    else placed.push({ ...span, text: r.text.trim(), problem: r.problem });
  }
  placed.sort((a, b) => a.start - b.start);
  placed.forEach((p, i) => {
    const before = placed[i - 1];
    if (before && p.start < before.end) problems.push(`Problems ${before.problem + 1} and ${p.problem + 1} mark some of the same words. Reword one of them, and put everything you want to say there.`);
  });
  if (problems.length) return { problems };
  const parts: Part[] = [];
  const keep = (kept: string) => kept && parts.push({ text: kept, problem: null });
  let at = 0;
  for (const p of placed) {
    keep(text.slice(at, p.start));
    parts.push({ text: p.text, problem: p.problem });
    at = p.end;
  }
  keep(text.slice(at));
  // A one-line text stays one line; a longer one gets each addition as a paragraph of its own.
  const joiner = text.trim().includes("\n") ? "\n\n" : " ";
  for (const a of added) {
    keep(joiner);
    parts.push(a);
  }
  return { parts };
}

/** The reworded text itself. */
export function reword(text: string, quotes: string[], replacements: Replacement[]): { text: string } | { problems: string[] } {
  const result = rewordParts(text, quotes, replacements);
  return "problems" in result ? result : { text: result.parts.map((p) => p.text).join("").trim() };
}
