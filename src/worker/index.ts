import { fetchOrInsertPuzzle, insertPuzzles, puzzleIterator } from "../lib/api.ts";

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
