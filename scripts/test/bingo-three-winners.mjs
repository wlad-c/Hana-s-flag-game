// Multi-device Flag Bingo test against the Firestore + Auth emulators: the
// match must keep drawing after EVERY win until the last player has a line,
// including when a win comes from a tab still on a pre-`winners` build and
// when a player without a line has their phone locked.
//
//   npx firebase-tools emulators:start --only firestore,auth --project demo-bingo
//   node scripts/test/bingo-three-winners.mjs
import { build } from "esbuild";
import { mkdirSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const shim = join(root, "scripts/test/bingo-emulator-shim.ts");
mkdirSync(join(root, "node_modules/.cache"), { recursive: true });
const outfile = join(mkdtempSync(join(root, "node_modules/.cache/bingo-e2e-")), "bingoRoom.mjs");
await build({
  entryPoints: [join(root, "src/lib/bingoRoom.ts")],
  bundle: true,
  format: "esm",
  platform: "node",
  outfile,
  external: ["firebase/*"],
  nodePaths: [join(root, "node_modules")],
  logLevel: "error",
  plugins: [{
    name: "firebase-shim",
    setup(b) { b.onResolve({ filter: /^\.\/firebase$/ }, () => ({ path: shim })); },
  }],
});
await fetch("http://127.0.0.1:8080/emulator/v1/projects/demo-bingo/databases/(default)/documents", { method: "DELETE" });

const FS = "http://127.0.0.1:8080/v1/projects/demo-bingo/databases/(default)/documents";
const owner = { Authorization: "Bearer owner", "Content-Type": "application/json" };
function toValue(v) {
  if (v === null) return { nullValue: null };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue) } };
  if (typeof v === "string") return { stringValue: v };
  if (typeof v === "boolean") return { booleanValue: v };
  return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
}
/** Write fields as an out-of-app client would (bypasses rules). */
async function ownerPatch(path, data) {
  const mask = Object.keys(data).map((k) => `updateMask.fieldPaths=${k}`).join("&");
  const fields = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, toValue(v)]));
  const res = await fetch(`${FS}/${path}?${mask}`, { method: "PATCH", headers: owner, body: JSON.stringify({ fields }) });
  if (!res.ok) throw new Error(`patch ${path}: ${res.status} ${await res.text()}`);
}

let failures = 0;
const check = (cond, label) => { console.log(`${cond ? "PASS" : "FAIL"}  ${label}`); if (!cond) failures++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, label, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(50); }
  check(false, `timed out: ${label}`);
  return false;
}

const devices = [];
for (const name of ["Hana", "Haris", "wlad", "Mum"]) {
  const mod = await import(pathToFileURL(outfile).href + `?device=${name}`);
  const seat = await mod.joinOpenBingoLobby({ displayName: name, avatarId: "12" });
  const d = { name, mod, id: seat.playerId, snap: null };
  mod.subscribeBingoRoom("PUBLIC", (s) => (d.snap = s), (e) => check(false, `${name}: ${e.message}`));
  devices.push(d);
}
const asleep = new Set();
const heartbeat = setInterval(() => {
  for (const d of devices) if (!asleep.has(d.id)) d.mod.touchBingoSeat("PUBLIC", d.id).catch(() => {});
}, 2000);
await until(() => devices.every((d) => d.snap?.players.length === 4), "all see 4 players");

await devices[0].mod.startBingoGame("PUBLIC", devices[0].id);
await until(() => devices.every((d) => d.snap?.room.status === "playing" && d.snap.players.every((p) => p.board.length === 25)), "boards dealt");

const winners = (d) => (d.snap.room.winners ?? []).map((w) => w.id);
const board = (d) => d.snap.players.find((p) => p.id === d.id).board;

/** Play rounds where only `marker` marks, until it has a line. Everyone not yet won readies. */
async function playUntilWin(marker) {
  for (let guard = 0; guard < 64; guard++) {
    const s = marker.snap;
    for (const code of s.room.drawnCodes) {
      const mine = s.players.find((p) => p.id === marker.id);
      if (board(marker).includes(code) && !(mine.marked ?? []).includes(code)) {
        await marker.mod.markBingoCell("PUBLIC", marker.id, code).catch((e) => console.log("mark err", e.message));
      }
    }
    await sleep(200);
    if (winners(marker).includes(marker.id)) return true;
    if (marker.snap.room.status !== "playing") return false;
    const before = marker.snap.room.drawnCodes.length;
    const waiting = devices.filter((d) => !winners(d).includes(d.id));
    await Promise.all(waiting.map((d) => d.mod.setBingoReady("PUBLIC", d.id, true)));
    if (!(await until(() => devices.every((d) => d.snap.room.drawnCodes.length === before + 1), `draw ${before + 1}`))) return false;
  }
  return false;
}

const [hana, haris, wlad, mum] = devices;
const lookup = (d) => (id) => d.snap.players.find((p) => p.id === id);

