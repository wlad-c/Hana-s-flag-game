import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useNavigate } from "react-router-dom";
import { MascotAvatar } from "../components/MascotAvatar";
import { useProfile } from "../context/ProfileContext";
import { DEFAULT_AVATAR_ID } from "../lib/avatars";
import {
  BINGO_CELLS,
  BINGO_MATCH_POOL_SIZE,
  BINGO_UN_POOL_SIZE,
  countryNameForCode,
  findBingoLine,
  flagPathForCode,
  markedMask,
  PUBLIC_BINGO_ROOM,
} from "../lib/flagBingo";
import {
  BINGO_HEARTBEAT_MS,
  isSeatActive,
  joinOpenBingoLobby,
  leaveBingoRoom,
  markBingoCell,
  maybeDrawNext,
  isLegacyFinish,
  repairLegacyFinish,
  resetBingoLobby,
  roomWinners,
  setBingoReady,
  startBingoGame,
  subscribeBingoRoom,
  touchBingoSeat,
  type BingoPlayer,
  type BingoRoomSnapshot,
} from "../lib/bingoRoom";
import "./FlagBingoPage.css";

function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}

function seatFromProfile(
  activeProfile: { displayName: string; avatarId: string } | null,
): { displayName: string; avatarId: string } {
  return {
    displayName: activeProfile?.displayName?.trim() || "Guest",
    avatarId: activeProfile?.avatarId || DEFAULT_AVATAR_ID,
  };
}

