# Handoff: offline dictionary for reMarkable 3.29

This document lets another agent or developer continue the work without the original session. Read it together with [`README.md`](../README.md), which covers installation and day-to-day use.

## Status

| Area | State |
|---|---|
| Offline dictionary (plan from gist [`92a108282c220936f5de8e0b825f2f2b`](https://gist.github.com/92a108282c220936f5de8e0b825f2f2b)) | Done |
| Word-modification coverage (suffixes, spelling changes, irregular forms) | Done |
| Tests (`npm test`): 38 tests across 4 files | All pass |
| Data integrity (`node tools/build-dictionary.js --verify dictionary`) | OK |
| Generated QMD up to date (`node tools/build-qmd.js --check`) | OK |
| Patch applied with the real qmldiff tool against mock QML files | OK |
| Patch run in a Qt 6.12.1 QML engine (desktop, headless) | OK |
| **Tested on a real reMarkable (Paper Pro Move, 3.29.x)** | **Not done; see [Next steps](#next-steps)** |
| Legacy `3.25.1.1/` and `3.27.X.X/` QMD files | Unchanged, still call the Claude API |

## What the project is now

The 3.29 extension used to send the selected word to the Claude API. It now looks words up offline in [Open English WordNet](https://en-word.net/) (OEWN) 2026+ (CC BY 4.0), stored on the tablet as small chunk files.

```mermaid
flowchart LR
    A[OEWN 2026+ XML.gz] -->|tools/build-dictionary.js| B[dictionary/ chunks + manifest]
    W[tools/word-forms.tsv] --> B
    E[src/dictionary-engine.js] -->|tools/build-qmd.js| Q[3.29.1.0/dictionaryEnglish.qmd]
    T[src/dictionary.qmd.in] --> Q
    Q -->|qmldiff on device| X[xochitl selection menu button]
    B -->|XHR file://, on demand| X
```

Goals from the plan:
- No network access.
- Only the needed chunks are read; there is a bounded LRU cache.
- Not-found and data errors are reported separately.
- No blind suffix stripping.
- The **Translate** button is removed; only **Dictionary** remains.

## Repository map

| Path | Kind | Purpose |
|---|---|---|
| `src/dictionary-engine.js` | source | Lookup engine: normalization, hashing, chunk loading, LRU cache, morphology, formatting. Runs in Node (tests) and is embedded into the QMD between `// @@ENGINE-BEGIN` and `// @@ENGINE-END`. |
| `src/dictionary.qmd.in` | source | Readable qmldiff template for the 3.29 selection menu button (`AFFECT [[/qml/device/view/documentview/PdfTextSelectionHandler.qml]]`). |
| `tools/build-dictionary.js` | tool | Downloads the pinned OEWN release (SHA-256 checked) into `.cache/`, converts it to the `rmdict` format and verifies output (`--verify`). |
| `tools/word-forms.tsv` | data source | Curated inflected forms OEWN lacks, plus removals of wrong OEWN forms. |
| `tools/build-qmd.js`, `tools/qmd-hash.js` | tool | Inject the engine into the template, lint it against qmldiff restrictions, hash xochitl identifiers, write both QMD files. `--check` fails if they are stale. |
| `dictionary/` | **generated, committed** | `manifest.json`, `chunks/000.txt`…`3ff.txt`, `SHA256SUMS`, `NOTICE.md` (attribution). About 20 MB. |
| `original/dictionaryOffline.qmd` | **generated, committed** | Readable (unhashed) QMD. |
| `3.29.1.0/dictionaryEnglish.qmd` | **generated, committed** | Hashed QMD that users install. |
| `original/original.qmd`, `3.25.1.1/`, `3.27.X.X/` | legacy | Claude-based versions; left untouched. `tests/qmd.test.js` hashes `original.qmd` and checks it reproduces the 3.27 file. |
| `tests/` | tests | `engine.test.js`, `build-dictionary.test.js`, `qmd.test.js`, `coverage.test.js` (real-data word-form checks; skipped if `dictionary/` is missing), `vectors/normalize.json` (normalization and hash vectors shared by builder and engine). |
| `package.json` | config | Scripts only; there are no npm dependencies. Node 18 or newer (tested on Node 26). |
| `.gitattributes` | config | `dictionary/** -text` (byte-exact checksums) and LF for `*.qmd` / `*.qmd.in`. |

## Commands

```sh
npm test                                              # all tests (node --test tests/)
node tools/build-dictionary.js                        # download pinned OEWN 2026+ and rebuild dictionary/
node tools/build-dictionary.js --source .cache/english-wordnet-2026-plus.xml.gz   # rebuild from a local file
node tools/build-dictionary.js --verify dictionary    # checksums, headers, records
node tools/build-dictionary.js --no-word-forms        # build without tools/word-forms.tsv
node tools/build-qmd.js                               # regenerate both QMD files
node tools/build-qmd.js --check                       # fail if QMD files are stale
```

Which commands to run after a change:

| You changed | Run |
|---|---|
| `src/dictionary-engine.js` or `src/dictionary.qmd.in` | `node tools/build-qmd.js`, then `npm test` |
| `tools/build-dictionary.js` or `tools/word-forms.tsv` | rebuild `dictionary/`, then `--verify`, then `npm test` |
| `normalizeKey` or `hashKey` | Avoid this. If unavoidable: bump `normalization` in the manifest and engine, update `tests/vectors/normalize.json`, rebuild the data. Builder and engine must agree byte for byte. |

The build is deterministic, so the same source gives byte-identical output.

Pinned source (in `tools/build-dictionary.js`):
- `https://en-word.net/static/english-wordnet-2026-plus.xml.gz`
- SHA-256 `4a99c0f69d8eba54c1515fca45efcc6ef23feb8aaea832215edb1964b0d3ac72`
- GitHub release mirror
- `--edition base` selects the non-Plus file.

## Data format (`rmdict` version 1)

- **`manifest.json`**
  - `format: "rmdict"`, `version: 1`
  - `chunkCount: 1024`; the builder doubles it if any chunk exceeds 64 KiB.
  - `hash: "fnv1a32-utf16"`, `normalization: 1`
  - Counts and `source` metadata.
  - Current build: 156,254 keys, 166,381 groups, 20,417,203 chunk bytes; largest chunk is 26,828 bytes.
- **Chunk file** `chunks/XXX.txt` (lowercase 3-digit hex of `hashKey(key) mod chunkCount`)
  - Header `#rmdict 1 XXX\n`.
  - Sorted lines `key<TAB>recordJSON\n`.
  - Footer `#end\n`.
  - UTF-8 with LF line endings.
- **Record**: an array of groups `[headword, pos, [definitions…]]`, with `pos` one of `n` / `v` / `a` / `r`.
  - A group is the key's own entry when `normalizeKey(headword) === key`.
  - Otherwise it is an alias, i.e. an irregular form such as `went` → `go`. Its definitions are inlined, so an alias needs no second read.
- **`SHA256SUMS`**: compatible with `sha256sum -c`. **`NOTICE.md`**: CC BY 4.0 attribution.

## Engine behavior

- **API**: `rmdCreateDictionary({root, readText, maxCacheChars = 1500000, maxResultChars = 420, maxSensesPerGroup = 3, maxGroups = 4, latestOnly = true})` returns `{lookup(text, callback), reset(), stats()}`.
  - On the tablet, `readText` is an XHR to `file://`.
  - The callback receives a result with `status` `"found"`, `"not_found"` or `"error"`, and the display `text`.
  - Selections that are empty or too long give `"not_found"` with the message "Select a single word or short phrase."
- **Normalization**
  - Lowercase.
  - NFC via `String.prototype.normalize`, when available.
  - Curly apostrophes and Unicode hyphens are unified.
  - Whitespace is collapsed; surrounding punctuation and quotes are trimmed.
  - A word broken across a line with a hyphen is joined.
  - Selections over 5 words or 64 characters are rejected.
- **Loading**
  - The manifest is loaded once.
  - Chunks are fetched in parallel; concurrent requests for the same chunk are merged.
  - Cached chunks are kept as raw text in an LRU (about 1.5M characters).
  - A record is found with `indexOf("\n" + key + "\t")`, and only that line is JSON-parsed.
  - Errors and corrupt chunks are never cached.
- **Stale results**: results from an older selection are dropped (`latestOnly`).
- **Candidate tiers** (word forms):
  1. **Tier 1** is always read:
     - exact key and joined key;
     - the possessive (`'s`, `s'`);
     - WordNet morphy rules, plus `ied→y`, `ying→ie`, `ier→y`, `iest→y`.
  2. **Fallback** is read only for parts of speech that tier 1 did not explain, in a second phase. It covers:
     - consonant undoubling (`stopped`, `bigger`), allowed only when the stem ends vowel–consonant–consonant with a doubled consonant;
     - `cked`/`cking` → `c` (`panicked`);
     - `oes` → `o`, `zzes` → `z`;
     - CVC verb stems (`bused`);
     - `ing` → `e` when the stem would be weak (`dying` must not give `dye`).
  3. **Last resort** is read only if nothing was found: `ves` → `f` / `fe` (`wolves`). This avoids `believes` → *belief*.
  - A derived candidate only counts if the base exists with the matching part of speech.
  - For a derived candidate, only the base's own entries are used; aliases are not followed. This keeps `founded` from resolving through `found` to `find`.
- **Embedding rules**, enforced by the lint in `build-qmd.js` and `tests/qmd.test.js`, for code inside the engine markers:
  - ES5 only; no regex literals or `RegExp`.
  - Non-ASCII characters only as `\uXXXX`.
  - None of the sequences `~&`, `&~`, `[[`, `]]`, `~{`.
  - No hex, octal or exponent number literals.
  - Only full-line `//` comments.
  - A single top-level function.

## QMD (`src/dictionary.qmd.in`)

- Adds a **Dictionary** button to the 3.29 `PdfTextSelectionHandler` selection menu.
- New members are plain (unhashed): `rmdRoot` (default `file:///home/root/.local/share/remarkable-dictionary/`), `rmdEngine`, `rmdSeq`, `rmdPending`, `rmdTimer` (4 s), `rmdReadText`.
- Existing xochitl names are wrapped in hash tokens. They must appear in `KNOWN_XOCHITL_HASHES` / `KNOWN_XOCHITL_STRINGS` / `KNOWN_XOCHITL_PATHS` in `tools/build-qmd.js`. An unknown hash makes qmldiff abort on the device.
- Results:
  - **found** shows a sticky notification with **Close**;
  - **not_found** shows a transient message;
  - **error** shows a sticky message;
  - **timeout** (XHR never finishes when `QML_XHR_ALLOW_FILE_READ` is unset) shows a message naming that variable and resets the engine.
- There is no "Processing…" message, which saves an e-ink refresh.
- Logs use the prefix `[DICTIONARY]`, e.g. `[DICTIONARY] found key=cat 15ms`.

## Word-form coverage

The full user-facing table is in README → *Word forms*. `tests/coverage.test.js` checks 152 example words in 16 categories against the real data.

`tools/word-forms.tsv` has 60 additions and 1 removal:
- **Additions**:
  - plurals such as *people* → person, *bacteria* → bacterium, *dice* → die, *passersby*;
  - verbs such as *stricken* → strike, *shorn* → shear, *overate* → overeat;
  - comparatives such as *worse* → bad / ill / badly, *further* → far, *elder* → old, *less* → little, *more* → many / much;
  - adverb comparatives *sooner* → soon, *earlier* → early, *oftener* → often.
- **Removal**: `-singing singe v`. OEWN wrongly lists *singing* as a form of *singe*; a scan found no other cases like it.
- **Format**: `form<TAB>lemma<TAB>pos`; a leading `-` removes a form.
- An addition needs the exact lemma with that part of speech. The build prints rows that had no effect.

Rejected approaches (do not reintroduce without a precision check):
- **Runtime `-en` stripping**: false positives such as *listen* → list, *linen* → line, *haven* → have, *token* → toke, *dozen* → doze. OEWN already lists `-en` participles as forms.
- **Runtime adverb `-er` / `-est` rules**: *after*, *offer* and *downer* would show *aft*, *off* and *down* as adverbs. Adverb comparatives go in `word-forms.tsv`.
- **Limiting adjective `-er` / `-est` by part of speech**: loses *older* → old and *higher* → high.

Accepted ambiguities: the shorter word is real, so it is shown next to the word's own entry.
- From WordNet's standard adjective rules: *after* → aft (adj.), *customer* → custom (adj.), *number* → numb, *liter* → lite.
- Also: *species* → specie, *his* → hi, *evening* → even (v.), *caped* → cap (v.).

## Validation performed (desktop only)

| Check | Result |
|---|---|
| `npm test` | 38/38 pass |
| Wider probe of 261 word forms | 260 pass; the only miss is *after* also showing *aft* (accepted) |
| `asivery/qmldiff` built from source at commit `fceacdd` | `check-compatibility`: no errors. `apply-diffs`: 1 diff applied. The emitted engine and button equal the sources after normalization. |
| Qt 6.12.1 (PySide6, offscreen) running the qmldiff output | All cases correct, about 1–24 ms each on a desktop CPU; see below |

Qt cases and timings:
- First lookup *cat*: 15 ms, including the manifest read.
- Repeat *cat* (warm cache): 0 ms.
- Others: *went*, *cats*, *ice cream*, *hopped*, *hoped*, *dying*, *singing*, *panicked*, *wolves*, *believes*, *people*.
- Not found: *qwzxv*.
- Missing data folder: shows the "Dictionary data not found…" error.

The validation tools live outside the repository and were not committed. To rebuild them:

1. **qmldiff.** Build [asivery/qmldiff](https://github.com/asivery/qmldiff) with cargo, then:
   ```powershell
   qmldiff create-hashtab <mockroot> <hashtab>
   qmldiff check-compatibility <hashtab> 3.29.1.0/dictionaryEnglish.qmd
   qmldiff apply-diffs --hashtab <hashtab> --clean <mockroot> <out> 3.29.1.0/dictionaryEnglish.qmd
   ```
   `<mockroot>` needs mock QML files at the real xochitl paths (see below).
2. **Qt.** Install `uv`, create a Python 3.12 venv, and `pip install pyside6-essentials`. Load a harness QML with `QQmlApplicationEngine`, and use `qInstallMessageHandler` to print `console.log` output.
   - Set `QT_QPA_PLATFORM=offscreen` and `QML_XHR_ALLOW_FILE_READ=1`.
   - The harness:
     - finds the button by its `rmdCreateDictionary` function;
     - sets `rmdRoot` to `file:///…/dictionary/`, then sets `selectedText` and `_menuReady = true`;
     - calls `clicked()` and waits for `notificationBar.notification` to change.

<details>
<summary>Mock QML files used as the qmldiff root</summary>

`qml/device/view/documentview/PdfTextSelectionHandler.qml`:

```qml
import QtQuick
import "../../../ark" as ArkControls

Item {
    id: root
    property bool _menuReady: true
    property string selectedText: ""
    property int closeCount: 0
    function close() { root.closeCount = root.closeCount + 1; console.log("[MOCK] root.close() called"); }
    ArkControls.ContextualMenu {
        id: selectionMenu
        type: 1
        ArkControls.ContextualMenu.Button {
            id: copyButton
            focusPolicy: Qt.NoFocus
            type: selectionMenu.type
            iconSource: "qrc:/ark/icons/copy"
            text: "Copy"
            onClicked: { root.close(); }
        }
        ArkControls.ContextualMenu.Button {
            id: searchButton
            focusPolicy: Qt.NoFocus
            type: selectionMenu.type
            iconSource: "qrc:/ark/icons/lens"
            text: "Search"
            onClicked: { root._menuReady = false; messageTimer.restart(); }
        }
    }
}
```

`qml/ark/ContextualMenu.qml`:

```qml
import QtQuick
Item {
    id: menu
    property int type: 0
    component Button: Item {
        property int type: 0
        property string iconSource: ""
        property string text: ""
        signal clicked()
    }
}
```

`qml/device/view/documentview/DocumentViewMock.qml`:
- An `Item` that holds `QtObject { id: notificationBar; property var notification; property bool showWithoutTimeout }`, `Timer { id: messageTimer }` and the `PdfTextSelectionHandler`.
- It exposes them as aliases.
- It contains one dummy function that uses `XMLHttpRequest.open`/`send`, `console.log`, `messageTimer.stop()`, and the `message`/`action` keys. This puts those names in the hash table.

</details>

## Device facts from research

- **File reads.** xovi's qt-resource-rebuilder drop-in (`xovi-setup/services/xochitl.service/qt-resource-rebuilder.conf` in `asivery/rm-xovi-extensions`) sets `QML_XHR_ALLOW_FILE_READ=1`, so `file://` XHR works.
  - If the variable is unset, the XHR never completes. That is why the QMD has a 4 s timeout.
  - A missing file returns status 0 with empty text.
- **Qt version.** xochitl 3.27 used Qt 6.8 and 3.28 used Qt 6.10; 3.29 is probably 6.10.x (community-sourced, unverified). The engine uses only ES5. NFC normalization is skipped if `String.prototype.normalize` is missing. Hashing avoids `Math.imul`.
- **Hardware.** Paper Pro Move: i.MX93, 2× Cortex-A55 at 1.7 GHz, 2 GB RAM. The cache cap (about 3 MB) and 20 KB chunks were sized for it.
- **Crash protection.** The xochitl unit has `StartLimitBurst=4` within 600 s; repeated crashes drop to `emergency.target`. The README troubleshooting section covers recovery.

## Next steps

1. **Test on a real Paper Pro Move on 3.29.x** (the main open item).
   - Follow README → Installation.
   - Watch `journalctl -u xochitl -f | grep -E 'DICTIONARY|qt-resource-rebuilder|dictionaryEnglish'`.
   - Confirm:
     - the button appears;
     - lookups show `[DICTIONARY] found …` with acceptable latency (cold and warm);
     - there are no `Cannot resolve hash` errors;
     - memory use stays modest.
   - Assumption to verify: the Move uses the same QML paths and hashes as the Paper Pro on 3.29.1.
2. **If the device's 3.29 build differs** (hash errors), compare the device file with the template. Then update the AFFECT path or `KNOWN_XOCHITL_*` in `tools/build-qmd.js` and regenerate.
3. **Optional: port to 3.25 / 3.27.** Those use `GlyphSelectionHandler`, not `PdfTextSelectionHandler`. A port needs a template variant plus known hashes.
4. **Optional: improve data.**
   - Add rows to `tools/word-forms.tsv` for any missing irregular forms users report.
   - To move to a newer OEWN release, update the URL and SHA-256 in `tools/build-dictionary.js`, rebuild, then run `--verify` and `npm test`. `coverage.test.js` flags regressions.
