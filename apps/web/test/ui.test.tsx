/** The parts of the pages that hold logic of their own: a brief's steps, and a story drawn from its Markdown. */
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { briefSteps, type Progress } from "../app/briefs/[id]/steps";
import { StoryBody } from "../app/stories/story-body";

const base: Progress = { path: null, status: "open", submitted: "2026-12-30 14:02", prd: null, approver: null, ask: null, approvalPending: false, epics: 0, requirements: [], stories: 0 };
const draft = { version: 1, approved: false, audited: true };
const approved = { version: 2, approved: true, audited: true };
const states = (p: Partial<Progress>) => briefSteps({ ...base, ...p }).map((s) => s.state);
const notes = (p: Partial<Progress>) => briefSteps({ ...base, ...p }).map((s) => s.note);

it("shows how far a brief has come, and where it waits for a person", () => {
  expect(states({})).toEqual(["done", "current", "upcoming", "upcoming", "upcoming"]);
  expect(states({ status: "needs_human", ask: "clarify" })).toEqual(["done", "waiting", "upcoming", "upcoming", "upcoming"]);
  // Answered, and the worker has not picked it up yet.
  expect(states({ status: "needs_human" })).toEqual(["done", "current", "upcoming", "upcoming", "upcoming"]);
  expect(states({ prd: { ...draft, audited: false } })).toEqual(["done", "done", "current", "upcoming", "upcoming"]);
  expect(states({ status: "needs_human", ask: "prd_approval", prd: draft })).toEqual(["done", "done", "waiting", "upcoming", "upcoming"]);
  expect(notes({ approvalPending: true, prd: draft })[2]).toBe("Recording your approval");

  const reqs = (...status: Progress["requirements"][number]["status"][]) => status.map((s) => ({ status: s, waiting: false }));
  // Approved: the epics are planned before any story is written.
  expect(states({ prd: approved })).toEqual(["done", "done", "done", "current", "upcoming"]);
  expect(notes({ prd: approved })[3]).toBe("Planning the epics");
  expect(states({ prd: approved, approvalPending: true })[3]).toBe("upcoming");
  const writing = { status: "writing" as const, prd: approved, approver: "alice", epics: 1 };
  expect(states({ ...writing, requirements: reqs("stories_ready", "open") })).toEqual(["done", "done", "done", "current", "upcoming"]);
  expect(notes({ ...writing, requirements: reqs("stories_ready", "open") })).toEqual(["2026-12-30 14:02 UTC", "Version 2", "By alice", "1 epic · 1 of 2 requirements", ""]);
  const waiting = { ...writing, requirements: [{ status: "needs_human" as const, waiting: true }, ...reqs("open")] };
  expect(states(waiting)[3]).toBe("waiting");
  expect(notes(waiting)[3]).toBe("1 waiting for a person");

  const all = reqs("stories_ready", "stories_ready");
  expect(states({ status: "open", prd: approved, epics: 2, requirements: all })).toEqual(["done", "done", "done", "done", "current"]);
  expect(notes({ status: "open", prd: approved, epics: 2, requirements: all })[3]).toBe("2 epics · 2 of 2 requirements");
  expect(states({ status: "published", prd: approved, epics: 2, requirements: all })).toEqual(["done", "done", "done", "done", "done"]);
  expect(states({ status: "needs_human", ask: "untraced", prd: approved, epics: 1, requirements: reqs("stories_ready", "rejected") })).toEqual(["done", "done", "done", "done", "waiting"]);
});

it("marks the step a brief was rejected at, and a question of another kind where the brief stands", () => {
  expect(states({ status: "rejected" })).toEqual(["done", "rejected", "upcoming", "upcoming", "upcoming"]);
  expect(states({ status: "rejected", prd: draft })).toEqual(["done", "done", "rejected", "upcoming", "upcoming"]);
  expect(states({ status: "needs_human", ask: "budget", prd: draft })).toEqual(["done", "done", "waiting", "upcoming", "upcoming"]);
});

it("a brief without a PRD has three steps, and waits where its one request waits", () => {
  const epic = (p: Partial<Progress>) => briefSteps({ ...base, path: "epic", ...p }).map((s) => [s.label, s.state, s.note]);
  const one = (status: Progress["requirements"][number]["status"], waiting = false) => ({ epics: 1, requirements: [{ status, waiting }] });
  const sent = ["Brief submitted", "done", "2026-12-30 14:02 UTC"];
  expect(epic({})).toEqual([sent, ["Stories written", "current", "Naming the epic"], ["Published", "upcoming", ""]]);
  expect(epic({ status: "writing", ...one("open") })[1]).toEqual(["Stories written", "current", "Agents are writing"]);
  // Triage found the brief too vague: the question is about its request, and the brief waits with it.
  expect(epic({ status: "writing", ...one("needs_human", true) })[1]).toEqual(["Stories written", "waiting", "Waiting for a person"]);
  expect(epic({ status: "open", ...one("stories_ready"), stories: 2 })).toEqual([sent, ["Stories written", "done", "2 stories"], ["Published", "current", "Publishing the stories"]]);
  expect(epic({ status: "published", ...one("stories_ready"), stories: 1 })).toEqual([sent, ["Stories written", "done", "1 story"], ["Published", "done", "As proposed issues"]]);
  // A person rejected the request, which rejects the brief.
  expect(epic({ status: "rejected", ...one("rejected") })).toEqual([sent, ["Stories written", "rejected", "Rejected"], ["Published", "upcoming", ""]]);
  // The planner kept failing: the brief stops where it stands.
  expect(epic({ status: "needs_human", ask: "escalation_cap" })[1]).toEqual(["Stories written", "waiting", "Waiting for a person"]);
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