export default function FlagBingoPage() {
  const navigate = useNavigate();
  const { activeProfile } = useProfile();

  const [playerId, setPlayerId] = useState<string | null>(null);
  const [snap, setSnap] = useState<BingoRoomSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [joining, setJoining] = useState(true);
  const [inspectCode, setInspectCode] = useState<string | null>(null);
  /**
   * How many of this match's winners this device has acknowledged. A win
   * notice opens whenever the room's finishing list grows past it.
   */
  const [seenWinCount, setSeenWinCount] = useState(0);

  const seat = useMemo(() => seatFromProfile(activeProfile), [activeProfile]);
  /** Bumped to re-join when this device's seat disappears from the lobby. */
  const [rejoinKey, setRejoinKey] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  /** True when this device arrived after the current match's first draw. */
  const [joinedLate, setJoinedLate] = useState(false);

  // Auto-join the shared open lobby — no room code.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setJoining(true);
      setError(null);
      try {
        const joined = await joinOpenBingoLobby(seat);
        if (cancelled) return;
        setPlayerId(joined.playerId);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Could not join the lobby");
        }
      } finally {
        if (!cancelled) setJoining(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // Re-join when the active profile name/avatar changes so the seat updates.
  }, [seat.displayName, seat.avatarId, rejoinKey]);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => window.clearInterval(id);
  }, []);

  // Heartbeat: other devices only count seats that keep beating, so a closed
  // tab cannot stall the "everyone ready" draw. Coming back to the tab (iOS
  // suspends background pages) beats immediately.
  useEffect(() => {
    if (!playerId) return;
    const beat = () => {
      touchBingoSeat(PUBLIC_BINGO_ROOM, playerId).catch((err: unknown) => {
        // Seat was removed (left on pagehide, or pruned while suspended).
        if ((err as { code?: string })?.code === "not-found") {
          setRejoinKey((k) => k + 1);
        }
      });
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") beat();
    };
    beat();
    const id = window.setInterval(beat, BINGO_HEARTBEAT_MS);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", beat);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", beat);
    };
  }, [playerId]);

  useEffect(() => {
    if (!playerId) return;
    const unsub = subscribeBingoRoom(
      PUBLIC_BINGO_ROOM,
      (next) => setSnap(next),
      (err) => setError(err.message || "Could not sync the lobby"),
    );
    return unsub;
  }, [playerId]);

  // Leave only when the tab/page is actually going away — NOT on React
  // unmount. Strict Mode remounts and seat re-joins were kicking players out
  // of the shared online lobby, so two phones looked like separate matches.
  useEffect(() => {
    if (!playerId) return;
    const leave = () => {
      void leaveBingoRoom(PUBLIC_BINGO_ROOM, playerId).catch(() => {});
    };
    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, [playerId]);

  const winners = useMemo(() => {
    if (!snap) return [];
    const seats = new Map(snap.players.map((p) => [p.id, p]));
    return roomWinners(snap.room, (id) => seats.get(id));
  }, [snap]);

  // A tab on an older build ended the match on its own win; resume it for
  // everyone still playing.
  const legacyFinish =
    !!snap &&
    !snap.local &&
    isLegacyFinish(snap.room, (id) => snap.players.find((p) => p.id === id));
  useEffect(() => {
    if (!legacyFinish) return;
    repairLegacyFinish(PUBLIC_BINGO_ROOM).catch(() => {});
  }, [legacyFinish]);
  const winCount = winners.length;
  // A new match (or Play again) clears the finishing list.
  useEffect(() => {
    if (winCount < seenWinCount) setSeenWinCount(winCount);
  }, [winCount, seenWinCount]);
  // Every seated client gets a notice for each player who completes a line.
  const winNotice =
    !!snap && snap.room.status !== "lobby" && winCount > seenWinCount
      ? { winner: winners[winCount - 1]!, place: winCount }
      : null;
  const hasWinNotice = !!winNotice;
  useEffect(() => {
    if (hasWinNotice) setInspectCode(null);
  }, [hasWinNotice]);

  // Close the inspect modal on Escape (not while the win notice is up).
  useEffect(() => {
    if (!inspectCode || hasWinNotice) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setInspectCode(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [inspectCode, hasWinNotice]);

  const me: BingoPlayer | undefined = snap?.players.find((p) => p.id === playerId);
  const myPlace = winners.findIndex((w) => w.id === playerId) + 1;
  const iWon = myPlace > 0;
  const lastDrawn = snap?.room.drawnCodes[snap.room.drawnCodes.length - 1] ?? null;
  const myMarked = me?.marked ?? [];
  const marks =
    me?.board.length === BINGO_CELLS ? markedMask(me.board, myMarked) : [];
  const winLine = me ? findBingoLine(me.board, myMarked) : null;
  const drawnSet = useMemo(
    () => new Set(snap?.room.drawnCodes ?? []),
    [snap?.room.drawnCodes],
  );
  const matchPoolSize =
    snap?.room.poolCodes?.length && snap.room.poolCodes.length > 0
      ? snap.room.poolCodes.length
      : BINGO_MATCH_POOL_SIZE;
  const allDrawn = (snap?.room.drawnCodes.length ?? 0) >= matchPoolSize;
  const players = useMemo(
    () =>
      snap?.players.filter((p) => p.id === playerId || isSeatActive(p, now)) ?? [],
    [snap?.players, playerId, now],
  );
  const playerCount = players.length;
  const placeById = useMemo(
    () => new Map(winners.map((w, i) => [w.id, i + 1])),
    [winners],
  );
  // Players who already have a line sit out; the draw waits only on the rest.
  const contenders = players.filter((p) => !placeById.has(p.id));
  const readyCount = contenders.filter((p) => p.ready).length;
  const contenderCount = contenders.length;
  const everyoneReady =
    snap?.room.status === "playing" && playerCount > 0 && readyCount === contenderCount;

  // The draw normally happens inside the last player's ready transaction.
  // If a seat went stale while others waited, nobody would trigger it, so
  // any ready client nudges the draw once everyone present is ready.
  useEffect(() => {
    if (!playerId || !everyoneReady || snap?.local) return;
    maybeDrawNext(PUBLIC_BINGO_ROOM, playerId).catch(() => {});
  }, [playerId, everyoneReady, snap?.local, now]);

  // Seat missing from a live snapshot (another device pruned it while this
  // one was suspended): re-join instead of showing a board-less screen.
  const seatMissing = !!snap && !!playerId && !joining && !me;
  useEffect(() => {
    if (!seatMissing) return;
    const id = window.setTimeout(() => setRejoinKey((k) => k + 1), 2_500);
    return () => window.clearTimeout(id);
  }, [seatMissing]);

  const roomStatus = snap?.room.status;
  const drawnCount = snap?.room.drawnCodes.length ?? 0;
  const hasSnap = !!snap;
  useEffect(() => {
    if (!hasSnap) return;
    if (roomStatus !== "playing") setJoinedLate(false);
  }, [hasSnap, roomStatus]);
  const [lateChecked, setLateChecked] = useState<string | null>(null);
  useEffect(() => {
    if (!hasSnap || !playerId || lateChecked === playerId) return;
    setLateChecked(playerId);
    if (roomStatus === "playing" && drawnCount > 0) setJoinedLate(true);
  }, [hasSnap, playerId, lateChecked, roomStatus, drawnCount]);
  const joinedMidGame =
    joinedLate &&
    snap?.room.status === "playing" &&
    (snap.room.drawnCodes.length > 0) &&
    !!me &&
    me.board.length === BINGO_CELLS;
  const playing = snap?.room.status === "playing";
  const boardRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLElement | null>(null);

  // Pin a play-stage to the space above the bottom nav, then shrink the
  // 5×5 so every row and column is visible without scrolling.
  useLayoutEffect(() => {
    const stage = stageRef.current;
    const el = boardRef.current;
    if (!stage || !el || !playing || me?.board.length !== BINGO_CELLS) {
      if (el) {
        el.style.width = "";
        el.style.maxWidth = "";
      }
      if (stage) stage.style.height = "";
      return;
    }

    let scheduled = false;
    const fit = () => {
      window.scrollTo(0, 0);
      // Reset before measuring so a prior shrink cannot collapse parent width.
      el.style.width = "";
      el.style.maxWidth = "";

      const bottomNav = document.querySelector(".bottom-nav");
      const bottom =
        bottomNav?.getBoundingClientRect().top ??
        (window.visualViewport?.height ?? window.innerHeight);
      const stageTop = stage.getBoundingClientRect().top;
      const stageW = stage.clientWidth;
      if (stageW < 120) return;
      const stageH = Math.max(180, bottom - stageTop - 4);
      stage.style.height = `${stageH}px`;

      const chrome = stage.querySelector(".bingo__play-chrome");
      const chromeH = chrome?.getBoundingClientRect().height ?? 0;
      const title = stage.querySelector(".bingo__board-main > .bingo__panel-title");
      const titleH = title instanceof HTMLElement ? title.offsetHeight + 4 : 0;
      const avail = Math.max(120, stageH - chromeH - titleH - 6);

      el.style.width = `${stageW}px`;
      el.style.maxWidth = "none";
      if (el.getBoundingClientRect().height <= avail) {
        el.style.width = "";
        el.style.maxWidth = "";
        return;
      }
      let lo = Math.min(160, stageW);
      let hi = stageW;
      let best = lo;
      while (lo <= hi) {
        const mid = Math.round((lo + hi) / 2);
        el.style.width = `${mid}px`;
        if (el.getBoundingClientRect().height <= avail) {
          best = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      el.style.width = `${best}px`;
      el.style.maxWidth = `${best}px`;
    };
    const requestFit = () => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        fit();
      });
    };

    requestFit();
    window.addEventListener("resize", requestFit);
    window.visualViewport?.addEventListener("resize", requestFit);
    return () => {
      window.removeEventListener("resize", requestFit);
      window.visualViewport?.removeEventListener("resize", requestFit);
      stage.style.height = "";
      el.style.width = "";
      el.style.maxWidth = "";
    };
  }, [
    playing,
    me?.board.length,
    playerCount,
    joinedMidGame,
    iWon,
    allDrawn,
    snap?.room.drawnCodes.length,
    lastDrawn,
  ]);

  const handleStart = useCallback(async () => {
    if (!playerId) return;
    setError(null);
    setBusy(true);
    try {
      await startBingoGame(PUBLIC_BINGO_ROOM, playerId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start");
    } finally {
      setBusy(false);
    }
  }, [playerId]);

  const handleReady = useCallback(async () => {
    if (!playerId || me?.ready) return;
    setError(null);
    setBusy(true);
    try {
      await setBingoReady(PUBLIC_BINGO_ROOM, playerId, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not ready up");
    } finally {
      setBusy(false);
    }
  }, [playerId, me?.ready]);

  const handlePlayAgain = useCallback(async () => {
    if (!playerId) return;
    setError(null);
    setBusy(true);
    try {
      await resetBingoLobby(PUBLIC_BINGO_ROOM, playerId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reset");
    } finally {
      setBusy(false);
    }
  }, [playerId]);

  const handleLeave = useCallback(async () => {
    if (playerId) {
      try {
        await leaveBingoRoom(PUBLIC_BINGO_ROOM, playerId);
      } catch {
        /* leave is best-effort */
      }
    }
    navigate("/");
  }, [playerId, navigate]);

  const handleMarkCell = useCallback(
    async (countryCode: string) => {
      if (!playerId || !snap || snap.room.status !== "playing") return;
      if (!drawnSet.has(countryCode)) return;
      if (myMarked.includes(countryCode)) return;
      setError(null);
      try {
        await markBingoCell(PUBLIC_BINGO_ROOM, playerId, countryCode);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not mark that flag");
      }
    },
    [playerId, snap, drawnSet, myMarked],
  );

  return (
    <div className={playing ? "bingo bingo--playing" : "bingo"}>
      <div className="bingo__shell">
        <header className="bingo__header">
          {/* Left side, away from Ready on the right, so it isn't tapped by accident. */}
          <button
            type="button"
            className="bingo__btn bingo__btn--ghost"
            onClick={handleLeave}
          >
            Leave
          </button>
          <h1 className="bingo__title">
            Flag <span>Bingo</span>
          </h1>
          {!playing && (
            <p className="bingo__lede">
              Open lobby — everyone who opens this page plays together. Each
              match uses {BINGO_MATCH_POOL_SIZE} flags picked at random from
              all {BINGO_UN_POOL_SIZE} UN countries; every board uses only that
              match&apos;s pool. When everyone is ready, one flag is drawn —
              tap matching flags on your board to mark them. First to five in a
              row wins.
            </p>
          )}
        </header>

        {joining && !snap && (
          <section className="bingo__panel">
            <p className="bingo__status-line">Joining the open lobby…</p>
          </section>
        )}

        {snap && (
          <>
            {!playing && (
              <section className="bingo__panel" aria-labelledby="bingo-players-title">
                <div className="bingo__roombar">
                  <div>
                    <h2 id="bingo-players-title" className="bingo__panel-title">
                      Players here ({playerCount})
                    </h2>
                    <p
                      className={
                        snap.local
                          ? "bingo__hint bingo__conn bingo__conn--local"
                          : "bingo__hint bingo__conn bingo__conn--online"
                      }
                      style={{ marginTop: 0 }}
                      role={snap.local ? "status" : undefined}
                    >
                      Playing as <strong>{seat.displayName}</strong>
                      {activeProfile ? "" : " (pick a profile below anytime)"}.{" "}
                      {snap.local ? (
                        <>
                          <strong>Offline / local lobby</strong> — other phones
                          cannot join this match. Refresh the page to reconnect to
                          the shared online lobby.
                        </>
                      ) : (
                        <>
                          <strong>Online shared lobby</strong> — everyone who opens
                          Flag Bingo on any device joins this same match (
                          {playerCount} player{playerCount === 1 ? "" : "s"} here).
                        </>
                      )}
                    </p>
                  </div>
                </div>
                <ul className="bingo__players">
                  {players.map((p) => (
                    <li key={p.id} className="bingo__player">
                      <MascotAvatar avatarId={p.avatarId} size={36} alt="" />
                      <span className="bingo__player-name">{p.displayName}</span>
                      {p.id === playerId && (
                        <span className="bingo__player-tag bingo__player-tag--you">You</span>
                      )}
                    </li>
                  ))}
                </ul>

                {snap.room.status === "lobby" && (
                  <div className="bingo__actions" style={{ marginTop: "1rem" }}>
                    <button
                      type="button"
                      className="bingo__btn bingo__btn--lime"
                      disabled={busy || playerCount < 1 || !playerId}
                      onClick={handleStart}
                    >
                      Start game
                    </button>
                    <p className="bingo__hint" style={{ margin: 0, alignSelf: "center" }}>
                      Anyone here can start when you are ready.
                    </p>
                  </div>
                )}
              </section>
            )}

            {playing && (
              <>
                <section
                  ref={stageRef}
                  className="bingo__play-stage bingo__board-wrap"
                >
                  <div className="bingo__play-chrome">
                    {allDrawn && !iWon && (
                      <p className="bingo__catchup-inline" aria-live="polite">
                        Every flag has been drawn — tap the ones on your board
                        you haven&apos;t marked yet.
                      </p>
                    )}
                    {joinedMidGame && (
                      <p className="bingo__catchup-inline" aria-live="polite">
                        Joined mid-game — {snap.room.drawnCodes.length} flag
                        {snap.room.drawnCodes.length === 1 ? "" : "s"} already
                        drawn. Tap matches on your board.
                      </p>
                    )}
                    <div className="bingo__draw-row">
                      {lastDrawn ? (
                        <button
                          type="button"
                          className="bingo__draw-flag-btn"
                          onClick={() => setInspectCode(lastDrawn)}
                          aria-label={`View larger flag of ${countryNameForCode(lastDrawn)}`}
                        >
                          <img
                            key={flagPathForCode(lastDrawn)}
                            className="bingo__draw-flag"
                            src={flagPathForCode(lastDrawn)}
                            alt={`Flag of ${countryNameForCode(lastDrawn)}`}
                          />
                        </button>
                      ) : null}
                      <div className="bingo__draw-meta">
                        {lastDrawn ? (
                          <>
                            <p className="bingo__draw-label">Just drawn</p>
                            <p className="bingo__draw-name">
                              {countryNameForCode(lastDrawn)}
                            </p>
                            <p className="bingo__draw-count">
                              Draw {snap.room.drawnCodes.length} of {matchPoolSize}
                              {" · "}
                              Ready {readyCount}/{contenderCount}
                            </p>
                          </>
                        ) : (
                          <>
                            <p className="bingo__draw-label">First draw</p>
                            <p className="bingo__draw-name">Everyone ready?</p>
                            <p className="bingo__draw-count">
                              Ready {readyCount}/{contenderCount}
                            </p>
                          </>
                        )}
                      </div>
                      {iWon ? (
                        <span
                          className="bingo__player-tag bingo__player-tag--won bingo__won-badge"
                          role="status"
                        >
                          Bingo! {ordinal(myPlace)}
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="bingo__btn bingo__btn--coral bingo__ready-btn"
                          disabled={busy || !!me?.ready || !me || allDrawn}
                          onClick={handleReady}
                        >
                          {allDrawn ? "All drawn" : me?.ready ? "Waiting…" : "Ready"}
                        </button>
                      )}
                    </div>
                    {iWon && (
                      <p className="bingo__catchup-inline" aria-live="polite">
                        You finished {ordinal(myPlace)} — the others are still
                        playing. Watch the draws or tap Leave.
                      </p>
                    )}
                    <ul className="bingo__players bingo__players--compact">
                      {players.map((p) => {
                        const place = placeById.get(p.id);
                        return (
                          <li key={p.id} className="bingo__player">
                            <MascotAvatar avatarId={p.avatarId} size={24} alt="" />
                            <span className="bingo__player-name">{p.displayName}</span>
                            <span
                              className={
                                place
                                  ? "bingo__player-tag bingo__player-tag--won"
                                  : p.ready
                                    ? "bingo__player-tag bingo__player-tag--ready"
                                    : "bingo__player-tag"
                              }
                            >
                              {place ? `Bingo ${ordinal(place)}` : p.ready ? "Ready" : "…"}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </div>

                  <div className="bingo__board-main">
                    <h2 className="bingo__panel-title">Your board</h2>
                    {me?.board.length === BINGO_CELLS ? (
                      <div
                        ref={boardRef}
                        className="bingo__board"
                        role="grid"
                        aria-label="Your bingo board"
                      >
                        {me.board.map((code, i) => {
                          const marked = marks[i];
                          const inLine = winLine?.includes(i);
                          // No "callable" styling — matching a drawn flag is the
                          // educational task; every unmarked cell looks the same.
                          const canTap =
                            !marked && snap.room.status === "playing" && !iWon;
                          const name = countryNameForCode(code);
                          const className = [
                            "bingo__cell",
                            marked ? "bingo__cell--marked" : "",
                            canTap ? "bingo__cell--tap" : "",
                            inLine ? "bingo__cell--line" : "",
                          ]
                            .filter(Boolean)
                            .join(" ");
                          const body = (
                            <>
                              <span className="bingo__cell-flag">
                                <img
                                  key={flagPathForCode(code)}
                                  src={flagPathForCode(code)}
                                  alt=""
                                />
                                {marked && (
                                  <span className="bingo__cell-tick" aria-hidden="true">
                                    ✓
                                  </span>
                                )}
                              </span>
                              <span className="bingo__cell-name">{name}</span>
                            </>
                          );
                          if (canTap) {
                            return (
                              <button
                                key={`${code}-${i}`}
                                type="button"
                                role="gridcell"
                                className={className}
                                title={name}
                                aria-label={name}
                                onClick={() => void handleMarkCell(code)}
                              >
                                {body}
                              </button>
                            );
                          }
                          return (
                            <div
                              key={`${code}-${i}`}
                              role="gridcell"
                              className={className}
                              title={name}
                              aria-label={marked ? `${name}, marked` : name}
                            >
                              {body}
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="bingo__hint">
                        Dealing your board… Tap a flag after it is drawn to mark it.
                      </p>
                    )}
                  </div>
                </section>

                <aside className="bingo__sidebar" aria-labelledby="bingo-drawn-title">
                  <h2 id="bingo-drawn-title" className="bingo__panel-title">
                    Drawn so far ({snap.room.drawnCodes.length})
                  </h2>
                  <p className="bingo__hint" style={{ marginTop: 0 }}>
                    Tap any flag to view it larger. Mid-game joiners see the
                    full list from this match.
                  </p>
                  {snap.room.drawnCodes.length === 0 ? (
                    <p className="bingo__hint">None yet</p>
                  ) : (
                    <ul className="bingo__history">
                      {[...snap.room.drawnCodes].reverse().map((code) => {
                        const name = countryNameForCode(code);
                        const marked = myMarked.includes(code);
                        return (
                          <li key={code}>
                            <button
                              type="button"
                              className={[
                                "bingo__history-item",
                                marked ? "bingo__history-item--marked" : "",
                              ]
                                .filter(Boolean)
                                .join(" ")}
                              title={`View ${name}`}
                              aria-label={`View larger flag of ${name}`}
                              onClick={() => setInspectCode(code)}
                            >
                              <span className="bingo__history-flag">
                                <img
                                  key={flagPathForCode(code)}
                                  src={flagPathForCode(code)}
                                  alt=""
                                />
                              </span>
                              <span className="bingo__history-name">{name}</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </aside>
              </>
            )}

            {snap.room.status === "finished" && (
              <section className="bingo__panel bingo__win">
                <h2>Bingo!</h2>
                <p>
                  {snap.room.winnerId === playerId
                    ? "You won!"
                    : `${snap.room.winnerName ?? "Someone"} got Bingo!`}
                </p>
                {winners.length > 1 && (
                  <ol className="bingo__finish-order" aria-label="Finishing order">
                    {winners.map((w, i) => (
                      <li key={w.id}>
                        {ordinal(i + 1)} — {w.id === playerId ? "You" : w.name}
                      </li>
                    ))}
                  </ol>
                )}
                {me?.board.length === BINGO_CELLS && (
                  <div
                    className="bingo__board"
                    style={{ margin: "0 0 1rem" }}
                  >
                    {me.board.map((code, i) => {
                      const marked = marks[i];
                      const inLine = winLine?.includes(i);
                      const name = countryNameForCode(code);
                      return (
                        <div
                          key={`end-${code}-${i}`}
                          className={[
                            "bingo__cell",
                            marked ? "bingo__cell--marked" : "",
                            inLine ? "bingo__cell--line" : "",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                        >
                          <span className="bingo__cell-flag">
                            <img
                              key={flagPathForCode(code)}
                              src={flagPathForCode(code)}
                              alt=""
                            />
                            {marked && (
                              <span className="bingo__cell-tick" aria-hidden="true">
                                ✓
                              </span>
                            )}
                          </span>
                          <span className="bingo__cell-name">{name}</span>
                        </div>
                      );
                    })}
                  </div>
                )}
                <div className="bingo__actions" style={{ justifyContent: "center" }}>
                  <button
                    type="button"
                    className="bingo__btn bingo__btn--lime"
                    disabled={busy}
                    onClick={handlePlayAgain}
                  >
                    Play again
                  </button>
                  <button
                    type="button"
                    className="bingo__btn bingo__btn--ghost"
                    onClick={handleLeave}
                  >
                    Home
                  </button>
                </div>
              </section>
            )}
          </>
        )}

        {!joining && !snap && !error && (
          <section className="bingo__panel">
            <h2 className="bingo__panel-title">How it works</h2>
            <ol className="bingo__rules">
              <li>Open this page — you join the shared lobby automatically.</li>
              <li>
                Each match picks {BINGO_MATCH_POOL_SIZE} flags from the{" "}
                {BINGO_UN_POOL_SIZE} UN countries; every player gets a board of
                25 flags from that match pool only.
              </li>
              <li>
                Tap <strong>Ready for next flag</strong> when you are set.
              </li>
              <li>
                When every player is ready, the system draws one flag from the
                match pool.
              </li>
              <li>If that flag is on your board, tap its card to mark it.</li>
              <li>First to complete a row, column, or diagonal wins.</li>
            </ol>
          </section>
        )}

        {error && (
          <div className="bingo__error" role="alert">
            <p style={{ margin: 0 }}>{error}</p>
            <div className="bingo__actions" style={{ marginTop: "0.75rem" }}>
              <button
                type="button"
                className="bingo__btn bingo__btn--coral"
                disabled={joining || busy}
                onClick={() => {
                  setError(null);
                  setSnap(null);
                  setPlayerId(null);
                  setJoining(true);
                  void (async () => {
                    try {
                      const joined = await joinOpenBingoLobby(seat);
                      setPlayerId(joined.playerId);
                    } catch (err) {
                      setError(
                        err instanceof Error
                          ? err.message
                          : "Could not join the lobby",
                      );
                    } finally {
                      setJoining(false);
                    }
                  })();
                }}
              >
                Try again
              </button>
            </div>
          </div>
        )}
      </div>

      {inspectCode && !winNotice && (
        <div
          className="bingo__modal-backdrop"
          role="presentation"
          onClick={() => setInspectCode(null)}
        >
          <div
            className="bingo__modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="bingo-inspect-title"
            onClick={(ev) => ev.stopPropagation()}
          >
            <img
              key={flagPathForCode(inspectCode)}
              className="bingo__modal-flag"
              src={flagPathForCode(inspectCode)}
              alt=""
            />
            <h2 id="bingo-inspect-title" className="bingo__modal-name">
              {countryNameForCode(inspectCode)}
            </h2>
            <button
              type="button"
              className="bingo__btn bingo__btn--ghost"
              onClick={() => setInspectCode(null)}
            >
              Close
            </button>
          </div>
        </div>
      )}

      {winNotice && (
        <div
          className="bingo__modal-backdrop bingo__modal-backdrop--win"
          role="presentation"
        >
          <div
            className="bingo__modal bingo__modal--win"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="bingo-win-title"
            aria-describedby="bingo-win-desc"
          >
            <p className="bingo__win-kicker">
              {snap?.room.status === "finished" ? "Game over" : "We have a winner"}
            </p>
            <h2 id="bingo-win-title" className="bingo__modal-name">
              Bingo!
            </h2>
            <p id="bingo-win-desc" className="bingo__win-notice-text">
              {winNotice.winner.id === playerId
                ? winNotice.place === 1
                  ? "You completed a line first — you win!"
                  : `You completed a line — you finished ${ordinal(winNotice.place)}!`
                : winNotice.place === 1
                  ? `${winNotice.winner.name} completed a line first and wins this match.`
                  : `${winNotice.winner.name} completed a line and finished ${ordinal(winNotice.place)}.`}
              {snap?.room.status === "playing" &&
                (iWon
                  ? " The others are still playing — you can watch the draws."
                  : " Keep going — the draws continue for everyone still playing.")}
            </p>
            <div className="bingo__actions" style={{ justifyContent: "center" }}>
              <button
                type="button"
                className="bingo__btn bingo__btn--lime"
                onClick={() => setSeenWinCount(winCount)}
              >
                Continue
              </button>
              {/* Resetting mid-match would end it for everyone still playing. */}
              {snap?.room.status === "finished" && (
                <button
                  type="button"
                  className="bingo__btn bingo__btn--ghost"
                  disabled={busy}
                  onClick={() => {
                    setSeenWinCount(winCount);
                    void handlePlayAgain();
                  }}
                >
                  Play again
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
