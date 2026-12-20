# User-facing information audit — handoff, 21 December 2026

Branch: `cursor/info-audit-backlog-f4e4`. Base: `main` at `be8f30bf`.

This note is the resume point for the December 2026 continuation of the Learn-mode information audit. It does not replace the dated findings in `docs/LEARN_CLAIM_VERIFICATION_2026-09-20.md`, `docs/LEARN_FACTUAL_AUDIT_2026-09-13.md`, or `docs/LEARN_FACTUAL_AUDIT_2026-09-19.md`. Those findings stay as written. Status below is implementation on this branch, awaiting independent verification. Nothing here claims the public site has been updated.

## Method used

A national-symbol caption was changed only after the bundled image was opened and a source was retrieved, or after the image itself contradicted the caption and the replacement text was limited to what the image shows plus a retrieved source. Captions are edited in `scripts/data/national-flag-sources.json` and regenerated with `npm run flags:build-national`. `src/data/nationalFlags.ts` is generated and was not hand-edited.

Worksheet: `node scripts/flag-audit/symbol-records.mjs <prefix> <id>…`.

National symbols in the running app: select the country, click **Learn more**, then the **National symbols** tab. A deep link with `subdivisions=1` can drop drill-in mode in the Vite dev server. Passport and coat-of-arms cards on the country panel also open with `?country=XX&show=passport` or `show=coatofarms`.

## Implemented on this branch

| Finding | What changed | Evidence used |
|---|---|---|
| F99 | New Zealand national-flag adoption is 1902. The Union Flag land-use window is 1840–1902. | NZHistory flag chronology; `scripts/build-flag-adoption-years.mjs` override and generated `flagAdoptionYears.ts`. |
| F100 | Queen's personal flag no longer adds fern leaves absent from the banner. | Bundled `nz-royal-1962` image. |
| F101 | United Tribes caption identifies the white-bordered adopted flag and notes the original black border. | Bundled image; NZHistory archival note. |
| F102 | Māori flag credited to Hiraina Marsden, Jan Dobson Smith and Linda Munn; designed 1989, unveiled 1990, Cabinet recognition 14 December 2009, no official status. | Te Ara, NZHistory, Ministry for Culture and Heritage. |
| F103 | Passport caption identifies the earlier English-above-Māori cover and the April 2021 update. Older covers stay valid until expiry. | DIA 3 May 2021; PRADO; bundled cover. |
| F108 residual | Historical BIOT flag caption describes the pictured gold crown, with arches dipping at the centre. | Bundled `io-1990` image. Current Tudor Crown flag was already corrected earlier. |
| F115–F118 | Malta naval jack, arms, presidential flag, passport and colonial award date follow the pictured designs and the cited statute or award record. | Archived gov.mt flag guidance; Cap. 253; Royal Household award date; Malta parliamentary emblem history; bundled images. |
| F119–F128 | Bahamas, Barbados, Mauritius, Botswana, Saint Lucia, Jamaica, Zambia, Eswatini, Grenada and Saint Vincent captions describe the pictured arms, flags and covers. Grenada's passport now uses the Government of Grenada's seven-parish wording. | Images plus the government, statute or protocol pages cited on each record. The older Grenada embassy PDF still names a different bird and was not used to override the current government page. |
| OAS / Nicaragua | Nicaragua removed from the OAS member list. Roster rechecked 21 December 2026: 34 members, Nicaragua absent. | https://www.oas.org/ext/en/main/oas/member-states |
| F129–F141 | Passport captions that described a different cover, colour, device or heading were rewritten from the bundled image and, where a page was retrieved, the cited official source. | See the record sources. Armenia's ministry page confirms the 31 October 2026 presentation; it does not, in the text retrieved, name the new cover colour, so the caption does not name that colour. |
| F142–F158 | Passport and arms captions that contradicted the pictured cover, star shape, armorial variant, motto placement, language, or document type were rewritten. | Bundled images plus the official pages cited on each record. Ireland: gold harp with silver strings on azure, while this cover is gold foil on burgundy. Latvia: five-pointed stars. Liechtenstein: large national arms. Luxembourg cover has no supporting lions. Malaysia: the retrieved Article 152 note does not require bilingual official documents. Philippines: eagle and lion are inside the shield; independence was recognised on 4 July 1946. The claim that a referendum was never held was not repeated, because that negative was not retrieved from an official source. Poland: 1919, 1927 and 29 December 1989 stages. Serbia: no sceptre or orb. South Africa: the pictured second heading is French; Sign Language became the twelfth official language on 19 July 2023. Uganda: crane and kob are supporters. Trinidad and Tobago: pictured passport still shows ships; pictured arms show the steelpan; former arms may be used until 2 January 2031. Syria: pictured cover shows a hawk and two stars. China seafarer passport: 2019 Measures, validity not exceeding five years and ending by the 65th birthday. Motto and charge placements corrected for Singapore, San Marino, Suriname, Tonga, Togo, Samoa, Venezuela and Solomon Islands. Jordan: Arab Revolt banners, dark eagle, spearhead, no seven-pointed star on the passport. Lesotho: spear, knobkierie and horses, not a mokorotlo. US grey is a service passport; emergency validity is one year or less. Spain: Plus Ultra replaced Non plus ultra. |
| F139 extensions, F140 Macao | Liberia, Mali, Nigeria and Sierra Leone covers show the ECOWAS emblem, not the national arms. Mali's pictured cover is green. The Macao cover shows the PRC national emblem. | Bundled images; Chinese consular note for the Macao cover. Captions describe the pictured cover and do not restate ECOWAS membership. |
| F138 Fiji passport | The current Fiji passport caption already describes the pictured arms and does not attribute St George's Cross to the UK arms. No further caption change. | Bundled `fj-passport` image and the current record text. |

