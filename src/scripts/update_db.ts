import { getNextDate } from "../lib/utils.ts";
import type { ArchiveTarget, SyncResponse } from "../types.ts";

const CLOUDFLARE_URL = (process.env.CLOUDFLARE_URL ?? "http://localhost:3000").replace(/\/+$/, "");
const SYNC_TOKEN = process.env.SYNC_TOKEN ?? "";

/**
 * Programmatic helper to sync a target game forward from a starting date via POST /sync.
 * For full multi-game backfills and Connections Bot statistics, prefer `npm run archive`.
 */
export const updateDb = async (
  startDate: Date,
  game: ArchiveTarget = "connections",
  endDate = new Date(),
): Promise<void> => {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (SYNC_TOKEN) {
    headers.Authorization = `Bearer ${SYNC_TOKEN}`;
  }

  for (let date = startDate; date <= endDate; date = getNextDate(date)) {
    const dateStr = date.toISOString().slice(0, 10);
    const response = await fetch(`${CLOUDFLARE_URL}/sync`, {
      method: "POST",
      headers,
      body: JSON.stringify({ game, date: dateStr }),
    });

    if (!response.ok) {
      throw new Error(`Sync failed for ${game} ${dateStr}: HTTP ${response.status}`);
    }

    const body = (await response.json()) as SyncResponse;
    if (!body.ok) {
      break;
    }
  }
};
