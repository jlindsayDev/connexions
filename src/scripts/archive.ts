import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  buildSummaryD1Row,
  fetchAllConnectionsBotBranchesFromSource,
  fetchConnectionsBotSummaryFromSource,
} from "../lib/connections-bot.ts";
import { formatRawConnectionsPuzzle, fromBase64, padNums, toBase64 } from "../lib/utils.ts";
import type {
  ArchiveTarget,
  FourByThreePuzzle,
  RawBonusWeekResponse,
  RawFourByThreeCategoryOrderResponse,
  RawFourByThreeDecoded,
  RawFourByThreePuzzleResponse,
  RawSourcePuzzle,
  RawWordleInOneResponse,
  RawWordleResponse,
  SyncResponse,
  WordleInOnePuzzle,
  WordlePuzzle,
} from "../types.ts";

const ALL_TARGETS: readonly ArchiveTarget[] = [
  "connections",
  "wordle",
  "four-by-three",
  "connections-3x3",
  "wordle-in-one",
  "connections-bot",
];

const TARGET_DEFAULTS: Record<ArchiveTarget, { startDate: string; cadence: "daily" | "weekly" }> = {
  connections: { startDate: "2023-06-12", cadence: "daily" },
  wordle: { startDate: "2021-06-19", cadence: "daily" },
  "four-by-three": { startDate: "2026-06-11", cadence: "daily" },
  "connections-3x3": { startDate: "2026-08-26", cadence: "weekly" },
  "wordle-in-one": { startDate: "2026-08-26", cadence: "weekly" },
  "connections-bot": { startDate: "2024-06-15", cadence: "daily" },
};

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SRC_SVC_BASE = fromBase64("aHR0cHM6Ly93d3cubnl0aW1lcy5jb20vc3ZjLw==");
const FOUR_BY_THREE_API_BASE = fromBase64(
  "aHR0cHM6Ly9nYW1lcy1hcGkuaGFua2dyZWVuLmNvbS9mb3VyLWJ5LXRocmVlCg==",
);
const FOUR_BY_THREE_HEADERS = {};

const formatUtcDate = (date: Date): string =>
  padNums(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());

const parseUtcDate = (iso: string): Date => {
  const [y, m, d] = iso.split("-").map((part) => Number.parseInt(part, 10));
  return new Date(Date.UTC(y, m - 1, d));
};

const addUtcDays = (date: Date, days: number): Date =>
  new Date(date.getTime() + days * 24 * 60 * 60 * 1000);

const sleep = (ms: number): Promise<void> =>
  ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();

const enumerateDates = (fromIso: string, toIso: string, cadence: "daily" | "weekly"): string[] => {
  const start = parseUtcDate(fromIso);
  const end = parseUtcDate(toIso);
  if (start > end) return [];

  const dates: string[] = [];
  if (cadence === "weekly") {
    // Advance to the first Wednesday (UTC day index 3) on or after start.
    let cursor = start;
    const offset = (3 - cursor.getUTCDay() + 7) % 7;
    if (offset > 0) cursor = addUtcDays(cursor, offset);
    while (cursor <= end) {
      dates.push(formatUtcDate(cursor));
      cursor = addUtcDays(cursor, 7);
    }
    return dates;
  }

  for (let cursor = start; cursor <= end; cursor = addUtcDays(cursor, 1)) {
    dates.push(formatUtcDate(cursor));
  }
  return dates;
};

const sqlLiteral = (value: string | number | null | undefined): string => {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "0";
  return `'${value.replaceAll("'", "''")}'`;
};

