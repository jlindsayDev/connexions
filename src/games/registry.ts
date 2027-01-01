import type { GameDefinition, GameId } from "../types.ts";

/**
 * Central registry of playable game Web Components.
 * Each game registers its own custom element tag name and cadence.
 */
export const GAME_REGISTRY: readonly GameDefinition[] = [
  {
    id: "daily-connections",
    label: "Connections",
    cadence: "daily",
    tagName: "connections-game",
    description: "Group four sets of four related words.",
  },
  {
    id: "daily-wordle",
    label: "Wordle",
    cadence: "daily",
    tagName: "wordle-game",
    description: "Guess the five-letter word in six tries.",
  },
  {
    id: "daily-four-by-three",
    label: "Four by Three",
    cadence: "daily",
    tagName: "four-by-three-game",
    description: "Four groups of three words sharing one hub word.",
  },
  {
    id: "weekly-connections",
    label: "Connections 3×3",
    cadence: "weekly",
    tagName: "connections-3x3-game",
    description: "Weekly mini Connections — three groups of three.",
  },
  {
    id: "weekly-wordle",
    label: "Wordle in 1",
    cadence: "weekly",
    tagName: "wordle-in-one-game",
    description: "Five weekly rounds — one guess from a starter clue.",
  },
];

export const DEFAULT_GAME_ID: GameId = GAME_REGISTRY[0].id;

export const getGameDefinition = (id: GameId): GameDefinition =>
  GAME_REGISTRY.find((game) => game.id === id) ?? GAME_REGISTRY[0];
