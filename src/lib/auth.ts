import {
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type {
  AuthUser,
  D1AuthChallengeRow,
  D1UserPasskeyRow,
  D1UserRow,
  D1UserSessionRow,
  PasskeySummary,
} from "../types.ts";
import { ensureSchema } from "./api.ts";

export const SESSION_COOKIE_NAME = "cx_session";
const RP_NAME = "Connexions";
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

let devFallbackSecret: string | null = null;

export const bytesToBase64Url = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
};

export const base64UrlToBytes = (value: string): Uint8Array<ArrayBuffer> => {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padding = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  const binary = atob(normalized + padding);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

const sha256Hex = async (input: string): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
};

const getEncryptionKey = async (secretSource?: string): Promise<CryptoKey> => {
  let rawSecret = secretSource?.trim();
  if (!rawSecret) {
    if (!devFallbackSecret) {
      const randomBytes = crypto.getRandomValues(new Uint8Array(32));
      devFallbackSecret = bytesToBase64Url(randomBytes);
      console.warn(
        "[auth] SESSION_SECRET is not set; using ephemeral in-memory encryption key for development.",
      );
    }
    rawSecret = devFallbackSecret;
  }

  const keyMaterial = await crypto.subtle.digest("SHA-256", encoder.encode(rawSecret));
  return crypto.subtle.importKey("raw", keyMaterial, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
};

export const encryptSecret = async (plaintext: string, secretSource?: string): Promise<string> => {
  const key = await getEncryptionKey(secretSource);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(plaintext)),
  );
  return `v1.${bytesToBase64Url(iv)}.${bytesToBase64Url(ciphertext)}`;
};

export const decryptSecret = async (encoded: string, secretSource?: string): Promise<string> => {
  const parts = encoded.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") {
    throw new Error("Unsupported encrypted secret format.");
  }
  const key = await getEncryptionKey(secretSource);
  const iv = base64UrlToBytes(parts[1]);
  const ciphertext = base64UrlToBytes(parts[2]);
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  return decoder.decode(plaintext);
};

export const parseCookies = (cookieHeader: string | null): Map<string, string> => {
  const map = new Map<string, string>();
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key) {
      map.set(key, val);
    }
  }
  return map;
};

const isHttpsRequest = (request: Request): boolean => {
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  if (forwardedProto) return forwardedProto === "https";
  const origin = request.headers.get("origin");
  if (origin?.startsWith("https://")) return true;
  return new URL(request.url).protocol === "https:";
};

export const deriveRpConfig = (request: Request): { rpID: string; expectedOrigin: string } => {
  const url = new URL(request.url);
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = forwardedHost || request.headers.get("host") || url.host;
  const proto = isHttpsRequest(request) ? "https" : "http";
  const fallbackOrigin = `${proto}://${host}`;

  const originHeader = request.headers.get("origin");
  if (originHeader) {
    try {
      const originUrl = new URL(originHeader);
      if (originUrl.host === host) {
        return { rpID: originUrl.hostname, expectedOrigin: originUrl.origin };
      }
    } catch {
      // Ignore malformed Origin header and fall back to request URL host.
    }
  }

  const parsedFallback = new URL(fallbackOrigin);
  return { rpID: parsedFallback.hostname, expectedOrigin: parsedFallback.origin };
};

export const assertSameOrigin = (request: Request): boolean => {
  const url = new URL(request.url);
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const expectedHost = forwardedHost || request.headers.get("host") || url.host;

  const origin = request.headers.get("origin");
  if (origin) {
    try {
      const originUrl = new URL(origin);
      return originUrl.host === expectedHost;
    } catch {
      return false;
    }
  }

  const secFetchSite = request.headers.get("sec-fetch-site");
  if (secFetchSite === "same-origin") return true;

  return request.headers.get("x-requested-with") === "fetch";
};

