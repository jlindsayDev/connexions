import {
  type ConnectionsPlayState,
  type DayStatusMap,
  type GameId,
  type GameStatsSummary,
  type PlayRecord,
  type PlayState,
  PuzzleStatus,
} from "../types.ts";
import { pad } from "./utils.ts";

const DB_NAME = "PuzzlesDatabase";
const DB_VERSION = 4;

const LEGACY_STORE_NAMES = ["puzzles", "categories", "cards", "guesses"] as const;

interface LegacyStoredPuzzle {
  id: number;
  print_date: string;
  status: PuzzleStatus;
}

interface LegacyStoredCategory {
  id: number;
  puzzle_id: number;
  difficulty: number;
  title: string;
}

interface LegacyStoredCard {
  id: number;
  puzzle_id: number;
  category_id: number;
  position: number;
  content: string;
}

interface LegacyStoredGuess {
  id: number;
  puzzle_id: number;
  category_id: number | null;
  guess: string;
}

let dbInstance: IDBDatabase | null = null;

const parseIntList = (csv: string): number[] =>
  csv
    .split(",")
    .map((part) => Number.parseInt(part.trim(), 10))
    .filter((n) => !Number.isNaN(n));

const normalizeConnectionsPlayRecord = (
  record: PlayRecord<ConnectionsPlayState>,
): PlayRecord<ConnectionsPlayState> => {
  const { state } = record;
  if (state.guessPositions && state.guessPositions.length > 0) {
    const cleanState: ConnectionsPlayState = {
      guesses: [...state.guessPositions],
      solvedDifficulties: state.solvedDifficulties ? [...state.solvedDifficulties] : [],
      mistakes: state.mistakes ?? 0,
      ...(state.difficulty ? { difficulty: state.difficulty } : {}),
      ...(!state.solvedDifficulties && state.solvedCategoryIds
        ? { solvedCategoryIds: state.solvedCategoryIds }
        : {}),
    };
    return { ...record, state: cleanState };
  }
  return record;
};

