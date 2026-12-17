import { redirect } from "next/navigation";
import { currentUser } from "../../lib/session";
import { webEnv } from "../../lib/env";

export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  denied: "That GitHub account is not on the allow-list (HEPH_ALLOWED_GITHUB_USERS).",
  failed: "Sign-in did not complete. Try again.",
  setup: "Sign-in is not set up: GITHUB_APP_CLIENT_ID and GITHUB_APP_CLIENT_SECRET are missing.",
};

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  if (await currentUser()) redirect("/decisions");
  const { error } = await searchParams;
  const setUp = Boolean(webEnv().clientId && webEnv().clientSecret);
  return (
    <section className="narrow">
      <h1>Sign in</h1>
      <p className="muted">Hephaestus uses your GitHub account. Only people on its allow-list can sign in.</p>
      {error && <p className="error">{Object.hasOwn(ERRORS, error) ? ERRORS[error] : ERRORS.failed}</p>}
      {setUp ? <a className="button" href="/auth/login">Sign in with GitHub</a> : <p className="error">{ERRORS.setup}</p>}
    </section>
  );
}