// 1. First win, normal path.
check(await playUntilWin(haris), "Haris gets Bingo");
await until(() => devices.every((d) => winners(d).length === 1), "all see 1 winner");
check(devices.every((d) => d.snap.room.status === "playing"), "still playing after 1st win");

// 2. Hana wins from a tab on the OLD build: it marks a line and ends the
//    whole match, overwriting winnerId, without touching winners.
const hanaLine = board(hana).slice(0, 5);
await ownerPatch(`bingoRooms/PUBLIC/players/${hana.id}`, { marked: hanaLine });
await ownerPatch("bingoRooms/PUBLIC", { status: "finished", winnerId: hana.id, winnerName: "Hana" });
await until(() => wlad.snap.room.status === "finished" && wlad.snap.players.find((p) => p.id === hana.id).marked.length === 5, "legacy finish visible");
check(wlad.mod.isLegacyFinish(wlad.snap.room, lookup(wlad)), "updated client detects the old-build finish");
await wlad.mod.repairLegacyFinish("PUBLIC");
await until(() => devices.every((d) => d.snap.room.status === "playing" && winners(d).length === 2), "match resumed");
check(wlad.snap.room.status === "playing", "match resumed after old-build win");
check(JSON.stringify(winners(wlad)) === JSON.stringify([haris.id, hana.id]), "Hana recorded 2nd, Haris still 1st");
check(wlad.snap.room.winnerId === haris.id, "winnerId restored to the first winner");

// 3. wlad's phone locks (no heartbeat for over 40 s) while Mum wins. The draws
//    stop waiting for wlad, but the match must NOT end without them.
asleep.add(wlad.id);
await ownerPatch(`bingoRooms/PUBLIC/players/${wlad.id}`, { lastSeen: Date.now() - 60_000 });
await sleep(300);
const drawsBefore = mum.snap.room.drawnCodes.length;
await mum.mod.setBingoReady("PUBLIC", mum.id, true);
check(await until(() => mum.snap.room.drawnCodes.length === drawsBefore + 1, "Mum draws alone"), "draws don't wait for a locked phone");
const playUntilWinAwake = async (marker) => {
  for (let guard = 0; guard < 64; guard++) {
    for (const code of marker.snap.room.drawnCodes) {
      const mine = marker.snap.players.find((p) => p.id === marker.id);
      if (board(marker).includes(code) && !(mine.marked ?? []).includes(code)) {
        await marker.mod.markBingoCell("PUBLIC", marker.id, code).catch(() => {});
      }
    }
    await sleep(200);
    if (winners(marker).includes(marker.id)) return true;
    const before = marker.snap.room.drawnCodes.length;
    await marker.mod.setBingoReady("PUBLIC", marker.id, true);
    if (!(await until(() => marker.snap.room.drawnCodes.length === before + 1, `draw ${before + 1}`))) return false;
  }
  return false;
};
check(await playUntilWinAwake(mum), "Mum gets Bingo while wlad's phone is locked");
await sleep(500);
check(mum.snap.room.status === "playing", "match still playing for the locked player");
await mum.mod.maybeDrawNext("PUBLIC", mum.id);
await sleep(300);
check(mum.snap.room.status === "playing", "winner's ready-nudge doesn't end it either");

// 4. wlad wakes up and finishes last.
asleep.delete(wlad.id);
await wlad.mod.touchBingoSeat("PUBLIC", wlad.id);
check(await playUntilWin(wlad), "wlad gets Bingo last");
await until(() => devices.every((d) => d.snap.room.status === "finished"), "all see finished");
check(
  JSON.stringify(winners(hana)) === JSON.stringify([haris.id, hana.id, mum.id, wlad.id]),
  "finishing order Haris, Hana, Mum, wlad",
);

// 5. An OLD-build tab starts the next match: new pool and boards, but the
//    winners list is left over. It must not count for the new match.
const pool2 = wlad.snap.room.poolCodes.slice().reverse();
await ownerPatch("bingoRooms/PUBLIC", { status: "playing", poolCodes: pool2, drawnCodes: [], winnerId: null, winnerName: null });
for (const d of devices) await ownerPatch(`bingoRooms/PUBLIC/players/${d.id}`, { board: pool2.slice(0, 25), marked: [], ready: false });
await until(() => wlad.snap.room.status === "playing" && wlad.snap.players.every((p) => (p.marked ?? []).length === 0), "old-build restart visible");
check((wlad.snap.room.winners ?? []).length === 4, "stale winners still stored (old build never clears them)");
check(wlad.mod.roomWinners(wlad.snap.room, lookup(wlad)).length === 0, "stale winners ignored for the new match");

clearInterval(heartbeat);
console.log(failures ? `\n${failures} failure(s)` : "\nall multi-winner checks passed");
process.exit(failures ? 1 : 0);
