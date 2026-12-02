# Tender reading patterns

What the document reader (`frontend/src/lib/psDocs.mjs` for tables, `frontend/src/lib/products.mjs` for molecule, dosage and form) has met in real tenders, and how each was fixed. Every pattern below has a permanent check in `tools/check-item-lines.mjs` or `tools/check-matching.mjs`, so the safety gate blocks any change that brings it back. Both portals (PhilGEPS and PS-PhilGEPS) are read by the same code.

**Before fixing a new reading problem, look here first.** If the layout is listed, the fix belongs in that rule; don't add a second rule for the same thing.

## How to fix a reading problem

1. Look at the real lines of the document (scratch tools: `show.mjs`, `readone.mjs`, `pagetop.mjs`).
2. Name the layout in general terms. Fix the **rule**, never one tender.
3. Add the document's exact line(s) as a check, with the column header lines when the table has one (the row is read through the header in the real document).
4. Bump `RULES_VERSION` (psDocs.mjs) and `READ_RULES` (philgepsSync.mjs). Run `tools/safety-gate.sh`.
5. Snapshot every tender, re-read (Screened tenders first, then all, twice), compare every tender before and after. Every tender that got worse is checked by hand and fixed before anything is called fixed.
6. Run `tools/audit-readings.mjs` and add the pattern to this file, in the same commit as its rule and check.

## Lessons (mistakes that were made once)

- **Only priced table rows count.** A molecule is ours only from a table row with its quantity and its ABC (ABC/unit or ABC total; the other is worked out). Lists, specifications and Terms of Reference lines without numbers never count (user, 2026-10-30, PhilGEPS 13314508); they are set aside (`outside_table` with `why`) and the audit still reports them.
- **One table can never be half filled.** Some lines with prices and others without, in one table, is a reader bug until the document proves otherwise.
- **Column labels are not reliable.** "ABC per line item" holds unit prices in PS 106895 and line totals in PhilGEPS 13300773. A lone amount column is judged by its whole table's rows (which reading gives sensible unit prices), never by its label for one tender.
- **A fix for one tender broke others three times.** "Same amount column per file" broke 106895, 13286557 and 13297582. Moving the bidder-field check before the numbers check broke 106895's infusion sets. Splitting "ABC Unit Price" in two broke 13298236. Only the before/after comparison of every tender caught them.
- **Hidden only when it is one lot with no line items (user, 2026-10-31, final; replaces 2026-10-30).** One lot with line items is shown (PS 107468 again), one lot with none is hidden, several lots are shown, each row under its lot. A row in a tender of lots shows even without its ABC, its Source to check by hand (PS 114065).
- **Of several lots, only a complete lot counts (user, 2026-10-31).** A lot is fetched only when every molecule in it is ours: 5 of 5 yes, 4 of 5 no, the whole lot goes. Lots left out are listed in View details with their count, to check against the document. A tender with several lots and no lot headings to read has no lots to judge; its rows stay as line items.
- **A row's strength must be its own.** Looking ahead into the next row borrowed strengths and made false matches (Amiodarone 200 mg tablet, Ondansetron 2 mL, Imatinib 400 mg, Ferrous + Folic Acid).

## Patterns

### Lots and packages (hidden: user, 2026-10-27 and 2026-10-30)

| Document says | Example | Rule |
|---|---|---|
| Schedule of Requirements row "1 Package Drugs and Medicines 1" | PhilGEPS 13306420 | `PACKAGE_ROW` |
| Schedule of Requirements Quantity "1 lot" / "1 package" / "lump sum" (also on its own line) | PhilGEPS 13307875, 13270736, 13274749 | `lotSchedule` |
| Price list headed "1 LOT VARIOUS DRUG AND MEDICINES 6,282,909.00" | PhilGEPS 13299815 | `LOT_TOTAL_ROW` |
| Bid Data Sheet "The number of lot(s): One (1)" (checked first), even with priced items | PS 107468 | `BDS_ONE_LOT`, `lotSchedule` |
| Table of contents entry, tender name "Lot F" / "PACKAGE 1", "number of lot(s): Two (2)" | Taguig, Adela Serra Ty | never a lot |

### Where a row starts and ends

