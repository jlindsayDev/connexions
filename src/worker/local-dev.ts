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
      env: { DB: MockD1Database; SYNC_TOKEN?: string; SESSION_SECRET?: string },
    ) => Promise<Response>;
  };
}

const TABLE_UNIQUE_KEYS: Record<string, readonly string[]> = {
  game_puzzles: ["game", "print_date"],
  connections_bot_reports: ["print_date"],
  users: ["id"],
  user_passkeys: ["credential_id"],
  user_sessions: ["token_hash"],
  auth_challenges: ["challenge"],
  user_plays: ["user_id", "game_id", "print_date"],
};

interface WhereClause {
  column: string;
  op: "=" | "<=";
  value: unknown;
}

const parseWhereClauses = (whereSql: string, params: unknown[]): WhereClause[] => {
  const parts = whereSql.split(/\s+AND\s+/i);
  const clauses: WhereClause[] = [];
  for (let i = 0; i < parts.length; i++) {
    const match = parts[i].trim().match(/^(\w+)\s*(=|<=)\s*\?$/);
    if (!match) {
      throw new Error(`Unsupported WHERE clause: ${parts[i]}`);
    }
    clauses.push({
      column: match[1],
      op: match[2] as "=" | "<=",
      value: params[i],
    });
  }
  return clauses;
};

const matchesWhere = (row: Record<string, unknown>, clauses: readonly WhereClause[]): boolean =>
  clauses.every((clause) => {
    const cell = row[clause.column];
    if (clause.op === "=") return cell === clause.value;
    if (typeof cell === "string" && typeof clause.value === "string") {
      return cell <= clause.value;
    }
    if (typeof cell === "number" && typeof clause.value === "number") {
      return cell <= clause.value;
    }
    return false;
  });

/**
 * In-memory D1 shim used only when local workerd cannot run (e.g. gVisor sandboxes).
 * On standard hosts, @cloudflare/vite-plugin runs the real local workerd + Miniflare D1 runtime.
 */
function createInMemoryD1(): MockD1Database {
  const tables: Record<string, Record<string, unknown>[]> = {
    game_puzzles: [],
    connections_bot_reports: [],
    users: [],
    user_passkeys: [],
    user_sessions: [],
    auth_challenges: [],
    user_plays: [],
  };

  const execute = async <T = Record<string, unknown>>(
    rawSql: string,
    params: unknown[] = [],
  ): Promise<D1QueryResult<T>> => {
    const sql = rawSql.replace(/\s+/g, " ").trim();

    if (/^CREATE\s+(TABLE|UNIQUE\s+INDEX|INDEX)\s+IF\s+NOT\s+EXISTS\b/i.test(sql)) {
      return { results: [], success: true, meta: {} };
    }

    const selectMatch = sql.match(/^SELECT \* FROM (\w+)(?:\s+WHERE\s+(.+))?$/i);
    if (selectMatch) {
      const table = selectMatch[1];
      const rows = tables[table];
      if (!rows) throw new Error(`Unknown table: ${table}`);
      if (!selectMatch[2]) {
        return { results: [...rows] as T[], success: true, meta: {} };
      }
      const clauses = parseWhereClauses(selectMatch[2], params);
      const results = rows.filter((row) => matchesWhere(row, clauses)) as T[];
      return { results, success: true, meta: {} };
    }

    const deleteMatch = sql.match(/^DELETE FROM (\w+)\s+WHERE\s+(.+)$/i);
    if (deleteMatch) {
      const table = deleteMatch[1];
      const rows = tables[table];
      if (!rows) throw new Error(`Unknown table: ${table}`);
      const clauses = parseWhereClauses(deleteMatch[2], params);
      tables[table] = rows.filter((row) => !matchesWhere(row, clauses));
      return { results: [], success: true, meta: {} };
    }

    const updateMatch = sql.match(/^UPDATE (\w+)\s+SET\s+(.+?)\s+WHERE\s+(.+)$/i);
    if (updateMatch) {
      const table = updateMatch[1];
      const rows = tables[table];
      if (!rows) throw new Error(`Unknown table: ${table}`);
      const setColumns = updateMatch[2].split(",").map((part) => {
        const m = part.trim().match(/^(\w+)\s*=\s*\?$/);
        if (!m) throw new Error(`Unsupported SET expression: ${part}`);
        return m[1];
      });
      const setValues = params.slice(0, setColumns.length);
      const whereParams = params.slice(setColumns.length);
      const clauses = parseWhereClauses(updateMatch[3], whereParams);

      for (const row of rows) {
        if (matchesWhere(row, clauses)) {
          for (let i = 0; i < setColumns.length; i++) {
            row[setColumns[i]] = setValues[i];
          }
        }
      }
      return { results: [], success: true, meta: {} };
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

        if (existingIdx >= 0) {
          tables[table][existingIdx] = row;
        } else {
          tables[table].push(row);
        }
        upserted.push(row);
      }

      return { results: upserted as T[], success: true, meta: {} };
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
  pathname.startsWith("/auth/") ||
  pathname.startsWith("/user/") ||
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
            SESSION_SECRET: process.env.SESSION_SECRET,
          });
          res.statusCode = response.status;
          const setCookies = response.headers.getSetCookie?.() ?? [];
          response.headers.forEach((value, key) => {
            if (key.toLowerCase() !== "set-cookie") {
              res.setHeader(key, value);
            }
          });
          if (setCookies.length > 0) {
            res.setHeader("Set-Cookie", setCookies);
          }
          const buffer = Buffer.from(await response.arrayBuffer());
          res.end(buffer);
        } catch (err) {
          next(err);
        }
      });
    },
  };
}
