import type { Card, Category, ConnectionsPlayState, Puzzle } from "../types.ts";

export interface ResolvedCard {
  card: Card;
  category: Category;
}

export interface ResolvedConnectionsState {
  solvedCategories: Category[];
  solvedDifficulties: number[];
  guesses: string[];
  healed: boolean;
}

const parseIntList = (csv: string): number[] =>
  csv
    .split(",")
    .map((part) => Number.parseInt(part.trim(), 10))
    .filter((n) => !Number.isNaN(n));

const formatPositionCsv = (positions: readonly number[]): string =>
  positions.toSorted((a, b) => a - b).join(",");

const buildPuzzleLookups = (puzzle: Puzzle) => {
  const orderedCategories = [...puzzle.categories].toSorted((a, b) => a.difficulty - b.difficulty);
  const byDifficulty = new Map<number, Category>();
  const byPosition = new Map<number, ResolvedCard>();
  const orderedCards: ResolvedCard[] = [];

  for (const category of orderedCategories) {
    byDifficulty.set(category.difficulty, category);
    for (const card of category.cards) {
      const entry: ResolvedCard = { card, category };
      byPosition.set(card.position, entry);
      orderedCards.push(entry);
    }
  }

  return {
    orderedCategories,
    byDifficulty,
    byPosition,
    orderedCards,
  };
};

/**
 * Resolves a position-based guess string (e.g. "0,4,9,13") into its Cards + Categories.
 */
export const resolvePositionGuess = (puzzle: Puzzle, positionCsv: string): ResolvedCard[] => {
  const { byPosition } = buildPuzzleLookups(puzzle);
  return parseIntList(positionCsv)
    .map((pos) => byPosition.get(pos))
    .filter((entry): entry is ResolvedCard => entry !== undefined);
};

/**
 * Converts a legacy pre-v4 1-based auto-increment card-ID guess string into Cards
 * using deterministic sequential insertion order (difficulty order, 4 cards per group).
 */
const resolveLegacyIdGuess = (
  orderedCards: readonly ResolvedCard[],
  legacyIdCsv: string,
): ResolvedCard[] => {
  const cardCount = orderedCards.length;
  if (cardCount === 0) return [];
  const ids = parseIntList(legacyIdCsv);
  const resolved: ResolvedCard[] = [];
  const seenPositions = new Set<number>();

  for (const id of ids) {
    if (id < 1) continue;
    const candidate = orderedCards[(id - 1) % cardCount];
    if (candidate && !seenPositions.has(candidate.card.position)) {
      seenPositions.add(candidate.card.position);
      resolved.push(candidate);
    }
  }

  return resolved;
};

/**
 * Hydrates a saved ConnectionsPlayState against a loaded ID-free Puzzle.
 * Modern v4+ saves store 0-based card positions in `guesses` and category tiers
 * in `solvedDifficulties`. Any pre-v4 legacy saves (from auto-increment IDs) are
 * transparently converted once and flagged `healed = true` for rewrite.
 */
