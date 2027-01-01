import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite-plus";

interface D1QueryResult<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: Record<string, unknown>;
}

interface MockPreparedStatement {
  bind: (...params: unknown[]) => MockPreparedStatement;
  run: <T = Record<string, unknown>>() => Promise<D1QueryResult<T>>;
  all: <T = Record<string, unknown>>() => Promise<D1QueryResult<T>>;
  first: <T = Record<string, unknown>>() => Promise<T | null>;
}

interface MockD1Database {
  prepare: (sql: string) => MockPreparedStatement;
  batch: <T = Record<string, unknown>>(
    statements: MockPreparedStatement[],
  ) => Promise<D1QueryResult<T>[]>;
}

interface WorkerModule {
  default: {
    fetch: (
      request: Request,
      env: { DB: MockD1Database; SYNC_TOKEN?: string },
    ) => Promise<Response>;
  };
}

const TABLE_UNIQUE_KEYS: Record<string, readonly string[]> = {
  bonus_puzzles: ["game", "print_date"],
  connections_bot_summaries: ["print_date"],
  connections_bot_branches: ["print_date", "guess_num", "solved_key"],
};

/**
 * In-memory D1 shim used only when local workerd cannot run (e.g. gVisor sandboxes).
 * On standard hosts, @cloudflare/vite-plugin runs the real local workerd + Miniflare D1 runtime.
 */
function createInMemoryD1(): MockD1Database {
  const tables: Record<string, Record<string, unknown>[]> = {
    puzzles: [],
    categories: [],
    cards: [],
    bonus_puzzles: [],
    connections_bot_summaries: [],
    connections_bot_branches: [],
  };
  const nextId: Record<string, number> = {
    puzzles: 1,
    categories: 1,
    cards: 1,
    bonus_puzzles: 1,
  };

  const execute = async <T = Record<string, unknown>>(
    rawSql: string,
    params: unknown[] = [],
  ): Promise<D1QueryResult<T>> => {
    const sql = rawSql.replace(/\s+/g, " ").trim();

    if (/^CREATE\s+(TABLE|UNIQUE\s+INDEX|INDEX)\s+IF\s+NOT\s+EXISTS\b/i.test(sql)) {
      return { results: [], success: true, meta: {} };
    }

    if (/^SELECT \* FROM puzzles WHERE print_date = \?$/i.test(sql)) {
      const [printDate] = params;
      const results = tables.puzzles.filter((p) => p.print_date === printDate) as T[];
      return { results, success: true, meta: {} };
    }

    if (/^SELECT \* FROM bonus_puzzles WHERE game = \? AND print_date = \?$/i.test(sql)) {
      const [game, printDate] = params;
      const results = tables.bonus_puzzles.filter(
        (row) => row.game === game && row.print_date === printDate,
      ) as T[];
      return { results, success: true, meta: {} };
    }

    if (/^SELECT \* FROM connections_bot_summaries WHERE print_date = \?$/i.test(sql)) {
      const [printDate] = params;
      const results = tables.connections_bot_summaries.filter(
        (row) => row.print_date === printDate,
      ) as T[];
      return { results, success: true, meta: {} };
    }

    if (
      /^SELECT \* FROM connections_bot_branches WHERE print_date = \? AND guess_num = \? AND solved_key = \?$/i.test(
        sql,
      )
    ) {
      const [printDate, guessNum, solvedKey] = params;
      const results = tables.connections_bot_branches.filter(
        (row) =>
          row.print_date === printDate &&
          Number(row.guess_num) === Number(guessNum) &&
          row.solved_key === solvedKey,
      ) as T[];
      return { results, success: true, meta: {} };
    }

    const upsertMatch = sql.match(/^INSERT OR REPLACE INTO (\w+)\s*\(([^)]+)\)\s*VALUES\s*/i);
    if (upsertMatch) {
      const table = upsertMatch[1];
      const columns = upsertMatch[2].split(",").map((c) => c.trim());
      if (!tables[table]) {
        throw new Error(`Unknown table: ${table}`);
      }
      const uniqueKeys = TABLE_UNIQUE_KEYS[table] ?? [];
      const upserted: Record<string, unknown>[] = [];

      for (let i = 0; i < params.length; i += columns.length) {
        const row: Record<string, unknown> = {};
        for (let j = 0; j < columns.length; j++) {
          row[columns[j]] = params[i + j];
        }

        const existingIdx =
          uniqueKeys.length > 0
            ? tables[table].findIndex((existing) =>
                uniqueKeys.every((key) => existing[key] === row[key]),
              )
            : -1;

        if (table in nextId) {
          row.id = existingIdx >= 0 ? tables[table][existingIdx].id : nextId[table]++;
        }

        if (existingIdx >= 0) {
          tables[table][existingIdx] = row;
        } else {
          tables[table].push(row);
        }
        upserted.push(row);
      }

      return { results: upserted as T[], success: true, meta: {} };
    }

    if (/^SELECT \* FROM categories WHERE puzzle_id = \?$/i.test(sql)) {
      const [puzzleId] = params;
      const results = tables.categories.filter((c) => c.puzzle_id === puzzleId) as T[];
      return { results, success: true, meta: {} };
    }

    const cardsInMatch = sql.match(/^SELECT \* FROM cards WHERE category_id IN \(([^)]*)\)$/i);
    if (cardsInMatch) {
      const ids = params.length
        ? params.map((v) => Number(v))
        : cardsInMatch[1]
            .split(",")
            .map((s) => Number.parseInt(s.trim(), 10))
            .filter((n) => !Number.isNaN(n));
      const results = tables.cards.filter((c) => ids.includes(Number(c.category_id))) as T[];
      return { results, success: true, meta: {} };
    }

    const insertMatch = sql.match(/^INSERT INTO (\w+)\s*\(([^)]+)\)\s*VALUES\s*/i);
    if (insertMatch) {
      const table = insertMatch[1];
      const columns = insertMatch[2].split(",").map((c) => c.trim());
      if (!tables[table]) {
        throw new Error(`Unknown table: ${table}`);
      }

      const inserted: Record<string, unknown>[] = [];
      for (let i = 0; i < params.length; i += columns.length) {
        const row: Record<string, unknown> = { id: nextId[table]++ };
        for (let j = 0; j < columns.length; j++) {
          row[columns[j]] = params[i + j];
        }
        if (table === "categories" && !("hint_card_id" in row)) {
          row.hint_card_id = null;
        }
        tables[table].push(row);
        inserted.push(row);
      }

      return { results: inserted as T[], success: true, meta: {} };
    }

    throw new Error(`Unsupported D1 mock query: ${sql}`);
  };

  const makeStatement = (sql: string, boundParams: unknown[] = []): MockPreparedStatement => ({
    bind: (...params: unknown[]) => makeStatement(sql, params),
    run: <T = Record<string, unknown>>() => execute<T>(sql, boundParams),
    all: <T = Record<string, unknown>>() => execute<T>(sql, boundParams),
    first: async <T = Record<string, unknown>>() =>
      (await execute<T>(sql, boundParams)).results[0] ?? null,
  });

  return {
    prepare: (sql: string) => makeStatement(sql),
    batch: async <T = Record<string, unknown>>(statements: MockPreparedStatement[]) => {
      const results: D1QueryResult<T>[] = [];
      for (const stmt of statements) {
        results.push(await stmt.run<T>());
      }
      return results;
    },
  };
}

