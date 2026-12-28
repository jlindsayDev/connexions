import type {
  D1CardRow,
  D1CategoryRow,
  D1PuzzleRow,
  ParsedPuzzle,
  Puzzle,
  RawSourcePuzzle,
} from "../types.ts";

export const pad = (i: number): string => i.toString().padStart(2, "0");

export const padNums = (...ns: number[]): string =>
  ns.map((n) => n.toString().padStart(2, "0")).join("-");

export const padDate = (date: Date): string =>
  padNums(date.getFullYear(), date.getMonth(), date.getDate());

export const getTodayString = (): string => {
  const now = new Date();
  return padNums(now.getFullYear(), now.getMonth() + 1, now.getDate());
};

/**
 * NYT weekly bonus puzzles drop every Wednesday (day index 3).
 * Returns the most recent Wednesday on or before `reference` as YYYY-MM-DD.
 */
export const getLatestWednesday = (reference = new Date()): string => {
  const d = new Date(reference.getFullYear(), reference.getMonth(), reference.getDate());
  const offset = (d.getDay() - 3 + 7) % 7;
  d.setDate(d.getDate() - offset);
  return padNums(d.getFullYear(), d.getMonth() + 1, d.getDate());
};

/**
 * Returns all Wednesday dates in the given year and 0-indexed month as YYYY-MM-DD strings.
 */
export const getWednesdaysInMonth = (year: number, month: number): string[] => {
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const wednesdays: string[] = [];
  for (let day = 1; day <= daysInMonth; day++) {
    const d = new Date(year, month, day);
    if (d.getDay() === 3) {
      wednesdays.push(padNums(year, month + 1, day));
    }
  }
  return wednesdays;
};

export const getNextDate = (date: Date, skip = 0): Date =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1 + skip);

export const range = (start: number, stop: number, step = 1): number[] =>
  Array.from({ length: Math.ceil((stop - start) / step) }, (_, i) => start + i * step);

export const indexBy = <T extends Record<K, PropertyKey>, K extends keyof T>(
  arr: T[],
  key: K,
): Record<PropertyKey, T> =>
  arr.reduce<Record<PropertyKey, T>>((acc, el) => {
    acc[el[key]] = el;
    return acc;
  }, {});

export const partition = <T>(arr: T[], partitionFn: (item: T) => boolean): [T[], T[]] =>
  arr.reduce<[T[], T[]]>(
    (acc, v) => {
      acc[partitionFn(v) ? 0 : 1].push(v);
      return acc;
    },
    [[], []],
  );

// https://developer.mozilla.org/en-US/docs/Web/API/Window/btoa#unicode_strings
export const fromBase64 = (base64: string): string => {
  const binString = atob(base64);
  const bytes = Uint8Array.from(binString, (m) => m.charCodeAt(0));
  return new TextDecoder().decode(bytes);
};

export const toBase64 = (text: string): string => {
  const bytes = new TextEncoder().encode(text);
  const binString = Array.from(bytes, (byte) => String.fromCodePoint(byte)).join("");
  return btoa(binString);
};

export const parseResponseJson = (json: RawSourcePuzzle, encrypt = true): ParsedPuzzle => {
  const categories = json.categories.map(({ title, cards }, i) => ({
    difficulty: i,
    title: encrypt ? toBase64(title) : title,
    cards: cards.map(({ position, content }) => ({
      position,
      content: encrypt ? toBase64(content) : content,
    })),
  }));

  return {
    source_id: json.id,
    author: json.editor,
    print_date: json.print_date,
    categories,
  };
};

export const formatPuzzles = (
  puzzles: D1PuzzleRow[],
  categories: D1CategoryRow[],
  cards: D1CardRow[],
): Puzzle[] => {
  const indexedCategories = Map.groupBy(categories, (c) => c.puzzle_id);
  const indexedCards = Map.groupBy(cards, (c) => c.category_id);

  return puzzles.map((puzzle) => ({
    id: puzzle.id,
    printDate: puzzle.print_date,
    sourceId: puzzle.source_id,
    author: puzzle.author,

    categories: (indexedCategories.get(puzzle.id) ?? []).map((category) => ({
      id: category.id,
      puzzleId: category.puzzle_id,
      hintCardId: category.hint_card_id ?? null,
      difficulty: category.difficulty,
      title: category.title,

      cards: (indexedCards.get(category.id) ?? []).map((card) => ({
        id: card.id,
        categoryId: card.category_id,
        position: card.position,
        content: card.content,
      })),
    })),
  }));
};
