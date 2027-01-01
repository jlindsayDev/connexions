import {
  archiveTargetDate,
  fetchOrInsertConnections3x3,
  fetchOrInsertConnectionsBot,
  fetchOrInsertConnectionsBotBranch,
  fetchOrInsertFourByThree,
  fetchOrInsertPuzzle,
  fetchOrInsertWordle,
  fetchOrInsertWordleInOne,
  insertPuzzles,
  puzzleIterator,
  syncDailySchedule,
} from "../lib/api.ts";
import type { ArchiveTarget, SyncRequestBody, SyncResponse, SyncResultItem } from "../types.ts";

type WorkerEnv = Env & {
  SYNC_TOKEN?: string;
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

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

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
          const puzzleResponse = await fetchOrInsertPuzzle(env.DB, date);
          return withCors(Response.json(puzzleResponse[0]));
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
          for await (const puzzle of puzzleIterator(startDate)) {
            await insertPuzzles(env.DB, [puzzle]);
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
