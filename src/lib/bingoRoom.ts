/**
 * Flag Bingo room sync — Firestore when online, BroadcastChannel local
 * rooms when Firebase auth is unavailable (dev / offline).
 *
 * Room documents never store the future draw pile (only codes already
 * drawn). The next flag is chosen inside a transaction by whichever
 * client advances the round once every seated player is ready.
 */

import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  runTransaction,
  setDoc,
  updateDoc,
  type Transaction,
  type Unsubscribe,
} from "firebase/firestore";
import { auth, db, ensureAnonymousAuth } from "./firebase";
import {
  generateBingoBoard,
  generateRoomCode,
  hasBingo,
  isValidRoomCode,
  normalizeRoomCode,
  pickNextDraw,
  PUBLIC_BINGO_ROOM,
  selectMatchPool,
} from "./flagBingo";
import {
  clearBingoResume,
  loadBingoResume,
  resumeBoardForPool,
  sameBingoPool,
  saveBingoResume,
  type BingoResumeState,
} from "./bingoSession";
import { DEFAULT_AVATAR_ID } from "./avatars";

export { PUBLIC_BINGO_ROOM };

export type BingoRoomStatus = "lobby" | "playing" | "finished";

export type BingoPlayer = {
  id: string;
  displayName: string;
  avatarId: string;
  /** 25 country codes once the game has started; empty in lobby. */
  board: string[];
  /**
   * Country codes the player has manually confirmed on their board after
   * those flags were drawn. Educational mode — never auto-mark from draws.
   */
  marked: string[];
  ready: boolean;
  joinedAt: number;
  /** Heartbeat timestamp; seats that stop beating are treated as gone. */
  lastSeen?: number;
};

export const BINGO_HEARTBEAT_MS = 10_000;
const STALE_SEAT_MS = 40_000;

/**
 * A seat counts as present only while its client keeps heartbeating.
 * Seats written by older builds have no `lastSeen` and are always stale,
 * so abandoned tabs can never block the "everyone ready" draw.
 */
export function isSeatActive(
  p: Pick<BingoPlayer, "lastSeen"> | undefined,
  now = Date.now(),
): boolean {
  return !!p && typeof p.lastSeen === "number" && p.lastSeen >= now - STALE_SEAT_MS;
}

const ABANDONED_SEAT_MS = 5 * 60_000;

/**
 * Whether a seat still holds a place in the match for deciding when it ENDS.
 * Much longer than `isSeatActive`: a phone that locks for a minute must not
 * have its game ended by someone else's win, even though the draws stopped
 * waiting for it after 40 s.
 */
function isSeatInMatch(
  p: Pick<BingoPlayer, "lastSeen" | "board"> | undefined,
  now: number,
): boolean {
  return (
    !!p &&
    Array.isArray(p.board) &&
    p.board.length === 25 &&
    typeof p.lastSeen === "number" &&
    p.lastSeen >= now - ABANDONED_SEAT_MS
  );
}

export type BingoRoom = {
  code: string;
  status: BingoRoomStatus;
  hostId: string;
  playerIds: string[];
  /**
   * The 64 country codes in play for this match. Empty in lobby; set once
   * at start. Boards and draws are always subsets of this pool.
   */
  poolCodes: string[];
  drawnCodes: string[];
  /** First player to complete a line (kept alongside `winners` for older clients). */
  winnerId: string | null;
  winnerName: string | null;
  /**
   * Everyone who has completed a line this match, in finishing order. The
   * match keeps drawing for the rest and only becomes "finished" once every
   * present seat is in this list. Missing on rooms written by older builds.
   */
  winners?: BingoWinner[];
  createdAt: number;
  updatedAt: number;
};

export type BingoWinner = { id: string; name: string };

type SeatLookup = (id: string) => Pick<BingoPlayer, "board" | "marked"> | undefined;

/**
 * Finishing order for the CURRENT match. Tabs still running a build from
 * before `winners` existed neither write nor clear it (their Start / Play
 * again leave the previous match's list behind), so each entry only counts
 * while that player's board really has a line. A winner whose seat is gone
 * cannot be checked and is kept.
 */
export function roomWinners(
  room: Pick<BingoRoom, "winners" | "winnerId" | "winnerName">,
  seat: SeatLookup,
): BingoWinner[] {
  const listed = Array.isArray(room.winners)
    ? room.winners
    : room.winnerId
      ? [{ id: room.winnerId, name: room.winnerName ?? "Someone" }]
      : [];
  return listed.filter((w) => {
    const p = seat(w.id);
    return !p || hasBingo(p.board ?? [], p.marked ?? []);
  });
}

function seatsLookup(seats: readonly { id: string; exists(): boolean; data(): unknown }[]): SeatLookup {
  const byId = new Map<string, BingoPlayer>();
  for (const ps of seats) if (ps.exists()) byId.set(ps.id, ps.data() as BingoPlayer);
  return (id) => byId.get(id);
}

function emptyRoom(
  code: string,
  hostId: string,
  playerIds: string[],
  now: number,
): BingoRoom {
  return {
    code,
    status: "lobby",
    hostId,
    playerIds,
    poolCodes: [],
    drawnCodes: [],
    winnerId: null,
    winnerName: null,
    winners: [],
    createdAt: now,
    updatedAt: now,
  };
}

export type BingoSeat = {
  displayName: string;
  avatarId: string;
};

export type BingoRoomSnapshot = {
  room: BingoRoom;
  players: BingoPlayer[];
  /** True when this client is using the in-tab local fallback, not Firestore. */
  local: boolean;
};

const COLLECTION = "bingoRooms";
/** Open public lobby — anyone on the site can sit here. */
const MAX_PLAYERS = 32;

// ── Local (BroadcastChannel) fallback ──────────────────────────────────

