import { createHmac } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import type { Db } from "./db/client.js";
import { requests, storyDrafts, type Request, type StoryDraft } from "./db/schema.js";
import type { GateVerdict } from "./gates.js";
import { fingerprintSecrets, leakGate, redact } from "./gates/secrets.js";

export const MAX_REQUEST_CHARS = 20_000;

/** Names a key without revealing it, so a changed key is noticed instead of quietly matching nothing. */
const keyId = (key: string) => createHmac("sha256", key).update("hephaestus fingerprint key id").digest("hex").slice(0, 16);

/** Store a request for the workflow to pick up. Credentials and email addresses are removed first. */
export async function submitRequest(
  db: Db,
  input: { text: string; source: string; repo?: string },
  fingerprintKey: string | undefined,
): Promise<{ request: Request; removed: number }> {
  const text = input.text.trim();
  if (!text) throw new Error("the request is empty");
  if (text.length > MAX_REQUEST_CHARS) throw new Error(`the request is longer than ${MAX_REQUEST_CHARS} characters`);
  const { text: body, secrets } = redact(text);
  if (secrets.length && !fingerprintKey) {
    throw new Error("the request contains credentials or email addresses: remove them, or set HEPH_FINGERPRINT_KEY");
  }
  const [request] = await db
    .insert(requests)
    .values({
      body,
      source: input.source,
      repo: input.repo,
      ...(secrets.length && fingerprintKey
        ? { secretFingerprints: fingerprintSecrets(secrets, fingerprintKey), secretKeyId: keyId(fingerprintKey) }
        : {}),
    })
    .returning();
  if (!request) throw new Error("failed to store the request");
  return { request, removed: secrets.length };
}

/** The leak check for everything agents write about a request. Throws if it could not work. */
export function requestLeakCheck(request: Request, fingerprintKey: string | undefined): (output: string) => GateVerdict {
  const fingerprints = request.secretFingerprints;
  if (!fingerprints.length) return () => ({ gate: "secret-leak", passed: true, findings: [] });
  if (!fingerprintKey || keyId(fingerprintKey) !== request.secretKeyId) {
    throw new Error("HEPH_FINGERPRINT_KEY is missing or has changed since this request was submitted");
  }
  return (output) => leakGate(output, fingerprints, fingerprintKey);
}

export async function openRequests(db: Db, limit = 50): Promise<string[]> {
  const rows = await db.select({ id: requests.id }).from(requests).where(eq(requests.status, "open")).orderBy(asc(requests.createdAt)).limit(limit);
  return rows.map((r) => r.id);
}

/** The newest draft of one feature, or undefined before the first. */
export async function latestDraft(db: Db, runId: string, featureIndex: number): Promise<StoryDraft | undefined> {
  const drafts = await db
    .select()
    .from(storyDrafts)
    .where(and(eq(storyDrafts.workflowRunId, runId), eq(storyDrafts.featureIndex, featureIndex)))
    .orderBy(asc(storyDrafts.round));
  return drafts.at(-1);
}