| Document does | Example | Rule |
|---|---|---|
| Next row's number alone on a line | PS 111622, PS 114476, PhilGEPS 13305194 | `rowAhead`, `numbersBelow`, `rowText` stop at Item No. + 1 |
| Next row run onto the line | PS 94918, PhilGEPS 13300871 | `withoutNextRow` |
| Scan's loose mark after a row number ("22 . IV Infusion") | PhilGEPS 13279404 | `ROW_START` |
| Marks before the next row's name ("18 **Butamirate") | PhilGEPS 13269780 | `numbersBelow` |
| Sub-numbered rows ("8.3 PROPOFOL") | PhilGEPS 13309069 | `ROW_START` |
| Row starting with its unit ("Tablet Ferrous Salt ...", any case) | PhilGEPS 13286049, 13284382 | `UNIT_FIRST_ROW` |
| A row ends at its own numbers; the next line's numbers are another row's | PhilGEPS 13284382 | `rowText` (`ENDS_IN_NUMBERS`) |
| Quantity-first rows: the next row starts with its number and quantity ("22 30 PCS MICROSET ... 1,050.00" / "23 4 sox ...") | PhilGEPS 13308352 | `withoutNextRow`, `numbersBelow`, `ENDS_IN_NUMBERS` |
| Rows without numbers, one per line, each ending in its amounts | PS 106360 | `rowAhead` |
| Lot heading and subtotal alone on a line ("LOT 2 2,395,500.00") | PhilGEPS 13292592 | `LOT_HEADING` |
| Bidder fields under each row (brand, packaging, CPR, Amount In Words) | PhilGEPS 13300232 | `FORM_TEXT` |
| A row's numbers on a line starting with its bidder field ("CPR & COD 15,000 pcs 158.00") | PS 106895 | `numbersBelow` (form text tested after the numbers) |
| "Packaging: ..." continuing the description | PS 101007 | `FORM_TEXT` bare labels only |
| Form under the table ("Purpose:", "Requested By") | several | `FORM_TEXT` |

### Quantity, unit and Item No.

| Document does | Example | Rule |
|---|---|---|
| Rows numbered in order: first number is the Item No., never the quantity | PhilGEPS 13291631 | `itemNumberOf` |
| Item No. alone on the line above | PS 114450 | `byHeader`, `parseItemRow` |
| Quantity on the next line, or a row's numbers some lines below | PhilGEPS 13301146, PS 107172 | `rowBelow`, `numbersBelow` |
| Each cell on a line of its own | PS 106363 | `rowBelow` |
| Description over lines, then "ABC/unit qty total" alone ("552.68 201 111,088.68") | PhilGEPS 13300127 | `rowBelow` (`PRICE_QTY_TOTAL_LINE`) |
| Row number and unit two lines above the molecule ("12 Prefilled" / "Syringe" / "Filgrastim ...") | PS 115220 | `rowBelow` (`numberAbove`) |
| Strength split over lines ("1" / "g Vial", "4000" / "IU/Ml") | PS 102904, PS 105627 | `STRENGTH_UNIT_START` |
| A concentration is never a quantity ("10 mg/mL") | PS 101007 | `STRENGTH_TOKEN` |
| "800 vial" in one Quantity cell; unit split around "/" or "pre-filled" | PhilGEPS 13292520, 13282441, PS 101007 | `byHeader`, `SPLIT_UNIT_END` |
| Empty cells written "-" ("1,500 - - 6,300,000.00 - -") | PhilGEPS 13282466 | `withoutEmptyCells` |
| Stock No. after the Item No. | PhilGEPS 13311929 | `parseItemColumns` |

### Column layouts

| Layout | Example | Rule |
|---|---|---|
| Item / Qty / Unit / Description / Price / Total | many | `parseItemColumns` |
| Item / Description / Unit Price / Qty / Unit | PhilGEPS 13298321, 13311929 | `priceQty` |
| Item / ABC Total / Description / Qty / Unit | PhilGEPS 13301894 | `totalFirst` |
| Item / Qty / Unit / ABC / Description (amount before the description) | PhilGEPS 13296270, 13295470, 13298283 | `qtyFirst` |
| Item / Unit / Description / Qty / Price | PhilGEPS 13303622 | `unitFirstPriced` |
| Qty / Unit on the line above, ABC/unit after the description | PhilGEPS 13298769 | `quantityAbove` |
| Molecule with its strengths as sub-rows | PhilGEPS 13265275 | `expandVariants` |
| Header over several lines, carried to the next pages | PhilGEPS 13309076 | `headersOf`, `carryHeader` |

### Amounts and which column they belong to

