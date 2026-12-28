import {
  fetchOrInsertConnections3x3,
  fetchOrInsertFourByThree,
  fetchOrInsertPuzzle,
  fetchOrInsertWordleInOne,
  insertPuzzles,
  puzzleIterator,
} from "../lib/api.ts";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Max-Age": "86400",
};

const handleOptions = (methods: string): Response =>
  new Response(null, {
    status: 204,
    headers: {
      ...CORS_HEADERS,
      "Access-Control-Allow-Headers": "*",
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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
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
} satisfies ExportedHandler<Env>;
