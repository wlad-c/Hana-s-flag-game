/**
 * Flag Bingo — pure-logic gate (no Firebase, no browser APIs).
 *
 * Inlines the board/line/pool helpers so we do not import countrySelection.ts
 * (which pulls localStorage via profile sync). Asserts the UI's promised
 * UN catalogue (195) and per-match pool (64).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const countrySelection = fs.readFileSync(
  path.join(root, "src/lib/countrySelection.ts"),
  "utf8",
);
const flagBingoSrc = fs.readFileSync(path.join(root, "src/lib/flagBingo.ts"), "utf8");
const unMembers = fs.readFileSync(
  path.join(root, "src/lib/unMemberStates.ts"),
  "utf8",
);
const bingoRoomSrc = fs.readFileSync(path.join(root, "src/lib/bingoRoom.ts"), "utf8");
const pageSrc = fs.readFileSync(path.join(root, "src/pages/FlagBingoPage.tsx"), "utf8");
const pageCss = fs.readFileSync(path.join(root, "src/pages/FlagBingoPage.css"), "utf8");
const appSrc = fs.readFileSync(path.join(root, "src/App.tsx"), "utf8");
const rulesSrc = fs.readFileSync(path.join(root, "firestore.rules"), "utf8");

const optionCodes = new Set();
for (const m of countrySelection.matchAll(/code:\s*"([A-Z]{2})"/g)) {
  optionCodes.add(m[1]);
}

const unCodes = new Set();
let inSet = false;
for (const line of unMembers.split("\n")) {
  if (line.includes("UN_MEMBER_CODES")) inSet = true;
  if (!inSet) continue;
  for (const m of line.matchAll(/"([A-Z]{2})"/g)) unCodes.add(m[1]);
  if (inSet && line.includes("]);")) break;
}

assert.equal(optionCodes.size, 195, `ALL_COUNTRY_OPTIONS should be 195, got ${optionCodes.size}`);
assert.equal(unCodes.size, 195, `UN_MEMBER_CODES should be 195, got ${unCodes.size}`);
for (const code of optionCodes) {
  assert.ok(unCodes.has(code), `countrySelection has ${code} missing from UN_MEMBER_CODES`);
}

assert.match(flagBingoSrc, /BINGO_SIZE = 5/);
assert.match(flagBingoSrc, /BINGO_CELLS = BINGO_SIZE \* BINGO_SIZE/);
assert.match(flagBingoSrc, /BINGO_MATCH_POOL_SIZE = 64/);
assert.match(flagBingoSrc, /BINGO_UN_POOL_SIZE/);
assert.match(flagBingoSrc, /selectMatchPool/);
assert.match(flagBingoSrc, /generateBingoBoard/);
assert.match(flagBingoSrc, /findBingoLine/);
assert.match(flagBingoSrc, /pickNextDraw/);
assert.match(flagBingoSrc, /BINGO_LINES/);
assert.match(flagBingoSrc, /ALL_COUNTRY_OPTIONS/);

assert.match(bingoRoomSrc, /bingoRooms/);
assert.match(bingoRoomSrc, /poolCodes/);
assert.match(bingoRoomSrc, /selectMatchPool/);
assert.match(bingoRoomSrc, /setBingoReady/);
assert.match(bingoRoomSrc, /pickNextDraw/);
assert.match(bingoRoomSrc, /hasBingo/);
assert.match(pageSrc, /Ready for next flag/);
assert.match(pageSrc, /bingo__cell-tick/);
assert.match(pageSrc, /inspectCode/);
assert.match(pageSrc, /BINGO_MATCH_POOL_SIZE/);
assert.match(pageSrc, /Joined mid-game/);
assert.match(pageSrc, /winNotice/);
assert.match(pageSrc, /alertdialog/);
// Play continues until the LAST player finishes: every win is announced and
// the match only ends once no non-winner is still in it.
assert.match(bingoRoomSrc, /export function roomWinners/);
assert.match(pageSrc, /roomWinners\(/);
assert.match(pageSrc, /seenWinCount/);
{
  const markStart = bingoRoomSrc.indexOf("export async function markBingoCell");
  const markEnd = bingoRoomSrc.indexOf("export async function leaveBingoRoom", markStart);
  const markSrc = bingoRoomSrc.slice(markStart, markEnd === -1 ? undefined : markEnd);
  assert.match(
    markSrc,
    /isSeatInMatch/,
    "markBingoCell may only finish the match once nobody without a line is still playing",
  );
}
assert.match(
  pageSrc,
  /bingo__btn--lime[\s\S]*?>\s*Continue\s*<[\s\S]*?status === "finished"[\s\S]*?bingo__btn--ghost[\s\S]*?>\s*Play again\s*</,
);
assert.match(pageSrc, /leaveConfirmOpen/);
assert.match(pageSrc, /Are you sure you want to leave\?/);
assert.match(pageSrc, /requestLeave/);
assert.match(pageSrc, /useNavigationGuard/);
assert.match(pageSrc, /setGuard\(guardFn\)/);
assert.match(pageSrc, /pendingNavigate/);
// Every way out must ask first: browser Back / swipe-back, tab close, and the
// bottom bar's refresh + Switch profile buttons, not only the top bar.
assert.match(pageSrc, /addEventListener\("popstate"/);
assert.match(pageSrc, /bingoGuard/);
assert.match(pageSrc, /addEventListener\("beforeunload"/);
for (const rel of ["src/components/ProfileBottomNav.tsx", "src/components/BuildFooter.tsx"]) {
  assert.match(
    fs.readFileSync(path.join(root, rel), "utf8"),
    /triggerGuard\(/,
    `${rel} must route its exit through the navigation guard`,
  );
}
assert.match(pageSrc, /needsProfile/);
assert.match(pageSrc, /ProfilePickerModal/);
assert.match(pageSrc, /requireProfile/);
assert.match(pageSrc, /Choose who is playing/);
{
  const pickerSrc = fs.readFileSync(
    path.join(root, "src/components/ProfilePickerModal.tsx"),
    "utf8",
  );
  assert.match(pickerSrc, /requireProfile/);
  assert.match(pickerSrc, /Who is playing Flag Bingo\?/);
  assert.match(pickerSrc, /Guests can&apos;t play Flag Bingo|Guests can't play Flag Bingo/);
  // Guest option must stay available for the bottom-nav picker, but gated off for Bingo.
  assert.match(pickerSrc, /!requireProfile && \(/);
  assert.match(pickerSrc, /Play as guest/);
}
// Destructive Yes must stay the secondary (ghost) control; No is primary.
assert.match(
  pageSrc,
  /bingo__btn--lime[\s\S]*?>\s*No\s*<[\s\S]*?bingo__btn--ghost[\s\S]*?>\s*Yes\s*</,
);
assert.match(pageCss, /bingo__modal-backdrop--confirm/);
assert.match(pageCss, /bingo__cell-tick/);
assert.match(pageCss, /grayscale/);
assert.match(pageCss, /bingo__modal/);
assert.match(pageCss, /bingo__catchup/);
assert.match(pageCss, /bingo__modal--win/);
assert.match(bingoRoomSrc, /Mid-game join|otherSnaps|online Flag Bingo lobby/);
assert.match(bingoRoomSrc, /useLocalStore/);
assert.match(bingoRoomSrc, /Could not join the online Flag Bingo lobby/);
assert.match(bingoRoomSrc, /persistBingoResume|loadBingoResume|resumeBoardForPool/);
assert.match(bingoRoomSrc, /canResumeAlone/);
assert.match(pageSrc, /Online shared lobby/);
assert.match(pageSrc, /persistBingoResume/);
assert.equal(
  /addEventListener\(\s*["']pagehide["']/.test(pageSrc),
  false,
  "FlagBingoPage must not leave the seat on pagehide — that wiped boards on accidental leave",
);
const sessionSrc = fs.readFileSync(
  path.join(root, "src/lib/bingoSession.ts"),
  "utf8",
);
assert.match(sessionSrc, /flagBingo\.resume/);
assert.match(sessionSrc, /sameBingoPool/);
assert.match(sessionSrc, /sessionStorage/);
assert.match(appSrc, /path="\/multiplayer"/);
assert.match(appSrc, /path="\/multiplayer\/bingo"/);
assert.match(rulesSrc, /match \/bingoRooms\/\{roomId\}/);
assert.match(rulesSrc, /poolCodes/);

// ── Inlined pure helpers (mirrors src/lib/flagBingo.ts) ───────────────
const BINGO_SIZE = 5;
const BINGO_CELLS = 25;
const BINGO_MATCH_POOL_SIZE = 64;
const poolAll = [...optionCodes];

const BINGO_LINES = [];
for (let r = 0; r < BINGO_SIZE; r++) {
  BINGO_LINES.push(Array.from({ length: BINGO_SIZE }, (_, c) => r * BINGO_SIZE + c));
}
for (let c = 0; c < BINGO_SIZE; c++) {
  BINGO_LINES.push(Array.from({ length: BINGO_SIZE }, (_, r) => r * BINGO_SIZE + c));
}
BINGO_LINES.push(Array.from({ length: BINGO_SIZE }, (_, i) => i * BINGO_SIZE + i));
BINGO_LINES.push(
  Array.from({ length: BINGO_SIZE }, (_, i) => i * BINGO_SIZE + (BINGO_SIZE - 1 - i)),
);
assert.equal(BINGO_LINES.length, 12);

function shuffleCodes(items, random) {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

function selectMatchPool(random, size = BINGO_MATCH_POOL_SIZE) {
  return shuffleCodes(poolAll, random).slice(0, size);
}

function generateBingoBoard(pool, random) {
  return shuffleCodes(pool, random).slice(0, BINGO_CELLS);
}

function pickNextDraw(drawnCodes, pool, random) {
  const drawn = new Set(drawnCodes);
  const remaining = pool.filter((c) => !drawn.has(c));
  if (remaining.length === 0) return null;
  return remaining[Math.floor(random() * remaining.length)];
}

function hasBingo(board, markedCodes) {
  const marked = new Set(markedCodes);
  const mask = board.map((c) => marked.has(c));
  return BINGO_LINES.some((line) => line.every((i) => mask[i]));
}

const matchPool = selectMatchPool(() => 0.37);
assert.equal(matchPool.length, 64);
assert.equal(new Set(matchPool).size, 64);
for (const c of matchPool) assert.ok(optionCodes.has(c));

const board = generateBingoBoard(matchPool, () => 0.42);
assert.equal(board.length, 25);
assert.equal(new Set(board).size, 25);
for (const c of board) assert.ok(matchPool.includes(c), `${c} not in match pool`);

assert.equal(hasBingo(board, board.slice(0, 5)), true);
assert.equal(hasBingo(board, board.slice(0, 4)), false);
assert.equal(
  hasBingo(board, [board[0], board[6], board[12], board[18], board[24]]),
  true,
);

const drawn = [];
const seen = new Set();
for (let i = 0; i < 64; i++) {
  const next = pickNextDraw(drawn, matchPool, () => 0.1);
  assert.ok(next, `exhausted early at ${i}`);
  assert.equal(seen.has(next), false, `repeat ${next}`);
  assert.ok(matchPool.includes(next), `draw ${next} outside match pool`);
  seen.add(next);
  drawn.push(next);
}
assert.equal(pickNextDraw(drawn, matchPool, () => 0), null);

// A second match must be able to pick a different pool (not forced identical).
const poolB = selectMatchPool(() => 0.91);
assert.equal(poolB.length, 64);
assert.notDeepEqual(matchPool, poolB);

// ── Resume helpers (mirrors src/lib/bingoSession.ts) ───────────────────
function sameBingoPool(a, b) {
  if (!a || !b || a.length === 0 || a.length !== b.length) return false;
  const set = new Set(b);
  return a.every((c) => set.has(c));
}
function isValidBingoBoard(board, pool = []) {
  if (!Array.isArray(board) || board.length !== BINGO_CELLS) return false;
  if (new Set(board).size !== BINGO_CELLS) return false;
  if (pool.length === 0) return board.every((c) => typeof c === "string" && c.length === 2);
  const poolSet = new Set(pool);
  return board.every((c) => poolSet.has(c));
}
function resumeBoardForPool(pool, prev, cached) {
  if (isValidBingoBoard(prev?.board, pool)) {
    const board = prev.board;
    const marked = Array.isArray(prev.marked)
      ? prev.marked.filter((c) => board.includes(c) && pool.includes(c))
      : [];
    return { board, marked };
  }
  if (
    cached &&
    sameBingoPool(cached.poolCodes, pool) &&
    isValidBingoBoard(cached.board, pool)
  ) {
    return {
      board: cached.board,
      marked: cached.marked.filter((c) => cached.board.includes(c) && pool.includes(c)),
    };
  }
  return null;
}

assert.equal(sameBingoPool(matchPool, [...matchPool].reverse()), true);
assert.equal(sameBingoPool(matchPool, poolB), false);
const resumeBoard = generateBingoBoard(matchPool, () => 0.11);
const marked = [resumeBoard[0], resumeBoard[3]];
assert.deepEqual(
  resumeBoardForPool(matchPool, { board: resumeBoard, marked }, null),
  { board: resumeBoard, marked },
);
assert.deepEqual(
  resumeBoardForPool(
    matchPool,
    null,
    { poolCodes: matchPool, board: resumeBoard, marked },
  ),
  { board: resumeBoard, marked },
);
assert.equal(
  resumeBoardForPool(poolB, null, { poolCodes: matchPool, board: resumeBoard, marked }),
  null,
);

console.log("flag-bingo checks passed");
