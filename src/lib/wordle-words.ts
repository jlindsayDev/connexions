import rawSolutions from "../data/wordle-solutions.txt?raw";
import { type LetterState, splitGraphemes, WORD_LENGTH } from "../games/wordle-base.ts";

export interface EvaluatedWordleGuess {
  word: string;
  states: readonly LetterState[];
}

const ORDINALS = ["1st", "2nd", "3rd", "4th", "5th"] as const;

export const VALID_WORDLE_SOLUTIONS: readonly string[] = rawSolutions
  .split(/\r?\n/)
  .map((word) => word.trim().toUpperCase())
  .filter((word) => word.length === WORD_LENGTH);

export const VALID_WORDLE_SOLUTION_SET: ReadonlySet<string> = new Set(VALID_WORDLE_SOLUTIONS);

/**
 * Checks whether a guess is in the valid Wordle solution list (also allowing
 * the puzzle's own solution in case a newer daily edition uses an added word).
 */
export const isValidWordleSolution = (guess: string, currentSolution?: string): boolean => {
  const normalized = guess.toUpperCase();
  if (VALID_WORDLE_SOLUTION_SET.has(normalized)) return true;
  return currentSolution !== undefined && normalized === currentSolution.toUpperCase();
};

/**
 * Enforces Wordle Hard Mode rules:
 * - Every revealed green letter must stay locked in its exact position.
 * - Every revealed yellow/green letter must appear at least as many times
 *   as it was revealed in any prior guess.
 * Returns a human-readable violation message, or null when valid.
 */
export const validateHardModeGuess = (
  guess: string,
  priorGuesses: readonly EvaluatedWordleGuess[],
): string | null => {
  const guessChars = splitGraphemes(guess.toUpperCase());

  // 1. Check exact locked green positions first.
  for (const prev of priorGuesses) {
    const prevChars = splitGraphemes(prev.word.toUpperCase());
    for (let i = 0; i < WORD_LENGTH; i++) {
      if (prev.states[i] === "correct" && guessChars[i] !== prevChars[i]) {
        return `${ORDINALS[i]} letter must be ${prevChars[i]}.`;
      }
    }
  }

  // 2. Check minimum required occurrences of all revealed (green + yellow) letters.
  const maxRequired = new Map<string, number>();
  for (const prev of priorGuesses) {
    const prevChars = splitGraphemes(prev.word.toUpperCase());
    const revealedInGuess = new Map<string, number>();
    for (let i = 0; i < WORD_LENGTH; i++) {
      if (prev.states[i] === "correct" || prev.states[i] === "present") {
        const ch = prevChars[i];
        revealedInGuess.set(ch, (revealedInGuess.get(ch) ?? 0) + 1);
      }
    }
    for (const [ch, count] of revealedInGuess) {
      if (count > (maxRequired.get(ch) ?? 0)) {
        maxRequired.set(ch, count);
      }
    }
  }

  const guessCounts = new Map<string, number>();
  for (const ch of guessChars) {
    guessCounts.set(ch, (guessCounts.get(ch) ?? 0) + 1);
  }

  for (const [ch, requiredCount] of maxRequired) {
    if ((guessCounts.get(ch) ?? 0) < requiredCount) {
      return requiredCount === 1
        ? `Guess must contain ${ch}.`
        : `Guess must contain at least ${requiredCount} ${ch}s.`;
    }
  }

  return null;
};

/**
 * Allocation-light check verifying whether `candidate` produces the exact
 * same two-pass Wordle feedback pattern as `states` for `guess`.
 */
const matchesWordlePattern = (
  guess: string,
  candidate: string,
  states: readonly LetterState[],
): boolean => {
  const remaining = new Uint8Array(26);

  for (let i = 0; i < WORD_LENGTH; i++) {
    const isExact = guess.charCodeAt(i) === candidate.charCodeAt(i);
    if (states[i] === "correct") {
      if (!isExact) return false;
    } else {
      if (isExact) return false;
      const candCode = candidate.charCodeAt(i) - 65;
      if (candCode >= 0 && candCode < 26) {
        remaining[candCode]++;
      }
    }
  }

  for (let i = 0; i < WORD_LENGTH; i++) {
    if (states[i] === "correct") continue;
    const guessCode = guess.charCodeAt(i) - 65;
    const hasRemaining = guessCode >= 0 && guessCode < 26 && remaining[guessCode] > 0;
    if (states[i] === "present") {
      if (!hasRemaining) return false;
      remaining[guessCode]--;
    } else if (hasRemaining) {
      return false;
    }
  }

  return true;
};

/**
 * Computes the count of valid remaining solutions after each guess in sequence.
 */
export const computeRemainingSolutionCounts = (
  evaluatedGuesses: readonly EvaluatedWordleGuess[],
  solution: string,
): number[] => {
  if (evaluatedGuesses.length === 0) return [];

  const normalizedSolution = solution.toUpperCase();
  let candidates: readonly string[] = VALID_WORDLE_SOLUTION_SET.has(normalizedSolution)
    ? VALID_WORDLE_SOLUTIONS
    : [...VALID_WORDLE_SOLUTIONS, normalizedSolution];

  const counts: number[] = [];
  for (const { word, states } of evaluatedGuesses) {
    const upperGuess = word.toUpperCase();
    candidates = candidates.filter((candidate) =>
      matchesWordlePattern(upperGuess, candidate, states),
    );
    counts.push(candidates.length);
  }

  return counts;
};
