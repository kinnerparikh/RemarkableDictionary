# reMarkable Offline Dictionary Extension

Adds a **Dictionary** button to the text selection popup menu in reMarkable's xochitl interface. Select a word or a short phrase, tap **Dictionary**, and its English definition appears on screen. Everything runs **on the tablet, fully offline**: no Wi-Fi, no API key, no account and no network requests. Definitions come from [Open English WordNet](https://en-word.net/) (CC BY 4.0), shipped as a small set of files that the extension reads on demand.

> ✅ **Target: reMarkable Paper Pro Move (and Paper Pro) on software 3.29.x** → `3.29.1.0/dictionaryEnglish.qmd` + the `dictionary/` folder.
>
> The offline version has been validated off-device (Node tests, Qt 6 QML runtime, and qmldiff source analysis). It has **not yet been confirmed on a physical Paper Pro Move**. If it does not load, check `journalctl -u xochitl` (see [Troubleshooting](#troubleshooting)) and please open an issue.

> ℹ️ **Older software:** `3.25.1.1/` and `3.27.X.X/` (3.27.x / 3.28.x) still contain the earlier **online** version, which has Dictionary and Translate buttons powered by the Anthropic Claude API and needs an API key. Those files are unchanged. The offline dictionary is only provided for 3.29.x.

> [!IMPORTANT]
> **3.29 / xovi notes** (also apply to 3.28):
>
> 1. **Use qt-resource-rebuilder `pre-v20` or newer** ([rm-xovi-extensions releases](https://github.com/asivery/rm-xovi-extensions/releases)). With v19 xochitl crashes on startup. After replacing `qt-resource-rebuilder.so`, run `~/xovi/rebuild_hashtable` again.
> 2. **AppLoad v0.5.x is not compatible with 3.28+**: xochitl aborts with `Couldn't resolve the hashed identifier ... required by AppLoad hooks in main UI`. Update it to [v0.6.0 or newer](https://github.com/asivery/rm-appload/releases), or move `appload.so` out of `~/xovi/extensions.d/`.
> 3. **Other `.qmd` extensions built for older versions may crash xochitl** (e.g. `Cannot resolve hash ... required by <file>.qmd`). Check `journalctl -u xochitl` and remove or update the offending files.
> 4. **Restarting xochitl can crash it on shutdown**, which triggers reMarkable's emergency service and **reboots the tablet** (losing xovi until you start it again). `~/xovi/start` and `~/xovi/rebuild_hashtable` both restart xochitl. Workarounds: use [xovi-tripletap v1.1.1+](https://github.com/rmitchellscott/xovi-tripletap), and/or run `systemctl mask --runtime rm-emergency.service` before `~/xovi/start` (the mask lasts only until the next reboot).
> 5. If xochitl hits systemd's start limit after several failed attempts, run `systemctl reset-failed xochitl` before trying again.
>
> On 3.29, `GlyphSelectionHandler.qml` was renamed to `PdfTextSelectionHandler.qml` and the selection closes after each lookup. To select text, use the selection tool in Select mode and **press and hold before dragging** (a quick drag does a normal lasso selection).

---

## Demo

The video and screenshots below show the earlier online version. The offline version has the same popup and result notification, but only the **Dictionary** button.

https://github.com/user-attachments/assets/9d243f81-da7b-46fb-bb31-a14b40fdfbde

|  |  |  |
|:---:|:---:|:---:|
| ![Popup](images/1.png) | ![Popup](images/2.png) | ![Popup](images/3.png) |

---

## How It Works

The extension uses the [xovi](https://github.com/asivery/xovi) framework and its [qt-resource-rebuilder](https://github.com/asivery/rm-xovi-extensions/tree/master/qt-resource-rebuilder) plugin to inject a button into xochitl's text selection menu (`PdfTextSelectionHandler.qml`).

The lookup is designed to be cheap on the tablet:

- **Chunked data.** The dictionary is split into 1,024 files of about 20 KB each (`dictionary/chunks/000.txt` … `3ff.txt`). A word's chunk is computed from a hash of its normalized form, so a lookup reads `manifest.json` once and then only the few chunk files that can hold the word and its possible base forms. The whole dictionary is never loaded into memory.
- **Bounded cache.** Chunks that were read are kept in a least-recently-used cache capped at 1.5 million characters (about 3 MB), so a word whose chunk was already read needs no file access.
- **Cheap search.** A cached chunk is kept as raw text. A lookup finds its line with a plain string search and parses only that one record.
- **No "Processing…" message.** The result is shown as soon as it is ready, which saves an e-ink refresh.

Lookup rules:

1. The selection is normalized: lowercased, Unicode NFC, curly apostrophes and Unicode hyphens unified, whitespace collapsed, surrounding punctuation and quotes removed.
2. A word broken across lines with a hyphen (`dic-` / `tionary`) is joined first.
3. The exact word or phrase is looked up.
4. Irregular forms come from WordNet itself, e.g. *went* → **go**, *geese* → **goose**, *ran* → **run**, *taken* → **take**, *criteria* → **criterion**, *better* → **good**. Forms WordNet misses (e.g. *people* → **person**, *bacteria* → **bacterium**, *stricken* → **strike**, *sooner* → **soon**) are added from [`tools/word-forms.tsv`](tools/word-forms.tsv) when the dictionary is built.
5. Regular inflections are tried with WordNet's morphology rules plus English spelling rules. A rule only counts if the resulting word exists in the dictionary with the matching part of speech; suffixes are never blindly stripped. See [Word forms](#word-forms).
6. Multi-word selections (up to 5 words / 64 characters, e.g. *ice cream*, *New York*) are matched exactly.

Results look like:

```
cat (n.) 1. feline mammal usually having thick soft fur and no ability to roar 2. an informal term for a youth or man 3. a spiteful woman gossip
cat (v.) 1. beat with a cat-o'-nine-tails 2. eject the contents of the stomach through the mouth
CAT (n.) 1. a method of examining body organs by scanning them with X rays and …

went → go (v.) 1. change location; move, travel, or proceed, also metaphorically 2. follow a procedure or take a course 3. …
```

The result is shortened to about 420 characters (at most 3 senses for each of up to 4 entries).

### Word forms

| Modification | Examples |
|---|---|
| Plural `-s` / `-es` | *boxes* → box, *heroes* → hero, *quizzes* → quiz |
| Possessive `'s` / `s'` | *dog's*, *dogs'* → dog, *children's* → child |
| Third person `-s` / `-es` | *runs* → run, *watches* → watch, *goes* → go |
| Past `-ed`, participle `-en` | *walked* → walk, *taken* → take, *written* → write |
| `-ing` | *singing* → sing, *changing* → change |
| Comparative `-er`, superlative `-est` | *taller*, *tallest* → tall |
| Doubled final consonant | *running* → run, *stopped* → stop, *bigger* → big |
| `y` → `i` | *happier* → happy, *cries* → cry, *studied* → study |
| Dropped silent `e` | *making* → make, *hoped* → hope |
| `f` / `fe` → `v` | *knives* → knife, *wolves* → wolf, *leaves* → leaf |
| Added `k` after `c` | *panicked* → panic, *picnicking* → picnic |
| `ie` → `y` before `-ing` | *lying* → lie, *dying* → die |
| Irregular verbs | *went* → go, *was*, *were* → be, *thought* → think |
| Irregular and borrowed plurals | *mice* → mouse, *teeth* → tooth, *criteria* → criterion, *cacti* → cactus |

The common rules are tried first. Rarer spelling changes (consonant undoubling, `-cked` → `c`, `-oes` → `o`, `-zzes` → `z`) are tried only for a part of speech the first pass did not explain, and the chunks they need are read only in that case. This keeps look-alike bases out of the result: *hoped* shows **hope** and not *hop*; *dying* shows **die** and not *dye*. `-ves` → `f` / `fe` is used only when nothing else matched, so *believes* shows **believe** and not *belief*.

Some forms remain ambiguous because the shorter word really exists. The standard WordNet adjective rules also show, for example, *aft* (adj.) for *after*, *custom* (adj.) for *customer* and *numb* for *number*, next to the word's own entry.

---

## Prerequisites

1. **reMarkable Paper Pro Move or Paper Pro on software 3.29.x**
2. **SSH access** to your reMarkable (via USB or Wi-Fi). Wi-Fi is not needed for lookups.
3. **xovi** with the **qt-resource-rebuilder** extension (`pre-v20` or newer)
4. About **21 MB** of free space for the dictionary files

---

## Installation

Replace `<your-tablet-ip>` with your device's IP address (`10.11.99.1` over USB). Run the commands from a terminal opened in this repository's folder. They work in Windows PowerShell as well as on macOS/Linux.

If xovi and qt-resource-rebuilder are not installed yet, follow the [official xovi installation instructions](https://github.com/asivery/rm-xovi-extensions?tab=readme-ov-file#to-install-xovi) first. With [Vellum](https://remarkable.guide/guide/software/vellum.html) the quickest method is `vellum add xovi`.

### Step 1 — Copy the dictionary data

```sh
ssh root@<your-tablet-ip> "mkdir -p /home/root/.local/share/remarkable-dictionary"
scp -r dictionary/manifest.json dictionary/SHA256SUMS dictionary/NOTICE.md dictionary/chunks root@<your-tablet-ip>:/home/root/.local/share/remarkable-dictionary/
```

Check that every file arrived intact:

```sh
ssh root@<your-tablet-ip> "cd /home/root/.local/share/remarkable-dictionary && sha256sum -c SHA256SUMS > /dev/null && echo 'dictionary OK'"
```

The folder must end up as `/home/root/.local/share/remarkable-dictionary/manifest.json`, `/home/root/.local/share/remarkable-dictionary/chunks/000.txt`, and so on. It must not be nested in an extra `dictionary/` subfolder.

### Step 2 — Copy the QMD file

```sh
scp 3.29.1.0/dictionaryEnglish.qmd root@<your-tablet-ip>:/home/root/xovi/exthome/qt-resource-rebuilder/
```

This replaces the earlier online `dictionaryEnglish.qmd` if you had it installed. No API key or other editing is needed.

### Step 3 — Rebuild the hashtable and start xovi

```sh
# On your reMarkable (via SSH)
~/xovi/rebuild_hashtable
~/xovi/start
```

### File access permission (`QML_XHR_ALLOW_FILE_READ`)

The extension reads the dictionary files through QML's `XMLHttpRequest`. Qt only allows that when xochitl runs with `QML_XHR_ALLOW_FILE_READ=1`. **xovi's qt-resource-rebuilder setup already sets this** (its systemd drop-in also sets `QML_XHR_ALLOW_FILE_WRITE=1` and `QML_DISABLE_DISK_CACHE=1`), so normally nothing needs to be done. To check it:

```sh
tr '\0' '\n' < /proc/$(pidof xochitl)/environ | grep QML_XHR
```

If `QML_XHR_ALLOW_FILE_READ=1` is missing, lookups end after about 4 seconds with *"Dictionary files could not be read…"*. In that case add a drop-in to xovi's service overrides and restart:

```sh
mkdir -p /home/root/xovi/services/xochitl.service
printf '[Service]\nEnvironment="QML_XHR_ALLOW_FILE_READ=1"\n' > /home/root/xovi/services/xochitl.service/remarkable-dictionary.conf
~/xovi/start
```

---

## Usage

1. Open a document with selectable text (such as a PDF) on your reMarkable.
2. Select a word or a short phrase (press and hold, then drag).
3. Tap **Dictionary** in the selection popup.
4. The definition appears in the notification bar. Tap **Close** to dismiss it.

| What you see | Meaning |
|---|---|
| `word (n.) 1. …` | Definition found (stays until you tap **Close**) |
| `cats → cat (n.) 1. …` | Found through an inflected or irregular form |
| `No definition found for "…".` | The word is not in the dictionary (disappears on its own) |
| `Select a single word or short phrase.` | The selection is longer than 5 words or 64 characters |
| `Dictionary data not found. Copy the dictionary folder to …` | Step 1 was skipped or the folder is in the wrong place |
| `Dictionary data is incomplete (missing chunks/XXX.txt)…` / `…is corrupt…` | Copy the folder again and re-run the `sha256sum` check |
| `Dictionary files could not be read. Make sure xochitl runs with QML_XHR_ALLOW_FILE_READ=1…` | See [File access permission](#file-access-permission-qml_xhr_allow_file_read) |

### Coverage

WordNet covers **nouns, verbs, adjectives and adverbs** (about 156,000 lookup keys, including many multi-word expressions and about 26,000 names of people and places from the Plus edition). It does **not** cover function words (*the*, *of*, *and*, *she*), contractions (*don't*), or non-English text. Definitions are brief WordNet glosses, not full dictionary entries with pronunciation or etymology.

---

## Troubleshooting

```sh
journalctl -u xochitl -f | grep -E 'DICTIONARY|qt-resource-rebuilder|dictionaryEnglish'
```

- Lines like `[DICTIONARY] found key=cat 35ms` (status, normalized word, time taken) confirm lookups work.
- `Cannot resolve hash ... required by dictionaryEnglish.qmd` means your software version does not match 3.29.1.0. Remove the file from `~/xovi/exthome/qt-resource-rebuilder/` and run `~/xovi/start`.
- If xochitl fails to start, remove `dictionaryEnglish.qmd` from the qt-resource-rebuilder folder, run `systemctl reset-failed xochitl`, and run `~/xovi/start`.

---

## Uninstall

```sh
rm /home/root/xovi/exthome/qt-resource-rebuilder/dictionaryEnglish.qmd
rm -r /home/root/.local/share/remarkable-dictionary
~/xovi/start
```

---

## Development

Requires Node.js 18 or newer; there are no npm dependencies.

| Command | Purpose |
|---|---|
| `npm test` | Run all tests (`node --test tests/`) |
| `npm run build:dictionary` | Download the pinned Open English WordNet release to `.cache/` (SHA-256 verified) and regenerate `dictionary/`. Options: `--edition plus\|base`, `--source <file.xml[.gz]>`, `--out <dir>`, `--no-word-forms` (skip `tools/word-forms.tsv`) |
| `node tools/build-dictionary.js --verify dictionary` | Verify checksums, chunk headers and records of a dictionary folder |
| `npm run build:qmd` | Regenerate `original/dictionaryOffline.qmd` (readable) and `3.29.1.0/dictionaryEnglish.qmd` (hashed) from the template and engine |
| `node tools/build-qmd.js --check` | Fail if the generated QMD files are out of date |

The dictionary build is deterministic, so the same source always produces byte-identical files.

Repository layout:

- `src/dictionary-engine.js`: the lookup engine (normalization, hashing, chunk loading, LRU cache, morphology, formatting). The same code runs in Node for tests and is embedded into the QMD for the tablet, so it is restricted to ES5 without regular expressions.
- `src/dictionary.qmd.in`: the readable qmldiff template for the 3.29 selection menu button.
- `tools/build-dictionary.js`: converts the Open English WordNet WN-LMF XML into the chunked `rmdict` format.
- `tools/word-forms.tsv`: curated inflected forms that WordNet lacks (`form<TAB>lemma<TAB>pos`), plus removals of wrong WordNet forms (a leading `-`, e.g. *singing* listed as a form of *singe*). The build reports rows that had no effect.
- `tools/build-qmd.js`, `tools/qmd-hash.js`: inject the engine into the template, check the result against qmldiff's restrictions, and hash xochitl identifiers.
- `dictionary/`: the generated data (`manifest.json`, `chunks/`, `SHA256SUMS`, `NOTICE.md`).
- `original/`: readable (unhashed) sources. `dictionaryOffline.qmd` is the offline version; `original.qmd` is the earlier online 3.27 version.
- `tests/`: Node tests and shared normalization/hash test vectors.

> ⚠️ Feel free to adapt this for other reMarkable software versions: change the AFFECT path and xochitl identifiers in `src/dictionary.qmd.in` and the known-hash list in `tools/build-qmd.js`.

---

## Credits & References

- [Open English WordNet](https://en-word.net/) ([GitHub](https://github.com/globalwordnet/english-wordnet)), the dictionary data. Derived from Princeton WordNet. See `dictionary/NOTICE.md`.
- [xovi](https://github.com/asivery/xovi) by [@asivery](https://github.com/asivery), the extension framework
- [rm-xovi-extensions](https://github.com/asivery/rm-xovi-extensions), qt-resource-rebuilder and other extensions
- [qmldiff](https://github.com/asivery/qmldiff), the QML patching language used by `.qmd` files
- [xovi-qmd-extensions](https://github.com/rmitchellscott/xovi-qmd-extensions), community QMD extensions
- [@NatalieElizabeth](https://github.com/NatalieElizabeth) for the original 3.29 port ([Verandi/RemarkableDictionary#2](https://github.com/Verandi/RemarkableDictionary/pull/2))
- [remarkable.guide](https://remarkable.guide), community documentation

---

## License

Code: MIT.

Dictionary data (`dictionary/`): derived from **Open English WordNet 2026+**, © The Open English WordNet Team, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), and from Princeton WordNet 3.1, © 2011 Princeton University. The data was converted and reduced to definitions only; see [`dictionary/NOTICE.md`](dictionary/NOTICE.md) for the full attribution, license notice and list of changes.
