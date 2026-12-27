import type { GameDefinition, GameId } from "../types.ts";

/**
 * Central registry of playable game Web Components.
 * Future games (weekly-connections, daily-wordle, weekly-wordle) register here
 * with their own custom element tag name and cadence without modifying the app shell.
 */
export const GAME_REGISTRY: readonly GameDefinition[] = [
  {
    id: "daily-connections",
    label: "Daily Connections",
    cadence: "daily",
    tagName: "connections-game",
    description: "Group four sets of four related words.",
  },
];

export const DEFAULT_GAME_ID: GameId = GAME_REGISTRY[0].id;

export const getGameDefinition = (id: GameId): GameDefinition =>
  GAME_REGISTRY.find((game) => game.id === id) ?? GAME_REGISTRY[0];