type LocalStore = {
  room: BingoRoom;
  players: Map<string, BingoPlayer>;
};

const localRooms = new Map<string, LocalStore>();
const localListeners = new Map<string, Set<(snap: BingoRoomSnapshot) => void>>();
let localChannel: BroadcastChannel | null = null;

function getLocalChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  if (!localChannel) {
    localChannel = new BroadcastChannel("flag-bingo-rooms");
    localChannel.onmessage = (ev: MessageEvent) => {
      const data = ev.data as { type: string; code: string; store?: SerializedLocal };
      if (!data?.code) return;
      if (data.type === "sync" && data.store) {
        localRooms.set(data.code, deserializeLocal(data.store));
        emitLocal(data.code);
      } else if (data.type === "request" && localRooms.has(data.code)) {
        broadcastLocal(data.code);
      }
    };
  }
  return localChannel;
}

type SerializedLocal = {
  room: BingoRoom;
  players: BingoPlayer[];
};

function serializeLocal(store: LocalStore): SerializedLocal {
  return { room: store.room, players: [...store.players.values()] };
}

function deserializeLocal(data: SerializedLocal): LocalStore {
  return {
    room: data.room,
    players: new Map(data.players.map((p) => [p.id, p])),
  };
}

function emitLocal(code: string) {
  const store = localRooms.get(code);
  const listeners = localListeners.get(code);
  if (!store || !listeners) return;
  const snap: BingoRoomSnapshot = {
    room: store.room,
    players: store.room.playerIds
      .map((id) => store.players.get(id))
      .filter((p): p is BingoPlayer => !!p),
    local: true,
  };
  for (const cb of listeners) cb(snap);
}

function broadcastLocal(code: string) {
  const store = localRooms.get(code);
  const ch = getLocalChannel();
  if (!store || !ch) return;
  ch.postMessage({ type: "sync", code, store: serializeLocal(store) });
}

function mutateLocal(code: string, fn: (store: LocalStore) => void) {
  const store = localRooms.get(code);
  if (!store) throw new Error(`Room ${code} not found`);
  fn(store);
  store.room = { ...store.room, updatedAt: Date.now() };
  localRooms.set(code, store);
  broadcastLocal(code);
  emitLocal(code);
}

function subscribeLocal(
  code: string,
  onUpdate: (snap: BingoRoomSnapshot) => void,
): Unsubscribe {
  getLocalChannel()?.postMessage({ type: "request", code });
  let set = localListeners.get(code);
  if (!set) {
    set = new Set();
    localListeners.set(code, set);
  }
  set.add(onUpdate);
  if (localRooms.has(code)) emitLocal(code);
  return () => {
    set!.delete(onUpdate);
    if (set!.size === 0) localListeners.delete(code);
  };
}

/** Stable-enough guest id for the local/offline path (per browser tab). */
function localClientId(): string {
  const key = "flagBingo.localClientId";
  try {
    const existing = sessionStorage.getItem(key);
    if (existing) return existing;
    const id = `local-${Math.random().toString(36).slice(2, 10)}`;
    sessionStorage.setItem(key, id);
    return id;
  } catch {
    return `local-${Math.random().toString(36).slice(2, 10)}`;
  }
}

async function resolvePlayerId(): Promise<{ id: string; local: boolean }> {
  const uid = await ensureAnonymousAuth();
  if (uid && auth?.currentUser) return { id: uid, local: false };
  return { id: localClientId(), local: true };
}

/**
 * Whether mutations/subscriptions should use the in-tab local store.
 * The shared PUBLIC lobby must NEVER stay on a stale local copy once
 * Firebase auth is available — that was splitting phones into solo matches.
 */
function useLocalStore(code: string): boolean {
  const normalized = normalizeRoomCode(code);
  if (normalized === PUBLIC_BINGO_ROOM && auth?.currentUser) {
    if (localRooms.has(normalized)) {
      localRooms.delete(normalized);
    }
    return false;
  }
  return localRooms.has(normalized);
}

function firestoreErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return String(err);
}

// ── Public API ─────────────────────────────────────────────────────────

export async function createBingoRoom(seat: BingoSeat): Promise<{
  code: string;
  playerId: string;
  local: boolean;
}> {
  const { id: playerId, local } = await resolvePlayerId();
  const now = Date.now();
  let code = generateRoomCode();

  if (local) {
    // Avoid colliding with an in-memory room still open in another tab.
    for (let i = 0; i < 5 && localRooms.has(code); i++) code = generateRoomCode();
    const player: BingoPlayer = {
      id: playerId,
      displayName: seat.displayName.slice(0, 48) || "Player",
      avatarId: seat.avatarId || DEFAULT_AVATAR_ID,
      board: [],
      marked: [],
      ready: false,
      joinedAt: now,
    };
    const room = emptyRoom(code, playerId, [playerId], now);
    localRooms.set(code, { room, players: new Map([[playerId, player]]) });
    getLocalChannel();
    broadcastLocal(code);
    return { code, playerId, local: true };
  }

  const player: BingoPlayer = {
    id: playerId,
    displayName: seat.displayName.slice(0, 48) || "Player",
    avatarId: seat.avatarId || DEFAULT_AVATAR_ID,
    board: [],
    marked: [],
    ready: false,
    joinedAt: now,
  };

  // Try a few codes in case of collision. If Firestore rejects the write
  // (rules not deployed yet, offline, etc.) fall back to a local room so
  // the section still works in this browser.
  try {
    for (let attempt = 0; attempt < 6; attempt++) {
      code = attempt === 0 ? code : generateRoomCode();
      const roomRef = doc(db, COLLECTION, code);
      const existing = await getDoc(roomRef);
      if (existing.exists()) continue;

      const room = emptyRoom(code, playerId, [playerId], now);
      await setDoc(roomRef, room);
      await setDoc(doc(db, COLLECTION, code, "players", playerId), player);
      return { code, playerId, local: false };
    }
  } catch (err) {
    console.warn("Firestore bingo create failed; using local room.", err);
    for (let i = 0; i < 5 && localRooms.has(code); i++) code = generateRoomCode();
    const room = emptyRoom(code, playerId, [playerId], now);
    localRooms.set(code, { room, players: new Map([[playerId, player]]) });
    getLocalChannel();
    broadcastLocal(code);
    return { code, playerId, local: true };
  }
  throw new Error("Could not allocate a free room code — try again");
}