## Checked in the running app

Dev server, Vite, 21 December 2026. `npm run build` and `npm run flags:check` both exited 0 after the caption commits.

Opened and read: New Zealand Union Flag, United Tribes, Māori flag, passport and royal flag; Malta naval jack, arms, presidential flag, passport and colonial flag; Barbados governor's flag; Jamaica governor-general flag; Zambia presidential standard; Botswana passport; Grenada arms and passport; Saint Vincent arms; Mauritius arms; Saint Lucia arms; Bahamas arms and civil ensign; Eswatini passport; Brazil, Ghana, Armenia and Croatia passport panels; Barbados Politics still shows the Organization of American States; Nicaragua Politics shows no Membership row.

Later the same day, after the F142–F158 caption commit: South Africa, Trinidad and Tobago, Nigeria, Mali, Liechtenstein, Luxembourg, Latvia, Ireland, Syria, Philippines, Serbia, Uganda, Lesotho, Jordan, Samoa, Venezuela, Togo, Spain, Liberia, Sierra Leone and Malaysia passport or arms panels; Philippine and Jordanian arms meanings; Chinese seafarer's passport; United States diplomatic and emergency passports; Macau SAR passport. The Macau deep link with `subdivisions=1` still opened the China panel in the Vite dev server; the passport card was opened from Learn more, then National symbols.

## Left unchanged on purpose

- **F56 / Leg power.** `CLAUDE.md` says the Learn-mode "Leg power" badge means a chamber majority, and also says that when no party holds a chamber majority the badge falls back to `inPower`. F56 conflicts with that fallback. No rule or badge change was made. Owner confirmation is required before either the rule or the badge logic changes.
- **OPEC membership.** A fetched OPEC member page still listed 12 members including the United Arab Emirates. Secondary reports say the UAE left on 1 May 2026 and Gabon remains. The app was not changed.
- **CPTPP.** Costa Rica is not recorded as a party. Talks ended in May 2026 and the bid was withdrawn on 28 October 2026.
- Unmerged PR #1756 was left alone.
- `CLAUDE.md` was not edited.
- README was not edited. It is not the Learn copy under audit.

## Still open

Resume from the shared log. Do not treat this branch as a completed audit.

- Needs-data map updates: F03, F04, F22–F28, F40, F55.
- Model or schema work: F05–F07, F13, F14, F17, F18, F47, F62.
- Queued factual items: F01, F08, F09, F10, F15, F19, F37, F49 remainder, F61, F63, F65–F69, F72–F76, F79–F83, F90–F98.
- Moldova: F109–F114.
- Passport captions outside F129–F158, and the unresolved passport notes under F142–F158: the Philippine referendum-not-held sentence was left unstated; Syria's pictured cover was labelled from the image only, without adopting the later eagle-and-three-stars description.
- Membership freshness still unchecked or unresolved: RCEP Indonesia and Philippines join years recorded as 2022 versus entry into force in 2023; later OECD accessions; CSTO Armenia de facto suspension; BRICS and Saudi status; ECOWAS after the Mali, Burkina Faso and Niger withdrawal.
- Saint Lucia 1967 lineage was resolved only for the pictured 1979 arms.
- Eswatini government page timed out during the earlier pass; the passport symbolism cites the indexed government national-symbols page plus the image.
- Grenada bird-species conflict with the older embassy PDF remains a source conflict. The arms and passport captions follow the current government page, which names the Grenada Dove.

## How to continue

1. Read this file and the newest ledger row in `docs/LEARN_CLAIM_VERIFICATION_2026-09-20.md`.
2. Re-open the bundled image before changing any remaining caption.
3. Keep unsupported claims and source conflicts unresolved.
4. Ask the owner before amending a hard rule in `CLAUDE.md`.
5. After a caption change, regenerate national flags, run `npm run flags:check` and `npm run build`, and open the changed card in the running app.
