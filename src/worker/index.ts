import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import {
  archiveTargetDate,
  ensureSchema,
  fetchOrInsertConnections,
  fetchOrInsertConnections3x3,
  fetchOrInsertConnectionsBot,
  fetchOrInsertConnectionsBotBranch,
  fetchOrInsertFourByThree,
  fetchOrInsertWordle,
  fetchOrInsertWordleInOne,
  puzzleIterator,
  syncDailySchedule,
} from "../lib/api.ts";
import {
  assertSameOrigin,
  buildAuthUser,
  buildSessionCookie,
  createLoginChallenge,
  createRegistrationChallenge,
  decryptSecret,
  deleteSessionFromRequest,
  deleteUserPasskey,
  encryptSecret,
  getAuthenticatedUser,
  verifyLoginAndCreateSession,
  verifyRegistrationAndCreateSession,
} from "../lib/auth.ts";
import {
  isValidGameId,
  isValidPlayRecord,
  mergePlayRecords,
  playRecordEqual,
  rowToPlayRecord,
} from "../lib/play-merge.ts";
import {
  extractUpstreamToken,
  fetchUpstreamConnectionsPlay,
  fetchUpstreamWordlePlay,
  pushUpstreamConnectionsPlay,
  pushUpstreamWordlePlay,
  verifyUpstreamToken,
} from "../lib/upstream-sync.ts";
import type {
  ArchiveTarget,
  AuthSessionResponse,
  ConnectionsPlayState,
  D1UserPlayRow,
  D1UserRow,
  ExternalSyncState,
  PlayRecord,
  PlaySyncResponse,
  SinglePlaySyncResponse,
  SyncRequestBody,
  SyncResponse,
  SyncResultItem,
  WordlePlayState,
} from "../types.ts";

type WorkerEnv = Env & {
  SYNC_TOKEN?: string;
  SESSION_SECRET?: string;
};

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Max-Age": "86400",
};

const VALID_ARCHIVE_TARGETS = new Set<ArchiveTarget>([
  "connections",
  "wordle",
  "four-by-three",
  "connections-3x3",
  "wordle-in-one",
  "connections-bot",
]);

const handleOptions = (methods: string): Response =>
  new Response(null, {
    status: 204,
    headers: {
      ...CORS_HEADERS,
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Allow-Methods": methods,
    },
  });

const withCors = (response: Response): Response => {
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", CORS_HEADERS["Access-Control-Allow-Origin"]);
  headers.set("Access-Control-Max-Age", CORS_HEADERS["Access-Control-Max-Age"]);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};

