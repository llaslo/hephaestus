import type { ReactNode } from "react";
import Link from "next/link";
import "./globals.css";
import { signOutAction } from "./actions";
import { currentUser } from "../lib/session";

export const metadata = {
  title: "Hephaestus",
  description: "Agentic software factory",
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const user = await currentUser();
  return (
    <html lang="en">
      <body>
        <header className="top">
          <strong>Hephaestus</strong>
          {user && (
            <>
              <Link href="/briefs">Briefs</Link>
              <Link href="/stories">Stories</Link>
              <Link href="/decisions">Decisions</Link>
              <Link href="/">Ledger</Link>
              <span className="spacer" />
              <span className="muted">{user.login}</span>
              <form action={signOutAction}><button>Sign out</button></form>
            </>
          )}
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
