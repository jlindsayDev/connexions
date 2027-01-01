import type {
  ConnectionsBotCompactBranchResponse,
  ConnectionsBotSummary,
  FourByThreePuzzle,
  Puzzle,
  WordleInOnePuzzle,
  WordlePuzzle,
} from "../types.ts";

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

interface ApiErrorBody {
  message?: string;
  error?: string;
}

const parseErrorMessage = async (response: Response, fallback: string): Promise<string> => {
  try {
    const body = (await response.json()) as ApiErrorBody;
    return body.error || body.message || fallback;
  } catch {
    return fallback;
  }
};

export const fetchFreshPuzzle = async (date: string): Promise<Puzzle> => {
  const response = await fetch(`/puzzles/${date}`);
  if (!response.ok) {
    throw new Error(
      await parseErrorMessage(response, `No such puzzle. Response status: ${response.status}`),
    );
  }
  return (await response.json()) as Puzzle;
};

export const fetchConnections3x3Puzzle = async (date: string): Promise<Puzzle> => {
  const response = await fetch(`/bonus/connections-3x3/${date}`);
  if (!response.ok) {
    throw new Error(
      await parseErrorMessage(
        response,
        `No Connections 3x3 puzzle for ${date} (HTTP ${response.status}).`,
      ),
    );
  }
  return (await response.json()) as Puzzle;
};

export const fetchWordlePuzzle = async (date: string): Promise<WordlePuzzle> => {
  const response = await fetch(`/wordle/${date}`);
  if (!response.ok) {
    throw new Error(
      await parseErrorMessage(response, `No Wordle puzzle for ${date} (HTTP ${response.status}).`),
    );
  }
  return (await response.json()) as WordlePuzzle;
};

export const fetchWordleInOnePuzzle = async (date: string): Promise<WordleInOnePuzzle> => {
  const response = await fetch(`/bonus/wordle-in-one/${date}`);
  if (!response.ok) {
    throw new Error(
      await parseErrorMessage(
        response,
        `No Wordle in One puzzle for ${date} (HTTP ${response.status}).`,
      ),
    );
  }
  return (await response.json()) as WordleInOnePuzzle;
};

export const fetchFourByThreePuzzle = async (date: string): Promise<FourByThreePuzzle> => {
  const response = await fetch(`/four-by-three/${date}`);
  if (!response.ok) {
    throw new Error(
      await parseErrorMessage(
        response,
        `No Four by Three puzzle for ${date} (HTTP ${response.status}).`,
      ),
    );
  }
  return (await response.json()) as FourByThreePuzzle;
};

export const fetchConnectionsBotStats = async (date: string): Promise<ConnectionsBotSummary> => {
  const response = await fetch(`/stats/connections/${encodeURIComponent(date)}`);
  if (!response.ok) {
    throw new Error(
      await parseErrorMessage(
        response,
        `No Connections Bot report available for ${date} (HTTP ${response.status}).`,
      ),
    );
  }
  return (await response.json()) as ConnectionsBotSummary;
};

export const fetchConnectionsBotBranch = async (
  date: string,
  guessNum: number,
  solvedKey: string,
): Promise<ConnectionsBotCompactBranchResponse> => {
  const params = new URLSearchParams({
    guess: String(guessNum),
    solved: solvedKey,
  });
  const response = await fetch(
    `/stats/connections/${encodeURIComponent(date)}?${params.toString()}`,
  );
  if (!response.ok) {
    throw new Error(
      await parseErrorMessage(
        response,
        `No branch statistics for turn ${guessNum + 1} on ${date}.`,
      ),
    );
  }
  return (await response.json()) as ConnectionsBotCompactBranchResponse;
};

export const copyToClipboard = async (text: string): Promise<boolean> => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
};