const convertLegacyTablesToPlays = (
  oldPuzzles: readonly LegacyStoredPuzzle[],
  oldCategories: readonly LegacyStoredCategory[],
  oldCards: readonly LegacyStoredCard[],
  oldGuesses: readonly LegacyStoredGuess[],
  existingPlays: readonly PlayRecord<ConnectionsPlayState>[],
): PlayRecord<ConnectionsPlayState>[] => {
  const existingByDate = new Map(existingPlays.map((p) => [p.print_date, p]));
  const guessesByPuzzle = Map.groupBy(oldGuesses, (g) => g.puzzle_id);
  const categoriesByPuzzle = Map.groupBy(oldCategories, (c) => c.puzzle_id);
  const cardsByPuzzle = Map.groupBy(oldCards, (c) => c.puzzle_id);
  const nowIso = new Date().toISOString();
  const recordsToWrite: PlayRecord<ConnectionsPlayState>[] = [];

  for (const oldPuzzle of oldPuzzles) {
    const puzzleGuesses = guessesByPuzzle.get(oldPuzzle.id) ?? [];
    const solvedCategoryIds = [
      ...new Set(
        puzzleGuesses.map((g) => g.category_id).filter((cid): cid is number => cid !== null),
      ),
    ];
    const mistakes = puzzleGuesses.filter((g) => g.category_id === null).length;
    const completed = oldPuzzle.status === PuzzleStatus.Completed || solvedCategoryIds.length >= 4;
    const status = completed
      ? PuzzleStatus.Completed
      : oldPuzzle.status === PuzzleStatus.InProgress || puzzleGuesses.length > 0
        ? PuzzleStatus.InProgress
        : PuzzleStatus.NotAttempted;

    if (status === PuzzleStatus.NotAttempted) continue;

    const catDiffById = new Map(
      (categoriesByPuzzle.get(oldPuzzle.id) ?? []).map((c) => [c.id, c.difficulty]),
    );
    const cardPosById = new Map(
      (cardsByPuzzle.get(oldPuzzle.id) ?? []).map((c) => [c.id, c.position]),
    );

    const solvedDifficulties = solvedCategoryIds
      .map((cid) => catDiffById.get(cid))
      .filter((d): d is number => d !== undefined);

    const positionGuesses = puzzleGuesses.map((g) =>
      parseIntList(g.guess)
        .map((id) => cardPosById.get(id))
        .filter((pos): pos is number => pos !== undefined)
        .toSorted((a, b) => a - b)
        .join(","),
    );
    const hasResolvedPositions =
      positionGuesses.length === puzzleGuesses.length && positionGuesses.every((p) => p.length > 0);

    const existing = existingByDate.get(oldPuzzle.print_date);
    if (existing) {
      const normalized = normalizeConnectionsPlayRecord(existing);
      const existingGuesses = normalized.state.guesses ?? [];

      if (existingGuesses.length === 0 && puzzleGuesses.length > 0) {
        recordsToWrite.push({
          ...normalized,
          status,
          won: completed,
          attempts: puzzleGuesses.length,
          score: solvedDifficulties.length || solvedCategoryIds.length,
          completed_at: completed ? (normalized.completed_at ?? nowIso) : normalized.completed_at,
          state: hasResolvedPositions
            ? {
                guesses: positionGuesses,
                solvedDifficulties,
                mistakes,
                ...(normalized.state.difficulty ? { difficulty: normalized.state.difficulty } : {}),
              }
            : {
                guesses: [],
                solvedDifficulties,
                legacyIdGuesses: puzzleGuesses.map((g) => g.guess),
                solvedCategoryIds,
                mistakes,
                ...(normalized.state.difficulty ? { difficulty: normalized.state.difficulty } : {}),
              },
        });
      } else if (
        hasResolvedPositions &&
        normalized.state.solvedCategoryIds !== undefined &&
        existingGuesses.length === puzzleGuesses.length
      ) {
        // Replace legacy ID guesses with exact board positions from the legacy cards table.
        recordsToWrite.push({
          ...normalized,
          state: {
            guesses: positionGuesses,
            solvedDifficulties:
              solvedDifficulties.length > 0
                ? solvedDifficulties
                : (normalized.state.solvedDifficulties ?? []),
            mistakes: normalized.state.mistakes ?? mistakes,
            ...(normalized.state.difficulty ? { difficulty: normalized.state.difficulty } : {}),
          },
        });
      } else if (normalized !== existing) {
        recordsToWrite.push(normalized);
      }
      continue;
    }

    recordsToWrite.push({
      game_id: "daily-connections",
      print_date: oldPuzzle.print_date,
      status,
      won: completed,
      attempts: puzzleGuesses.length,
      score: solvedDifficulties.length || solvedCategoryIds.length,
      max_score: 4,
      started_at: nowIso,
      completed_at: completed ? nowIso : null,
      state: hasResolvedPositions
        ? {
            guesses: positionGuesses,
            solvedDifficulties,
            mistakes,
          }
        : {
            guesses: [],
            solvedDifficulties,
            legacyIdGuesses: puzzleGuesses.map((g) => g.guess),
            solvedCategoryIds,
            mistakes,
          },
    });
  }

  // Also normalize any existing v3 plays not backed by a legacy puzzle entry.
  const writtenDates = new Set(recordsToWrite.map((r) => r.print_date));
  for (const existing of existingPlays) {
    if (writtenDates.has(existing.print_date)) continue;
    const normalized = normalizeConnectionsPlayRecord(existing);
    if (normalized !== existing) {
      recordsToWrite.push(normalized);
    }
  }

  return recordsToWrite;
};

