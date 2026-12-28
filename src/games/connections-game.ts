import { fetchFreshPuzzle } from "../lib/client.ts";
import type { GameId, Puzzle as PuzzleData } from "../types.ts";
import { ConnectionsBaseGame } from "./connections-base.ts";

export class ConnectionsGame extends ConnectionsBaseGame {
  readonly gameId: GameId = "daily-connections";
  readonly groupSize = 4;
  readonly gridColumns = 4;

  protected fetchPuzzleForDate(date: string): Promise<PuzzleData> {
    return fetchFreshPuzzle(date);
  }
}

customElements.define("connections-game", ConnectionsGame);
