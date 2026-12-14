import { createHmac } from "node:crypto";
import type { GateVerdict } from "../gates.js";

export const REDACTED = "[REDACTED]";

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

const KEYWORD = "(?:password|passwd|pwd|api[_ -]?key|key|token|secret)";
const CREDENTIALS: RegExp[] = [
  // After an explicit ":" or "=", anything of 6+ characters with a digit or symbol.
  new RegExp(`(?<=${KEYWORD}["']?\\s*[:=]\\s*["']?)(?=[^\\s,;"']*[\\d!@#$%^&*_-])[^\\s,;"']{6,}`, "gi"),
  // After a space or "is", prose is common ("password self-service", "key 30-day limit"), so the
  // value needs a letter plus a digit or strong symbol, and must not read like "30-day".
  new RegExp(
    `(?<=\\b${KEYWORD}(?:\\s+is)?\\s+["']?)(?!\\d+-[a-z]+\\b)(?=[^\\s,;"']*[a-z])(?=[^\\s.,;"']*[\\d!@#$%^&*])[^\\s,;"']{6,}`,
    "gi",
  ),
  // Provider-style keys.
  /\b(?:sk|pk|rk|ghp|gho|ghs|ghu|xox[abprs])[-_][A-Za-z0-9_-]{10,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/g, // JWT
  /(?<=:\/\/[^\s:/@]+:)[^\s/@]+(?=@)/g, // password in a URL
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

export interface SecretOptions {
  /** Treat email addresses as logins. Right for intake briefs; wrong where code may need a contact address. */
  emails?: boolean;
}

export function findSecrets(text: string, { emails = true }: SecretOptions = {}): string[] {
  const found = new Set<string>();
  for (const pattern of emails ? [...CREDENTIALS, EMAIL] : CREDENTIALS) {
    for (const match of text.matchAll(pattern)) {
      const value = match[0].replace(/[.,;:?)\]}>]+$/, "");
      if (value && !REDACTED.startsWith(value)) found.add(value);
    }
  }
  return [...found];
}

/** Remove secrets before any agent, log or table sees the text. */
export function redact(text: string, options?: SecretOptions): { text: string; secrets: string[] } {
  const secrets = findSecrets(text, options);
  // Longest first, so a secret that contains another is not left half visible.
  const ordered = [...secrets].sort((a, b) => b.length - a.length);
  return { text: ordered.reduce((out, s) => out.replaceAll(s, REDACTED), text), secrets };
}

/** Identifies a removed secret without storing it. */
export interface SecretFingerprint {
  length: number;
  hmac: string;
}

/**
 * Keyed, because a plain hash of a short password can be guessed offline.
 * Keep the key out of the place the fingerprints are stored.
 */
export function fingerprintSecrets(secrets: readonly string[], key: string | Buffer): SecretFingerprint[] {
  return secrets.map((s) => ({ length: s.length, hmac: hmac(s, key) }));
}

function hmac(value: string, key: string | Buffer): string {
  return createHmac("sha256", key).update(value).digest("hex");
}

/** Fails when the output repeats a removed secret, even inside a longer string such as a URL. */
export function leakGate(output: string, fingerprints: readonly SecretFingerprint[], key: string | Buffer): GateVerdict {
  const byLength = new Map<number, Set<string>>();
  for (const f of fingerprints) byLength.set(f.length, (byLength.get(f.length) ?? new Set()).add(f.hmac));
  for (const [length, hashes] of byLength) {
    for (let i = 0; i + length <= output.length; i++) {
      if (hashes.has(hmac(output.slice(i, i + length), key))) {
        // Never say which secret or where: findings are stored and shown to the next attempt.
        return { gate: "secret-leak", passed: false, findings: ["output contains a redacted secret"] };
      }
    }
  }
  return { gate: "secret-leak", passed: true, findings: [] };
}
