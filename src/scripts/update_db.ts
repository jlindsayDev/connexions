import { getNextDate } from "../lib/utils.ts";

const CLOUDFLARE_URL = process.env.CLOUDFLARE_URL ?? "";

export const updateDb = async (startDate: Date): Promise<void> => {
  if (!CLOUDFLARE_URL) {
    throw new Error("CLOUDFLARE_URL environment variable is not set");
  }

  for (let date = startDate; ; date = getNextDate(date)) {
    const dateStr = date.toISOString().slice(0, 10);

    const response = await fetch(`${CLOUDFLARE_URL}/puzzles/${dateStr}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        puzzle: {},
      }),
    });

    if (!response.ok) {
      break;
    }
  }
};
