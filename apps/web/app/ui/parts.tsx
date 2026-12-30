import type { ReactNode } from "react";
import Link from "next/link";
import type { Story } from "@hephaestus/core";
import { Icon, type IconName } from "./icons";

/** Dates are UTC everywhere, to the minute unless seconds are asked for. */
export const when = (d: Date, seconds = false) => d.toISOString().replace("T", " ").slice(0, seconds ? 19 : 16);

export function Breadcrumbs({ trail, current }: { trail: { href: string; label: string }[]; current: string }) {
  return (
    <nav aria-label="Breadcrumb">
      <ol className="breadcrumbs">
        {trail.map((t) => <li key={t.href}><Link href={t.href}>{t.label}</Link></li>)}
        <li><span aria-current="page">{current}</span></li>
      </ol>
    </nav>
  );
}

export function PageHeader(props: { title: ReactNode; desc?: ReactNode; eyebrow?: ReactNode; meta?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-header">
      <div className="page-heading">
        {props.eyebrow && <div className="page-eyebrow">{props.eyebrow}</div>}
        <h1 className="page-title">{props.title}</h1>
        {props.desc && <p className="page-desc">{props.desc}</p>}
        {props.meta && <div className="page-meta">{props.meta}</div>}
      </div>
      {props.actions && <div className="page-actions">{props.actions}</div>}
    </header>
  );
}

const CALLOUT_ICON: Record<string, IconName> = { info: "info", success: "check-circle", warning: "alert", error: "alert" };

/** One message with an icon. An error is announced at once; anything else politely, when `live` is set. */
export function Callout(props: { kind?: "info" | "success" | "warning" | "error"; icon?: IconName; spin?: boolean; title?: ReactNode; pre?: boolean; live?: boolean; actions?: ReactNode; children?: ReactNode }) {
  const role = props.kind === "error" && props.live !== false ? "alert" : props.live ? "status" : undefined;
  return (
    <div className={`callout${props.kind ? ` callout-${props.kind}` : ""}`} role={role}>
      <Icon name={props.icon ?? CALLOUT_ICON[props.kind ?? "info"]!} className={props.spin ? "icon-spin" : ""} />
      {props.title && <p className="callout-title">{props.title}</p>}
      {props.children && <p className={`callout-body${props.pre ? " is-pre" : ""}`}>{props.children}</p>}
      {props.actions && <div className="callout-actions">{props.actions}</div>}
    </div>
  );
}

export function Badge({ kind, icon, spin, children }: { kind: "info" | "attention" | "success" | "danger" | "neutral" | "outline"; icon: IconName; spin?: boolean; children: ReactNode }) {
  return <span className={`badge badge-${kind}`}><Icon name={icon} className={spin ? "icon-spin" : ""} />{children}</span>;
}

export function Empty(props: { icon?: IconName; title: string; compact?: boolean; actions?: ReactNode; children?: ReactNode }) {
  return (
    <div className={`empty${props.compact ? " empty-compact" : ""}`}>
      {props.icon && <Icon name={props.icon} />}
      <p className="empty-title">{props.title}</p>
      {props.children && <p className="empty-body">{props.children}</p>}
      {props.actions && <div className="empty-actions">{props.actions}</div>}
    </div>
  );
}

/** A link to the GitHub issue a story was published as. */
export function IssueLink({ issue, short }: { issue: Pick<Story, "repo" | "number">; short?: boolean }) {
  return (
    <a className="ext-link" href={`https://github.com/${issue.repo}/issues/${issue.number}`} rel="noreferrer">
      <span className="mono">{short ? "" : issue.repo}#{issue.number}</span><Icon name="external" />
    </a>
  );
}
