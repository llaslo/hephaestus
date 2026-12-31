import { markQuotes } from "@hephaestus/core/rewording";

/** The number that ties a marked run of text to its problem or question. */
export function Num({ n }: { n: number }) {
  return <span className="hl-n" aria-hidden="true">{n}</span>;
}

/**
 * The person's text with each quote marked and numbered, as they wrote it. A mark links to the entry with
 * the same number, built as `${anchor}${n}`. Quotes that are empty, or not in the text, mark nothing.
 */
export function Marked({ text, quotes, anchor, changed = [] }: { text: string; quotes: string[]; anchor: string; changed?: boolean[] }) {
  return (
    <blockquote className="quote marked">
      {markQuotes(text, quotes).map((s, i) =>
        s.problem === null ? (
          <span key={i}>{s.text}</span>
        ) : (
          <a key={i} className="hl" href={`#${anchor}${s.problem + 1}`} data-changed={changed[s.problem] || undefined}>
            <Num n={s.problem + 1} />
            <span className="sr-only">Marked, number {s.problem + 1}: </span>
            {s.text}
          </a>
        ),
      )}
    </blockquote>
  );
}
