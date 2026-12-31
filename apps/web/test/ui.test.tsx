/** The parts of the pages that hold logic of their own: a brief's steps, and a story drawn from its Markdown. */
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { briefSteps, type Progress } from "../app/briefs/[id]/steps";
import { StoryBody } from "../app/stories/story-body";
import { ago, guide } from "../app/decisions/guide";
import { kind } from "../app/decisions/labels";
import { Marked } from "../app/decisions/[id]/marked";
import { RequestStatus, stateOf } from "../app/ui/status";

const base: Progress = { path: "prd", status: "open", submitted: "2026-12-30 14:02", prd: null, approver: null, ask: null, approvalPending: false, epics: 0, requirements: [], stories: 0 };
const draft = { version: 1, approved: false, audited: true };
const approved = { version: 2, approved: true, audited: true };
const states = (p: Partial<Progress>) => briefSteps({ ...base, ...p }).map((s) => s.state);
const notes = (p: Partial<Progress>) => briefSteps({ ...base, ...p }).map((s) => s.note);

it("a brief waits once for its path, unless the person picked one when they submitted it", () => {
  const unchosen = (p: Partial<Progress>) => briefSteps({ ...base, path: null, ...p }).map((s) => [s.label, s.state, s.note]);
  const sent = ["Brief submitted", "done", "2026-12-30 14:02 UTC"];
  const later = [["Stories written", "upcoming", ""], ["Published", "upcoming", ""]];
  expect(unchosen({})).toEqual([sent, ["Path chosen", "current", "An agent is suggesting one"], ...later]);
  expect(unchosen({ status: "needs_human", ask: "path" })).toEqual([sent, ["Path chosen", "waiting", "Waiting on you"], ...later]);
  // Chosen, and the worker has not recorded it yet.
  expect(unchosen({ status: "needs_human" })[1]).toEqual(["Path chosen", "current", "Recording your choice"]);
  expect(unchosen({ status: "rejected" })[1]).toEqual(["Path chosen", "rejected", "Rejected"]);
  // The sizer kept failing: the brief stops where it stands.
  expect(unchosen({ status: "needs_human", ask: "escalation_cap" })[1]).toEqual(["Path chosen", "waiting", "Waiting on you"]);
  expect(briefSteps(base).map((s) => s.label)).toEqual(["Brief submitted", "Path chosen", "PRD drafted", "PRD approved", "Stories written", "Published"]);
  expect(briefSteps(base)[1]).toEqual({ label: "Path chosen", state: "done", note: "PRD first" });
  expect(briefSteps({ ...base, path: "epic" })[1]).toEqual({ label: "Path chosen", state: "done", note: "One epic" });
});

it("shows how far a brief has come, and where it waits for a person", () => {
  expect(states({})).toEqual(["done", "done", "current", "upcoming", "upcoming", "upcoming"]);
  expect(states({ status: "needs_human", ask: "clarify" })).toEqual(["done", "done", "waiting", "upcoming", "upcoming", "upcoming"]);
  // Answered, and the worker has not picked it up yet.
  expect(states({ status: "needs_human" })).toEqual(["done", "done", "current", "upcoming", "upcoming", "upcoming"]);
  expect(states({ prd: { ...draft, audited: false } })).toEqual(["done", "done", "done", "current", "upcoming", "upcoming"]);
  expect(states({ status: "needs_human", ask: "prd_approval", prd: draft })).toEqual(["done", "done", "done", "waiting", "upcoming", "upcoming"]);
  expect(notes({ approvalPending: true, prd: draft })[3]).toBe("Recording your approval");

  const reqs = (...status: Progress["requirements"][number]["status"][]) => status.map((s) => ({ status: s, waiting: false }));
  // Approved: the epics are planned before any story is written.
  expect(states({ prd: approved })).toEqual(["done", "done", "done", "done", "current", "upcoming"]);
  expect(notes({ prd: approved })[4]).toBe("Planning the epics");
  expect(states({ prd: approved, approvalPending: true })[4]).toBe("upcoming");
  const writing = { status: "writing" as const, prd: approved, approver: "alice", epics: 1 };
  expect(states({ ...writing, requirements: reqs("stories_ready", "open") })).toEqual(["done", "done", "done", "done", "current", "upcoming"]);
  expect(notes({ ...writing, requirements: reqs("stories_ready", "open") })).toEqual(["2026-12-30 14:02 UTC", "PRD first", "Version 2", "By alice", "1 epic · 1 of 2 requirements", ""]);
  const waiting = { ...writing, requirements: [{ status: "needs_human" as const, waiting: true }, ...reqs("open")] };
  expect(states(waiting)[4]).toBe("waiting");
  expect(notes(waiting)[4]).toBe("1 waiting on you");

  const all = reqs("stories_ready", "stories_ready");
  expect(states({ status: "open", prd: approved, epics: 2, requirements: all })).toEqual(["done", "done", "done", "done", "done", "current"]);
  expect(notes({ status: "open", prd: approved, epics: 2, requirements: all })[4]).toBe("2 epics · 2 of 2 requirements");
  expect(states({ status: "published", prd: approved, epics: 2, requirements: all })).toEqual(["done", "done", "done", "done", "done", "done"]);
  expect(states({ status: "needs_human", ask: "untraced", prd: approved, epics: 1, requirements: reqs("stories_ready", "rejected") })).toEqual(["done", "done", "done", "done", "done", "waiting"]);
  // Stories written, and nothing is published until the person confirms.
  expect(states({ status: "needs_human", ask: "publish", prd: approved, epics: 1, requirements: all })).toEqual(["done", "done", "done", "done", "done", "waiting"]);
});