const fetchWithRetry = async (url: string, init: RequestInit, attempts = 3): Promise<Response> => {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const response = await fetch(url, init);
      if (response.status >= 500 && i < attempts - 1) {
        await sleep(300 * (i + 1));
        continue;
      }
      return response;
    } catch (err) {
      lastError = err;
      if (i < attempts - 1) {
        await sleep(300 * (i + 1));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
};

const generateSqlForDate = async (
  game: ArchiveTarget,
  dateStr: string,
  includeBranches: boolean,
): Promise<{ statements: string[]; details: string }> => {
  if (game === "connections") {
    const res = await fetchWithRetry(`${SRC_SVC_BASE}connections/v2/${dateStr}.json`, {});
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = (await res.json()) as RawSourcePuzzle;
    const formatted = formatRawConnectionsPuzzle(raw, dateStr);
    const sourceId = formatted.sourceId;
    const pDate = sqlLiteral(formatted.printDate);
    const statements: string[] = [
      `INSERT OR IGNORE INTO puzzles (print_date, source_id, author) VALUES (${pDate}, ${sqlLiteral(sourceId)}, ${sqlLiteral(raw.editor ?? "")});`,
    ];
    raw.categories.forEach((cat, difficulty) => {
      statements.push(
        `INSERT OR IGNORE INTO categories (puzzle_id, difficulty, title) SELECT id, ${difficulty}, ${sqlLiteral(toBase64(cat.title))} FROM puzzles WHERE print_date = ${pDate} AND NOT EXISTS (SELECT 1 FROM categories c WHERE c.puzzle_id = puzzles.id AND c.difficulty = ${difficulty});`,
      );
      for (const card of cat.cards) {
        statements.push(
          `INSERT OR IGNORE INTO cards (category_id, position, content) SELECT c.id, ${card.position}, ${sqlLiteral(toBase64(card.content))} FROM categories c JOIN puzzles p ON p.id = c.puzzle_id WHERE p.print_date = ${pDate} AND c.difficulty = ${difficulty} AND NOT EXISTS (SELECT 1 FROM cards k WHERE k.category_id = c.id AND k.position = ${card.position});`,
        );
      }
    });
    statements.push(
      `INSERT OR REPLACE INTO bonus_puzzles (game, print_date, slug, payload) VALUES ('connections', ${pDate}, ${sqlLiteral(String(sourceId))}, ${sqlLiteral(JSON.stringify(formatted))});`,
    );
    return { statements, details: `source_id=${sourceId}` };
  }

  if (game === "wordle") {
    const res = await fetchWithRetry(`${SRC_SVC_BASE}wordle/v2/${dateStr}.json`, {});
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = (await res.json()) as RawWordleResponse;
    if (!raw.solution) throw new Error(`Missing solution for ${dateStr}`);
    const formatted: WordlePuzzle = {
      id: raw.id,
      printDate: raw.print_date || dateStr,
      daysSinceLaunch: typeof raw.days_since_launch === "number" ? raw.days_since_launch : null,
      author: raw.editor ?? "",
      solution: toBase64(raw.solution.trim().toUpperCase()),
    };
    const slug = String(formatted.daysSinceLaunch ?? formatted.id ?? dateStr);
    return {
      statements: [
        `INSERT OR REPLACE INTO bonus_puzzles (game, print_date, slug, payload) VALUES ('wordle', ${sqlLiteral(dateStr)}, ${sqlLiteral(slug)}, ${sqlLiteral(JSON.stringify(formatted))});`,
      ],
      details: `id=${slug}`,
    };
  }

  if (game === "connections-3x3" || game === "wordle-in-one") {
    const manifestRes = await fetchWithRetry(
      `${SRC_SVC_BASE}games/bonus/week/v1/${dateStr}.json`,
      {},
    );
    if (!manifestRes.ok) throw new Error(`Manifest HTTP ${manifestRes.status}`);
    const manifest = (await manifestRes.json()) as RawBonusWeekResponse;
    const puzzles = manifest.bonus_puzzles_week?.puzzles ?? [];
    const entry =
      game === "connections-3x3"
        ? puzzles.find((p) => p.game === "connections" && p.variant === "3x3")
        : puzzles.find((p) => p.game === "wordle-in-one");
    if (!entry) throw new Error(`No ${game} entry in bonus manifest for ${dateStr}`);

    if (game === "connections-3x3") {
      const res = await fetchWithRetry(
        `${SRC_SVC_BASE}connections/v2/bonus/${entry.slug}.json`,
        {},
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const raw = (await res.json()) as RawSourcePuzzle;
      const formatted = formatRawConnectionsPuzzle(raw, dateStr);
      return {
        statements: [
          `INSERT OR REPLACE INTO bonus_puzzles (game, print_date, slug, payload) VALUES (${sqlLiteral(game)}, ${sqlLiteral(dateStr)}, ${sqlLiteral(entry.slug)}, ${sqlLiteral(JSON.stringify(formatted))});`,
        ],
        details: `slug=${entry.slug}`,
      };
    }

    const res = await fetchWithRetry(
      `${SRC_SVC_BASE}wordle-in-one/v1/bonus/${entry.slug}.json`,
      {},
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = (await res.json()) as RawWordleInOneResponse;
    const formatted: WordleInOnePuzzle = {
      id: raw.id,
      slug: raw.slug || entry.slug,
      printDate: raw.print_date || dateStr,
      title: raw.title || "Wordle in 1",
      tagline: raw.tagline || "Guess the only possible word.",
      author: raw.editor ?? "",
      rounds: raw.rounds.map((round) => ({
        start: round.start.toUpperCase(),
        solution: toBase64(round.solution.toUpperCase()),
      })),
    };
    return {
      statements: [
        `INSERT OR REPLACE INTO bonus_puzzles (game, print_date, slug, payload) VALUES (${sqlLiteral(game)}, ${sqlLiteral(dateStr)}, ${sqlLiteral(entry.slug)}, ${sqlLiteral(JSON.stringify(formatted))});`,
      ],
      details: `slug=${entry.slug}`,
    };
  }

  if (game === "four-by-three") {
    const [puzzleRes, orderRes] = await Promise.all([
      fetchWithRetry(`${FOUR_BY_THREE_API_BASE}/puzzles?date=${encodeURIComponent(dateStr)}`, {
        headers: FOUR_BY_THREE_HEADERS,
      }),
      fetchWithRetry(`${FOUR_BY_THREE_API_BASE}/category-order?p=${encodeURIComponent(dateStr)}`, {
        headers: FOUR_BY_THREE_HEADERS,
      }).catch(() => null),
    ]);
    if (!puzzleRes.ok) throw new Error(`HTTP ${puzzleRes.status}`);
    const raw = (await puzzleRes.json()) as RawFourByThreePuzzleResponse;
    if (!raw.ok || !raw.encodedPuzzle) throw new Error(`No puzzle available for ${dateStr}`);

    const decoded = JSON.parse(fromBase64(raw.encodedPuzzle)) as RawFourByThreeDecoded;
    const difficultyByIndex = new Map<number, number>();
    let communitySolves: number | undefined;
    if (orderRes?.ok) {
      try {
        const orderJson = (await orderRes.json()) as RawFourByThreeCategoryOrderResponse;
        if (
          orderJson.ok &&
          Array.isArray(orderJson.order) &&
          orderJson.order.length === decoded.c.length
        ) {
          orderJson.order.forEach((catIdx, rank) => difficultyByIndex.set(catIdx, rank));
        }
        if (orderJson.ok && typeof orderJson.n === "number" && orderJson.n > 0) {
          communitySolves = orderJson.n;
        }
      } catch {
        // Fall back to natural order.
      }
    }

    const formatted: FourByThreePuzzle = {
      printDate: dateStr,
      author: decoded.a ?? "",
      hubWord: toBase64(decoded.s.trim()),
      communitySolves,
      categories: decoded.c.map(([title, word1, word2], idx) => {
        const def = decoded.definitions?.[idx];
        return {
          id: idx + 1,
          difficulty: difficultyByIndex.get(idx) ?? idx,
          title: toBase64(title.trim()),
          words: [toBase64(word1.trim()), toBase64(word2.trim())],
          definitions: def
            ? {
                hubDefinition: toBase64(def.hubDefinition),
                firstWordDefinition: toBase64(def.firstWordDefinition),
                secondWordDefinition: toBase64(def.secondWordDefinition),
              }
            : undefined,
        };
      }),
    };

    return {
      statements: [
        `INSERT OR REPLACE INTO bonus_puzzles (game, print_date, slug, payload) VALUES ('four-by-three', ${sqlLiteral(dateStr)}, ${sqlLiteral(dateStr)}, ${sqlLiteral(JSON.stringify(formatted))});`,
      ],
      details: `hub=${decoded.s}`,
    };
  }

  // connections-bot
  const { summary, metadata } = await fetchConnectionsBotSummaryFromSource(dateStr);
  const branches = includeBranches
    ? await fetchAllConnectionsBotBranchesFromSource(dateStr, 10)
    : [];
  const row = buildSummaryD1Row(dateStr, summary, metadata, branches.length);

  const statements: string[] = [
    `INSERT OR REPLACE INTO connections_bot_summaries (print_date, total_players, complete_count, incomplete_count, success_count, failure_count, win_rate, average_mistakes, average_categories, illogical_guesses, yellow_percentile, green_percentile, blue_percentile, purple_percentile, win_percentile, mistakes_json, categories_json, categories_found_json, mistaken_guesses_json, metadata_json, raw_summary_json, branches_count, updated_at) VALUES (${[
      sqlLiteral(row.print_date),
      sqlLiteral(row.total_players),
      sqlLiteral(row.complete_count),
      sqlLiteral(row.incomplete_count),
      sqlLiteral(row.success_count),
      sqlLiteral(row.failure_count),
      sqlLiteral(row.win_rate),
      sqlLiteral(row.average_mistakes),
      sqlLiteral(row.average_categories),
      sqlLiteral(row.illogical_guesses),
      sqlLiteral(row.yellow_percentile),
      sqlLiteral(row.green_percentile),
      sqlLiteral(row.blue_percentile),
      sqlLiteral(row.purple_percentile),
      sqlLiteral(row.win_percentile),
      sqlLiteral(row.mistakes_json),
      sqlLiteral(row.categories_json),
      sqlLiteral(row.categories_found_json),
      sqlLiteral(row.mistaken_guesses_json),
      sqlLiteral(row.metadata_json),
      sqlLiteral(row.raw_summary_json),
      sqlLiteral(row.branches_count),
      sqlLiteral(row.updated_at),
    ].join(", ")});`,
  ];

  for (const branch of branches) {
    statements.push(
      `INSERT OR REPLACE INTO connections_bot_branches (print_date, guess_num, solved_key, row_count, rows_json, updated_at) VALUES (${[
        sqlLiteral(branch.printDate),
        sqlLiteral(branch.guessNum),
        sqlLiteral(branch.solvedKey),
        sqlLiteral(branch.rowCount),
        sqlLiteral(JSON.stringify(branch.rows)),
        sqlLiteral(branch.updatedAt),
      ].join(", ")});`,
    );
  }

  return {
    statements,
    details: `players=${row.total_players}, branches=${branches.length}`,
  };
};

const parseTargets = (raw: string): ArchiveTarget[] => {
  const parts = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0 || parts.includes("all")) {
    return [...ALL_TARGETS];
  }
  const unique: ArchiveTarget[] = [];
  for (const part of parts) {
    if (!ALL_TARGETS.includes(part as ArchiveTarget)) {
      throw new Error(`Unknown --game "${part}". Valid options: all, ${ALL_TARGETS.join(", ")}`);
    }
    const target = part as ArchiveTarget;
    if (!unique.includes(target)) unique.push(target);
  }
  return unique;
};

const printUsage = (): void => {
  console.log(
    `
Connexions Multi-Game & Connections Bot Archiver

Usage:
  npm run archive -- [options]

Options:
  --game <list>     Comma-separated targets: all, connections, wordle, four-by-three,
                    connections-3x3, wordle-in-one, connections-bot (default: all)
  --from <date>     Start date YYYY-MM-DD (default: each game's verified launch date)
  --to <date>       End date YYYY-MM-DD (default: today UTC)
  --mode <mode>     "worker" (POST to /sync) or "sql" (write .sql file) (default: worker)
  --url <url>       Worker base URL for worker mode (default: CLOUDFLARE_URL or http://localhost:3000)
  --token <token>   Optional Bearer token for /sync (default: SYNC_TOKEN)
  --out <path>      Output file for --mode sql (default: ./sql/backfill.sql)
  --batch <n>       Dates per /sync request for puzzle games (default: 5)
  --delay <ms>      Pause between requests in ms (default: 150)
  --no-branches     Skip 60 guesses-*.tsv branch files for connections-bot
  --force           Re-fetch and overwrite already-archived dates
  --dry-run         Show planned date ranges without fetching or writing
  -h, --help        Show this help text

Examples:
  npm run archive -- --game connections --from 2026-12-20 --to 2026-12-27
  npm run archive -- --game connections-bot --from 2026-12-26 --to 2026-12-27
  npm run archive -- --mode sql --out ./sql/backfill.sql --from 2026-12-20 --to 2026-12-27
`.trim(),
  );
};

const main = async (): Promise<void> => {
  const { values } = parseArgs({
    options: {
      game: { type: "string", default: "all" },
      from: { type: "string" },
      to: { type: "string" },
      mode: { type: "string", default: "worker" },
      url: { type: "string", default: process.env.CLOUDFLARE_URL || "http://localhost:3000" },
      token: { type: "string", default: process.env.SYNC_TOKEN || "" },
      out: { type: "string", default: "./sql/backfill.sql" },
      batch: { type: "string", default: "5" },
      delay: { type: "string", default: "150" },
      "no-branches": { type: "boolean", default: false },
      force: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    printUsage();
    return;
  }

  const targets = parseTargets(values.game);
  const mode = values.mode === "sql" ? "sql" : "worker";
  const includeBranches = !values["no-branches"];
  const force = values.force;
  const dryRun = values["dry-run"];
  const delayMs = Math.max(0, Number.parseInt(values.delay, 10) || 0);
  const batchSize = Math.min(31, Math.max(1, Number.parseInt(values.batch, 10) || 5));
  const baseUrl = values.url.replace(/\/+$/, "");
  const todayIso = formatUtcDate(new Date());
  const toOverride = values.to ?? todayIso;

  if (values.from && !ISO_DATE_RE.test(values.from)) {
    throw new Error(`Invalid --from date "${values.from}". Expected YYYY-MM-DD.`);
  }
  if (!ISO_DATE_RE.test(toOverride)) {
    throw new Error(`Invalid --to date "${toOverride}". Expected YYYY-MM-DD.`);
  }

  const plan = targets.map((game) => {
    const def = TARGET_DEFAULTS[game];
    const fromIso = values.from && values.from > def.startDate ? values.from : def.startDate;
    const dates = enumerateDates(fromIso, toOverride, def.cadence);
    return { game, fromIso, toIso: toOverride, dates };
  });

  if (dryRun) {
    console.log(`Dry run (mode=${mode}, includeBranches=${includeBranches}, force=${force}):`);
    for (const item of plan) {
      console.log(
        `  - ${item.game}: ${item.dates.length} date(s) (${item.dates[0] ?? "none"} .. ${item.dates.at(-1) ?? "none"})`,
      );
    }
    return;
  }

  const sqlChunks: string[] = [
    `-- Generated by connexions archive CLI on ${new Date().toISOString()}`,
    `-- To apply to D1, copy into ./migrations/ and run: npx cf d1 migrations apply <database-id>`,
    "",
  ];

  const totals: Record<string, { archived: number; skipped: number; error: number }> = {};

  for (const item of plan) {
    totals[item.game] = { archived: 0, skipped: 0, error: 0 };
    if (item.dates.length === 0) {
      console.log(`[${item.game}] No dates in range.`);
      continue;
    }

    console.log(
      `[${item.game}] Processing ${item.dates.length} date(s) (${item.dates[0]} .. ${item.dates.at(-1)}) via ${mode}...`,
    );

    if (mode === "worker") {
      const effectiveBatch = item.game === "connections-bot" && includeBranches ? 1 : batchSize;
      for (let i = 0; i < item.dates.length; i += effectiveBatch) {
        const chunk = item.dates.slice(i, i + effectiveBatch);
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (values.token) headers.Authorization = `Bearer ${values.token}`;

        const res = await fetchWithRetry(`${baseUrl}/sync`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            game: item.game,
            dates: chunk,
            includeBranches,
            force,
          }),
        });

        if (!res.ok) {
          const text = await res.text();
          throw new Error(`POST ${baseUrl}/sync failed (HTTP ${res.status}): ${text}`);
        }

        const data = (await res.json()) as SyncResponse;
        for (const result of data.results) {
          totals[item.game][result.status] += 1;
          const suffix = result.error
            ? `ERROR: ${result.error}`
            : result.details
              ? `(${result.details})`
              : "";
          console.log(`  [${result.game}] ${result.date} -> ${result.status} ${suffix}`.trimEnd());
        }

        if (i + effectiveBatch < item.dates.length) {
          await sleep(delayMs);
        }
      }
    } else {
      for (let i = 0; i < item.dates.length; i++) {
        const dateStr = item.dates[i];
        try {
          const { statements, details } = await generateSqlForDate(
            item.game,
            dateStr,
            includeBranches,
          );
          sqlChunks.push(`-- ${item.game} ${dateStr}`, ...statements, "");
          totals[item.game].archived += 1;
          console.log(`  [${item.game}] ${dateStr} -> sql (${details})`);
        } catch (err) {
          totals[item.game].error += 1;
          console.log(
            `  [${item.game}] ${dateStr} -> error (${err instanceof Error ? err.message : String(err)})`,
          );
        }

        if (i + 1 < item.dates.length) {
          await sleep(delayMs);
        }
      }
    }
  }

  if (mode === "sql") {
    const outPath = resolve(values.out);
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, `${sqlChunks.join("\n")}\n`, "utf8");
    console.log(`\nWrote SQL backfill file to ${outPath}`);
  }

  console.log("\nSummary:");
  for (const [game, counts] of Object.entries(totals)) {
    console.log(
      `  ${game}: archived=${counts.archived}, skipped=${counts.skipped}, errors=${counts.error}`,
    );
  }
};

void main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
