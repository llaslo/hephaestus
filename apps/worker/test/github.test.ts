import { describe, expect, it } from "vitest";
import { isWaiting, LABELS } from "../src/github.js";

describe("which issues the factory builds", () => {
  const EPIC = "factory:epic";

  it("never builds an epic, even when a person has put the approved label on it", () => {
    expect(isWaiting({ labels: ["factory:approved"] }, EPIC)).toBe(true);
    expect(isWaiting({ labels: ["factory:approved", LABELS.inProgress] }, EPIC)).toBe(true); // a crash may leave this label behind
    expect(isWaiting({ labels: ["factory:approved", EPIC] }, EPIC)).toBe(false);
    expect(isWaiting({ labels: ["factory:proposed", EPIC, "factory:approved"] }, EPIC)).toBe(false);
  });

  it("leaves finished and blocked issues alone", () => {
    expect(isWaiting({ labels: ["factory:approved", LABELS.done] }, EPIC)).toBe(false);
    expect(isWaiting({ labels: ["factory:approved", LABELS.blocked] }, EPIC)).toBe(false);
  });
});
