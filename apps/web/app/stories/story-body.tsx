import type { ReactNode } from "react";

/** Bold and code spans. Everything else is shown as written. */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map((part, i) =>
    part.startsWith("**") && part.length > 4 ? <strong key={i}>{part.slice(2, -2)}</strong> : part.startsWith("`") && part.length > 2 ? <code key={i}>{part.slice(1, -1)}</code> : part,
  );
}

const ITEM = /^\s*(?:[-*]|\d+\.)\s+/;
const SCENARIO = /^\s*\**Scenario:\**\s*/i;
const STEP = /^\s*(?:[-*]\s+)?\**(Given|When|Then|And|But)\**\b[:,]?\s*(.*)$/i;

/** A scenario: its name, then its steps with the keywords in a column of their own. A line that is no step keeps its place. */
function Scenario({ name, steps }: { name: string; steps: string[] }) {
  return (
    <section className="scenario">
      <div className="scenario-name"><span className="scenario-kicker">Scenario</span>{inline(name.replaceAll("**", ""))}</div>
      <ol className="scenario-steps">
        {steps.map((line, i) => {
          const step = STEP.exec(line);
          const word = step?.[1] ?? "";
          return (
            <li key={i}>
              <span className={`kw${/^(and|but)$/i.test(word) ? " kw-cont" : ""}`}>{word && word[0]!.toUpperCase() + word.slice(1).toLowerCase()}</span>
              <span className="step-text">{inline(step ? step[2]! : line.replace(ITEM, ""))}</span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/**
 * A story's Markdown as a person reads it: headings, lists, paragraphs and scenarios, which is all the story format uses.
 * Lines inside a paragraph stay on their own lines.
 */
export function StoryBody({ markdown }: { markdown: string }) {
  // Blocks first: runs of lines between blank lines and headings, with a list kept apart from plain text.
  const groups: ({ heading: number; text: string } | { lines: string[] })[] = [];
  let lines: string[] = [];
  const flush = () => {
    if (lines.length) groups.push({ lines });
    lines = [];
  };
  for (const line of markdown.trim().split("\n")) {
    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    if (heading) {
      flush();
      groups.push({ heading: heading[1]!.length, text: heading[2]! });
    } else if (line.trim() === "") flush();
    else {
      // A scenario's name starts a block of its own; a list ends where plain text starts, and the other way round.
      if (lines.length && (SCENARIO.test(line) || (!SCENARIO.test(lines[0]!) && ITEM.test(line) !== ITEM.test(lines[0]!)))) flush();
      lines.push(line);
    }
  }
  flush();

  const blocks: ReactNode[] = [];
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i]!;
    const key = blocks.length;
    if ("heading" in g) {
      const text = inline(g.text);
      blocks.push(g.heading === 1 ? <h1 key={key}>{text}</h1> : g.heading === 2 ? <h3 key={key}>{text}</h3> : <h4 key={key}>{text}</h4>);
    } else if (SCENARIO.test(g.lines[0]!)) {
      let steps = g.lines.slice(1);
      // Steps written as a list after a blank line still belong to the scenario named just before them.
      const next = groups[i + 1];
      if (!steps.length && next && "lines" in next && next.lines.every((l) => ITEM.test(l))) {
        steps = next.lines;
        i++;
      }
      blocks.push(<Scenario key={key} name={g.lines[0]!.replace(SCENARIO, "")} steps={steps} />);
    } else if (g.lines.every((l) => ITEM.test(l))) {
      blocks.push(<ul key={key}>{g.lines.map((l, j) => <li key={j}>{inline(l.replace(ITEM, ""))}</li>)}</ul>);
    } else {
      blocks.push(<p key={key}>{inline(g.lines.join("\n"))}</p>);
    }
  }
  return <article className="story">{blocks}</article>;
}