export const buildSessionCookie = (token: string, request: Request, clear = false): string => {
  const secure = isHttpsRequest(request);
  const maxAge = clear ? 0 : SESSION_TTL_SECONDS;
  const value = clear ? "" : token;
  if (secure) {
    return `${SESSION_COOKIE_NAME}=${value}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${maxAge}`;
  }
  return `${SESSION_COOKIE_NAME}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
};

const createSession = async (db: D1Database, userId: string): Promise<string> => {
  const rawToken = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash = await sha256Hex(rawToken);
  const now = new Date();
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();

  await db
    .prepare(
      "INSERT OR REPLACE INTO user_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
    )
    .bind(tokenHash, userId, createdAt, expiresAt)
    .run();

  return rawToken;
};

export const deleteSessionFromRequest = async (db: D1Database, request: Request): Promise<void> => {
  await ensureSchema(db);
  const cookies = parseCookies(request.headers.get("cookie"));
  const rawToken = cookies.get(SESSION_COOKIE_NAME);
  if (!rawToken) return;
  const tokenHash = await sha256Hex(rawToken);
  await db.prepare("DELETE FROM user_sessions WHERE token_hash = ?").bind(tokenHash).run();
};

export const getAuthenticatedUser = async (
  db: D1Database,
  request: Request,
): Promise<D1UserRow | null> => {
  await ensureSchema(db);
  const cookies = parseCookies(request.headers.get("cookie"));
  const rawToken = cookies.get(SESSION_COOKIE_NAME);
  if (!rawToken) return null;

  const tokenHash = await sha256Hex(rawToken);
  const sessionRes = await db
    .prepare("SELECT * FROM user_sessions WHERE token_hash = ?")
    .bind(tokenHash)
    .run<D1UserSessionRow>();

  const session = sessionRes.results[0];
  if (!session) return null;

  const nowIso = new Date().toISOString();
  if (session.expires_at <= nowIso) {
    await db.prepare("DELETE FROM user_sessions WHERE token_hash = ?").bind(tokenHash).run();
    return null;
  }

  const userRes = await db
    .prepare("SELECT * FROM users WHERE id = ?")
    .bind(session.user_id)
    .run<D1UserRow>();
  return userRes.results[0] ?? null;
};

export const buildAuthUser = async (db: D1Database, userRow: D1UserRow): Promise<AuthUser> => {
  const passkeysRes = await db
    .prepare("SELECT * FROM user_passkeys WHERE user_id = ?")
    .bind(userRow.id)
    .run<D1UserPasskeyRow>();

  const passkeys: PasskeySummary[] = passkeysRes.results.map((pk) => ({
    credentialId: pk.credential_id,
    label: pk.label,
    deviceType: pk.device_type,
    backedUp: pk.backed_up === 1,
    createdAt: pk.created_at,
    lastUsedAt: pk.last_used_at,
  }));

  return {
    id: userRow.id,
    handle: userRow.handle,
    createdAt: userRow.created_at,
    passkeys,
    externalSync: {
      status: userRow.ext_status,
      externalUserId: userRow.ext_user_id,
      verifiedAt: userRow.ext_verified_at,
    },
  };
};

const extractChallengeFromClientData = (clientDataJSON: string): string => {
  const decoded = decoder.decode(base64UrlToBytes(clientDataJSON));
  const parsed = JSON.parse(decoded) as { challenge?: unknown };
  if (typeof parsed.challenge !== "string" || parsed.challenge.length === 0) {
    throw new Error("Missing WebAuthn challenge in clientDataJSON.");
  }
  return parsed.challenge;
};

const sanitizeHandle = (raw?: string): string => {
  const trimmed = (raw ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
  return trimmed.length > 0 ? trimmed : "Player";
};

const sanitizeLabel = (raw?: string): string => {
  const trimmed = (raw ?? "").trim().replace(/\s+/g, " ").slice(0, 48);
  return trimmed.length > 0 ? trimmed : "Passkey";
};

const consumeChallenge = async (
  db: D1Database,
  challenge: string,
  expectedKind: "register" | "login",
): Promise<D1AuthChallengeRow> => {
  const res = await db
    .prepare("SELECT * FROM auth_challenges WHERE challenge = ?")
    .bind(challenge)
    .run<D1AuthChallengeRow>();

  const row = res.results[0];
  await db.prepare("DELETE FROM auth_challenges WHERE challenge = ?").bind(challenge).run();

  if (!row || row.kind !== expectedKind) {
    throw new Error("Invalid or already used authentication challenge.");
  }
  if (row.expires_at <= new Date().toISOString()) {
    throw new Error("Authentication challenge has expired. Please try again.");
  }
  return row;
};

export const createRegistrationChallenge = async (
  db: D1Database,
  request: Request,
  options: { currentUser: D1UserRow | null; handle?: string },
): Promise<PublicKeyCredentialCreationOptionsJSON> => {
  await ensureSchema(db);
  const { rpID } = deriveRpConfig(request);
  const now = new Date();
  await db
    .prepare("DELETE FROM auth_challenges WHERE expires_at <= ?")
    .bind(now.toISOString())
    .run();

  const userId = options.currentUser?.id ?? crypto.randomUUID();
  const handle = options.currentUser?.handle ?? sanitizeHandle(options.handle);

  const excludeCredentials: { id: string; transports?: AuthenticatorTransport[] }[] = [];
  if (options.currentUser) {
    const existingRes = await db
      .prepare("SELECT * FROM user_passkeys WHERE user_id = ?")
      .bind(options.currentUser.id)
      .run<D1UserPasskeyRow>();
    for (const pk of existingRes.results) {
      let transports: AuthenticatorTransport[] | undefined;
      try {
        const parsed = JSON.parse(pk.transports) as AuthenticatorTransport[];
        if (Array.isArray(parsed) && parsed.length > 0) transports = parsed;
      } catch {
        // Ignore malformed transports JSON.
      }
      excludeCredentials.push({ id: pk.credential_id, transports });
    }
  }

  const registrationOptions = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID,
    userName: handle,
    userDisplayName: handle,
    userID: encoder.encode(userId),
    attestationType: "none",
    excludeCredentials,
    authenticatorSelection: {
      residentKey: "required",
      userVerification: "preferred",
    },
  });

  const expiresAt = new Date(now.getTime() + CHALLENGE_TTL_MS).toISOString();
  await db
    .prepare(
      "INSERT OR REPLACE INTO auth_challenges (challenge, kind, user_id, handle, expires_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(registrationOptions.challenge, "register", userId, handle, expiresAt)
    .run();

  return registrationOptions;
};

export const verifyRegistrationAndCreateSession = async (
  db: D1Database,
  request: Request,
  input: {
    response: RegistrationResponseJSON;
    label?: string;
    currentUser: D1UserRow | null;
  },
): Promise<{ user: AuthUser; sessionToken: string | null }> => {
  await ensureSchema(db);
  const { rpID, expectedOrigin } = deriveRpConfig(request);
  const challengeStr = extractChallengeFromClientData(input.response.response.clientDataJSON);
  const storedChallenge = await consumeChallenge(db, challengeStr, "register");

  const verification = await verifyRegistrationResponse({
    response: input.response,
    expectedChallenge: storedChallenge.challenge,
    expectedOrigin,
    expectedRPID: rpID,
    requireUserVerification: false,
  });

  if (!verification.verified || !verification.registrationInfo) {
    throw new Error("Passkey registration could not be verified.");
  }

  const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
  const nowIso = new Date().toISOString();
  const userId = input.currentUser?.id ?? storedChallenge.user_id ?? crypto.randomUUID();
  const handle = input.currentUser?.handle ?? sanitizeHandle(storedChallenge.handle ?? undefined);

  let userRow = input.currentUser;
  if (!userRow) {
    await db
      .prepare(
        "INSERT OR REPLACE INTO users (id, handle, ext_token_enc, ext_user_id, ext_status, ext_verified_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(userId, handle, null, null, "disconnected", null, nowIso)
      .run();

    const fetched = await db
      .prepare("SELECT * FROM users WHERE id = ?")
      .bind(userId)
      .run<D1UserRow>();
    userRow = fetched.results[0] ?? {
      id: userId,
      handle,
      ext_token_enc: null,
      ext_user_id: null,
      ext_status: "disconnected",
      ext_verified_at: null,
      created_at: nowIso,
    };
  }

  const transportsJson = JSON.stringify(credential.transports ?? []);
  const publicKeyB64 = bytesToBase64Url(credential.publicKey);
  const label = sanitizeLabel(input.label);

  await db
    .prepare(
      "INSERT OR REPLACE INTO user_passkeys (credential_id, user_id, public_key, counter, transports, device_type, backed_up, label, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      credential.id,
      userRow.id,
      publicKeyB64,
      credential.counter,
      transportsJson,
      credentialDeviceType,
      credentialBackedUp ? 1 : 0,
      label,
      nowIso,
      nowIso,
    )
    .run();

  const sessionToken = input.currentUser ? null : await createSession(db, userRow.id);
  const user = await buildAuthUser(db, userRow);
  return { user, sessionToken };
};

export const createLoginChallenge = async (
  db: D1Database,
  request: Request,
): Promise<PublicKeyCredentialRequestOptionsJSON> => {
  await ensureSchema(db);
  const { rpID } = deriveRpConfig(request);
  const now = new Date();
  await db
    .prepare("DELETE FROM auth_challenges WHERE expires_at <= ?")
    .bind(now.toISOString())
    .run();

  const authOptions = await generateAuthenticationOptions({
    rpID,
    userVerification: "preferred",
  });

  const expiresAt = new Date(now.getTime() + CHALLENGE_TTL_MS).toISOString();
  await db
    .prepare(
      "INSERT OR REPLACE INTO auth_challenges (challenge, kind, user_id, handle, expires_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(authOptions.challenge, "login", null, null, expiresAt)
    .run();

  return authOptions;
};

export const verifyLoginAndCreateSession = async (
  db: D1Database,
  request: Request,
  input: { response: AuthenticationResponseJSON },
): Promise<{ user: AuthUser; sessionToken: string }> => {
  await ensureSchema(db);
  const { rpID, expectedOrigin } = deriveRpConfig(request);
  const challengeStr = extractChallengeFromClientData(input.response.response.clientDataJSON);
  const storedChallenge = await consumeChallenge(db, challengeStr, "login");

  const passkeyRes = await db
    .prepare("SELECT * FROM user_passkeys WHERE credential_id = ?")
    .bind(input.response.id)
    .run<D1UserPasskeyRow>();
  const passkey = passkeyRes.results[0];
  if (!passkey) {
    throw new Error("No account matches this passkey.");
  }

  let transports: AuthenticatorTransport[] | undefined;
  try {
    const parsed = JSON.parse(passkey.transports) as AuthenticatorTransport[];
    if (Array.isArray(parsed) && parsed.length > 0) transports = parsed;
  } catch {
    // Ignore malformed transports JSON.
  }

  const verification = await verifyAuthenticationResponse({
    response: input.response,
    expectedChallenge: storedChallenge.challenge,
    expectedOrigin,
    expectedRPID: rpID,
    requireUserVerification: false,
    credential: {
      id: passkey.credential_id,
      publicKey: base64UrlToBytes(passkey.public_key),
      counter: passkey.counter,
      transports,
    },
  });

  if (!verification.verified) {
    throw new Error("Passkey sign-in could not be verified.");
  }

  const nowIso = new Date().toISOString();
  await db
    .prepare(
      "UPDATE user_passkeys SET counter = ?, backed_up = ?, last_used_at = ? WHERE credential_id = ?",
    )
    .bind(
      verification.authenticationInfo.newCounter,
      verification.authenticationInfo.credentialBackedUp ? 1 : 0,
      nowIso,
      passkey.credential_id,
    )
    .run();

  const userRes = await db
    .prepare("SELECT * FROM users WHERE id = ?")
    .bind(passkey.user_id)
    .run<D1UserRow>();
  const userRow = userRes.results[0];
  if (!userRow) {
    throw new Error("Account record not found.");
  }

  const sessionToken = await createSession(db, userRow.id);
  const user = await buildAuthUser(db, userRow);
  return { user, sessionToken };
};

export const deleteUserPasskey = async (
  db: D1Database,
  userId: string,
  credentialId: string,
): Promise<void> => {
  await ensureSchema(db);
  const existing = await db
    .prepare("SELECT * FROM user_passkeys WHERE user_id = ?")
    .bind(userId)
    .run<D1UserPasskeyRow>();

  if (existing.results.length <= 1) {
    throw new Error("Cannot remove your only passkey. Add another passkey first.");
  }

  const ownsKey = existing.results.some((pk) => pk.credential_id === credentialId);
  if (!ownsKey) {
    throw new Error("Passkey not found on this account.");
  }

  await db
    .prepare("DELETE FROM user_passkeys WHERE credential_id = ? AND user_id = ?")
    .bind(credentialId, userId)
    .run();
};