/**
 * Open Flag Bingo: join the single shared lobby (creating it if needed).
 * No room code — everyone who opens the section lands here.
 *
 * Cross-device sync requires Firestore. When anonymous auth works we NEVER
 * fall back to a per-tab local lobby (that made each phone its own match).
 * Local mode is only for true offline / missing Firebase config.
 */
export async function joinOpenBingoLobby(seat: BingoSeat): Promise<{
  code: string;
  playerId: string;
  local: boolean;
  /** True when this join restored an existing mid-match card (not a late deal). */
  resumed: boolean;
}> {
  const code = PUBLIC_BINGO_ROOM;
  const { id: playerId, local } = await resolvePlayerId();
  const now = Date.now();
  const cached = loadBingoResume(playerId, code);
  let resumed = false;

  const buildPlayer = (
    status: BingoRoomStatus,
    poolCodes: readonly string[] = [],
    resume: { board: string[]; marked: string[] } | null = null,
  ): BingoPlayer => ({
    id: playerId,
    displayName: seat.displayName.slice(0, 48) || "Player",
    avatarId: seat.avatarId || DEFAULT_AVATAR_ID,
    // Resume the same card when returning mid-match; otherwise deal fresh.
    board:
      status === "playing" && resume
        ? resume.board
        : status === "playing" && poolCodes.length > 0
          ? generateBingoBoard(poolCodes)
          : [],
    marked: status === "playing" && resume ? resume.marked : [],
    ready: false,
    joinedAt: now,
    lastSeen: now,
  });

  const ensureLocal = () => {
    // Tab refresh wipes the in-memory local room — restore the in-progress
    // match from sessionStorage so the same card / draws come back.
    if (!localRooms.has(code) && cached?.status === "playing") {
      const room = emptyRoom(code, playerId, [playerId], now);
      room.status = "playing";
      room.poolCodes = [...cached.poolCodes];
      room.drawnCodes = [...cached.drawnCodes];
      const player = buildPlayer(
        "playing",
        cached.poolCodes,
        { board: cached.board, marked: cached.marked },
      );
      player.joinedAt = cached.updatedAt || now;
      localRooms.set(code, {
        room,
        players: new Map([[playerId, player]]),
      });
      getLocalChannel();
      broadcastLocal(code);
      return { code, playerId, local: true as const, resumed: true };
    }

    if (!localRooms.has(code)) {
      localRooms.set(code, {
        room: emptyRoom(code, playerId, [], now),
        players: new Map(),
      });
      getLocalChannel();
    }
    mutateLocal(code, (s) => {
      if (!s.players.has(playerId) && s.room.playerIds.length >= MAX_PLAYERS) {
        throw new Error(`This lobby is full (${MAX_PLAYERS} players max)`);
      }
      let status: BingoRoomStatus =
        s.room.status === "finished" ? "lobby" : s.room.status;
      let pool = Array.isArray(s.room.poolCodes) ? s.room.poolCodes : [];
      let drawnCodes = Array.isArray(s.room.drawnCodes) ? s.room.drawnCodes : [];

      const prev = s.players.get(playerId);
      const resume =
        status === "playing" ? resumeBoardForPool(pool, prev, cached) : null;
      if (resume) resumed = true;
      // Solo return to a still-running match: keep the room, don't lobby-reset.
      const canResumeAlone =
        status === "playing" &&
        (!!resume ||
          (cached?.status === "playing" &&
            sameBingoPool(cached.poolCodes, pool)));
      if (
        status !== "lobby" &&
        s.room.playerIds.every((id) => id === playerId || !isSeatActive(s.players.get(id), now)) &&
        !canResumeAlone
      ) {
        status = "lobby";
        pool = [];
        drawnCodes = [];
        s.room.status = "lobby";
        s.room.poolCodes = [];
        s.room.drawnCodes = [];
        s.room.winnerId = null;
        s.room.winnerName = null;
        s.room.winners = [];
      } else if (status === "playing" && cached && sameBingoPool(cached.poolCodes, pool)) {
        // Prefer the longer drawn list (room may be empty after a refresh).
        if (drawnCodes.length < cached.drawnCodes.length) {
          drawnCodes = [...cached.drawnCodes];
          s.room.drawnCodes = drawnCodes;
        }
      }

      const player = buildPlayer(status, pool, resume);
      // Finished open lobby: late arrivals wait for the next round.
      if (s.room.status === "finished") {
        player.board = [];
        player.marked = [];
      }
      const isNew = !s.players.has(playerId);
      if (isNew) {
        s.players.set(playerId, player);
        s.room.playerIds = [...s.room.playerIds, playerId];
        if (!s.room.hostId) s.room.hostId = playerId;
        if (status === "playing") {
          for (const id of s.room.playerIds) {
            const p = s.players.get(id);
            if (!p) continue;
            s.players.set(id, { ...p, ready: false });
          }
        }
      } else {
        const existing = s.players.get(playerId)!;
        s.players.set(playerId, {
          ...existing,
          displayName: player.displayName,
          avatarId: player.avatarId,
          lastSeen: now,
          board: resume?.board ?? (existing.board.length === 25 ? existing.board : player.board),
          marked:
            resume?.marked ??
            (Array.isArray(existing.marked) ? existing.marked : []),
        });
      }
    });
    broadcastLocal(code);
    return { code, playerId, local: true as const, resumed };
  };

  // No Firebase identity → truly offline. Same-browser tabs can still play
  // via BroadcastChannel; phones cannot.
  if (local) return ensureLocal();

  // Drop any stale in-memory PUBLIC room so subscribe/mutations hit Firestore.
  localRooms.delete(code);

  const roomRef = doc(db, COLLECTION, code);
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await runTransaction(db, async (tx) => {
        const roomSnap = await tx.get(roomRef);
        const playerRef = doc(db, COLLECTION, code, "players", playerId);

        if (!roomSnap.exists()) {
          // Empty Firestore room: resume a local mid-game snapshot if we have one.
          if (cached?.status === "playing" && cached.poolCodes.length > 0) {
            const room = emptyRoom(code, playerId, [playerId], now);
            room.status = "playing";
            room.poolCodes = [...cached.poolCodes];
            room.drawnCodes = [...cached.drawnCodes];
            tx.set(roomRef, room);
            tx.set(
              playerRef,
              buildPlayer("playing", cached.poolCodes, {
                board: cached.board,
                marked: cached.marked,
              }),
            );
            resumed = true;
            return;
          }
          const room = emptyRoom(code, playerId, [playerId], now);
          tx.set(roomRef, room);
          tx.set(playerRef, buildPlayer("lobby"));
          return;
        }

        const room = roomSnap.data() as BingoRoom;
        const t = Date.now();
        const roomIds = Array.isArray(room.playerIds) ? room.playerIds : [];
        const otherIds = roomIds.filter((id) => id !== playerId);

        // All reads before writes (Firestore transaction rule).
        const existingPlayer = await tx.get(playerRef);
        const otherSnaps = await Promise.all(
          otherIds.map((pid) => tx.get(doc(db, COLLECTION, code, "players", pid))),
        );
        const activeOthers = otherSnaps.filter(
          (ps) => ps.exists() && isSeatActive(ps.data() as BingoPlayer, t),
        );
        const staleOthers = otherSnaps.filter(
          (ps) => !activeOthers.includes(ps),
        );
        if (activeOthers.length >= MAX_PLAYERS) {
          throw new Error(`This lobby is full (${MAX_PLAYERS} players max)`);
        }

        let status: BingoRoomStatus = room.status;
        let pool = Array.isArray(room.poolCodes) ? room.poolCodes : [];
        let drawnCodes = Array.isArray(room.drawnCodes) ? room.drawnCodes : [];
        const prev = existingPlayer.exists()
          ? (existingPlayer.data() as BingoPlayer)
          : null;

        // Nobody else is really here. Reset abandoned matches — but NOT when
        // this same player is coming back to their in-progress card.
        const canResumeAlone =
          status === "playing" &&
          (pool.length > 0
            ? !!resumeBoardForPool(pool, prev, cached)
            : !!(
                cached?.status === "playing" &&
                cached.poolCodes.length > 0 &&
                activeOthers.length === 0
              ));
        const resetRoom =
          activeOthers.length === 0 && status !== "lobby" && !canResumeAlone;
        if (resetRoom) {
          status = "lobby";
          pool = [];
          drawnCodes = [];
        } else if (
          status === "playing" &&
          pool.length === 0 &&
          cached?.status === "playing" &&
          cached.poolCodes.length > 0
        ) {
          pool = [...cached.poolCodes];
          drawnCodes = [...cached.drawnCodes];
        } else if (
          status === "playing" &&
          cached?.status === "playing" &&
          sameBingoPool(cached.poolCodes, pool) &&
          drawnCodes.length < cached.drawnCodes.length
        ) {
          drawnCodes = [...cached.drawnCodes];
        }
        const recoverPool = status === "playing" && pool.length === 0;
        if (recoverPool) pool = selectMatchPool();

        const resume =
          status === "playing" ? resumeBoardForPool(pool, prev, cached) : null;
        if (resume) resumed = true;
        const wasSeated =
          !!prev && roomIds.includes(playerId) && isSeatActive(prev, t);

        const fresh = buildPlayer(
          status === "playing" ? "playing" : "lobby",
          pool,
          resume,
        );
        const player: BingoPlayer = {
          ...fresh,
          joinedAt: prev?.joinedAt ?? fresh.joinedAt,
          board: resume ? resume.board : fresh.board,
          marked: resume ? resume.marked : [],
          ready: !!resume && wasSeated ? !!prev?.ready : false,
          lastSeen: t,
        };
        tx.set(playerRef, player);

        const activeIds = activeOthers.map((ps) => ps.id);
        const playerIds = [...activeIds, playerId];
        const hostId = activeIds.includes(room.hostId) ? room.hostId : playerIds[0]!;
        tx.update(roomRef, {
          playerIds,
          hostId,
          status,
          poolCodes: pool,
          drawnCodes,
          ...(resetRoom ? { winnerId: null, winnerName: null, winners: [] } : {}),
          updatedAt: t,
        });
        for (const ps of staleOthers) {
          if (ps.exists()) tx.delete(ps.ref);
        }
      });
      return { code, playerId, local: false, resumed };
    } catch (err) {
      lastErr = err;
      // Lobby-full is final; don't retry.
      if (err instanceof Error && /full/i.test(err.message)) throw err;
      await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
    }
  }

  throw new Error(
    `Could not join the online Flag Bingo lobby (${firestoreErrorMessage(lastErr)}). Check your connection and try again.`,
  );
}