it("marks the step a brief was rejected at, and a question of another kind where the brief stands", () => {
  expect(states({ status: "rejected" })).toEqual(["done", "done", "rejected", "upcoming", "upcoming", "upcoming"]);
  expect(states({ status: "rejected", prd: draft })).toEqual(["done", "done", "done", "rejected", "upcoming", "upcoming"]);
  expect(states({ status: "needs_human", ask: "budget", prd: draft })).toEqual(["done", "done", "done", "waiting", "upcoming", "upcoming"]);
});

it("a brief without a PRD has four steps, and waits where its one request waits", () => {
  const epic = (p: Partial<Progress>) => briefSteps({ ...base, path: "epic", ...p }).filter((s) => s.label !== "Path chosen").map((s) => [s.label, s.state, s.note]);
  const one = (status: Progress["requirements"][number]["status"], waiting = false) => ({ epics: 1, requirements: [{ status, waiting }] });
  const sent = ["Brief submitted", "done", "2026-12-30 14:02 UTC"];
  expect(briefSteps({ ...base, path: "epic" })).toHaveLength(4);
  expect(epic({})).toEqual([sent, ["Stories written", "current", "Naming the epic"], ["Published", "upcoming", ""]]);
  expect(epic({ status: "writing", ...one("open") })[1]).toEqual(["Stories written", "current", "Agents are writing"]);
  // Triage found the brief too vague: the question is about its request, and the brief waits with it.
  expect(epic({ status: "writing", ...one("needs_human", true) })[1]).toEqual(["Stories written", "waiting", "Waiting on you"]);
  expect(epic({ status: "open", ...one("stories_ready"), stories: 2 })).toEqual([sent, ["Stories written", "done", "2 stories"], ["Published", "current", "Publishing the stories"]]);
  expect(epic({ status: "needs_human", ask: "publish", ...one("stories_ready"), stories: 1 })[2]).toEqual(["Published", "waiting", "Waiting on you"]);
  expect(epic({ status: "published", ...one("stories_ready"), stories: 1 })).toEqual([sent, ["Stories written", "done", "1 story"], ["Published", "done", "As proposed issues"]]);
  // A person rejected the request, which rejects the brief.
  expect(epic({ status: "rejected", ...one("rejected") })).toEqual([sent, ["Stories written", "rejected", "Rejected"], ["Published", "upcoming", ""]]);
  // The planner kept failing: the brief stops where it stands.
  expect(epic({ status: "needs_human", ask: "escalation_cap" })[1]).toEqual(["Stories written", "waiting", "Waiting on you"]);
});

const STORY = [
  "# Cancel an order", "", "As a customer, I want to cancel an order so that I am not charged.", "",
  "## Description", "Orders can be **cancelled** before `shipping`.", "", "- one", "- two", "",
  "## Acceptance Criteria", "Scenario: Before it ships", "Given an order", "And it has not shipped", "When I cancel", "Then it is cancelled", "A note that is no step",
  "**Scenario: After it ships**", "", "- Given a shipped order", "- When I cancel", "- Then it is refused",
].join("\n");

it("draws a story's headings, text, lists and scenarios, and loses no line", () => {
  const html = renderToStaticMarkup(<StoryBody markdown={STORY} />);
  expect(html).toContain("<h1>Cancel an order</h1>");
  expect(html).toContain("<h3>Description</h3>");
  expect(html).toContain("<p>Orders can be <strong>cancelled</strong> before <code>shipping</code>.</p>");
  expect(html).toContain("<ul><li>one</li><li>two</li></ul>");
  expect(html.match(/class="scenario"/g)).toHaveLength(2);
  expect(html).toContain('<span class="scenario-kicker">Scenario</span>Before it ships');
  expect(html).toContain('<span class="scenario-kicker">Scenario</span>After it ships');
  expect(html).toContain('<li><span class="kw">Given</span><span class="step-text">an order</span></li>');
  expect(html).toContain('<li><span class="kw kw-cont">And</span><span class="step-text">it has not shipped</span></li>');
  expect(html).toContain('<li><span class="kw"></span><span class="step-text">A note that is no step</span></li>');
  // Steps written as a list after the scenario's name.
  expect(html).toContain('<li><span class="kw">Then</span><span class="step-text">it is refused</span></li>');
});

