"use client";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "./icons";

type State = "live" | "checking" | "paused" | "stale" | "offline";

/** Someone is typing, or has typed something they have not sent: a check now could only get in their way. */
function busyTyping(): boolean {
  const el = document.activeElement;
  const editing = el instanceof HTMLElement && (el.matches("input:not([type=hidden]), textarea, select") || el.isContentEditable);
  return editing || document.querySelector("form[data-dirty]") !== null;
}

const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour12: false });

/**
 * Keeps a page current without reloading it. Each check asks the server to draw the page again and merges
 * the result in, which keeps what the person has typed, where they have scrolled and what has focus.
 * `renderedAt` must be new on every server render: a check that leaves it unchanged has failed.
 * `status`, when given, is announced to screen readers when it changes.
 */
export function Live({ interval, active = true, renderedAt, status }: { interval: number; active?: boolean; renderedAt: number; status?: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [state, setState] = useState<State>("live");
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [slow, setSlow] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const run = useRef({ lastAttempt: Date.now(), sentWith: null as number | null, failures: 0, renderedAt });
  run.current.renderedAt = renderedAt;

  const check = () => {
    if (run.current.sentWith !== null) return;
    run.current.sentWith = run.current.renderedAt;
    run.current.lastAttempt = Date.now();
    startTransition(() => router.refresh());
  };

  // A check has ended when the transition has. It worked if the server drew the page again.
  useEffect(() => {
    if (pending || run.current.sentWith === null) return;
    const ok = run.current.sentWith !== renderedAt;
    run.current.sentWith = null;
    run.current.failures = ok ? 0 : run.current.failures + 1;
    if (ok) setCheckedAt(Date.now());
    const stale = run.current.failures >= 2;
    setState(stale ? "stale" : "live");
    for (const el of document.querySelectorAll(".live-section")) el.toggleAttribute("data-stale", stale);
  }, [pending, renderedAt]);

  useEffect(() => setCheckedAt((t) => t ?? Date.now()), []);

  // The refresh icon turns only for a check slow enough to notice.
  useEffect(() => {
    if (!pending) return setSlow(false);
    const timer = setTimeout(() => setSlow(true), 400);
    return () => clearTimeout(timer);
  }, [pending]);

  useEffect(() => {
    if (!active) return;
    const tick = () => {
      if (document.visibilityState === "hidden") return;
      if (!navigator.onLine) return setState("offline");
      if (busyTyping()) return setState((s) => (s === "stale" ? s : "paused"));
      setState((s) => (s === "paused" || s === "offline" ? (run.current.failures >= 2 ? "stale" : "live") : s));
      // Each failure after the second doubles the wait, up to a minute.
      const wait = Math.min(interval * 2 ** Math.max(0, run.current.failures - 1), Math.max(interval, 60_000));
      if (Date.now() - run.current.lastAttempt >= wait) check();
    };
    const timer = setInterval(tick, 1000);
    const now = () => {
      run.current.lastAttempt = 0;
      tick();
    };
    document.addEventListener("visibilitychange", tick);
    document.addEventListener("focusin", tick);
    document.addEventListener("focusout", tick);
    window.addEventListener("online", now);
    window.addEventListener("offline", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      document.removeEventListener("focusin", tick);
      document.removeEventListener("focusout", tick);
      window.removeEventListener("online", now);
      window.removeEventListener("offline", tick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, interval]);

  const said = useRef(status);
  useEffect(() => {
    if (status !== undefined && said.current !== undefined && said.current !== status) setAnnouncement(`Status changed: ${status}`);
    said.current = status;
  }, [status]);

  if (!active) return <span className="sr-only" role="status">{announcement}</span>;
  const shown: State = pending && slow && state === "live" ? "checking" : state;
  const time = checkedAt === null ? "" : clock(checkedAt);
  return (
    <div className="live" data-state={shown}>
      <span className="live-dot" aria-hidden="true" />
      <span className="live-label">{shown === "paused" ? "Paused" : shown === "stale" ? "Not updating" : shown === "offline" ? "Offline" : "Live"}</span>
      <span className="live-time" suppressHydrationWarning>
        {shown === "paused" ? "while you type" : shown === "stale" || shown === "offline" ? `last checked ${time}` : `checked ${time}`}
      </span>
      <button type="button" className="live-action" aria-label="Check now" title="Check now" disabled={pending} onClick={check}><Icon name="refresh" /></button>
      <span className="sr-only" role="status">{announcement}</span>
    </div>
  );
}

/** True for two seconds after `signature` changes. Never on the first render. */
function useFlash(signature: string): boolean {
  const [flash, setFlash] = useState(false);
  const last = useRef(signature);
  useEffect(() => {
    if (last.current === signature) return;
    last.current = signature;
    setFlash(true);
    const timer = setTimeout(() => setFlash(false), 2000);
    return () => clearTimeout(timer);
  }, [signature]);
  return flash;
}

/** Part of a page that can change under the reader. It shows briefly when its content has, and only then. */
export function LiveSection({ signature, children }: { signature: string; children: ReactNode }) {
  return <section className="live-section" data-flash={useFlash(signature) ? "" : undefined}>{children}</section>;
}

export function LiveRow({ signature, className, children }: { signature: string; className?: string; children: ReactNode }) {
  return <tr className={className} data-flash={useFlash(signature) ? "" : undefined}>{children}</tr>;
}

/**
 * Marks a form as dirty from the first keystroke, which pauses live checks, and warns before the page
 * is left with unsent text in a form that asks for that with `data-guard`.
 */
export function FormWatch() {
  useEffect(() => {
    const onInput = (e: Event) => {
      const form = (e.target as HTMLInputElement | null)?.form;
      form?.setAttribute("data-dirty", "");
      form?.removeAttribute("data-sent"); // typing again after a refused send
    };
    // Sending a form is not leaving it behind.
    const onSubmit = (e: Event) => (e.target as HTMLFormElement).setAttribute("data-sent", "");
    const onLeave = (e: BeforeUnloadEvent) => {
      if (document.querySelector("form[data-guard][data-dirty]:not([data-sent])")) e.preventDefault();
    };
    document.addEventListener("input", onInput);
    document.addEventListener("submit", onSubmit);
    window.addEventListener("beforeunload", onLeave);
    return () => {
      document.removeEventListener("input", onInput);
      document.removeEventListener("submit", onSubmit);
      window.removeEventListener("beforeunload", onLeave);
    };
  }, []);
  return null;
}