export async function joinBingoRoom(
  rawCode: string,
  seat: BingoSeat,
): Promise<{ code: string; playerId: string; local: boolean }> {
  const code = normalizeRoomCode(rawCode);
  if (code === PUBLIC_BINGO_ROOM) return joinOpenBingoLobby(seat);
  if (!isValidRoomCode(code)) throw new Error("Room codes are 6 letters or numbers");

  const { id: playerId, local } = await resolvePlayerId();
  const now = Date.now();
  const player: BingoPlayer = {
    id: playerId,
    displayName: seat.displayName.slice(0, 48) || "Player",
    avatarId: seat.avatarId || DEFAULT_AVATAR_ID,
    board: [],
    marked: [],
    ready: false,
    joinedAt: now,
  };

  if (local || localRooms.has(code)) {
    // Ask peers for the room, then wait briefly for a sync.
    getLocalChannel()?.postMessage({ type: "request", code });
    await new Promise((r) => setTimeout(r, 120));
    const store = localRooms.get(code);
    if (!store) throw new Error("Room not found. Check the code and try again.");
    if (store.room.status !== "lobby") {
      // Allow re-join of an in-progress room if this seat already exists.
      if (!store.players.has(playerId)) {
        throw new Error("That game has already started");
      }
      return { code, playerId, local: true };
    }
    if (!store.players.has(playerId) && store.room.playerIds.length >= MAX_PLAYERS) {
      throw new Error(`This room is full (${MAX_PLAYERS} players max)`);
    }
    mutateLocal(code, (s) => {
      if (!s.players.has(playerId)) {
        s.players.set(playerId, player);
        s.room.playerIds = [...s.room.playerIds, playerId];
      } else {
        const prev = s.players.get(playerId)!;
        s.players.set(playerId, {
          ...prev,
          displayName: player.displayName,
          avatarId: player.avatarId,
        });
      }
    });
    return { code, playerId, local: true };
  }

  const roomRef = doc(db, COLLECTION, code);
  await runTransaction(db, async (tx) => {
    const roomSnap = await tx.get(roomRef);
    if (!roomSnap.exists()) throw new Error("Room not found. Check the code and try again.");
    const room = roomSnap.data() as BingoRoom;
    const playerRef = doc(db, COLLECTION, code, "players", playerId);
    const existingPlayer = await tx.get(playerRef);

    if (room.status !== "lobby" && !existingPlayer.exists()) {
      throw new Error("That game has already started");
    }
    if (!existingPlayer.exists() && room.playerIds.length >= MAX_PLAYERS) {
      throw new Error(`This room is full (${MAX_PLAYERS} players max)`);
    }

    if (!existingPlayer.exists()) {
      tx.set(playerRef, player);
      tx.update(roomRef, {
        playerIds: [...room.playerIds, playerId],
        updatedAt: Date.now(),
      });
    } else {
      tx.update(playerRef, {
        displayName: player.displayName,
        avatarId: player.avatarId,
      });
    }
  });

  return { code, playerId, local: false };
}

