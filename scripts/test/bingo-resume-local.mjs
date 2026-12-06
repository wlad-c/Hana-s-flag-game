// Local-mode Flag Bingo resume: leave mid-match (memory wipe) and rejoin with
// the same board, marks, and drawn list restored from sessionStorage.
import { build } from "esbuild";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
mkdirSync(join(root, "node_modules/.cache"), { recursive: true });
const outDir = mkdtempSync(join(root, "node_modules/.cache/bingo-resume-"));
const shim = join(outDir, "firebase-local-shim.ts");
writeFileSync(
  shim,
  `
export const db = null;
export const auth = null;
export async function ensureAnonymousAuth() { return null; }
`,
);

// Minimal sessionStorage for Node.
const store = new Map();
globalThis.sessionStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
globalThis.BroadcastChannel = class {
  constructor() {}
  postMessage() {}
  close() {}
  set onmessage(_) {}
};

const outfile = join(outDir, "bingoRoom.mjs");
await build({
  entryPoints: [join(root, "src/lib/bingoRoom.ts")],
  bundle: true,
  format: "esm",
  platform: "node",
  outfile,
  external: ["firebase/*"],
  nodePaths: [join(root, "node_modules")],
  logLevel: "error",
  plugins: [
    {
      name: "firebase-shim",
      setup(b) {
        b.onResolve({ filter: /^\.\/firebase$/ }, () => ({ path: shim }));
      },
    },
  ],
});

const mod = await import(pathToFileURL(outfile).href);
let failures = 0;
function check(cond, label) {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}`);
  if (!cond) failures++;
}

const seat = { displayName: "Tester", avatarId: "12" };
const joined = await mod.joinOpenBingoLobby(seat);
check(joined.local === true, "joined local lobby");
const playerId = joined.playerId;

let snap = null;
mod.subscribeBingoRoom(
  "PUBLIC",
  (s) => {
    snap = s;
    mod.persistBingoResume(playerId, s);
  },
  (e) => {
    throw e;
  },
);

await mod.startBingoGame("PUBLIC", playerId);
await new Promise((r) => setTimeout(r, 50));
check(snap?.room.status === "playing", "match started");
check(snap?.room.poolCodes.length === 64, "64-flag pool");
const board = snap.players.find((p) => p.id === playerId).board.slice();
check(board.length === 25, "dealt a 25-cell board");

// Draw until at least two board flags appear (solo ready → immediate draw).
while (snap.room.drawnCodes.filter((c) => board.includes(c)).length < 2) {
  await mod.setBingoReady("PUBLIC", playerId, true);
  await new Promise((r) => setTimeout(r, 10));
  if (snap.room.drawnCodes.length >= 64) break;
}
check(snap.room.drawnCodes.length >= 2, `flags drawn (got ${snap.room.drawnCodes.length})`);
const drawn = snap.room.drawnCodes.slice();

// Mark drawn flags that appear on the board.
const toMark = drawn.filter((c) => board.includes(c)).slice(0, 2);
for (const code of toMark) {
  await mod.markBingoCell("PUBLIC", playerId, code);
}
await new Promise((r) => setTimeout(r, 20));
const marked = snap.players.find((p) => p.id === playerId).marked.slice();
check(marked.length === 2, `marked 2 cells (got ${marked.length})`);
check(
  toMark.every((c) => marked.includes(c)),
  "marked codes match the tapped board cells",
);
mod.persistBingoResume(playerId, snap);

// Simulate leaving the page: wipe in-memory rooms, keep sessionStorage.
const rooms = [...store.keys()];
check(rooms.includes("flagBingo.resume"), "resume snapshot saved");
// Re-import a fresh module instance (new in-memory Map).
const mod2 = await import(pathToFileURL(outfile).href + "?reload=1");
const rejoined = await mod2.joinOpenBingoLobby(seat);
check(rejoined.playerId === playerId, "same local client id after return");
let snap2 = null;
mod2.subscribeBingoRoom(
  "PUBLIC",
  (s) => {
    snap2 = s;
  },
  (e) => {
    throw e;
  },
);
await new Promise((r) => setTimeout(r, 50));
check(snap2?.room.status === "playing", "restored playing status");
check(
  JSON.stringify(snap2.room.drawnCodes) === JSON.stringify(drawn),
  "restored drawn-so-far list",
);
const me = snap2.players.find((p) => p.id === rejoined.playerId);
check(JSON.stringify(me.board) === JSON.stringify(board), "restored the same board");
check(JSON.stringify(me.marked) === JSON.stringify(marked), "restored marked cells");

// Explicit leave clears resume — a later join must not revive the old card.
await mod2.leaveBingoRoom("PUBLIC", rejoined.playerId);
check(store.get("flagBingo.resume") == null, "explicit leave clears resume");

// Fresh match: Bingo announces a winner but keeps the same board playable.
store.clear();
const mod3 = await import(pathToFileURL(outfile).href + "?reload=2");
const joined3 = await mod3.joinOpenBingoLobby(seat);
let snap3 = null;
mod3.subscribeBingoRoom(
  "PUBLIC",
  (s) => {
    snap3 = s;
  },
  (e) => {
    throw e;
  },
);
await mod3.startBingoGame("PUBLIC", joined3.playerId);
await new Promise((r) => setTimeout(r, 30));
const board3 = snap3.players.find((p) => p.id === joined3.playerId).board.slice();
while (!snap3.room.winnerId) {
  await mod3.setBingoReady("PUBLIC", joined3.playerId, true);
  await new Promise((r) => setTimeout(r, 5));
  for (const code of snap3.room.drawnCodes) {
    if (board3.includes(code)) {
      await mod3.markBingoCell("PUBLIC", joined3.playerId, code).catch(() => {});
    }
  }
  if (snap3.room.drawnCodes.length >= 64) break;
}
check(!!snap3.room.winnerId, "Bingo recorded a winner");
check(snap3.room.status === "playing", "match stays playing after Bingo");
check(
  JSON.stringify(snap3.players.find((p) => p.id === joined3.playerId).board) ===
    JSON.stringify(board3),
  "board unchanged after Bingo",
);
const drawsAfterWin = snap3.room.drawnCodes.length;
await mod3.setBingoReady("PUBLIC", joined3.playerId, true);
await new Promise((r) => setTimeout(r, 20));
check(
  snap3.room.drawnCodes.length === drawsAfterWin + 1,
  "next draw still works after Bingo on the same cards",
);
check(
  JSON.stringify(snap3.players.find((p) => p.id === joined3.playerId).board) ===
    JSON.stringify(board3),
  "board still unchanged after the next draw",
);

console.log(failures ? `\n${failures} failure(s)` : "\nall resume checks passed");
process.exit(failures ? 1 : 0);
