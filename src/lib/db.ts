import {
  type DayStatusMap,
  type GameState,
  PuzzleStatus,
  type StoredCard,
  type StoredCategory,
  type StoredGuess,
  type StoredPuzzle,
} from "../types.ts";
import { fromBase64, pad, toBase64 } from "./utils.ts";

const DB_NAME = "PuzzlesDatabase";
const DB_VERSION = 1;

let dbInstance: IDBDatabase | null = null;

const getDB = (): Promise<IDBDatabase> => {
  if (dbInstance) {
    return Promise.resolve(dbInstance);
  }

  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;

      if (!db.objectStoreNames.contains("puzzles")) {
        const store = db.createObjectStore("puzzles", {
          keyPath: "id",
          autoIncrement: true,
        });
        store.createIndex("print_date", "print_date", { unique: true });
      }

      if (!db.objectStoreNames.contains("categories")) {
        const store = db.createObjectStore("categories", {
          keyPath: "id",
          autoIncrement: true,
        });
        store.createIndex("puzzle_id", "puzzle_id", { unique: false });
      }

      if (!db.objectStoreNames.contains("cards")) {
        const store = db.createObjectStore("cards", {
          keyPath: "id",
          autoIncrement: true,
        });
        store.createIndex("puzzle_id", "puzzle_id", { unique: false });
        store.createIndex("category_id", "category_id", {
          unique: false,
        });
      }

      if (!db.objectStoreNames.contains("guesses")) {
        const store = db.createObjectStore("guesses", {
          keyPath: "id",
          autoIncrement: true,
        });
        store.createIndex("puzzle_id", "puzzle_id", { unique: false });
        store.createIndex("puzzle_guess", ["puzzle_id", "guess"], {
          unique: false,
        });
      }
    };

    request.onsuccess = (event) => {
      dbInstance = (event.target as IDBOpenDBRequest).result;
      resolve(dbInstance);
    };

    request.onerror = (event) => reject((event.target as IDBOpenDBRequest).error);
  });
};

const toPromise = <T>(request: IDBRequest<T>): Promise<T> => {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
};

export const fetchDaysDownloaded = async (date: Date): Promise<Record<number, PuzzleStatus>> => {
  const year = date.getFullYear();
  const month = date.getMonth();
  const prefix = `${year}-${pad(month + 1)}-`;
  const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`);

  const db = await getDB();
  const tx = db.transaction("puzzles", "readonly");
  const puzzles = await toPromise(
    tx.objectStore("puzzles").index("print_date").getAll(range) as IDBRequest<StoredPuzzle[]>,
  );

  const days = puzzles.map(({ print_date, status }) => [
    Number.parseInt(print_date.substring(8), 10),
    status,
  ]);
  return Object.fromEntries(days) as Record<number, PuzzleStatus>;
};

export const fetchMonthStatuses = async (year: number, month: number): Promise<DayStatusMap> => {
  const prefix = `${year}-${pad(month + 1)}-`;
  const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`);

  const db = await getDB();
  const tx = db.transaction("puzzles", "readonly");
  const puzzles = await toPromise(
    tx.objectStore("puzzles").index("print_date").getAll(range) as IDBRequest<StoredPuzzle[]>,
  );

  const statuses: DayStatusMap = {};
  for (const puzzle of puzzles) {
    statuses[puzzle.print_date] = puzzle.status;
  }
  return statuses;
};

export const upsertPuzzleStatus = async (
  printDate: string,
  status: PuzzleStatus,
): Promise<void> => {
  const db = await getDB();
  const tx = db.transaction("puzzles", "readwrite");
  const store = tx.objectStore("puzzles");
  const existing = await toPromise(
    store.index("print_date").get(printDate) as IDBRequest<StoredPuzzle | undefined>,
  );

  if (existing) {
    await toPromise(store.put({ ...existing, status }));
  } else {
    await toPromise(store.add({ print_date: printDate, status }));
  }
};

export const fetchGameState = async ({
  puzzle_id,
  print_date,
}: {
  puzzle_id?: number;
  print_date?: string;
}): Promise<GameState | null> => {
  const db = await getDB();
  const tx = db.transaction(["puzzles", "cards", "categories"], "readonly");
  const puzzleStore = tx.objectStore("puzzles");

  let puzzleReq: IDBRequest<StoredPuzzle | undefined>;
  if (puzzle_id !== undefined) {
    puzzleReq = puzzleStore.get(puzzle_id) as IDBRequest<StoredPuzzle | undefined>;
  } else if (print_date !== undefined) {
    puzzleReq = puzzleStore.index("print_date").get(print_date) as IDBRequest<
      StoredPuzzle | undefined
    >;
  } else {
    return null;
  }

  const puzzle = await toPromise(puzzleReq);
  if (!puzzle) return null;

  const cards = await toPromise(
    tx.objectStore("cards").index("puzzle_id").getAll(puzzle.id) as IDBRequest<StoredCard[]>,
  );
  const categories = await toPromise(
    tx.objectStore("categories").index("puzzle_id").getAll(puzzle.id) as IDBRequest<
      StoredCategory[]
    >,
  );

  const decodedCards = cards.map((c) => ({
    ...c,
    content: fromBase64(c.content),
  }));
  const decodedCategories = categories.map((c) => ({
    ...c,
    title: fromBase64(c.title),
  }));

  return { puzzle, cards: decodedCards, categories: decodedCategories };
};