const cleanupLegacyStoresOnUpgrade = (db: IDBDatabase, tx: IDBTransaction): void => {
  const playsStore = tx.objectStore("plays");
  const hasAllLegacyStores = LEGACY_STORE_NAMES.every((name) => db.objectStoreNames.contains(name));

  const deleteLegacyStores = (): void => {
    for (const name of LEGACY_STORE_NAMES) {
      if (db.objectStoreNames.contains(name)) {
        db.deleteObjectStore(name);
      }
    }
  };

  const dailyPlaysReq = playsStore.index("by_game").getAll("daily-connections") as IDBRequest<
    PlayRecord<ConnectionsPlayState>[]
  >;
  const weeklyPlaysReq = playsStore.index("by_game").getAll("weekly-connections") as IDBRequest<
    PlayRecord<ConnectionsPlayState>[]
  >;

  if (!hasAllLegacyStores) {
    let remaining = 2;
    const onDone = (): void => {
      remaining -= 1;
      if (remaining > 0) return;

      for (const play of [...(dailyPlaysReq.result ?? []), ...(weeklyPlaysReq.result ?? [])]) {
        const normalized = normalizeConnectionsPlayRecord(play);
        if (normalized !== play) {
          playsStore.put(normalized);
        }
      }
      deleteLegacyStores();
    };
    dailyPlaysReq.onsuccess = onDone;
    weeklyPlaysReq.onsuccess = onDone;
    return;
  }

  const puzzlesReq = tx.objectStore("puzzles").getAll() as IDBRequest<LegacyStoredPuzzle[]>;
  const categoriesReq = tx.objectStore("categories").getAll() as IDBRequest<LegacyStoredCategory[]>;
  const cardsReq = tx.objectStore("cards").getAll() as IDBRequest<LegacyStoredCard[]>;
  const guessesReq = tx.objectStore("guesses").getAll() as IDBRequest<LegacyStoredGuess[]>;

  let remaining = 6;
  const onOneDone = (): void => {
    remaining -= 1;
    if (remaining > 0) return;

    const toPut = convertLegacyTablesToPlays(
      puzzlesReq.result ?? [],
      categoriesReq.result ?? [],
      cardsReq.result ?? [],
      guessesReq.result ?? [],
      dailyPlaysReq.result ?? [],
    );

    for (const record of toPut) {
      playsStore.put(record);
    }

    for (const weeklyPlay of weeklyPlaysReq.result ?? []) {
      const normalized = normalizeConnectionsPlayRecord(weeklyPlay);
      if (normalized !== weeklyPlay) {
        playsStore.put(normalized);
      }
    }

    deleteLegacyStores();
  };

  puzzlesReq.onsuccess = onOneDone;
  categoriesReq.onsuccess = onOneDone;
  cardsReq.onsuccess = onOneDone;
  guessesReq.onsuccess = onOneDone;
  dailyPlaysReq.onsuccess = onOneDone;
  weeklyPlaysReq.onsuccess = onOneDone;
};

const getDB = (): Promise<IDBDatabase> => {
  if (dbInstance) {
    return Promise.resolve(dbInstance);
  }

  const { promise, resolve, reject } = Promise.withResolvers<IDBDatabase>();
  const request = indexedDB.open(DB_NAME, DB_VERSION);

  request.onupgradeneeded = (event) => {
    const db = (event.target as IDBOpenDBRequest).result;
    const tx = (event.target as IDBOpenDBRequest).transaction;

    if (!db.objectStoreNames.contains("plays")) {
      const playsStore = db.createObjectStore("plays", {
        keyPath: ["game_id", "print_date"],
      });
      playsStore.createIndex("by_game", "game_id", { unique: false });
    }

    if (event.oldVersion > 0 && event.oldVersion < 4 && tx) {
      cleanupLegacyStoresOnUpgrade(db, tx);
    }
  };

  request.onsuccess = () => {
    dbInstance = request.result;
    resolve(dbInstance);
  };

  request.onerror = () => reject(request.error);
  return promise;
};

const toPromise = <T>(request: IDBRequest<T>): Promise<T> => {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
  return promise;
};

export const getPlay = async <TState extends PlayState = PlayState>(
  gameId: GameId,
  printDate: string,
): Promise<PlayRecord<TState> | undefined> => {
  const db = await getDB();
  const tx = db.transaction("plays", "readonly");
  return toPromise(
    tx.objectStore("plays").get([gameId, printDate]) as IDBRequest<PlayRecord<TState> | undefined>,
  );
};

export const savePlay = async <TState extends PlayState = PlayState>(
  record: PlayRecord<TState>,
): Promise<PlayRecord<TState>> => {
  const db = await getDB();
  const tx = db.transaction("plays", "readwrite");
  await toPromise(tx.objectStore("plays").put(record));
  return record;
};

export const deletePlay = async (gameId: GameId, printDate: string): Promise<void> => {
  const db = await getDB();
  const tx = db.transaction("plays", "readwrite");
  await toPromise(tx.objectStore("plays").delete([gameId, printDate]));
};

export const getAllPlays = async (): Promise<PlayRecord[]> => {
  const db = await getDB();
  const tx = db.transaction("plays", "readonly");
  return toPromise(tx.objectStore("plays").getAll() as IDBRequest<PlayRecord[]>);
};

export const putPlays = async (records: readonly PlayRecord[]): Promise<void> => {
  if (records.length === 0) return;
  const db = await getDB();
  const tx = db.transaction("plays", "readwrite");
  const store = tx.objectStore("plays");
  for (const record of records) {
    store.put(record);
  }
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
  await promise;
};

