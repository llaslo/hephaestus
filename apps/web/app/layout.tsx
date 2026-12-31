import type { ReactNode } from "react";
import Link from "next/link";
import { Inter, JetBrains_Mono } from "next/font/google";
import { decisionInbox } from "@hephaestus/core";
import "./globals.css";
import { signOutAction } from "./actions";
import { db } from "../lib/db";
import { currentUser } from "../lib/session";
import { BrandMark, Icon } from "./ui/icons";
import { FormWatch } from "./ui/live";
import { BOOT, NavLink, NavToggle, ThemeSwitch } from "./ui/shell";

// Downloaded when the app is built and served from the app itself: a browser never asks Google for them.
const inter = Inter({ subsets: ["latin"], display: "swap", variable: "--font-inter", axes: ["opsz"] });
const mono = JetBrains_Mono({ subsets: ["latin"], display: "swap", variable: "--font-jetbrains-mono" });

export const metadata = {
  title: "Hephaestus",
  description: "Agentic software factory",
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const user = await currentUser();
  const waiting = user ? (await decisionInbox(db)).filter((r) => r.ask.status === "open").length : 0;
  return (
    // The boot script adds attributes before React starts, which React must not report as a mismatch.
    <html lang="en" className={`${inter.variable} ${mono.variable}`} suppressHydrationWarning>
      <head>
        <meta name="color-scheme" content="light dark" />
        <script dangerouslySetInnerHTML={{ __html: BOOT }} />
      </head>
      <body>
        <FormWatch />
        {!user ? children : (
          <div className="shell">
            <a className="skip-link" href="#main">Skip to the page</a>
            <header className="header">
              <NavToggle />
              <Link className="brand" href="/decisions"><BrandMark /> Hephaestus</Link>
              <span className="header-spacer" />
              <div className="header-actions">
                <Link className="btn btn-sm" href="/briefs/new"><Icon name="plus" /><span className="btn-label">Submit a brief</span></Link>
                <ThemeSwitch />
              </div>
            </header>
            <aside className="sidebar" id="sidebar">
              <nav className="nav" aria-label="Main">
                <div className="nav-heading">Work</div>
                <NavLink href="/decisions" icon="decisions" label="Waiting on you" count={waiting} />
                <NavLink href="/briefs" icon="briefs" label="Briefs" />
                <NavLink href="/stories" icon="stories" label="Stories" />
                <NavLink href="/projects" icon="projects" label="Projects" />
                <div className="nav-heading">Factory</div>
                <NavLink href="/limits" icon="limits" label="Spending limits" />
                <NavLink href="/ledger" icon="ledger" label="Ledger" />
              </nav>
              <div className="user">
                <span className="avatar" aria-hidden="true" title={user.login}>{user.login.slice(0, 1)}</span>
                <span className="user-text">
                  <span className="user-name">{user.login}</span>
                  <span className="user-meta">Signed in with GitHub</span>
                </span>
                <form action={signOutAction}>
                  <button className="btn btn-ghost btn-icon btn-sm" aria-label={`Sign out ${user.login}`} title="Sign out"><Icon name="signout" /></button>
                </form>
              </div>
            </aside>
            <button className="nav-scrim" data-nav-close aria-label="Close the navigation" tabIndex={-1} />
            <main className="main" id="main">{children}</main>
          </div>
        )}
      </body>
    </html>
  );
}