| Document does | Example | Rule |
|---|---|---|
| A lone ABC column ("ABC", "ABC per Item", "ABC Per Line Item") | PS 106895 (unit prices), PhilGEPS 13300773 (totals) | `abcColumn`: judged per table |
| No header, one amount per row | PS 107827 | `pageAmountMeaning`: judged per page |
| A carried header naming one amount column that the page's rows contradict | PhilGEPS 13286557 | `withPageMeaning` |
| A page's meaning never applied to a row it makes no sense for: a box of 100 tablets at ₱1,125 stays a box price; ₱11 a tablet with a garbled total stays ₱11 | PhilGEPS 13309776, PS 108640 | `withPageMeaning`, `sensibleUnitPrice` (pack units) |
| "ABC Unit Price", "ABC Total" are one column each | PhilGEPS 13298236 | `HEADER_WORDS` |
| Bidder columns left empty: "Unit Bid Price", "Unit Offer", "Total Offer", "Amount in Words", the Price Schedule form's "Unit price CIF / EXW / DDP", "Total Price delivered" | PhilGEPS 13309750, 13282462, PS 107827 | `HEADER_WORDS` bid |
| Unit Cost / Total Cost after an ABC column are the bidder's | PS 106895 | `headerColumns` (`abcSeen`) |
| An ABC/unit of ₱100,000 or more is the total | PS 102904 | `abcTotalNotUnit` |
| Third amount column; delivery text or a capital heading after the amounts | PhilGEPS 13282441, 13299243, PS 106978 | `parseItemLine`, `HEADING_TAIL` |
| Amount broken over two lines ("309,50" / "1.50") | PhilGEPS 13280005 | `joinSplitAmounts` |
| Dots between thousands ("18.300.00", "333.520.00") | PhilGEPS 13279404, PS 107166 | `withCommaThousands`, `MONEY_TOKEN` |
| Peso sign scanned as "£"/"$", stray marks ending the line, a total cut short ("275.00 550", accepted only when qty × price starts with it) | PhilGEPS 13316949 | `withoutRules`, `parseItemLine` |
| Bid dates: only in the words' own sentence, never a form's revision date ("Rev.2 July 8, 2024") or a long-past date | PhilGEPS 13316995 | `passage`, `scheduleDateOk` |
| Scan dropped the decimal point ("75000" for 750.00), accepted only when qty × price = total | PS 114413 | `parseItemLine` |
| Total alone on a line beside the row and one digit of the price misread ("88,350.00" / "... 283.50 100 vial" for 883.50): the total sets the price, only when one digit apart and exact to the centavo | PS 114413 | `strayTotal` |
| Margin stamps scanned after the last amount ("108,480.00 BF", "69,531.00 zo"): dropped, else the whole row is lost | PS 114413 Cisplatin | `MARGIN_MARKS` |
| Quantity digit misread ("1,860 ... 469.50 685,470.00" for 1,460): price × a whole quantity one digit away = total exactly | PS 114413 Rocuronium | `withBothAmounts` |
| Price cell cut to one digit ("8800 vial 5 514,800.00" for 58.50): number before the unit is the quantity | PS 114413 Cefepime | `parseItemLine` lostPrice |
| Garbled amount ("3IRS.000.00") set aside, worked out from the others | PS 108640 | `GARBLED_MONEY` |

### Copies of the same row

| Document does | Example | Rule |
|---|---|---|
| Same row in several files (SoR, Tech Specs, Price Schedule, delivery plan) | many | `keepBestReading`: the complete one kept |
| Priced copy behind an unpriced copy starting alike | PhilGEPS 13300871, 13282462 | `seen` keyed on the parsed reading |
| Priced row without a strength, the strength in the Item No.'s specification ("5 Cetirizine, tablet 600,000" + "Preparation: 10mg tablet") | PS 107269 | `undosed` pairing by Item No. |

### Molecule, dosage and form (products.mjs)

