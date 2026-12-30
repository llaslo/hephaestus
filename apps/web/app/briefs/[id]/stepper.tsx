import { Icon, type IconName } from "../../ui/icons";
import type { Step, StepState } from "./steps";

const MARK: Record<StepState, IconName | null> = { done: "check", current: "spinner", waiting: "person", rejected: "x", upcoming: null };
const SAID: Partial<Record<StepState, string>> = { done: "Done: ", current: "In progress: " };

export function Stepper({ steps }: { steps: Step[] }) {
  return (
    <ol className="stepper" aria-label="Progress of this brief">
      {steps.map((s) => (
        <li key={s.label} className="step" data-state={s.state} aria-current={s.state === "current" || s.state === "waiting" || s.state === "rejected" ? "step" : undefined}>
          <span className="step-marker">{MARK[s.state] && <Icon name={MARK[s.state]!} className={s.state === "current" ? "icon-spin" : ""} />}</span>
          <span className="step-label">{s.label}</span>
          <span className="step-note">{SAID[s.state] && <span className="sr-only">{SAID[s.state]}</span>}{s.note}</span>
        </li>
      ))}
    </ol>
  );
}
