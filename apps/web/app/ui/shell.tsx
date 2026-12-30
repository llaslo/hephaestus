"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon, type IconName } from "./icons";

/** Runs before first paint, so the stored theme and navigation state never flash in late. */
export const BOOT = `(function(){try{var d=document.documentElement,t=localStorage.getItem("heph-theme"),n=localStorage.getItem("heph-nav");if(t==="light"||t==="dark")d.setAttribute("data-theme",t);d.setAttribute("data-nav",n==="collapsed"?"collapsed":"expanded")}catch(e){}})()`;

const store = (key: string, value: string | null) => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Private browsing: the choice lasts for this page only.
  }
};

export function NavLink({ href, icon, label, count = 0, exact }: { href: string; icon: IconName; label: string; count?: number; exact?: boolean }) {
  const pathname = usePathname();
  const active = exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
  return (
    <Link className="nav-item" href={href} aria-current={active ? "page" : undefined}>
      <Icon name={icon} />
      <span className="nav-label">{label}</span>
      {count > 0 && <span className="nav-count" aria-label={`${count} waiting`}>{count}</span>}
    </Link>
  );
}

const WIDE = "(min-width: 64rem)";

/** On a wide window it collapses the sidebar to icons, and remembers that. On a narrow one it opens the sidebar as a drawer. */
export function NavToggle() {
  const [expanded, setExpanded] = useState(true);
  const button = useRef<HTMLButtonElement>(null);
  const pathname = usePathname();
  const root = () => document.documentElement;

  const sync = () => setExpanded(matchMedia(WIDE).matches ? root().dataset.nav !== "collapsed" : root().hasAttribute("data-nav-open"));
  const closeDrawer = (refocus: boolean) => {
    if (!root().hasAttribute("data-nav-open")) return;
    root().removeAttribute("data-nav-open");
    sync();
    if (refocus) button.current?.focus();
  };

  useEffect(() => {
    sync();
    const media = matchMedia(WIDE);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeDrawer(true);
    const onClick = (e: MouseEvent) => (e.target as Element).closest?.("[data-nav-close]") && closeDrawer(false);
    media.addEventListener("change", sync);
    document.addEventListener("keydown", onKey);
    document.addEventListener("click", onClick);
    return () => {
      media.removeEventListener("change", sync);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("click", onClick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Following a link in the drawer closes it.
  useEffect(() => closeDrawer(false), [pathname]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = () => {
    if (matchMedia(WIDE).matches) {
      const next = root().dataset.nav === "collapsed" ? "expanded" : "collapsed";
      root().dataset.nav = next;
      store("heph-nav", next);
    } else if (root().hasAttribute("data-nav-open")) {
      closeDrawer(false);
      return;
    } else {
      root().setAttribute("data-nav-open", "");
      document.querySelector<HTMLElement>("#sidebar .nav-item")?.focus();
    }
    sync();
  };

  return (
    <button ref={button} type="button" className="btn btn-ghost btn-icon" aria-label="Navigation" aria-controls="sidebar" aria-expanded={expanded} onClick={toggle}>
      <Icon name="panel" className="icon-lg" />
    </button>
  );
}

const THEMES = [
  { value: "system", label: "Follow the system", icon: "monitor" },
  { value: "light", label: "Light", icon: "sun" },
  { value: "dark", label: "Dark", icon: "moon" },
] as const;
type Theme = (typeof THEMES)[number]["value"];

/** Until it has mounted nothing is marked as chosen here: the stylesheet marks the right one from the page's own attribute. */
export function ThemeSwitch() {
  const [choice, setChoice] = useState<Theme | null>(null);
  useEffect(() => {
    const t = document.documentElement.dataset.theme;
    setChoice(t === "light" || t === "dark" ? t : "system");
  }, []);
  const choose = (theme: Theme) => {
    if (theme === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
    store("heph-theme", theme === "system" ? null : theme);
    setChoice(theme);
  };
  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = THEMES[(THEMES.findIndex((t) => t.value === (choice ?? "system")) + step + THEMES.length) % THEMES.length]!;
    choose(next.value);
    e.currentTarget.querySelector<HTMLElement>(`[data-theme-value="${next.value}"]`)?.focus();
  };
  return (
    <div className="theme-switch" role="radiogroup" aria-label="Theme" onKeyDown={onKey}>
      {THEMES.map((t) => (
        <button
          key={t.value} type="button" role="radio" data-theme-value={t.value} aria-label={t.label} title={t.label}
          aria-checked={choice === null ? undefined : choice === t.value}
          tabIndex={choice === null || choice === t.value ? 0 : -1}
          onClick={() => choose(t.value)}
        >
          <Icon name={t.icon} />
        </button>
      ))}
    </div>
  );
}