| Document does | Example | Rule |
|---|---|---|
| Exact dosage; concentration × volume; our pack volume | user rules 2026-10-27 | `dosageMatches` |
| Another ingredient's dose ("+ Folic Acid", ", Niacin 1-5mg") | PS 102904 | `ownPart` |
| Combination written with "/" ("Cetirizine / Phenylephrine 5mg/10mg") | PS 107827 | `ownPart` (salt words after "/" excepted) |
| The row's own form wins over the next row's ("Capsule Folic Acid" / "Tablet Ferrous ...") | PhilGEPS 13284382 | `line` (`formText`) |
| Scan misreads: "10 rna" = 10 mg, "droDs" = drops, "2mi" = 2 mL | PhilGEPS 13279404, 13314992 | `withOcrUnits`, `FORMS` |
| Misspelled names ("Rocorunium", "Epoeitin", "Suggammadex") | several | `misspelledNames` |
| A product named only in a "with ..." after another of ours is an accessory, not the item ("Paclitaxel 6 mg/ml, 25 ml ... with IV infusion set in every delivery": not our infusion set) | PhilGEPS 13316656 | `accessory` |

### Scans read column by column (rules-55, PhilGEPS 13316606)

| Document does | Example | Rule |
|---|---|---|
| Peso sign scanned as the letter P, loose or glued ("5,100 P185.79 P 947,529.00"); stray "~~" between cells | 13316606 pages 2-9 | `withoutRules` (a single "~" stays: it is a cell break, PhilGEPS 13295969) |
| OCR gives whole columns one after another: all names, then all quantities, unit prices, totals (or numbered rows with their quantity, then the two amount columns) | 13316606 pages 10, 11, 13, 14 | `columnRows`: rebuilt only when the counts match and 70%+ of rows add up; a row that does not add up keeps quantity + total |
| A row cut mid-phrase ("... solution for") goes on after a blank line | 13316606 Filgrastim | `rowBelow` (`UNFINISHED`) |

### Amounts without centavos (rules-56, PS 119066, 119071, 119072, 119074)

| Document does | Example | Rule |
|---|---|---|
| An Excel list writes "vial 800 1100 880000": no decimals, so no amount was seen and the row went aside as "no ABC" | Region II Trauma and Medical Center | `withCentavos` in `cleanLines` and `parseItemLine`, only when quantity x price = total exactly |

### Several lots (rules-57, PS 119068, 114065)

| Document says | Example | Rule |
|---|---|---|
| "The number of items: Seventy-Six (76) line items" / "Six (6) lots", "The number of lot(s): 3 LOTS" | PS 119068, 114065 | `manyLots`: not one whole lot, beats a row's "1 LOT" and the description |
| Several Schedule of Requirements rows of "1 LOT" | PS 114065 | `lotSchedule`: only one such row is a whole lot |
| "One (1) item only" under number of lots | PS 106930 | `BDS_ONE_LOT`: an item, not a lot |
| "LOT 1 - (Item Nos. 6 & 7) ...", "LOT 4 - (Item Nos. 22 to 23)" | PS 119068 | `lotHeading`: those rows only; the rows between stay line items |
| "Lot 3: ORAL MEDICINES" above rows | | `lotHeading`: the rows below, up to the next lot heading |
| "FIRST QUARTER 2027 – LOT 1: DRUGS AND MEDICINES FOR JANUARY 2027 (EPA)" above a list of rows | PS 114065 | `lotHeading` (`LOT_IN_TITLE`) |
| A lot ends at "SUBTOTAL", or at "LINE ITEMS" (over two lines too) | PhilGEPS 13311841 | loop in `readDocuments` |
| "LOT 1 PhP50,000.00" / "LOT 2 PhP25,000.00" (bid security table) | PhilGEPS 13314851 | `inLotList`: names lots, opens none |
| "LOT 10 ANTINEOPLASTIC", "LOT 8-A ..." | PhilGEPS 13316934 | `lotHeading`: title in capitals, letter kept |
| A lot with some molecules not ours | PS 119068 Lot 2 (item 9 ours, item 10 not) | `completeLots`: the whole lot left out and listed |

### Reference lists (2026-11-21, same rules-64: no re-read while the month's reading budget was used up; PhilGEPS 13318682 corrected by hand)

| Document does | Example | Rule |
|---|---|---|
| Terms and Conditions' "LIST OF HAZARDOUS PHARMACEUTICALS": numbered medicines for their handling ("26. Vincristine I mg and2 mg inj."), no Qty or prices. Counted as 11 rows missing their numbers: "Check reading" at 42% | PCMC 13318682 page 62 (user, 2026-11-21) | `isReferenceListPage`: a page headed as a hazardous / high-alert / cytotoxic / look-alike drugs list, with no amount on it, holds no rows; its lines go aside as text (no `why`), so they don't lower the accuracy. A priced lot headed "HAZARDOUS DRUGS" keeps its rows |

