import { fetchConnections3x3Puzzle } from "../lib/client.ts";
import type { GameId, Puzzle as PuzzleData } from "../types.ts";
import { ConnectionsBaseGame } from "./connections-base.ts";

export class Connections3x3Game extends ConnectionsBaseGame {
  readonly gameId: GameId = "weekly-connections";
  readonly shareTitle = "Connections 3x3";
  readonly groupSize = 3;
  readonly gridColumns = 3;

  protected fetchPuzzleForDate(date: string): Promise<PuzzleData> {
    return fetchConnections3x3Puzzle(date);
  }
}

customElements.define("connections-3x3-game", Connections3x3Game);