const jsonPrivate = (
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response => {
  const headers = new Headers({
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  return Response.json(body, { status, headers });
};

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SOLVED_KEY_RE = /^$|^([0-3](;[0-3]){0,2})$/;

const invalidDateResponse = (date: string): Response =>
  withCors(
    Response.json(
      {
        message: `Invalid date format: ${date}`,
        error: "Expected YYYY-MM-DD",
      },
      { status: 400 },
    ),
  );

const isAuthorizedForSync = (request: Request, env: WorkerEnv): boolean => {
  const token = env.SYNC_TOKEN?.trim();
  if (!token) return true;
  const auth = request.headers.get("Authorization") ?? "";
  return auth === `Bearer ${token}`;
};

const upsertUserPlay = async (
  db: D1Database,
  userId: string,
  play: PlayRecord,
  updatedAt = new Date().toISOString(),
): Promise<void> => {
  await db
    .prepare(
      "INSERT OR REPLACE INTO user_plays (user_id, game_id, print_date, status, won, attempts, score, max_score, started_at, completed_at, state_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      userId,
      play.game_id,
      play.print_date,
      play.status,
      play.won ? 1 : 0,
      play.attempts,
      play.score,
      play.max_score,
      play.started_at,
      play.completed_at,
      JSON.stringify(play.state),
      updatedAt,
    )
    .run();
};

const markExternalExpired = async (db: D1Database, userId: string): Promise<void> => {
  await db.prepare("UPDATE users SET ext_status = ? WHERE id = ?").bind("expired", userId).run();
};

const persistRefreshedExternalToken = async (
  db: D1Database,
  userId: string,
  refreshedToken: string | undefined,
  sessionSecret: string | undefined,
): Promise<void> => {
  if (!refreshedToken) return;
  try {
    const encrypted = await encryptSecret(refreshedToken, sessionSecret);
    await db
      .prepare("UPDATE users SET ext_token_enc = ? WHERE id = ?")
      .bind(encrypted, userId)
      .run();
  } catch {
    // Non-fatal: existing stored token remains valid until next rotation.
  }
};

const getDecryptedExternalToken = async (
  user: D1UserRow,
  env: WorkerEnv,
): Promise<string | null> => {
  if (user.ext_status !== "connected" || !user.ext_token_enc) return null;
  try {
    return await decryptSecret(user.ext_token_enc, env.SESSION_SECRET);
  } catch {
    return null;
  }
};

const handleAuthRoutes = async (
  request: Request,
  env: WorkerEnv,
  pathname: string,
): Promise<Response | null> => {
  if (pathname === "/auth/me" && request.method === "GET") {
    const userRow = await getAuthenticatedUser(env.DB, request);
    const body: AuthSessionResponse = userRow
      ? { authenticated: true, user: await buildAuthUser(env.DB, userRow) }
      : { authenticated: false, user: null };
    return jsonPrivate(body);
  }

  if (pathname.startsWith("/auth/")) {
    if (!assertSameOrigin(request)) {
      return jsonPrivate({ error: "Cross-origin request blocked." }, 403);
    }
  }

  if (pathname === "/auth/register/options" && request.method === "POST") {
    try {
      const currentUser = await getAuthenticatedUser(env.DB, request);
      const body = (await request.json().catch(() => ({}))) as { handle?: string };
      const options = await createRegistrationChallenge(env.DB, request, {
        currentUser,
        handle: typeof body.handle === "string" ? body.handle : undefined,
      });
      return jsonPrivate(options);
    } catch (err) {
      return jsonPrivate(
        { error: err instanceof Error ? err.message : "Failed to start passkey registration." },
        400,
      );
    }
  }

  if (pathname === "/auth/register/verify" && request.method === "POST") {
    try {
      const currentUser = await getAuthenticatedUser(env.DB, request);
      const body = (await request.json()) as {
        response?: RegistrationResponseJSON;
        label?: string;
      };
      if (!body.response) {
        return jsonPrivate({ error: "Missing passkey registration response." }, 400);
      }

      const { user, sessionToken } = await verifyRegistrationAndCreateSession(env.DB, request, {
        response: body.response,
        label: typeof body.label === "string" ? body.label : undefined,
        currentUser,
      });

      const headers: Record<string, string> = {};
      if (sessionToken) {
        headers["Set-Cookie"] = buildSessionCookie(sessionToken, request);
      }
      return jsonPrivate({ authenticated: true, user } satisfies AuthSessionResponse, 200, headers);
    } catch (err) {
      return jsonPrivate(
        { error: err instanceof Error ? err.message : "Passkey registration failed." },
        400,
      );
    }
  }

  if (pathname === "/auth/login/options" && request.method === "POST") {
    try {
      const options = await createLoginChallenge(env.DB, request);
      return jsonPrivate(options);
    } catch (err) {
      return jsonPrivate(
        { error: err instanceof Error ? err.message : "Failed to start passkey sign-in." },
        400,
      );
    }
  }

  if (pathname === "/auth/login/verify" && request.method === "POST") {
    try {
      const body = (await request.json()) as { response?: AuthenticationResponseJSON };
      if (!body.response) {
        return jsonPrivate({ error: "Missing passkey assertion response." }, 400);
      }
      const { user, sessionToken } = await verifyLoginAndCreateSession(env.DB, request, {
        response: body.response,
      });
      return jsonPrivate({ authenticated: true, user } satisfies AuthSessionResponse, 200, {
        "Set-Cookie": buildSessionCookie(sessionToken, request),
      });
    } catch (err) {
      return jsonPrivate(
        { error: err instanceof Error ? err.message : "Passkey sign-in failed." },
        401,
      );
    }
  }

  if (pathname === "/auth/logout" && request.method === "POST") {
    await deleteSessionFromRequest(env.DB, request);
    return jsonPrivate({ authenticated: false, user: null } satisfies AuthSessionResponse, 200, {
      "Set-Cookie": buildSessionCookie("", request, true),
    });
  }

  const passkeyDeleteMatch = pathname.match(/^\/auth\/passkeys\/([^/]+)$/);
  if (passkeyDeleteMatch && request.method === "DELETE") {
    const userRow = await getAuthenticatedUser(env.DB, request);
    if (!userRow) {
      return jsonPrivate({ error: "Unauthorized" }, 401);
    }
    try {
      const credentialId = decodeURIComponent(passkeyDeleteMatch[1]);
      await deleteUserPasskey(env.DB, userRow.id, credentialId);
      const user = await buildAuthUser(env.DB, userRow);
      return jsonPrivate({ authenticated: true, user } satisfies AuthSessionResponse);
    } catch (err) {
      return jsonPrivate(
        { error: err instanceof Error ? err.message : "Could not remove passkey." },
        400,
      );
    }
  }

  return null;
};

const handleUserRoutes = async (
  request: Request,
  env: WorkerEnv,
  pathname: string,
): Promise<Response | null> => {
  if (!pathname.startsWith("/user/")) return null;

  if (request.method !== "GET" && !assertSameOrigin(request)) {
    return jsonPrivate({ error: "Cross-origin request blocked." }, 403);
  }

  await ensureSchema(env.DB);
  const userRow = await getAuthenticatedUser(env.DB, request);
  if (!userRow) {
    return jsonPrivate({ error: "Unauthorized" }, 401);
  }

  if (pathname === "/user/external-sync") {
    if (request.method === "PUT") {
      let body: { token?: unknown };
      try {
        body = (await request.json()) as { token?: unknown };
      } catch {
        return jsonPrivate({ error: "Invalid JSON body." }, 400);
      }
      if (typeof body.token !== "string") {
        return jsonPrivate({ error: "Provide a session token string." }, 400);
      }

      const extracted = extractUpstreamToken(body.token);
      if (!extracted) {
        return jsonPrivate(
          { error: "Could not find a valid session token in the value you pasted." },
          400,
        );
      }

      const verification = await verifyUpstreamToken(extracted);
      if (!verification.valid) {
        return jsonPrivate(
          { error: verification.error ?? "Session token verification failed." },
          400,
        );
      }

      const tokenToStore = verification.refreshedToken ?? extracted;
      const encrypted = await encryptSecret(tokenToStore, env.SESSION_SECRET);
      const verifiedAt = new Date().toISOString();
      await env.DB.prepare(
        "UPDATE users SET ext_token_enc = ?, ext_user_id = ?, ext_status = ?, ext_verified_at = ? WHERE id = ?",
      )
        .bind(encrypted, verification.externalUserId, "connected", verifiedAt, userRow.id)
        .run();

      const updatedRow: D1UserRow = {
        ...userRow,
        ext_token_enc: encrypted,
        ext_user_id: verification.externalUserId,
        ext_status: "connected",
        ext_verified_at: verifiedAt,
      };
      return jsonPrivate({
        authenticated: true,
        user: await buildAuthUser(env.DB, updatedRow),
      } satisfies AuthSessionResponse);
    }

    if (request.method === "DELETE") {
      await env.DB.prepare(
        "UPDATE users SET ext_token_enc = ?, ext_user_id = ?, ext_status = ?, ext_verified_at = ? WHERE id = ?",
      )
        .bind(null, null, "disconnected", null, userRow.id)
        .run();

      const updatedRow: D1UserRow = {
        ...userRow,
        ext_token_enc: null,
        ext_user_id: null,
        ext_status: "disconnected",
        ext_verified_at: null,
      };
      return jsonPrivate({
        authenticated: true,
        user: await buildAuthUser(env.DB, updatedRow),
      } satisfies AuthSessionResponse);
    }
  }

  if (pathname === "/user/plays/sync" && request.method === "POST") {
    let body: { plays?: unknown };
    try {
      body = (await request.json()) as { plays?: unknown };
    } catch {
      return jsonPrivate({ error: "Invalid JSON body." }, 400);
    }
    if (!Array.isArray(body.plays) || body.plays.length > 5000) {
      return jsonPrivate({ error: "Expected plays array (max 5000 entries)." }, 400);
    }

    const incomingPlays: PlayRecord[] = [];
    for (const candidate of body.plays) {
      if (isValidPlayRecord(candidate)) {
        incomingPlays.push(candidate);
      }
    }

    const existingRes = await env.DB.prepare("SELECT * FROM user_plays WHERE user_id = ?")
      .bind(userRow.id)
      .run<D1UserPlayRow>();

    const mergedMap = new Map<string, PlayRecord>();
    const existingMap = new Map<string, PlayRecord>();

    for (const row of existingRes.results) {
      const record = rowToPlayRecord(row);
      const key = `${record.game_id}:${record.print_date}`;
      mergedMap.set(key, record);
      existingMap.set(key, record);
    }

    const nowIso = new Date().toISOString();
    let mergedCount = 0;

    for (const clientPlay of incomingPlays) {
      const key = `${clientPlay.game_id}:${clientPlay.print_date}`;
      const existing = mergedMap.get(key);
      const winner = existing ? mergePlayRecords(clientPlay, existing) : clientPlay;
      mergedMap.set(key, winner);
      if (!existing || !playRecordEqual(existing, winner)) {
        await upsertUserPlay(env.DB, userRow.id, winner, nowIso);
        mergedCount += 1;
      }
    }

    const responseBody: PlaySyncResponse = {
      plays: [...mergedMap.values()],
      mergedCount,
    };
    return jsonPrivate(responseBody);
  }

  const singlePlayMatch = pathname.match(/^\/user\/plays\/([^/]+)\/([^/]+)$/);
  if (singlePlayMatch) {
    const gameId = decodeURIComponent(singlePlayMatch[1]);
    const date = decodeURIComponent(singlePlayMatch[2]);
    if (!isValidGameId(gameId)) {
      return jsonPrivate({ error: `Unknown game_id: ${gameId}` }, 400);
    }
    if (!ISO_DATE_RE.test(date)) {
      return jsonPrivate({ error: `Invalid date format: ${date}` }, 400);
    }

    if (request.method === "GET") {
      const existingRes = await env.DB.prepare(
        "SELECT * FROM user_plays WHERE user_id = ? AND game_id = ? AND print_date = ?",
      )
        .bind(userRow.id, gameId, date)
        .run<D1UserPlayRow>();

      let play: PlayRecord | null = existingRes.results[0]
        ? rowToPlayRecord(existingRes.results[0])
        : null;
      let externalSynced = false;
      let externalStatus: ExternalSyncState = userRow.ext_status;

      if (gameId === "daily-wordle" || gameId === "daily-connections") {
        const extToken = await getDecryptedExternalToken(userRow, env);
        if (extToken) {
          try {
            if (gameId === "daily-wordle") {
              const puzzle = await fetchOrInsertWordle(env.DB, date);
              const pulled = await fetchUpstreamWordlePlay(extToken, puzzle);
              if (pulled.authExpired) {
                await markExternalExpired(env.DB, userRow.id);
                externalStatus = "expired";
              } else {
                await persistRefreshedExternalToken(
                  env.DB,
                  userRow.id,
                  pulled.refreshedToken,
                  env.SESSION_SECRET,
                );
                externalSynced = true;
                if (pulled.play) {
                  const merged = play ? mergePlayRecords(play, pulled.play) : pulled.play;
                  if (!play || !playRecordEqual(play, merged)) {
                    await upsertUserPlay(env.DB, userRow.id, merged);
                  }
                  play = merged;
                }
              }
            } else {
              const puzzle = await fetchOrInsertConnections(env.DB, date);
              const pulled = await fetchUpstreamConnectionsPlay(extToken, puzzle);
              if (pulled.authExpired) {
                await markExternalExpired(env.DB, userRow.id);
                externalStatus = "expired";
              } else {
                await persistRefreshedExternalToken(
                  env.DB,
                  userRow.id,
                  pulled.refreshedToken,
                  env.SESSION_SECRET,
                );
                externalSynced = true;
                if (pulled.play) {
                  const merged = play ? mergePlayRecords(play, pulled.play) : pulled.play;
                  if (!play || !playRecordEqual(play, merged)) {
                    await upsertUserPlay(env.DB, userRow.id, merged);
                  }
                  play = merged;
                }
              }
            }
          } catch {
            // Non-fatal: still return D1 play if upstream is temporarily unavailable.
          }
        }
      }

      const responseBody: SinglePlaySyncResponse = {
        play,
        externalSynced,
        externalStatus,
      };
      return jsonPrivate(responseBody);
    }

    if (request.method === "PUT") {
      let body: { play?: unknown };
      try {
        body = (await request.json()) as { play?: unknown };
      } catch {
        return jsonPrivate({ error: "Invalid JSON body." }, 400);
      }

      const candidate = body.play ?? body;
      if (!isValidPlayRecord(candidate)) {
        return jsonPrivate({ error: "Invalid play record payload." }, 400);
      }
      if (candidate.game_id !== gameId || candidate.print_date !== date) {
        return jsonPrivate({ error: "Play record game_id/print_date mismatch." }, 400);
      }

      const existingRes = await env.DB.prepare(
        "SELECT * FROM user_plays WHERE user_id = ? AND game_id = ? AND print_date = ?",
      )
        .bind(userRow.id, gameId, date)
        .run<D1UserPlayRow>();

      const existing = existingRes.results[0] ? rowToPlayRecord(existingRes.results[0]) : null;
      const merged = existing ? mergePlayRecords(candidate, existing) : candidate;
      await upsertUserPlay(env.DB, userRow.id, merged);

      let externalSynced = false;
      let externalStatus: ExternalSyncState = userRow.ext_status;
      let externalError: string | undefined;

      if (gameId === "daily-wordle" || gameId === "daily-connections") {
        const extToken = await getDecryptedExternalToken(userRow, env);
        if (extToken) {
          try {
            if (gameId === "daily-wordle") {
              const puzzle = await fetchOrInsertWordle(env.DB, date);
              const pushed = await pushUpstreamWordlePlay(
                extToken,
                puzzle,
                merged as PlayRecord<WordlePlayState>,
                userRow.ext_user_id,
              );
              if (pushed.authExpired) {
                await markExternalExpired(env.DB, userRow.id);
                externalStatus = "expired";
                externalError = pushed.error;
              } else {
                await persistRefreshedExternalToken(
                  env.DB,
                  userRow.id,
                  pushed.refreshedToken,
                  env.SESSION_SECRET,
                );
                externalSynced = pushed.ok;
                externalError = pushed.error;
              }
            } else {
              const puzzle = await fetchOrInsertConnections(env.DB, date);
              const pushed = await pushUpstreamConnectionsPlay(
                extToken,
                puzzle,
                merged as PlayRecord<ConnectionsPlayState>,
                userRow.ext_user_id,
              );
              if (pushed.authExpired) {
                await markExternalExpired(env.DB, userRow.id);
                externalStatus = "expired";
                externalError = pushed.error;
              } else {
                await persistRefreshedExternalToken(
                  env.DB,
                  userRow.id,
                  pushed.refreshedToken,
                  env.SESSION_SECRET,
                );
                externalSynced = pushed.ok;
                externalError = pushed.error;
              }
            }
          } catch (err) {
            externalError = err instanceof Error ? err.message : "External sync failed.";
          }
        }
      }

      const responseBody: SinglePlaySyncResponse = {
        play: merged,
        externalSynced,
        externalStatus,
        ...(externalError ? { externalError } : {}),
      };
      return jsonPrivate(responseBody);
    }

    if (request.method === "DELETE") {
      await env.DB.prepare(
        "DELETE FROM user_plays WHERE user_id = ? AND game_id = ? AND print_date = ?",
      )
        .bind(userRow.id, gameId, date)
        .run();
      return jsonPrivate({ play: null } satisfies SinglePlaySyncResponse);
    }
  }

  return null;
};

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    const authResponse = await handleAuthRoutes(request, env, pathname);
    if (authResponse) return authResponse;

    const userResponse = await handleUserRoutes(request, env, pathname);
    if (userResponse) return userResponse;

    const puzzleMatch = pathname.match(/^\/puzzles\/([^/]+)$/);
    if (puzzleMatch) {
      if (request.method === "OPTIONS") {
        return handleOptions("GET, OPTIONS, POST");
      }

      if (request.method === "GET") {
        const date = decodeURIComponent(puzzleMatch[1]);
        if (!ISO_DATE_RE.test(date)) {
          return invalidDateResponse(date);
        }
        try {
          const puzzle = await fetchOrInsertConnections(env.DB, date);
          return withCors(Response.json(puzzle));
        } catch (e) {
          return withCors(
            Response.json(
              {
                message: `Failed to get date ${date}`,
                error: e instanceof Error ? e.message : String(e),
              },
              { status: 400 },
            ),
          );
        }
      }

      if (request.method === "POST") {
        return withCors(new Response(null, { status: 405 }));
      }
    }

    const bonusMatch = pathname.match(/^\/bonus\/(connections-3x3|wordle-in-one)\/([^/]+)$/);
    if (bonusMatch) {
      if (request.method === "OPTIONS") {
        return handleOptions("GET, OPTIONS");
      }

      if (request.method === "GET") {
        const game = bonusMatch[1];
        const date = decodeURIComponent(bonusMatch[2]);
        if (!ISO_DATE_RE.test(date)) {
          return invalidDateResponse(date);
        }
        try {
          const puzzle =
            game === "connections-3x3"
              ? await fetchOrInsertConnections3x3(env.DB, date)
              : await fetchOrInsertWordleInOne(env.DB, date);
          return withCors(Response.json(puzzle));
        } catch (e) {
          return withCors(
            Response.json(
              {
                message: `Failed to get ${game} for ${date}`,
                error: e instanceof Error ? e.message : String(e),
              },
              { status: 400 },
            ),
          );
        }
      }
    }

    const wordleMatch = pathname.match(/^\/wordle\/([^/]+)$/);
    if (wordleMatch) {
      if (request.method === "OPTIONS") {
        return handleOptions("GET, OPTIONS");
      }

      if (request.method === "GET") {
        const date = decodeURIComponent(wordleMatch[1]);
        if (!ISO_DATE_RE.test(date)) {
          return invalidDateResponse(date);
        }
        try {
          const puzzle = await fetchOrInsertWordle(env.DB, date);
          return withCors(Response.json(puzzle));
        } catch (e) {
          return withCors(
            Response.json(
              {
                message: `Failed to get Wordle for ${date}`,
                error: e instanceof Error ? e.message : String(e),
              },
              { status: 400 },
            ),
          );
        }
      }
    }

    const fourByThreeMatch = pathname.match(/^\/four-by-three\/([^/]+)$/);
    if (fourByThreeMatch) {
      if (request.method === "OPTIONS") {
        return handleOptions("GET, OPTIONS");
      }

      if (request.method === "GET") {
        const date = decodeURIComponent(fourByThreeMatch[1]);
        if (!ISO_DATE_RE.test(date)) {
          return invalidDateResponse(date);
        }
        try {
          const puzzle = await fetchOrInsertFourByThree(env.DB, date);
          return withCors(Response.json(puzzle));
        } catch (e) {
          return withCors(
            Response.json(
              {
                message: `Failed to get Four by Three for ${date}`,
                error: e instanceof Error ? e.message : String(e),
              },
              { status: 400 },
            ),
          );
        }
      }
    }

    const statsMatch = pathname.match(/^\/stats\/connections\/([^/]+)$/);
    if (statsMatch) {
      if (request.method === "OPTIONS") {
        return handleOptions("GET, OPTIONS");
      }

      if (request.method === "GET") {
        const date = decodeURIComponent(statsMatch[1]);
        if (!ISO_DATE_RE.test(date)) {
          return invalidDateResponse(date);
        }

        const guessParam = url.searchParams.get("guess");
        const solvedParam = url.searchParams.get("solved");

        try {
          if (guessParam !== null) {
            const guessNum = Number.parseInt(guessParam, 10);
            const solvedKey = solvedParam ?? "";
            if (Number.isNaN(guessNum) || guessNum < 0 || guessNum > 6) {
              return withCors(
                Response.json(
                  { message: "Invalid guess parameter", error: "Expected integer 0..6" },
                  { status: 400 },
                ),
              );
            }
            if (!SOLVED_KEY_RE.test(solvedKey)) {
              return withCors(
                Response.json(
                  {
                    message: "Invalid solved parameter",
                    error:
                      "Expected empty string or semicolon-separated category indices (e.g. 0;2)",
                  },
                  { status: 400 },
                ),
              );
            }
            const branch = await fetchOrInsertConnectionsBotBranch(
              env.DB,
              date,
              guessNum,
              solvedKey,
            );
            return withCors(Response.json(branch));
          }

          const { summary } = await fetchOrInsertConnectionsBot(env.DB, date, {
            includeBranches: false,
          });
          return withCors(Response.json(summary));
        } catch (e) {
          return withCors(
            Response.json(
              {
                message: `Failed to get Connections Bot stats for ${date}`,
                error: e instanceof Error ? e.message : String(e),
              },
              { status: 400 },
            ),
          );
        }
      }
    }

    if (pathname === "/sync") {
      if (request.method === "OPTIONS") {
        return handleOptions("POST, OPTIONS");
      }

      if (request.method === "POST") {
        if (!isAuthorizedForSync(request, env)) {
          return withCors(Response.json({ ok: false, error: "Unauthorized" }, { status: 401 }));
        }

        let body: SyncRequestBody;
        try {
          body = (await request.json()) as SyncRequestBody;
        } catch {
          return withCors(
            Response.json({ ok: false, error: "Invalid JSON body" }, { status: 400 }),
          );
        }

        if (!body.game || !VALID_ARCHIVE_TARGETS.has(body.game)) {
          return withCors(
            Response.json(
              {
                ok: false,
                error:
                  "Invalid game. Expected one of: connections, wordle, four-by-three, connections-3x3, wordle-in-one, connections-bot",
              },
              { status: 400 },
            ),
          );
        }

        const dates = body.dates ?? (body.date ? [body.date] : []);
        if (dates.length === 0 || dates.length > 31) {
          return withCors(
            Response.json(
              { ok: false, error: "Provide 1 to 31 dates per /sync request" },
              { status: 400 },
            ),
          );
        }

        for (const d of dates) {
          if (!ISO_DATE_RE.test(d)) {
            return invalidDateResponse(d);
          }
        }

        const results: SyncResultItem[] = [];
        for (const d of dates) {
          results.push(
            await archiveTargetDate(env.DB, body.game, d, {
              includeBranches: body.includeBranches ?? true,
              force: body.force ?? false,
            }),
          );
        }

        const responseBody: SyncResponse = {
          ok: results.every((r) => r.status !== "error"),
          results,
        };
        return withCors(Response.json(responseBody));
      }
    }

    if (pathname === "/fetch_all") {
      if (request.method === "OPTIONS") {
        return handleOptions("GET, OPTIONS");
      }

      if (request.method === "GET") {
        const startDate = new Date(2023, 5, 12); // "2023-06-12"
        let count = 0;

        try {
          for await (const _puzzle of puzzleIterator(env.DB, startDate)) {
            ++count;
          }
          return withCors(Response.json({ message: `inserted ${count} puzzles` }));
        } catch (e) {
          return withCors(
            Response.json(
              {
                message: `inserted ${count} puzzles before error`,
                error: e instanceof Error ? e.message : String(e),
              },
              { status: 401 },
            ),
          );
        }
      }
    }

    return new Response("Not Found", { status: 404 });
  },

  async scheduled(
    _controller: ScheduledController,
    env: WorkerEnv,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(
      syncDailySchedule(env.DB).then((results) => {
        console.info("Daily archive sync completed:", JSON.stringify(results));
      }),
    );
  },
} satisfies ExportedHandler<WorkerEnv>;