it("puts everything in one of three states, and waiting on you wins over working", () => {
  expect(stateOf("open", 0)).toBe("working");
  expect(stateOf("writing", 0)).toBe("working");
  // A brief whose stories are being written waits on you as soon as one of its requirements does.
  expect(stateOf("writing", 2)).toBe("waiting");
  expect(stateOf("needs_human", 1)).toBe("waiting");
  // Answered, and not yet picked up by the worker: nothing is asked of the person any more.
  expect(stateOf("needs_human", 0)).toBe("working");
  expect(stateOf("stories_ready", 0)).toBe("done");
  expect(stateOf("published", 0)).toBe("done");
  expect(stateOf("rejected", 1)).toBe("rejected");
  const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  expect(text(renderToStaticMarkup(<RequestStatus status="writing" waiting={2} />))).toBe("Waiting on you 2 questions need your answer");
  expect(text(renderToStaticMarkup(<RequestStatus status="needs_human" waiting={0} />))).toBe("Working Your answer is being applied");
  expect(text(renderToStaticMarkup(<RequestStatus status="published" waiting={0} />))).toBe("Done Published as proposed issues");
});

it("explains every kind of stop without the factory's own words", () => {
  const types = ["path", "clarify", "prd_approval", "prd_draft_cap", "prd_change", "untraced", "publish", "no_stories", "vague", "conflict", "security", "out-of-scope", "judgment", "open_questions", "draft_cap", "escalation_cap", "runtime_failure", "budget", "internal_error"];
  const banned = /\b(reviewer|auditor|analyst|triage|persona|gate|runtime|draft cap|escalat\w*|operation|checkpoint)\b/i;
  for (const type of types) {
    const g = guide(type);
    // A type with no entry falls back to its own name: every known one must have real words.
    expect(g.label, type).not.toBe(type.replaceAll("_", " "));
    for (const words of [g.label, g.happened, g.todo, g.action]) expect(words, `${type}: ${words}`).not.toMatch(banned);
  }
  expect(guide("something_new")).toMatchObject({ label: "something new", action: "Answer the question" });
});

it("says how long a question has waited in the largest unit that fits", () => {
  const now = Date.UTC(2026, 11, 31, 12, 0, 0);
  const before = (ms: number) => new Date(now - ms);
  expect(ago(before(20_000), now)).toBe("just now");
  expect(ago(before(60_000), now)).toBe("1 minute");
  expect(ago(before(59 * 60_000), now)).toBe("59 minutes");
  expect(ago(before(3 * 3600_000), now)).toBe("3 hours");
  expect(ago(before(49 * 3600_000), now)).toBe("2 days");
});

it("marks the person's own words with the number of the problem they belong to, and leaves the rest as written", () => {
  const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const html = renderToStaticMarkup(<Marked text={"Make it fast\nand easy."} quotes={["fast", "", "easy"]} anchor="problem-" changed={[false, false, true]} />);
  expect(text(html)).toBe("Make it 1 Marked, number 1: fast and 3 Marked, number 3: easy .");
  expect(html).toContain('<a class="hl" href="#problem-1">');
  expect(html).toContain('<a class="hl" href="#problem-3" data-changed="true">');
  // Text is never read as markup.
  expect(renderToStaticMarkup(<Marked text={"<b>bold</b>"} quotes={["bold"]} anchor="p" />)).toContain("&lt;b&gt;");
});

it("names every kind of problem and the changed PRD in plain words", () => {
  for (const k of ["unmeasurable", "vague", "conflict", "no_actor", "missing_detail", "not_a_feature", "security"]) expect(kind(k)).not.toContain("_");
  expect(guide("prd_change").action).toBe("Approve the changed PRD");
});

it("a changed PRD waits for approval while the other requirements' stories carry on", () => {
  const steps = briefSteps({
    path: "prd", status: "needs_human", submitted: "2026-01-01 10:00", prd: { version: 2, approved: true, audited: false }, approver: null, ask: "prd_change",
    approvalPending: false, epics: 1, requirements: [{ status: "stories_ready", waiting: false }, { status: "needs_human", waiting: false }], stories: 1,
  });
  expect(steps.map((s) => [s.label, s.state])).toEqual([
    ["Brief submitted", "done"], ["Path chosen", "done"], ["PRD drafted", "done"], ["PRD approved", "waiting"], ["Stories written", "current"], ["Published", "upcoming"],
  ]);
});
