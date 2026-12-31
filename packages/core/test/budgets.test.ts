import { describe, expect, it } from "vitest";
import { BudgetError, holdWords, parseLimit, periodEnd, periodStart } from "../src/budgets.js";

const at = (iso: string) => new Date(iso);
const iso = (d: Date | null) => d?.toISOString() ?? null;

describe("budget periods", () => {
  it("are counted in UTC, with weeks starting on Monday", () => {
    // Thursday 31 December 2026, late in the day.
    const now = at("2026-12-31T23:30:00Z");
    expect(iso(periodStart("day", now))).toBe("2026-12-31T00:00:00.000Z");
    expect(iso(periodEnd("day", now))).toBe("2027-01-01T00:00:00.000Z");
    expect(iso(periodStart("week", now))).toBe("2026-12-28T00:00:00.000Z");
    expect(iso(periodEnd("week", now))).toBe("2027-01-04T00:00:00.000Z");
    expect(iso(periodStart("month", now))).toBe("2026-12-01T00:00:00.000Z");
    expect(iso(periodEnd("month", now))).toBe("2027-01-01T00:00:00.000Z");
  });

  it("put Sunday at the end of its week and Monday at the start of the next", () => {
    expect(iso(periodStart("week", at("2027-01-03T12:00:00Z")))).toBe("2026-12-28T00:00:00.000Z");
    expect(iso(periodStart("week", at("2027-01-04T00:00:00Z")))).toBe("2027-01-04T00:00:00.000Z");
  });

  it("a total has no start and no end", () => {
    expect(periodStart("total")).toBeNull();
    expect(periodEnd("total")).toBeNull();
  });
});

describe("a limit as a person types it", () => {
  it("reads dollars with or without the sign, and nothing as no limit", () => {
    expect(parseLimit("")).toBeNull();
    expect(parseLimit("  ")).toBeNull();
    expect(parseLimit("25")).toBe(25);
    expect(parseLimit(" $7.50 ")).toBe(7.5);
    expect(parseLimit("1,250.00")).toBe(1250);
  });

  it("refuses what is not an amount, in plain words", () => {
    expect(() => parseLimit("ten")).toThrow(BudgetError);
    expect(() => parseLimit("ten")).toThrow("is not an amount");
    expect(() => parseLimit("1.234")).toThrow("is not an amount");
    expect(() => parseLimit("-5")).toThrow("is not an amount");
    expect(() => parseLimit("0")).toThrow("more than zero");
    expect(() => parseLimit("100001")).toThrow("at most");
  });
});

describe("a hold in plain words", () => {
  const base = { limitUsd: 5, committedUsd: 4.8, nextUsd: 0.5, at: "2026-12-31T10:00:00.000Z" };

  it("names a project's limit, what is used, when work starts again and where to change it", () => {
    const words = holdWords({ ...base, subject: "project", period: "month", name: "Shop", subjectId: "p1", resumesAt: "2027-01-01T00:00:00.000Z" });
    expect(words.limit).toBe('The project "Shop" has a limit of $5.00 a month');
    expect(words.used).toBe("$4.80 is used this month, and the next step could cost up to $0.50");
    expect(words.resumes).toContain("Friday 1 January");
    expect(words.change).toEqual({ href: "/projects/p1#limits", label: "Change the project's limits" });
  });

  it("names a person's, a brief's and the installation's", () => {
    expect(holdWords({ ...base, subject: "user", period: "week", name: "alice", subjectId: "u1", resumesAt: "2027-01-04T00:00:00.000Z" })).toMatchObject({ limit: "alice has a limit of $5.00 a week", change: { href: "/limits" } });
    const brief = holdWords({ ...base, subject: "brief", period: "total", name: null, subjectId: "b1", resumesAt: null });
    expect(brief).toMatchObject({ limit: "This brief has a limit of $5.00", change: { href: "/briefs/b1#limit" } });
    expect(brief.resumes).toBe("Work starts again within a minute of the limit being raised or removed.");
    const all = holdWords({ ...base, subject: "installation", period: "day", name: null, subjectId: null, resumesAt: "2027-01-01T00:00:00.000Z" });
    expect(all.limit).toContain("everything on this installation is $5.00 a day");
    expect(all.change.href).toBeNull();
    expect(all.change.label).toContain("HEPH_DAILY_BUDGET_USD");
  });
});