export function subscribeBingoRoom(
  code: string,
  onUpdate: (snap: BingoRoomSnapshot) => void,
  onError: (err: Error) => void,
): Unsubscribe {
  const normalized = normalizeRoomCode(code);
  if (useLocalStore(normalized)) {
    return subscribeLocal(normalized, onUpdate);
  }

  let unsubRoom: Unsubscribe | null = null;
  let unsubPlayers: Unsubscribe | null = null;
  let latestRoom: BingoRoom | null = null;
  let latestPlayers: BingoPlayer[] = [];

  const emit = () => {
    if (!latestRoom) return;
    onUpdate({ room: latestRoom, players: latestPlayers, local: false });
  };

  try {
    unsubRoom = onSnapshot(
      doc(db, COLLECTION, normalized),
      (snap) => {
        if (!snap.exists()) {
          // Public lobby doc can briefly be missing while the first joiner
          // creates it — keep waiting on Firestore; do NOT flip to local
          // (that desyncs phones).
          if (normalized === PUBLIC_BINGO_ROOM) return;
          onError(new Error("Lobby not found"));
          return;
        }
        latestRoom = snap.data() as BingoRoom;
        if (!Array.isArray(latestRoom.poolCodes)) latestRoom.poolCodes = [];
        emit();
      },
      (err) => onError(err),
    );
    unsubPlayers = onSnapshot(
      collection(db, COLLECTION, normalized, "players"),
      (snap) => {
        latestPlayers = snap.docs.map((d) => d.data() as BingoPlayer);
        if (latestRoom) {
          const order = new Map(latestRoom.playerIds.map((id, i) => [id, i]));
          latestPlayers.sort(
            (a, b) => (order.get(a.id) ?? 999) - (order.get(b.id) ?? 999),
          );
        }
        emit();
      },
      (err) => onError(err),
    );
  } catch (err) {
    onError(err instanceof Error ? err : new Error(String(err)));
  }

  return () => {
    unsubRoom?.();
    unsubPlayers?.();
  };
}