export const fetchMonthPlayStatuses = async (
  gameId: GameId,
  year: number,
  month: number,
): Promise<DayStatusMap> => {
  const monthPrefix = `${year}-${pad(month + 1)}`;
  const range = IDBKeyRange.bound([gameId, `${monthPrefix}-01`], [gameId, `${monthPrefix}-31`]);

  const db = await getDB();
  const tx = db.transaction("plays", "readonly");
  const records = await toPromise(
    tx.objectStore("plays").getAll(range) as IDBRequest<PlayRecord[]>,
  );

  const statuses: DayStatusMap = {};
  for (const record of records) {
    statuses[record.print_date] = {
      status: record.status,
      score: record.score,
      maxScore: record.max_score,
      won: record.won,
    };
  }
  return statuses;
};

export const fetchGameStats = async (gameId: GameId): Promise<GameStatsSummary> => {
  const db = await getDB();
  const tx = db.transaction("plays", "readonly");
  const records = await toPromise(
    tx.objectStore("plays").index("by_game").getAll(gameId) as IDBRequest<PlayRecord[]>,
  );

  const attempted = records.filter((r) => r.status !== PuzzleStatus.NotAttempted);
  const completed = attempted.filter((r) => r.status === PuzzleStatus.Completed);
  const won = completed.filter((r) => r.won).length;
  const winRate = completed.length > 0 ? Math.round((won / completed.length) * 100) : 0;

  return {
    played: attempted.length,
    completed: completed.length,
    won,
    winRate,
  };
};

export const resetData = async (): Promise<void> => {
  const db = await getDB();
  const tx = db.transaction("plays", "readwrite");
  await toPromise(tx.objectStore("plays").clear());
};

export const exportData = async (): Promise<void> => {
  const dateStr = new Date().toISOString().slice(0, 10);
  const db = await getDB();
  const tx = db.transaction("plays", "readonly");
  const plays = await toPromise(tx.objectStore("plays").getAll());
  const blob = new Blob([JSON.stringify({ plays })], { type: "application/json" });
  await download(blob, `plays-${dateStr}.idb.json.gz`);
};

const download = async (blob: Blob, filename: string, compress = true): Promise<void> => {
  const targetBlob = compress
    ? await new Response(blob.stream().pipeThrough(new CompressionStream("gzip"))).blob()
    : blob;
  const blobUrl = URL.createObjectURL(targetBlob);

  const aElem = document.createElement("a");
  aElem.href = blobUrl;
  aElem.download = filename;
  aElem.type = "application/json";
  aElem.click();
  URL.revokeObjectURL(blobUrl);
};

export const upload = async (blob: Blob): Promise<void> => {
  const decompressionStream = blob.stream().pipeThrough(new DecompressionStream("gzip"));
  const decompressedBlob = await new Response(decompressionStream).blob();
  const text = await decompressedBlob.text();
  const data = JSON.parse(text) as Record<string, unknown[]>;

  const db = await getDB();
  const records: PlayRecord[] = [];

  if (Array.isArray(data.plays)) {
    for (const raw of data.plays as PlayRecord[]) {
      if (raw.game_id === "daily-connections" || raw.game_id === "weekly-connections") {
        records.push(normalizeConnectionsPlayRecord(raw as PlayRecord<ConnectionsPlayState>));
      } else {
        records.push(raw);
      }
    }
  }

  // Backward-compatible import of older v1 backup files containing legacy tables.
  if (Array.isArray(data.puzzles) && Array.isArray(data.guesses)) {
    const existingDaily = records.filter(
      (r): r is PlayRecord<ConnectionsPlayState> => r.game_id === "daily-connections",
    );
    const converted = convertLegacyTablesToPlays(
      data.puzzles as LegacyStoredPuzzle[],
      (data.categories ?? []) as LegacyStoredCategory[],
      (data.cards ?? []) as LegacyStoredCard[],
      data.guesses as LegacyStoredGuess[],
      existingDaily,
    );
    records.push(...converted);
  }

  if (records.length === 0) return;

  const tx = db.transaction("plays", "readwrite");
  const store = tx.objectStore("plays");
  for (const record of records) {
    store.put(record);
  }

  const { promise, resolve, reject } = Promise.withResolvers<void>();
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
  await promise;
};
