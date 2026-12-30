import { redirect } from "next/navigation";
import { currentUser } from "../../lib/session";
import { webEnv } from "../../lib/env";
import { BrandMark, GitHubMark } from "../ui/icons";
import { Callout } from "../ui/parts";
import { ThemeSwitch } from "../ui/shell";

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
    <div className="auth">
      <div className="auth-theme"><ThemeSwitch /></div>
      <main className="auth-card">
        <div className="auth-brand"><BrandMark /> Hephaestus</div>
        <h1 className="auth-title">Sign in</h1>
        <p className="auth-desc">Hephaestus uses your GitHub account. Only people on its allow-list can sign in.</p>
        {error && <Callout kind="error">{Object.hasOwn(ERRORS, error) ? ERRORS[error] : ERRORS.failed}</Callout>}
        {setUp ? <a className="btn btn-primary" href="/auth/login"><GitHubMark />Sign in with GitHub</a> : <Callout kind="error">{ERRORS.setup}</Callout>}
      </main>
    </div>
  );
}