export async function startBingoGame(code: string, playerId: string): Promise<void> {
  const normalized = normalizeRoomCode(code);
  const isOpenLobby = normalized === PUBLIC_BINGO_ROOM;

  if (useLocalStore(normalized)) {
    mutateLocal(normalized, (s) => {
      if (!isOpenLobby && s.room.hostId !== playerId) {
        throw new Error("Only the host can start the game");
      }
      if (!s.players.has(playerId)) throw new Error("You are not in this lobby");
      if (s.room.status !== "lobby") throw new Error("Game already started");
      if (s.room.playerIds.length < 1) throw new Error("Need at least one player");
      const pool = selectMatchPool();
      s.room.status = "playing";
      s.room.poolCodes = pool;
      s.room.drawnCodes = [];
      s.room.winnerId = null;
      s.room.winnerName = null;
      s.room.winners = [];
      for (const id of s.room.playerIds) {
        const p = s.players.get(id);
        if (!p) continue;
        s.players.set(id, {
          ...p,
          board: generateBingoBoard(pool),
          marked: [],
          ready: false,
        });
      }
    });
    return;
  }

  const roomRef = doc(db, COLLECTION, normalized);
  await runTransaction(db, async (tx) => {
    const roomSnap = await tx.get(roomRef);
    if (!roomSnap.exists()) throw new Error("Room not found");
    const room = roomSnap.data() as BingoRoom;
    if (!isOpenLobby && room.hostId !== playerId) {
      throw new Error("Only the host can start the game");
    }
    if (!room.playerIds.includes(playerId)) throw new Error("You are not in this lobby");
    if (room.status !== "lobby") throw new Error("Game already started");

    const t = Date.now();
    const seats = await readSeats(tx, normalized, room.playerIds);
    const active = seats.filter(
      (ps) => ps.exists() && (ps.id === playerId || isSeatActive(ps.data() as BingoPlayer, t)),
    );
    if (!active.some((ps) => ps.id === playerId)) throw new Error("You are not in this lobby");

    const pool = selectMatchPool();
    const playerIds = active.map((ps) => ps.id);
    tx.update(roomRef, {
      status: "playing",
      poolCodes: pool,
      drawnCodes: [],
      winnerId: null,
      winnerName: null,
      winners: [],
      playerIds,
      hostId: playerIds.includes(room.hostId) ? room.hostId : playerId,
      updatedAt: t,
    });

    for (const ps of seats) {
      if (!ps.exists()) continue;
      if (!active.includes(ps)) {
        tx.delete(ps.ref);
        continue;
      }
      tx.update(ps.ref, {
        board: generateBingoBoard(pool),
        marked: [],
        ready: false,
        ...(ps.id === playerId ? { lastSeen: t } : {}),
      });
    }
  });
}

function readSeats(tx: Transaction, code: string, ids: readonly string[]) {
  return Promise.all(ids.map((pid) => tx.get(doc(db, COLLECTION, code, "players", pid))));
}

/** Keep this seat counted as present; the page calls this on an interval. */
export async function touchBingoSeat(code: string, playerId: string): Promise<void> {
  const normalized = normalizeRoomCode(code);
  if (useLocalStore(normalized)) {
    mutateLocal(normalized, (s) => {
      const me = s.players.get(playerId);
      if (me) s.players.set(playerId, { ...me, lastSeen: Date.now() });
    });
    return;
  }
  await updateDoc(doc(db, COLLECTION, normalized, "players", playerId), {
    lastSeen: Date.now(),
  });
}

/** Reset a finished (or stuck) open lobby back to waiting for the next round. */
export async function resetBingoLobby(code: string, playerId: string): Promise<void> {
  const normalized = normalizeRoomCode(code);
  clearBingoResume();

  if (useLocalStore(normalized)) {
    mutateLocal(normalized, (s) => {
      if (!s.players.has(playerId)) throw new Error("You are not in this lobby");
      s.room.status = "lobby";
      s.room.poolCodes = [];
      s.room.drawnCodes = [];
      s.room.winnerId = null;
      s.room.winnerName = null;
      s.room.winners = [];
      for (const id of s.room.playerIds) {
        const p = s.players.get(id);
        if (!p) continue;
        s.players.set(id, { ...p, board: [], marked: [], ready: false });
      }
    });
    return;
  }

  const roomRef = doc(db, COLLECTION, normalized);
  await runTransaction(db, async (tx) => {
    const roomSnap = await tx.get(roomRef);
    if (!roomSnap.exists()) throw new Error("Room not found");
    const room = roomSnap.data() as BingoRoom;
    if (!room.playerIds.includes(playerId)) throw new Error("You are not in this lobby");
    const seats = await readSeats(tx, normalized, room.playerIds);

    tx.update(roomRef, {
      status: "lobby",
      poolCodes: [],
      drawnCodes: [],
      winnerId: null,
      winnerName: null,
      winners: [],
      playerIds: seats.filter((ps) => ps.exists()).map((ps) => ps.id),
      updatedAt: Date.now(),
    });
    for (const ps of seats) {
      if (!ps.exists()) continue;
      tx.update(ps.ref, { board: [], marked: [], ready: false });
    }
  });
}

/**
 * Mark this player ready for the next draw. If every seated player is
 * ready, atomically draw the next flag and clear ready flags.
 */
export async function setBingoReady(
  code: string,
  playerId: string,
  ready = true,
): Promise<void> {
  const normalized = normalizeRoomCode(code);

  if (useLocalStore(normalized)) {
    mutateLocal(normalized, (s) => {
      if (s.room.status !== "playing") throw new Error("Game is not in progress");
      const me = s.players.get(playerId);
      if (!me) throw new Error("You are not in this room");
      s.players.set(playerId, { ...me, ready });

      if (!ready) return;
      const t = Date.now();
      const wonIds = new Set(roomWinners(s.room, (id) => s.players.get(id)).map((w) => w.id));
      const contenders = s.room.playerIds.filter(
        (id) => !wonIds.has(id) && (id === playerId || isSeatActive(s.players.get(id), t)),
      );
      if (contenders.length === 0) {
        const someoneAway = s.room.playerIds.some(
          (id) => !wonIds.has(id) && isSeatInMatch(s.players.get(id), t),
        );
        if (wonIds.size > 0 && !someoneAway) s.room.status = "finished";
        return;
      }
      const allReady = contenders.every(
        (id) => id === playerId || s.players.get(id)?.ready,
      );
      if (!allReady) return;

      const pool =
        s.room.poolCodes && s.room.poolCodes.length > 0
          ? s.room.poolCodes
          : selectMatchPool();
      if (!s.room.poolCodes?.length) s.room.poolCodes = pool;
      const next = pickNextDraw(s.room.drawnCodes, pool);
      if (!next) return;
      s.room.drawnCodes = [...s.room.drawnCodes, next];
      for (const id of s.room.playerIds) {
        const p = s.players.get(id);
        if (!p) continue;
        s.players.set(id, { ...p, ready: false });
      }
      // Do NOT auto-mark or auto-finish — players tap matching cells themselves.
    });
    return;
  }

  const playerRef = doc(db, COLLECTION, normalized, "players", playerId);

  // Optimistic ready flag first so the other screens update quickly, then
  // a transaction that may advance the draw.
  await updateDoc(playerRef, { ready, lastSeen: Date.now() });
  if (!ready) return;
  await maybeDrawNext(normalized, playerId);
}

