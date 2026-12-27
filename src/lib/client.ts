import type { Puzzle } from "../types.ts";

export const requestNotifications = async (e: MouseEvent): Promise<void> => {
  const button = e.target as HTMLButtonElement | null;

  const permission = await Notification.requestPermission();
  if (permission === "granted") {
    new Notification("LEVEL UP", { body: "You did it!" });
    if (button) {
      button.disabled = true;
    }
  }
};

export const fetchFreshPuzzle = async (date: string): Promise<Puzzle> => {
  const response = await fetch(`/puzzles/${date}`);
  if (!response.ok) {
    throw new Error(`No such puzzle. Response status: ${response.status}`);
  }
  return (await response.json()) as Puzzle;
};
