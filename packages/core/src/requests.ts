import { createHmac } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import type { Db } from "./db/client.js";
import { projects, requests, storyDrafts, type BriefPath, type Request, type RequestWorkflow, type StoryDraft } from "./db/schema.js";
import type { GateVerdict } from "./gates.js";
import { fingerprintSecrets, leakGate, redact } from "./gates/secrets.js";

export const MAX_REQUEST_CHARS = 20_000;

/** The text cannot be accepted as it is. The message is for the person who submitted it. */
export class RequestError extends Error {
  override readonly name = "RequestError";
}

/** Names a key without revealing it, so a changed key is noticed instead of quietly matching nothing. */
const keyId = (key: string) => createHmac("sha256", key).update("hephaestus fingerprint key id").digest("hex").slice(0, 16);

/**
 * Store a request for its workflow to pick up. Credentials and email addresses are removed first.
 * `workflow: "intake"` is for a brief; the default takes one request straight to stories.
 * `path: "epic"` is for a brief small enough to be one epic: it gets no PRD.
 */
export async function submitRequest(
  db: Db,
  input: { text: string; source: string; repo?: string; workflow?: RequestWorkflow; path?: BriefPath; userId?: string; projectId?: string },
  fingerprintKey: string | undefined,
): Promise<{ request: Request; removed: number }> {
  const text = input.text.trim();
  if (!text) throw new RequestError("the request is empty");
  if (input.path && input.workflow !== "intake") throw new RequestError("only a brief has a path");
  if (text.length > MAX_REQUEST_CHARS) throw new RequestError(`the request is longer than ${MAX_REQUEST_CHARS} characters`);
  const { text: body, secrets } = redact(text);
  if (secrets.length && !fingerprintKey) {
    throw new RequestError("the request contains credentials or email addresses: remove them, or set HEPH_FINGERPRINT_KEY");
  }
  // Without a project named, it goes to the first one: with one project, nobody has to choose.
  const projectId = input.projectId ?? (await db.select({ id: projects.id }).from(projects).orderBy(asc(projects.createdAt), asc(projects.id)).limit(1))[0]?.id;
  const [request] = await db
    .insert(requests)
    .values({
      body,
      projectId,
      source: input.source,
      repo: input.repo,
      workflow: input.workflow ?? "refine",
      path: input.path,
      submittedByUserId: input.userId,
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

/** Requests a worker should look at, oldest first, each with the workflow it belongs to. */
export async function openRequests(db: Db, limit = 50): Promise<{ id: string; workflow: RequestWorkflow }[]> {
  return db.select({ id: requests.id, workflow: requests.workflow }).from(requests).where(eq(requests.status, "open")).orderBy(asc(requests.createdAt)).limit(limit);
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