const isWorkerRoute = (pathname: string): boolean =>
  pathname.startsWith("/puzzles/") ||
  pathname.startsWith("/wordle/") ||
  pathname.startsWith("/bonus/") ||
  pathname.startsWith("/four-by-three/") ||
  pathname.startsWith("/stats/") ||
  pathname === "/sync" ||
  pathname === "/fetch_all";

const readRequestBody = async (req: IncomingMessage): Promise<Uint8Array | undefined> => {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
    return undefined;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return chunks.length > 0 ? new Uint8Array(Buffer.concat(chunks)) : undefined;
};

export function localWorkerDevPlugin(): Plugin {
  const db = createInMemoryD1();

  return {
    name: "connexions-local-worker-dev",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (req: IncomingMessage, res: ServerResponse, next) => {
        const rawUrl = req.url ?? "/";
        const host = req.headers.host ?? "localhost:3000";
        const url = new URL(rawUrl, `http://${host}`);

        if (!isWorkerRoute(url.pathname)) {
          next();
          return;
        }

        try {
          const workerMod = (await server.ssrLoadModule("/src/worker/index.ts")) as WorkerModule;
          const headers = new Headers();
          for (const [key, value] of Object.entries(req.headers)) {
            if (Array.isArray(value)) {
              for (const item of value) headers.append(key, item);
            } else if (value !== undefined) {
              headers.set(key, value);
            }
          }

          const body = await readRequestBody(req);
          const request = new Request(url, {
            method: req.method ?? "GET",
            headers,
            body: body ? (body.buffer as ArrayBuffer) : undefined,
          });

          const response = await workerMod.default.fetch(request, {
            DB: db,
            SYNC_TOKEN: process.env.SYNC_TOKEN,
          });
          res.statusCode = response.status;
          response.headers.forEach((value, key) => {
            res.setHeader(key, value);
          });
          const buffer = Buffer.from(await response.arrayBuffer());
          res.end(buffer);
        } catch (err) {
          next(err);
        }
      });
    },
  };
}
