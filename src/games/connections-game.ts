import { html, type PropertyDeclarations, type TemplateResult } from "lit";
import { fetchFreshPuzzle } from "../lib/client.ts";
import type { GameId, Puzzle as PuzzleData } from "../types.ts";
import { ConnectionsBaseGame } from "./connections-base.ts";

export class ConnectionsGame extends ConnectionsBaseGame {
  readonly gameId: GameId = "daily-connections";
  readonly shareTitle = "Connections";
  readonly groupSize = 4;
  readonly gridColumns = 4;

  static override properties: PropertyDeclarations = {
    ...ConnectionsBaseGame.properties,
    botOpen: { state: true },
  };

  declare botOpen: boolean;

  constructor() {
    super();
    this.botOpen = false;
  }

  protected fetchPuzzleForDate(date: string): Promise<PuzzleData> {
    return fetchFreshPuzzle(date);
  }

  protected override onDateChanged(): void {
    this.botOpen = false;
  }

  #openBot = (): void => {
    this.confirmingReset = false;
    this.botOpen = true;
  };

  #closeBot = (): void => {
    this.botOpen = false;
  };

  protected override renderExtraControl(): TemplateResult {
    return html`
      <button type="button" class="action-btn" @click=${this.#openBot}>Connections Bot</button>
    `;
  }

  protected override renderAlternateView(): TemplateResult | null {
    if (!this.botOpen) return null;
    return html`
      <connections-bot-view
        .date=${this.date}
        .puzzle=${this.currentPuzzle}
        .guesses=${this.guesses}
        .solvedDifficulties=${this.guessedCategories.map((c) => c.difficulty)}
        .mistakes=${this.mistakes}
        @bot-close=${this.#closeBot}
      ></connections-bot-view>
    `;
  }
}

customElements.define("connections-game", ConnectionsGame);
