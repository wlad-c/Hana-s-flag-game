/**
 * Browser-local Flag Bingo resume state.
 *
 * Survives accidental navigation away from the page, tab refresh, and brief
 * closes. Keyed to the match pool so a new round never restores a stale board.
 * Cleared on explicit Leave / Play again.
 */

import { BINGO_CELLS, PUBLIC_BINGO_ROOM } from "./flagBingo";

export type BingoResumeState = {
  playerId: string;
  code: string;
  status: "playing" | "finished";
  poolCodes: string[];
  drawnCodes: string[];
  board: string[];
  marked: string[];
  updatedAt: number;
};

const STORAGE_KEY = "flagBingo.resume";

function canUseStorage(): boolean {
  try {
    return typeof sessionStorage !== "undefined";
  } catch {
    return false;
  }
}

/** True when both pools contain the same codes (order-independent). */
export function sameBingoPool(
  a: readonly string[] | null | undefined,
  b: readonly string[] | null | undefined,
): boolean {
  if (!a || !b || a.length === 0 || a.length !== b.length) return false;
  const set = new Set(b);
  return a.every((c) => set.has(c));
}

export function isValidBingoBoard(
  board: readonly string[] | null | undefined,
  pool: readonly string[] = [],
): boolean {
  if (!Array.isArray(board) || board.length !== BINGO_CELLS) return false;
  if (new Set(board).size !== BINGO_CELLS) return false;
  if (pool.length === 0) return board.every((c) => typeof c === "string" && c.length === 2);
  const poolSet = new Set(pool);
  return board.every((c) => poolSet.has(c));
}

export function loadBingoResume(
  playerId: string,
  code: string = PUBLIC_BINGO_ROOM,
): BingoResumeState | null {
  if (!canUseStorage() || !playerId) return null;
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as BingoResumeState;
    if (
      !parsed ||
      parsed.playerId !== playerId ||
      parsed.code !== code ||
      (parsed.status !== "playing" && parsed.status !== "finished") ||
      !Array.isArray(parsed.poolCodes) ||
      !Array.isArray(parsed.drawnCodes) ||
      !Array.isArray(parsed.board) ||
      !Array.isArray(parsed.marked) ||
      !isValidBingoBoard(parsed.board, parsed.poolCodes)
    ) {
      return null;
    }
    const marked = parsed.marked.filter(
      (c) => typeof c === "string" && parsed.board.includes(c),
    );
    return { ...parsed, marked };
  } catch {
    return null;
  }
}

export function saveBingoResume(state: BingoResumeState): void {
  if (!canUseStorage()) return;
  if (
    !state.playerId ||
    (state.status !== "playing" && state.status !== "finished") ||
    !isValidBingoBoard(state.board, state.poolCodes)
  ) {
    return;
  }
  try {
    const marked = state.marked.filter((c) => state.board.includes(c));
    const payload: BingoResumeState = {
      playerId: state.playerId,
      code: state.code || PUBLIC_BINGO_ROOM,
      status: state.status,
      poolCodes: [...state.poolCodes],
      drawnCodes: [...state.drawnCodes],
      board: [...state.board],
      marked,
      updatedAt: state.updatedAt || Date.now(),
    };
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    /* ignore — persistence is best-effort */
  }
}

export function clearBingoResume(): void {
  if (!canUseStorage()) return;
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * Pick a board + marks to restore for the current match pool.
 * Prefers the live seat when it still matches; otherwise the local resume.
 */
export function resumeBoardForPool(
  pool: readonly string[],
  prev: { board?: string[]; marked?: string[] } | null | undefined,
  cached: BingoResumeState | null,
): { board: string[]; marked: string[] } | null {
  if (isValidBingoBoard(prev?.board, pool)) {
    const board = prev!.board!;
    const marked = Array.isArray(prev!.marked)
      ? prev!.marked.filter((c) => board.includes(c) && pool.includes(c))
      : [];
    return { board, marked };
  }
  if (
    cached &&
    sameBingoPool(cached.poolCodes, pool) &&
    isValidBingoBoard(cached.board, pool)
  ) {
    const marked = cached.marked.filter(
      (c) => cached.board.includes(c) && pool.includes(c),
    );
    return { board: cached.board, marked };
  }
  return null;
}