export const addGameState = async ({
  puzzle,
  cards,
  categories,
}: {
  puzzle: { print_date: string };
  cards?: { position: number; content: string; category_id: number }[];
  categories?: { id: number; title: string }[];
}): Promise<number> => {
  const validCards = Boolean(cards && cards.length === 16);
  const validCategories = Boolean(categories && categories.length === 4);
  const isValid = validCards && validCategories;

  const db = await getDB();
  const tx = db.transaction(["puzzles", "categories", "cards"], "readwrite");

  const puzzle_id = (await toPromise(
    tx.objectStore("puzzles").add({
      print_date: puzzle.print_date,
      status: isValid ? PuzzleStatus.NotAttempted : PuzzleStatus.Broken,
    }),
  )) as number;

  if (!isValid || !cards || !categories) return puzzle_id;

  const cardMapping = Map.groupBy(cards, ({ category_id }) => category_id);

  for (let i = 0; i < categories.length; i++) {
    const category = categories[i];
    if (!category) {
      continue;
    }

    const category_id = (await toPromise(
      tx.objectStore("categories").add({
        puzzle_id,
        difficulty: i,
        title: toBase64(category.title),
      }),
    )) as number;

    const catCards = cardMapping.get(category.id) ?? [];
    for (const card of catCards) {
      await toPromise(
        tx.objectStore("cards").add({
          position: card.position,
          content: toBase64(card.content),
          category_id,
          puzzle_id,
        }),
      );
    }
  }

  return puzzle_id;
};

export const addGuess = async (
  { id: puzzle_id }: { id: number },
  guess: string,
  category_id: number | null = null,
): Promise<StoredGuess> => {
  const db = await getDB();
  const tx = db.transaction("guesses", "readwrite");
  const store = tx.objectStore("guesses");

  const guess_id = await toPromise(store.add({ puzzle_id, category_id, guess }));
  const guessObj = await toPromise(store.get(guess_id) as IDBRequest<StoredGuess | undefined>);

  if (!guessObj) {
    throw new Error("Guess was not properly added");
  }
  return guessObj;
};

export const getGuess = async (
  { id: puzzle_id }: { id: number },
  guess: string,
): Promise<StoredGuess | undefined> => {
  const db = await getDB();
  const tx = db.transaction("guesses", "readonly");
  return toPromise(
    tx.objectStore("guesses").index("puzzle_guess").get([puzzle_id, guess]) as IDBRequest<
      StoredGuess | undefined
    >,
  );
};

export const getGuesses = async ({ id: puzzle_id }: { id: number }): Promise<StoredGuess[]> => {
  const db = await getDB();
  const tx = db.transaction("guesses", "readonly");
  return toPromise(
    tx.objectStore("guesses").index("puzzle_id").getAll(puzzle_id) as IDBRequest<StoredGuess[]>,
  );
};

export const clearGuesses = async ({ id: puzzle_id }: { id: number }): Promise<void> => {
  const db = await getDB();
  const tx = db.transaction("guesses", "readwrite");
  const index = tx.objectStore("guesses").index("puzzle_id");
  const guesses = await toPromise(index.getAll(puzzle_id) as IDBRequest<StoredGuess[]>);

  for (const { id } of guesses) {
    await toPromise(tx.objectStore("guesses").delete(id));
  }
};

export const resetData = async (): Promise<void> => {
  const db = await getDB();
  const tx = db.transaction(db.objectStoreNames, "readwrite");
  for (let i = 0; i < db.objectStoreNames.length; i++) {
    const storeName = db.objectStoreNames.item(i);
    if (storeName) {
      tx.objectStore(storeName).clear();
    }
  }
};

const exportStores = async (db: IDBDatabase, storeNames: string[]): Promise<string> => {
  const data: Record<string, unknown[]> = {};
  const tx = db.transaction(storeNames, "readonly");
  for (const name of storeNames) {
    data[name] = await toPromise(tx.objectStore(name).getAll());
  }
  return JSON.stringify(data);
};

export const exportData = async (): Promise<void> => {
  const dateStr = new Date().toISOString().substring(0, 10);
  const db = await getDB();

  const mainData = await exportStores(db, ["puzzles", "categories", "cards"]);
  const mainBlob = new Blob([mainData], { type: "application/json" });
  await download(mainBlob, `connexions-${dateStr}.idb.json.gz`);

  const guessData = await exportStores(db, ["guesses"]);
  const guessBlob = new Blob([guessData], { type: "application/json" });
  await download(guessBlob, `guesses-${dateStr}.idb.json.gz`);
};

const download = async (blob: Blob, filename: string, compress = true): Promise<void> => {
  let blobUrl: string;

  if (compress) {
    const compressedStream = blob.stream().pipeThrough(new CompressionStream("gzip"));
    const compressedBlob = await new Response(compressedStream).blob();
    blobUrl = URL.createObjectURL(compressedBlob);
  } else {
    blobUrl = URL.createObjectURL(blob);
  }

  const aElem = document.createElement("a");
  aElem.href = blobUrl;
  aElem.download = filename;
  aElem.type = "application/json";
  document.body.appendChild(aElem);
  aElem.click();
  document.body.removeChild(aElem);
  URL.revokeObjectURL(blobUrl);
};

export const upload = async (blob: Blob): Promise<void> => {
  const decompressionStream = blob.stream().pipeThrough(new DecompressionStream("gzip"));
  const decompressedBlob = await new Response(decompressionStream).blob();
  const text = await decompressedBlob.text();
  const data = JSON.parse(text) as Record<string, unknown[]>;

  const db = await getDB();
  const storeNames = Object.keys(data).filter((name) => db.objectStoreNames.contains(name));

  if (storeNames.length === 0) return;

  const tx = db.transaction(storeNames, "readwrite");
  for (const storeName of storeNames) {
    const store = tx.objectStore(storeName);
    for (const item of data[storeName]) {
      store.put(item);
    }
  }

  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
};