## Not reader problems

- **No prices in the document:** a request for quotation with blank price columns (PS 114030), or a lot price list with ceiling prices only (PhilGEPS 13299815). Shown empty and said so.
- **Poor scans:** cells lost by OCR (PS 114413, PS 107166). Recovered where the numbers add up; otherwise left empty and reported.

## Rows spread over several lines (2026-11-06)
- **Number and unit above, numbers below** ("2 Vial" / description / "900 1,595.00"; JBLMGH 13321259). Under an "ABC/Unit" header with no ABC total, a lone amount is the unit price.
- **ABC, unit, quantity** (Bid Data Sheet "Item | Description | ABC | Unit | Quantity"; CLMMRH 13317511, 13316957, 13317172, 13317450), in three layouts: two lines down ("765,810.00 VIAL 3000"), with the quantity on the next line ("462,000.00 AMPULE" / "3300"), or on the row's own line. The amount is the item's ABC total, unless the header says ABC/Unit or the amount is too small to be a total.
- **A bad scan** (PCMC 13314319): "1.817.000 00" is read as 1,817,000.00, "300meg" as 300mcg, and "2 300 ... 290.00 1,817,000.00" as 2,300 at 790.00 when only the joined quantity gives the total.
- **One lot** (Camarines Norte 13307875): a line item needs its own ABC. A single lot whose list gives quantities only is the lot itself, and is hidden.

## One amount after a quantity-first row (2026-12-01)
- **"Quantity Unit Description Amount", header printed after the row** ("20000 tablet Sevelamer 800mg tablet 692,600.00" under "Approved Budget for the Contract (ABC)", Basilan RFQ PS 152976; also PS 119599, 119590, 128641). The amount leaves the description (`amountAfterDescription` in `oneAmount`) and is the total or the unit price by the usual test (`amountIsTotal`), only when: the line as written ends with it (never a strength "2.50 mg"), the description holds no other amount ("1.000 2.00 2,000.00" stays unread), and it is clearly the line total or the quantity is 1,000 or more (a price list's row number, "56 Ampule Atracurium ... 400.00" PS 158352, is never taken as a quantity with a price). Checked against all 2,879 stored lines: only these 4 changed.

## Scans, from the system check-up (2026-12-02, rules-67 / read-65)
- **A row's name or strength on the lines ABOVE its numbers** (cells centred vertically by the scan): "PH BUPIVACAINE 0.5%" / "2 943 (ISOBARIC) 5SML AMPULE AMP 2100 605.00 1,270,500.00" / "(SPINAL)" (PS 121953 page 69, read 0 lines before), ". . 0.5%. 4 mL Solution for Injecti" / "1 Bupivacaine ye reer 250 108.45 27,112.50" / "{Heavy)" (PS 153290 page 74). `withTextAbove` (page level, before matching): joined only when the priced row lacks a strength or a name of its own, the lines above (at most two, short, no amounts) give what it lacks, and they are cut off from the row above by the heading, the page's top, a bracketed line or the row above's own numbers. The lines are blanked where they were (read once).
- rules-69: a salt ("Carbonate", "Hydrochloride", ...) is not the row's name, and the row above ending in its amount also cuts the lines off ("Sevelamer" / "226 Carbonate 800 mg Tablet 6,000 56.24 337,440.00", PS 151988 page 18).
- **"1g" scanned as "Ig"** ("255 Vancomycin Ig Vial ...", PS 151988 page 95): `withScannedGram`, only between a 4+ letter word and a dosage form ("IgG" stays).
- **A dotted quantity AND a space-split total on one row** ("3.800 117.00 444 600.00" read as 444 × 600): `withScanSplits` tries the quantity's dots first, kept only when another split then multiplies out.
- **A row with its own unit price and total but no quantity took the next row's numbers** ("A ) Bupivacaine 0.5%, 10 mL Solution for, 237.88 Injection (Isobaric) 71,364.00" showed Fentanyl's 60,000 × 32.44 = 1,946,400.00, PS 153290 page 11, a Screened tender): `rowText` ends a row that holds two amounts with words between, and `parseItemRow` never reads such a row from the lines below (rules-68: on the live server it then took Diazepam's 600 × 234.89); the row is read from its other copy (page 74: 300 × 237.88).
- Still by hand: PS 145312 "Propofol ... 50 974.00 98 700.00" (50 × 974 = 48,700: the scan read 4 as 9), left flagged.
