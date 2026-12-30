import type { ReactNode } from "react";

/** Bold and code spans. Everything else is shown as written. */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map((part, i) =>
    part.startsWith("**") && part.length > 4 ? <strong key={i}>{part.slice(2, -2)}</strong> : part.startsWith("`") && part.length > 2 ? <code key={i}>{part.slice(1, -1)}</code> : part,
  );
}

const ITEM = /^\s*(?:[-*]|\d+\.)\s+/;

/**
 * A story's Markdown as a person reads it: headings, lists and paragraphs, which is all the story format uses.
 * Lines inside a paragraph stay on their own lines, so Given, When and Then read as steps.
 */
export function StoryBody({ markdown }: { markdown: string }) {
  const blocks: ReactNode[] = [];
  let lines: string[] = [];
  const flush = () => {
    if (!lines.length) return;
    const key = blocks.length;
    if (lines.every((l) => ITEM.test(l))) blocks.push(<ul key={key}>{lines.map((l, i) => <li key={i}>{inline(l.replace(ITEM, ""))}</li>)}</ul>);
    else {
      // A scenario's name stands out from its steps.
      const shown = lines.map((l, i) => [/^\**Scenario:/.test(l.trim()) ? <strong key={i}>{inline(l.replaceAll("**", ""))}</strong> : inline(l), i < lines.length - 1 ? "\n" : ""]);
      blocks.push(<p key={key}>{shown}</p>);
    }
    lines = [];
  };
  for (const line of markdown.trim().split("\n")) {
    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    if (heading) {
      flush();
      const text = inline(heading[2]!);
      blocks.push(heading[1]!.length === 1 ? <h1 key={blocks.length}>{text}</h1> : heading[1]!.length === 2 ? <h3 key={blocks.length}>{text}</h3> : <h4 key={blocks.length}>{text}</h4>);
    } else if (line.trim() === "") flush();
    else {
      // A list ends where plain text starts, and the other way round.
      if (lines.length && ITEM.test(line) !== ITEM.test(lines[0]!)) flush();
      lines.push(line);
    }
  }
  flush();
  return <div className="story">{blocks}</div>;
}
