#!/usr/bin/env node
/**
 * Worksheet for auditing National-symbols captions against their own images.
 *
 *   node scripts/flag-audit/symbol-records.mjs /tmp/sheet mu-arms bs-passport …
 *
 * For each record id in scripts/data/national-flag-sources.json it prints the
 * text a user reads (name, years, design line, explainer, sources) and writes
 * one enlarged PNG per record to <prefix>_<id>.png, so the caption can be read
 * beside the exact bundled image it describes. A caption is only verified when
 * someone has looked at that image: the 2026-10 audit found dozens that
 * described a different series, a different coat of arms or a mirrored layout.
 * Env: SIZE (longest side in px, default 700).
 */
import sharp from "sharp";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const manifest = JSON.parse(readFileSync(resolve(ROOT, "scripts/data/national-flag-sources.json"), "utf8"));
const [prefix, ...ids] = process.argv.slice(2);
if (!prefix || !ids.length) {
  console.error("usage: node scripts/flag-audit/symbol-records.mjs <out-prefix> <record-id> [<record-id>…]");
  process.exit(1);
}
const SIZE = +(process.env.SIZE || 700);

const byId = new Map();
for (const [cc, country] of Object.entries(manifest.countries)) {
  for (const flag of country.flags ?? []) byId.set(flag.id, { cc, flag });
}

for (const id of ids) {
  const hit = byId.get(id);
  if (!hit) {
    console.log(`\n=== ${id}: NOT FOUND`);
    continue;
  }
  const { cc, flag } = hit;
  const path = flag.reuse ? resolve(ROOT, "public", flag.reuse) : flag.file ? resolve(ROOT, "public/national-flags", flag.file) : null;
  console.log(`\n=== ${id} (${cc}, ${flag.category})${flag.from ? ` ${flag.from}–${flag.to === 9999 ? "now" : flag.to}` : ""}`);
  console.log(`name:   ${flag.name}`);
  console.log(`design: ${flag.design}`);
  if (flag.meaning) {
    console.log(`meaning: ${flag.meaning.description}`);
    if (flag.meaning.myths) console.log(`myths:  ${JSON.stringify(flag.meaning.myths)}`);
    console.log(`meaning sources: ${(flag.meaning.sources ?? []).map((s) => s.url).join(" | ")}`);
  }
  console.log(`source: ${flag.source}`);
  if (flag.noImageReason) console.log(`noImageReason: ${flag.noImageReason}`);
  if (!path) continue;
  const out = `${prefix}_${id}.png`;
  try {
    await sharp(path, { density: 200, limitInputPixels: false })
      .resize(SIZE, SIZE, { fit: "inside", withoutEnlargement: false })
      .flatten({ background: "#dddddd" })
      .png()
      .toFile(out);
    console.log(`image:  ${out}`);
  } catch (e) {
    console.log(`image:  FAILED to render ${path}: ${e.message}`);
  }
}