export const resolveConnectionsPlayState = (
  puzzle: Puzzle,
  state: ConnectionsPlayState | undefined,
): ResolvedConnectionsState => {
  if (!state) {
    return {
      solvedCategories: [],
      solvedDifficulties: [],
      guesses: [],
      healed: false,
    };
  }

  const { orderedCategories, byDifficulty, byPosition, orderedCards } = buildPuzzleLookups(puzzle);
  const totalCategories = orderedCategories.length;
  const expectedGroupSize = totalCategories > 0 ? (orderedCategories[0]?.cards.length ?? 4) : 4;

  const hasLegacyFields =
    state.guessPositions !== undefined ||
    state.solvedCategoryIds !== undefined ||
    state.legacyIdGuesses !== undefined;

  const isLegacyIdFormat =
    state.legacyIdGuesses !== undefined ||
    (state.solvedCategoryIds !== undefined &&
      state.guessPositions === undefined &&
      state.solvedDifficulties === undefined);

  const normalizedGuesses: string[] = [];
  const solvedFromGuesses: Category[] = [];
  let healed = hasLegacyFields;

  if (state.guessPositions && state.guessPositions.length > 0) {
    // v3 save: promote `guessPositions` directly to canonical position-based `guesses`.
    for (let i = 0; i < state.guessPositions.length; i++) {
      const posCsv = state.guessPositions[i];
      const fallbackRaw = state.guesses?.[i] ?? "";
      const entries = posCsv
        ? parseIntList(posCsv)
            .map((pos) => byPosition.get(pos))
            .filter((e): e is ResolvedCard => e !== undefined)
        : resolveLegacyIdGuess(orderedCards, fallbackRaw);

      if (entries.length > 0) {
        normalizedGuesses.push(formatPositionCsv(entries.map((e) => e.card.position)));
        if (entries.length === expectedGroupSize) {
          const diffs = new Set(entries.map((e) => e.category.difficulty));
          if (diffs.size === 1) {
            const cat = entries[0].category;
            if (!solvedFromGuesses.some((c) => c.difficulty === cat.difficulty)) {
              solvedFromGuesses.push(cat);
            }
          }
        }
      }
    }
  } else if (isLegacyIdFormat) {
    // Pre-v3 save: convert 1-based auto-increment card IDs into canonical board positions.
    const rawIds = state.legacyIdGuesses ?? state.guesses ?? [];
    for (const rawCsv of rawIds) {
      const entries = resolveLegacyIdGuess(orderedCards, rawCsv);
      if (entries.length > 0) {
        normalizedGuesses.push(formatPositionCsv(entries.map((e) => e.card.position)));
        if (entries.length === expectedGroupSize) {
          const diffs = new Set(entries.map((e) => e.category.difficulty));
          if (diffs.size === 1) {
            const cat = entries[0].category;
            if (!solvedFromGuesses.some((c) => c.difficulty === cat.difficulty)) {
              solvedFromGuesses.push(cat);
            }
          }
        }
      }
    }
  } else {
    // Clean v4+ save: guesses are already 0-based board positions.
    for (const posCsv of state.guesses ?? []) {
      const entries = parseIntList(posCsv)
        .map((pos) => byPosition.get(pos))
        .filter((e): e is ResolvedCard => e !== undefined);
      if (entries.length > 0) {
        const canonical = formatPositionCsv(entries.map((e) => e.card.position));
        normalizedGuesses.push(canonical);
        if (canonical !== posCsv) healed = true;
        if (entries.length === expectedGroupSize) {
          const diffs = new Set(entries.map((e) => e.category.difficulty));
          if (diffs.size === 1) {
            const cat = entries[0].category;
            if (!solvedFromGuesses.some((c) => c.difficulty === cat.difficulty)) {
              solvedFromGuesses.push(cat);
            }
          }
        }
      }
    }
  }

  // Resolve solved categories by natural difficulty tier (0..N-1).
  const solvedCategories: Category[] = [];
  const pushUniqueCategory = (cat: Category | undefined): void => {
    if (cat && !solvedCategories.some((existing) => existing.difficulty === cat.difficulty)) {
      solvedCategories.push(cat);
    }
  };

  if (Array.isArray(state.solvedDifficulties) && state.solvedDifficulties.length > 0) {
    for (const diff of state.solvedDifficulties) {
      pushUniqueCategory(byDifficulty.get(diff));
    }
  } else if (Array.isArray(state.solvedCategoryIds) && state.solvedCategoryIds.length > 0) {
    healed = true;
    for (const cid of state.solvedCategoryIds) {
      if (totalCategories > 0 && cid >= 1) {
        pushUniqueCategory(byDifficulty.get((cid - 1) % totalCategories));
      }
    }
  }

  for (const cat of solvedFromGuesses) {
    if (!solvedCategories.some((existing) => existing.difficulty === cat.difficulty)) {
      solvedCategories.push(cat);
      healed = true;
    }
  }

  return {
    solvedCategories,
    solvedDifficulties: solvedCategories.map((c) => c.difficulty),
    guesses: normalizedGuesses,
    healed,
  };
};