/**
 * Draw the next flag once every PRESENT seat that has not yet won is ready.
 * Seats that stopped heartbeating are ignored, so a closed tab cannot stall
 * the match, and players who already have a line sit out so the rest can
 * keep playing. On contention the loser retries, sees the ready flags already
 * cleared by the winner's draw, and exits without drawing a second flag.
 */
export async function maybeDrawNext(code: string, playerId: string): Promise<void> {
  const normalized = normalizeRoomCode(code);
  if (useLocalStore(normalized)) return;
  const roomRef = doc(db, COLLECTION, normalized);

  await runTransaction(db, async (tx) => {
    const roomSnap = await tx.get(roomRef);
    if (!roomSnap.exists()) return;
    const room = roomSnap.data() as BingoRoom;
    if (room.status !== "playing") return;
    const drawn = Array.isArray(room.drawnCodes) ? room.drawnCodes : [];
    const existingPool = Array.isArray(room.poolCodes) ? room.poolCodes : [];

    const t = Date.now();
    const seats = await readSeats(tx, normalized, room.playerIds);
    const active = seats.filter(
      (ps) => ps.exists() && (ps.id === playerId || isSeatActive(ps.data() as BingoPlayer, t)),
    );
    if (active.length === 0) return;
    const wonIds = new Set(roomWinners(room, seatsLookup(seats)).map((w) => w.id));
    const contenders = active.filter((ps) => !wonIds.has(ps.id));
    if (contenders.length === 0) {
      // Everyone present has a line. End only once nobody without one is
      // merely away (locked phone) rather than gone.
      const someoneAway = seats.some(
        (ps) => ps.exists() && !wonIds.has(ps.id) && isSeatInMatch(ps.data() as BingoPlayer, t),
      );
      if (wonIds.size > 0 && !someoneAway) {
        tx.update(roomRef, { status: "finished", updatedAt: t });
      }
      return;
    }
    if (!contenders.every((ps) => (ps.data() as BingoPlayer).ready)) return;

    const pool = existingPool.length > 0 ? existingPool : selectMatchPool();
    const next = pickNextDraw(drawn, pool);
    if (!next) return;

    // Draw only — marking and bingo claims are player-driven (educational).
    tx.update(roomRef, {
      drawnCodes: [...drawn, next],
      poolCodes: pool,
      updatedAt: t,
    });
    for (const ps of active) tx.update(ps.ref, { ready: false });
  });
}

/**
 * Player confirms a drawn flag on their board. Only codes that appear both
 * on the board and in drawnCodes may be marked. Completing a line records the
 * first winner but leaves the match playing so others keep the same cards.
 */
export async function markBingoCell(
  code: string,
  playerId: string,
  countryCode: string,
): Promise<void> {
  const normalized = normalizeRoomCode(code);
  const cc = countryCode.toUpperCase();

  if (useLocalStore(normalized)) {
    mutateLocal(normalized, (s) => {
      if (s.room.status !== "playing") throw new Error("Game is not in progress");
      const me = s.players.get(playerId);
      if (!me) throw new Error("You are not in this lobby");
      if (!me.board.includes(cc)) throw new Error("That flag is not on your board");
      if (!s.room.drawnCodes.includes(cc)) {
        throw new Error("That flag has not been drawn yet");
      }
      const marked = me.marked ?? [];
      if (marked.includes(cc)) return;
      const nextMarked = [...marked, cc];
      if (hasBingo(me.board, marked) || !hasBingo(me.board, nextMarked)) {
        s.players.set(playerId, { ...me, marked: nextMarked });
        return;
      }
      const winners = roomWinners(s.room, (id) => s.players.get(id)).filter((w) => w.id !== me.id);
      s.players.set(playerId, { ...me, marked: nextMarked });
      const nextWinners = [...winners, { id: me.id, name: me.displayName }];
      s.room.winners = nextWinners;
      s.room.winnerId = nextWinners[0]!.id;
      s.room.winnerName = nextWinners[0]!.name;
      const t = Date.now();
      const wonIds = new Set(nextWinners.map((w) => w.id));
      const stillPlaying = s.room.playerIds.some(
        (id) => !wonIds.has(id) && isSeatInMatch(s.players.get(id), t),
      );
      if (!stillPlaying) s.room.status = "finished";
    });
    return;
  }

  const roomRef = doc(db, COLLECTION, normalized);
  const playerRef = doc(db, COLLECTION, normalized, "players", playerId);

  await runTransaction(db, async (tx) => {
    const roomSnap = await tx.get(roomRef);
    if (!roomSnap.exists()) throw new Error("Room not found");
    const room = roomSnap.data() as BingoRoom;
    if (room.status !== "playing") throw new Error("Game is not in progress");

    const playerSnap = await tx.get(playerRef);
    if (!playerSnap.exists()) throw new Error("You are not in this lobby");
    const me = playerSnap.data() as BingoPlayer;
    if (!me.board.includes(cc)) throw new Error("That flag is not on your board");
    if (!room.drawnCodes.includes(cc)) {
      throw new Error("That flag has not been drawn yet");
    }
    const marked = me.marked ?? [];
    if (marked.includes(cc)) return;
    const nextMarked = [...marked, cc];
    // This mark is the one that completes a line (marking more after a win is a no-op).
    const wins = !hasBingo(me.board, marked) && hasBingo(me.board, nextMarked);

    // All reads before writes (Firestore transaction rule).
    const otherSeats = wins
      ? await readSeats(tx, normalized, room.playerIds.filter((id) => id !== playerId))
      : [];

    const t = Date.now();
    tx.update(playerRef, { marked: nextMarked, lastSeen: t });
    if (!wins) return;

    const winners = roomWinners(room, seatsLookup(otherSeats)).filter((w) => w.id !== me.id);
    const nextWinners = [...winners, { id: me.id, name: me.displayName }];
    const wonIds = new Set(nextWinners.map((w) => w.id));
    const stillPlaying = otherSeats.some(
      (ps) => ps.exists() && !wonIds.has(ps.id) && isSeatInMatch(ps.data() as BingoPlayer, t),
    );
    tx.update(roomRef, {
      winners: nextWinners,
      winnerId: nextWinners[0]!.id,
      winnerName: nextWinners[0]!.name,
      ...(stillPlaying ? {} : { status: "finished" }),
      updatedAt: t,
    });
  });
}

