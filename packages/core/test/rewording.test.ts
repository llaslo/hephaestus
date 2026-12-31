import { describe, expect, it } from "vitest";
import { decisionProblems, findQuote, markQuotes, reword, rewordParts } from "../src/index.js";

const TEXT = "Customers can cancel an order.\nIt should be fast and  easy to use.";

describe("rewording", () => {
  it("finds a quote whatever the spacing and line breaks, and only when the words are there in order", () => {
    const found = (quote: string) => {
      const span = findQuote(TEXT, quote);
      return span && TEXT.slice(span.start, span.end);
    };
    expect(found("fast and easy")).toBe("fast and  easy");
    expect(found("an order. It should")).toBe("an order.\nIt should");
    expect(findQuote(TEXT, "easy and fast")).toBeNull();
    expect(findQuote(TEXT, "  ")).toBeNull();
    // A quote is words, never a pattern.
    expect(findQuote("Costs $5 (or less).", "$5 (or less).")).toEqual({ start: 6, end: 19 });
    expect(findQuote("fast, fast", "fast")).toEqual({ start: 0, end: 4 });
    expect(findQuote("abc", "a.c")).toBeNull();
  });

  it("marks each quote in the text as written, and gives shared words to the problem listed first", () => {
    const marked = markQuotes(TEXT, ["should be fast", "", "fast and easy", "not there"]);
    expect(marked.map((s) => s.text).join("")).toBe(TEXT);
    expect(marked.filter((s) => s.problem !== null)).toEqual([{ text: "should be fast", problem: 0 }, { text: " and  easy", problem: 2 }]);
  });

  it("puts each new wording in place of its quote, adds what was missing at the end, and leaves the rest alone", () => {
    const quotes = ["fast", "", "easy to use"];
    expect(reword(TEXT, quotes, [{ problem: 2, text: " done in two clicks " }, { problem: 0, text: "finished within 2 seconds" }])).toEqual({
      text: "Customers can cancel an order.\nIt should be finished within 2 seconds and  done in two clicks.",
    });
    // Something missing is added: as a paragraph of its own in a longer text, on the same line in a one-line text.
    expect(reword(TEXT, quotes, [{ problem: 1, text: "Only unshipped orders." }])).toEqual({ text: `${TEXT}\n\nOnly unshipped orders.` });
    expect(reword("Make it fast.", ["fast", ""], [{ problem: 1, text: "For customers." }])).toEqual({ text: "Make it fast. For customers." });
    const parts = rewordParts("Make it fast.", ["fast"], [{ problem: 0, text: "load in 1 second" }]);
    expect(parts).toEqual({ parts: [{ text: "Make it ", problem: null }, { text: "load in 1 second", problem: 0 }, { text: ".", problem: null }] });
  });

  it("refuses a change it cannot apply, in words for the person", () => {
    const problems = (r: ReturnType<typeof reword>) => ("problems" in r ? r.problems.join() : "");
    expect(problems(reword(TEXT, ["fast"], [{ problem: 3, text: "x" }]))).toContain("not on this page");
    expect(problems(reword(TEXT, ["fast", "quick"], [{ problem: 1, text: "x" }]))).toContain('"quick" are no longer in the text');
    expect(problems(reword(TEXT, ["fast"], [{ problem: 0, text: "x" }, { problem: 0, text: "y" }]))).toContain("not two");
    expect(problems(reword(TEXT, ["should be fast", "fast and easy"], [{ problem: 0, text: "x" }, { problem: 1, text: "y" }]))).toContain("Problems 1 and 2 mark some of the same words");
    // Rewording only one of two overlapping problems is fine.
    expect(reword(TEXT, ["should be fast", "fast and easy"], [{ problem: 1, text: "quick" }])).toHaveProperty("text");
  });

  it("a reword answer must fit the explanation shown with the question", () => {
    const problem = { quote: "fast", kind: "unmeasurable", explanation: "Nobody could test it.", examples: ["within 2 seconds", "in one click"] };
    const ask = { type: "vague", options: [{ key: "reword", label: "Reword" }, { key: "reject", label: "Reject" }], context: { explanation: { text: TEXT, problems: [problem] } } };
    const check = (replacements: unknown, on = ask) => decisionProblems(on, { action: "reword", replacements }).join();
    expect(check([{ problem: 0, text: "within 2 seconds" }])).toBe("");
    expect(check([])).not.toBe("");
    expect(check([{ problem: 0, text: "fast" }])).toContain("Nothing would change");
    expect(check([{ problem: 0, text: "use the key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789" }])).toContain("Remove the credentials");
    expect(check([{ problem: 0, text: "x" }], { ...ask, context: {} })).toContain("does not fit this question");
    expect(check([{ problem: 0, text: "x" }], { ...ask, options: [ask.options[1]!] })).toContain("does not fit this question");
  });
});