/**
 * A tab still running a build from before `winners` existed ends the whole
 * match on its own player's win: it sets `status: "finished"` and overwrites
 * `winnerId` without adding to `winners`. That signature is unambiguous, so
 * updated clients record the win properly and resume the match while anyone
 * without a line is still seated.
 */
export function isLegacyFinish(room: BingoRoom, seat: SeatLookup): boolean {
  if (room.status !== "finished" || !room.winnerId) return false;
  if ((room.winners ?? []).some((w) => w.id === room.winnerId)) return false;
  const p = seat(room.winnerId);
  return !!p && hasBingo(p.board ?? [], p.marked ?? []);
}

export async function repairLegacyFinish(code: string): Promise<void> {
  const normalized = normalizeRoomCode(code);
  if (useLocalStore(normalized)) return;
  const roomRef = doc(db, COLLECTION, normalized);
  await runTransaction(db, async (tx) => {
    const roomSnap = await tx.get(roomRef);
    if (!roomSnap.exists()) return;
    const room = roomSnap.data() as BingoRoom;
    if (room.status !== "finished" || !room.winnerId) return;
    const seats = await readSeats(tx, normalized, room.playerIds);
    const lookup = seatsLookup(seats);
    if (!isLegacyFinish(room, lookup)) return;

    const winners = [
      ...roomWinners({ winners: room.winners ?? [], winnerId: null, winnerName: null }, lookup),
      { id: room.winnerId, name: room.winnerName ?? "Someone" },
    ];
    const wonIds = new Set(winners.map((w) => w.id));
    const t = Date.now();
    const stillPlaying = seats.some(
      (ps) => ps.exists() && !wonIds.has(ps.id) && isSeatInMatch(ps.data() as BingoPlayer, t),
    );
    tx.update(roomRef, {
      winners,
      winnerId: winners[0]!.id,
      winnerName: winners[0]!.name,
      ...(stillPlaying ? { status: "playing" } : {}),
      updatedAt: t,
    });
  });
}

export async function leaveBingoRoom(code: string, playerId: string): Promise<void> {
  const normalized = normalizeRoomCode(code);
  // Explicit leave (or intentional exit) — do not resume this card later.
  clearBingoResume();

  if (useLocalStore(normalized)) {
    mutateLocal(normalized, (s) => {
      s.players.delete(playerId);
      s.room.playerIds = s.room.playerIds.filter((id) => id !== playerId);
      if (s.room.hostId === playerId && s.room.playerIds.length > 0) {
        s.room.hostId = s.room.playerIds[0]!;
      }
    });
    return;
  }

  const roomRef = doc(db, COLLECTION, normalized);
  await runTransaction(db, async (tx) => {
    const roomSnap = await tx.get(roomRef);
    if (!roomSnap.exists()) return;
    const room = roomSnap.data() as BingoRoom;
    const playerRef = doc(db, COLLECTION, normalized, "players", playerId);
    tx.delete(playerRef);
    const playerIds = room.playerIds.filter((id) => id !== playerId);
    const patch: Partial<BingoRoom> = {
      playerIds,
      updatedAt: Date.now(),
    };
    if (room.hostId === playerId && playerIds.length > 0) {
      patch.hostId = playerIds[0]!;
    }
    tx.update(roomRef, patch);
  });
}

/** Persist the live match so an accidental leave can restore the same card. */
export function persistBingoResume(
  playerId: string,
  snap: BingoRoomSnapshot | null | undefined,
): void {
  if (!playerId || !snap) return;
  const status = snap.room.status;
  if (status !== "playing" && status !== "finished") {
    return;
  }
  const me = snap.players.find((p) => p.id === playerId);
  const pool = Array.isArray(snap.room.poolCodes) ? snap.room.poolCodes : [];
  if (!me || me.board.length !== 25 || pool.length === 0) return;
  const state: BingoResumeState = {
    playerId,
    code: normalizeRoomCode(snap.room.code) || PUBLIC_BINGO_ROOM,
    status,
    poolCodes: pool,
    drawnCodes: Array.isArray(snap.room.drawnCodes) ? snap.room.drawnCodes : [],
    board: me.board,
    marked: Array.isArray(me.marked) ? me.marked : [],
    updatedAt: Date.now(),
  };
  saveBingoResume(state);
}

export { MAX_PLAYERS as BINGO_MAX_PLAYERS, clearBingoResume };
