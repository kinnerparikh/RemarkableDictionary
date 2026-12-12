#!/usr/bin/env node
"use strict";
// Builds the offline dictionary data (rmdict format v1) from Open English
// WordNet (WN-LMF XML). Zero dependencies: Node.js built-ins only.
//
//   node tools/build-dictionary.js [--edition plus|base] [--source <file>] [--out <dir>]
//   node tools/build-dictionary.js --verify [<dir>]
//
// Lookup keys are produced with the runtime's own normalizeKey/chunkIndex
// (src/dictionary-engine.js) so build-time and on-device keys always agree.

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");
const { StringDecoder } = require("string_decoder");
const { rmdCreateDictionary } = require("../src/dictionary-engine.js");

const { normalizeKey, hashKey, chunkIndex, chunkFileName } = rmdCreateDictionary();

const REPO_ROOT = path.resolve(__dirname, "..");
const DEFAULT_OUT = path.join(REPO_ROOT, "dictionary");
const CACHE_DIR = path.join(REPO_ROOT, ".cache");
const WORD_FORMS_FILE = path.join(__dirname, "word-forms.tsv");

const LICENSE = "CC BY 4.0";
const LICENSE_URL = "https://creativecommons.org/licenses/by/4.0/";
const SOURCE_NAME = "Open English WordNet";

// Pinned upstream sources. The GitHub release assets are byte-identical to the
// en-word.net downloads (same SHA-256) and serve as a fallback mirror.
const EDITIONS = {
    plus: {
        edition: "2026+",
        description: "2026+ edition (common vocabulary plus manually validated proper names)",
        file: "english-wordnet-2026-plus.xml.gz",
        url: "https://en-word.net/static/english-wordnet-2026-plus.xml.gz",
        mirrors: ["https://github.com/globalwordnet/english-wordnet/releases/download/2026-edition/english-wordnet-2026-plus.xml.gz"],
        sha256: "4a99c0f69d8eba54c1515fca45efcc6ef23feb8aaea832215edb1964b0d3ac72"
    },
    base: {
        edition: "2026",
        description: "2026 edition (common nouns, verbs, adjectives and adverbs)",
        file: "english-wordnet-2026.xml.gz",
        url: "https://en-word.net/static/english-wordnet-2026.xml.gz",
        mirrors: ["https://github.com/globalwordnet/english-wordnet/releases/download/2026-edition/english-wordnet-2026.xml.gz"],
        sha256: "4be64823834af267cb311995bcd46fca7a64f1c7d5b5f21c3fd747f78b861c5c"
    }
};
// Plus adds ~26k proper names (places, people, ...) useful when reading books,
// for about +19% output size (20.4 MB vs 17.1 MB of chunks).
const DEFAULT_EDITION = "plus";

const FORMAT_VERSION = 1;
const INITIAL_CHUNK_COUNT = 1024;
const MAX_CHUNK_COUNT = 4096;
const MAX_CHUNK_BYTES = 64 * 1024;

// WN-LMF partOfSpeech -> rmdict pos. Satellite adjectives fold into "a".
// Other WN-LMF values (t phrase, c conjunction, p adposition, x other,
// u unknown) have no display label at runtime; such entries are skipped and
// reported (OEWN 2026 contains none: lemmas only use n, v, a, r).
const POS_MAP = { n: "n", v: "v", a: "a", s: "a", r: "r" };
const POS_ORDER = { n: 0, v: 1, a: 2, r: 3 };

// ---------------------------------------------------------------- XML input

const XML_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'" };
const ENTITY_RE = /&(?:#[xX]([0-9a-fA-F]+)|#([0-9]+)|(amp|lt|gt|quot|apos));/g;

function decodeEntities(s) {
    if (s.indexOf("&") < 0) {
        return s;
    }
    return s.replace(ENTITY_RE, (m, hex, dec, name) => {
        if (name) {
            return XML_ENTITIES[name];
        }
        const cp = hex ? parseInt(hex, 16) : parseInt(dec, 10);
        return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    });
}

const ATTR_RE = /([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

function parseAttrs(s) {
    const attrs = {};
    ATTR_RE.lastIndex = 0;
    let m;
    while ((m = ATTR_RE.exec(s)) !== null) {
        attrs[m[1]] = decodeEntities(m[2] !== undefined ? m[2] : m[3]);
    }
    return attrs;
}

function isXmlSpace(c) {
    return c === 32 || c === 9 || c === 10 || c === 13;
}

// Finds the ">" closing a tag that starts before `from`, skipping quoted
// attribute values (which may legally contain ">").
function findTagEnd(buf, from) {
    let quote = 0;
    for (let i = from; i < buf.length; i++) {
        const c = buf.charCodeAt(i);
        if (quote) {
            if (c === quote) {
                quote = 0;
            }
        } else if (c === 34 || c === 39) {
            quote = c;
        } else if (c === 62) {
            return i;
        }
    }
    return -1;
}

function cleanText(s) {
    return s.normalize("NFC").replace(/\s+/g, " ").trim();
}

// Incremental WN-LMF scanner. Feed decoded text with write(), then call end().
// Only LexicalEntry/Lemma/Form/Sense and Synset/Definition are retained.
class LmfReader {
    constructor() {
        this.buf = "";
        this.lexicon = null;
        this.entries = [];
        this.synsetDefs = new Map();
        this.entry = null;
        this.synset = null;
        this.capturing = false;
        this.text = "";
    }

    write(chunk) {
        this.buf = this.buf.length ? this.buf + chunk : chunk;
        this._scan(false);
    }

    end() {
        this._scan(true);
        if (this.buf.trim() !== "") {
            throw new Error("LMF parse error: unterminated markup at end of input");
        }
        if (this.entry || this.synset || this.capturing) {
            throw new Error("LMF parse error: unclosed LexicalEntry/Synset/Definition at end of input");
        }
        return { lexicon: this.lexicon || {}, entries: this.entries, synsetDefs: this.synsetDefs };
    }

    _scan(final) {
        const buf = this.buf;
        const n = buf.length;
        let pos = 0;
        while (pos < n) {
            const lt = buf.indexOf("<", pos);
            if (lt < 0) {
                if (this.capturing) {
                    this.text += buf.slice(pos);
                }
                pos = n;
                break;
            }
            if (lt > pos && this.capturing) {
                this.text += buf.slice(pos, lt);
            }
            pos = lt;
            if (lt + 1 >= n) {
                break;
            }
            const c1 = buf.charCodeAt(lt + 1);
            if (c1 === 33) {
                if (!final && n - lt < 9) {
                    break;
                }
                if (buf.startsWith("<!--", lt)) {
                    const e = buf.indexOf("-->", lt + 4);
                    if (e < 0) {
                        break;
                    }
                    pos = e + 3;
                } else if (buf.startsWith("<![CDATA[", lt)) {
                    const e = buf.indexOf("]]>", lt + 9);
                    if (e < 0) {
                        break;
                    }
                    if (this.capturing) {
                        this.text += buf.slice(lt + 9, e).replace(/&/g, "&amp;");
                    }
                    pos = e + 3;
                } else {
                    let depth = 0;
                    let i = lt + 2;
                    for (; i < n; i++) {
                        const c = buf.charCodeAt(i);
                        if (c === 91) {
                            depth++;
                        } else if (c === 93) {
                            depth--;
                        } else if (c === 62 && depth <= 0) {
                            break;
                        }
                    }
                    if (i >= n) {
                        break;
                    }
                    pos = i + 1;
                }
                continue;
            }
            if (c1 === 63) {
                const e = buf.indexOf("?>", lt + 2);
                if (e < 0) {
                    break;
                }
                pos = e + 2;
                continue;
            }
            const gt = findTagEnd(buf, lt + 1);
            if (gt < 0) {
                break;
            }
            if (c1 === 47) {
                this._endTag(buf.slice(lt + 2, gt).trim());
            } else {
                this._startTag(buf, lt + 1, gt);
            }
            pos = gt + 1;
        }
        this.buf = pos < n ? buf.slice(pos) : "";
    }

    _startTag(buf, start, gt) {
        const selfClosing = buf.charCodeAt(gt - 1) === 47;
        const end = selfClosing ? gt - 1 : gt;
        let i = start;
        while (i < end && !isXmlSpace(buf.charCodeAt(i))) {
            i++;
        }
        const name = buf.slice(start, i);
        switch (name) {
            case "LexicalEntry":
                if (this.entry) {
                    throw new Error("LMF parse error: nested LexicalEntry");
                }
                this.entry = { lemma: null, pos: null, forms: [], senses: [] };
                break;
            case "Lemma":
                if (this.entry) {
                    const a = parseAttrs(buf.slice(i, end));
                    this.entry.lemma = a.writtenForm !== undefined ? a.writtenForm : null;
                    this.entry.pos = a.partOfSpeech !== undefined ? a.partOfSpeech : null;
                }
                break;
            case "Form":
                if (this.entry) {
                    const a = parseAttrs(buf.slice(i, end));
                    if (a.writtenForm) {
                        this.entry.forms.push(a.writtenForm);
                    }
                }
                break;
            case "Sense":
                if (this.entry) {
                    const a = parseAttrs(buf.slice(i, end));
                    if (a.synset) {
                        this.entry.senses.push(a.synset);
                    }
                }
                break;
            case "Synset":
                if (this.synset) {
                    throw new Error("LMF parse error: nested Synset");
                }
                this.synset = { id: parseAttrs(buf.slice(i, end)).id, defs: [] };
                break;
            case "Definition":
                if (this.synset && !selfClosing) {
                    this.capturing = true;
                    this.text = "";
                }
                return;
            case "Lexicon":
                if (!this.lexicon) {
                    this.lexicon = parseAttrs(buf.slice(i, end));
                }
                break;
            default:
                return;
        }
        if (selfClosing) {
            this._endTag(name);
        }
    }

    _endTag(name) {
        switch (name) {
            case "LexicalEntry":
                if (this.entry) {
                    this.entries.push(this.entry);
                    this.entry = null;
                }
                break;
            case "Definition":
                if (this.capturing) {
                    this.synset.defs.push(decodeEntities(this.text));
                    this.capturing = false;
                    this.text = "";
                }
                break;
            case "Synset":
                if (this.synset) {
                    // A few synsets carry several <Definition>s describing the
                    // same sense; keep them as one definition.
                    const defs = this.synset.defs.map(cleanText).filter(Boolean);
                    if (this.synset.id) {
                        this.synsetDefs.set(this.synset.id, defs.join("; "));
                    }
                    this.synset = null;
                }
                break;
            default:
                break;
        }
    }
}

function isGzip(buf) {
    return buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

// Parses WN-LMF from a string or a Buffer (plain or gzip-compressed).
function parseLmf(input) {
    const reader = new LmfReader();
    if (typeof input === "string") {
        reader.write(input);
        return reader.end();
    }
    const data = isGzip(input) ? zlib.gunzipSync(input) : input;
    const decoder = new StringDecoder("utf8");
    const SLICE = 1 << 20;
    for (let off = 0; off < data.length; off += SLICE) {
        reader.write(decoder.write(data.subarray(off, Math.min(off + SLICE, data.length))));
    }
    reader.write(decoder.end());
    return reader.end();
}

// Streaming variant for large files (keeps peak memory low).
async function parseLmfFile(file) {
    const fd = fs.openSync(file, "r");
    const magic = Buffer.alloc(2);
    fs.readSync(fd, magic, 0, 2, 0);
    fs.closeSync(fd);
    let stream = fs.createReadStream(file, { highWaterMark: 1 << 20 });
    if (isGzip(magic)) {
        stream = stream.pipe(zlib.createGunzip({ chunkSize: 1 << 20 }));
    }
    const reader = new LmfReader();
    const decoder = new StringDecoder("utf8");
    for await (const chunk of stream) {
        reader.write(decoder.write(chunk));
    }
    reader.write(decoder.end());
    return reader.end();
}

// ------------------------------------------------------------ record building

function compareStrings(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
}

function addGroup(records, key, headword, pos, defs) {
    let groups = records.get(key);
    if (!groups) {
        groups = new Map();
        records.set(key, groups);
    }
    const id = headword + "\u0000" + pos;
    let group = groups.get(id);
    if (!group) {
        group = { headword, pos, defs: [], seen: new Set() };
        groups.set(id, group);
    }
    for (const d of defs) {
        if (!group.seen.has(d)) {
            group.seen.add(d);
            group.defs.push(d);
        }
    }
}

function buildRecords(parsed) {
    const records = new Map();
    const stats = {
        entries: parsed.entries.length,
        synsets: parsed.synsetDefs.size,
        skippedPos: {},
        droppedEmptyKey: 0,
        noDefinitions: 0,
        missingSynsets: 0,
        aliasLinks: 0
    };
    for (const entry of parsed.entries) {
        const pos = POS_MAP[entry.pos];
        if (!pos) {
            stats.skippedPos[entry.pos] = (stats.skippedPos[entry.pos] || 0) + 1;
            continue;
        }
        const headword = (entry.lemma || "").normalize("NFC");
        const key = normalizeKey(headword);
        if (!key) {
            stats.droppedEmptyKey++;
            continue;
        }
        const defs = [];
        const seen = new Set();
        for (const synsetId of entry.senses) {
            const d = parsed.synsetDefs.get(synsetId);
            if (d === undefined) {
                stats.missingSynsets++;
                continue;
            }
            if (d && !seen.has(d)) {
                seen.add(d);
                defs.push(d);
            }
        }
        if (defs.length === 0) {
            stats.noDefinitions++;
            continue;
        }
        addGroup(records, key, headword, pos, defs);
        const done = new Set([key]);
        for (const form of entry.forms) {
            const formKey = normalizeKey(form);
            if (!formKey || done.has(formKey)) {
                continue;
            }
            done.add(formKey);
            addGroup(records, formKey, headword, pos, defs);
            stats.aliasLinks++;
        }
    }
    return { records, stats };
}

// Parses tools/word-forms.tsv rows: "form<TAB>lemma<TAB>pos" adds a word form,
// a leading "-" removes one listed by the source.
function parseWordForms(text) {
    const rows = [];
    text.split(/\r?\n/).forEach((line, i) => {
        if (line.trim() === "" || line.startsWith("#")) {
            return;
        }
        const remove = line.startsWith("-");
        const cols = (remove ? line.slice(1) : line).split("\t");
        if (cols.length !== 3 || !cols[0] || !cols[1] || !Object.prototype.hasOwnProperty.call(POS_ORDER, cols[2])) {
            throw new Error("word forms line " + (i + 1) + ": expected form<TAB>lemma<TAB>pos (n, v, a or r)");
        }
        rows.push({ form: cols[0], lemma: cols[1], pos: cols[2], remove });
    });
    return rows;
}

function applyWordForms(records, rows, stats) {
    stats.addedForms = 0;
    stats.removedForms = 0;
    stats.unusedForms = [];
    for (const row of rows) {
        const formKey = normalizeKey(row.form);
        const groups = records.get(formKey);
        const label = (row.remove ? "-" : "") + row.form + " " + row.lemma + " " + row.pos;
        if (row.remove) {
            const id = row.lemma + "\u0000" + row.pos;
            if (groups && groups.has(id) && normalizeKey(row.lemma) !== formKey) {
                groups.delete(id);
                if (groups.size === 0) {
                    records.delete(formKey);
                }
                stats.removedForms++;
            } else {
                stats.unusedForms.push(label);
            }
            continue;
        }
        const lemmaGroups = records.get(normalizeKey(row.lemma));
        const lemma = lemmaGroups && lemmaGroups.get(row.lemma + "\u0000" + row.pos);
        if (!formKey || !lemma || (groups && groups.has(row.lemma + "\u0000" + row.pos))) {
            stats.unusedForms.push(label);
            continue;
        }
        addGroup(records, formKey, lemma.headword, lemma.pos, lemma.defs);
        stats.addedForms++;
    }
}

// Lemma groups (normalizeKey(headword) === key) first: headword equal to the
// key, then other all-lowercase headwords, then capitalized ones; ties by
// headword then pos. Alias groups follow, by headword then pos.
function orderGroups(key, groups) {
    const lemma = [];
    const alias = [];
    for (const g of groups) {
        if (normalizeKey(g.headword) === key) {
            lemma.push(g);
        } else {
            alias.push(g);
        }
    }
    const rank = (g) => (g.headword === key ? 0 : g.headword === g.headword.toLowerCase() ? 1 : 2);
    lemma.sort((x, y) => rank(x) - rank(y) || compareStrings(x.headword, y.headword) || POS_ORDER[x.pos] - POS_ORDER[y.pos]);
    alias.sort((x, y) => compareStrings(x.headword, y.headword) || POS_ORDER[x.pos] - POS_ORDER[y.pos]);
    return lemma.concat(alias);
}

function hex3(i) {
    return i.toString(16).padStart(3, "0");
}

function sha256(buf) {
    return crypto.createHash("sha256").update(buf).digest("hex");
}

function renderNotice(source, supplemented) {
    const supplement = supplemented ? [
        "- A short curated list of irregular inflections that the source does not list",
        "  (for example \"people\" for \"person\" and \"sooner\" for \"soon\") is added the",
        "  same way, and spurious word forms (\"singing\" for \"singe\") are removed; see",
        "  `tools/word-forms.tsv`."
    ] : [];
    return [
        "# Dictionary data notice",
        "",
        "The dictionary data in this directory (`manifest.json` and `chunks/*.txt`) is",
        "derived from **" + SOURCE_NAME + "** (" + source.edition + "), created by the",
        "Open English WordNet project and its contributors (\"The Open English WordNet Team\").",
        "",
        "- Project: https://en-word.net/ and https://github.com/globalwordnet/english-wordnet",
        "- Source file: " + source.url,
        "- Source SHA-256: `" + source.sha256 + "`",
        "- License: Creative Commons Attribution 4.0 International (CC BY 4.0),",
        "  " + LICENSE_URL,
        "- Citation: John P. McCrae, Alexandre Rademaker, Francis Bond, Ewa Rudnicka and",
        "  Christiane Fellbaum (2019). English WordNet 2019 - An Open-Source WordNet for",
        "  English. In Proceedings of the 10th Global WordNet Conference (GWC 2019).",
        "",
        "Open English WordNet is derived from Princeton WordNet and is distributed under",
        "the following notice, which applies to the underlying Princeton WordNet data:",
        "",
        "> WordNet 3.1 Copyright 2011 by Princeton University. All rights reserved.",
        ">",
        "> THIS SOFTWARE AND DATABASE IS PROVIDED \"AS IS\" AND PRINCETON UNIVERSITY MAKES",
        "> NO REPRESENTATIONS OR WARRANTIES, EXPRESS OR IMPLIED. BY WAY OF EXAMPLE, BUT",
        "> NOT LIMITATION, PRINCETON UNIVERSITY MAKES NO REPRESENTATIONS OR WARRANTIES",
        "> OF MERCHANTABILITY OR FITNESS FOR ANY PARTICULAR PURPOSE OR THAT THE USE OF",
        "> THE LICENSED SOFTWARE, DATABASE OR DOCUMENTATION WILL NOT INFRINGE ANY THIRD",
        "> PARTY PATENTS, COPYRIGHTS, TRADEMARKS OR OTHER RIGHTS.",
        ">",
        "> The name of Princeton University or Princeton may not be used in advertising",
        "> or publicity pertaining to distribution of the software and/or database.",
        "> Title to copyright in this software, database and any associated",
        "> documentation shall at all times remain with Princeton University and",
        "> LICENSEE agrees to preserve same.",
        "",
        "## Changes made",
        "",
        "The data was converted by `tools/build-dictionary.js` from the WN-LMF XML release",
        "into the chunked `rmdict` v1 lookup format. Changes relative to the source:",
        "",
        "- Only lemmas, their part of speech, their listed word forms and the synset",
        "  definitions are kept. Examples, pronunciations, relations, sense keys, ILI",
        "  links and all other information are omitted.",
        "- Satellite adjectives (`s`) are merged with adjectives (`a`).",
        "- Each lemma's definitions are listed in sense order; duplicate definitions are",
        "  removed, whitespace is collapsed and text is Unicode NFC-normalized. The few",
        "  synsets with several definitions have them joined with \"; \".",
        "- Entries are indexed by a normalized lookup key (lowercased; edge punctuation",
        "  removed). Irregular inflections and variant spellings listed as word forms",
        "  (for example \"went\" for \"go\") are added as extra keys that repeat the",
        "  definitions of their lemma.",
        ...supplement,
        "- Entries with the same lookup key are merged into one record and the records",
        "  are distributed over hashed chunk files.",
        "",
        "These changes are not endorsed by the Open English WordNet project or Princeton",
        "University.",
        ""
    ].join("\n");
}

function makeSource(meta) {
    return {
        name: SOURCE_NAME,
        edition: meta.edition,
        url: meta.url,
        sha256: meta.sha256,
        license: LICENSE,
        licenseUrl: LICENSE_URL
    };
}

// Converts WN-LMF (string, Buffer, or the result of parseLmf/parseLmfFile)
// into the rmdict v1 files. Pure: returns { manifest, files, stats } where
// files is [{ path, data: Buffer }] with forward-slash relative paths.
function buildDictionary(input, options) {
    const opts = options || {};
    const parsed = typeof input === "string" || Buffer.isBuffer(input) ? parseLmf(input) : input;
    const source = makeSource(opts.source || { edition: "unknown", url: "", sha256: "" });
    const maxChunkBytes = opts.maxChunkBytes || MAX_CHUNK_BYTES;
    const { records, stats } = buildRecords(parsed);
    const wordForms = opts.wordForms || [];
    applyWordForms(records, wordForms, stats);

    const keys = Array.from(records.keys()).sort();
    const lines = new Array(keys.length);
    const lineBytes = new Array(keys.length);
    const hashes = new Array(keys.length);
    let groupCount = 0;
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        const groups = orderGroups(key, records.get(key).values());
        groupCount += groups.length;
        const json = JSON.stringify(groups.map((g) => [g.headword, g.pos, g.defs]));
        lines[i] = key + "\t" + json + "\n";
        lineBytes[i] = Buffer.byteLength(lines[i], "utf8");
        hashes[i] = hashKey(key);
    }
    // hash & (chunkCount - 1) is chunkIndex(key, chunkCount); hashes are
    // computed once because chunkCount may be doubled several times.

    const frameBytes = "#rmdict 1 000\n".length + "#end\n".length;
    let chunkCount = opts.initialChunkCount || INITIAL_CHUNK_COUNT;
    let sizes;
    for (;;) {
        sizes = new Array(chunkCount).fill(frameBytes);
        for (let i = 0; i < keys.length; i++) {
            sizes[hashes[i] & (chunkCount - 1)] += lineBytes[i];
        }
        if (Math.max(...sizes) <= maxChunkBytes) {
            break;
        }
        if (chunkCount >= MAX_CHUNK_COUNT) {
            throw new Error("Chunks exceed " + maxChunkBytes + " bytes even with " + MAX_CHUNK_COUNT + " chunks");
        }
        chunkCount *= 2;
    }

    const parts = Array.from({ length: chunkCount }, (_, i) => ["#rmdict 1 " + hex3(i) + "\n"]);
    for (let i = 0; i < keys.length; i++) {
        parts[hashes[i] & (chunkCount - 1)].push(lines[i]);
    }
    const files = [];
    let totalBytes = 0;
    let maxBytes = 0;
    const chunkFiles = [];
    for (let i = 0; i < chunkCount; i++) {
        parts[i].push("#end\n");
        const data = Buffer.from(parts[i].join(""), "utf8");
        totalBytes += data.length;
        maxBytes = Math.max(maxBytes, data.length);
        chunkFiles.push({ path: chunkFileName(i), data });
    }

    const manifest = {
        format: "rmdict",
        version: FORMAT_VERSION,
        chunkCount,
        hash: "fnv1a32-utf16",
        normalization: 1,
        keyCount: keys.length,
        groupCount,
        totalBytes,
        maxChunkBytes: maxBytes,
        source,
        generator: "tools/build-dictionary.js"
    };
    const manifestData = Buffer.from(JSON.stringify(manifest, null, 2) + "\n", "utf8");
    files.push({ path: "manifest.json", data: manifestData });
    files.push(...chunkFiles);
    const sums = files.map((f) => sha256(f.data) + "  " + f.path + "\n").join("");
    files.push({ path: "SHA256SUMS", data: Buffer.from(sums, "utf8") });
    files.push({ path: "NOTICE.md", data: Buffer.from(renderNotice(source, wordForms.length > 0), "utf8") });

    stats.keyCount = keys.length;
    stats.groupCount = groupCount;
    stats.chunkCount = chunkCount;
    stats.totalBytes = totalBytes;
    stats.maxChunkBytes = maxBytes;
    stats.meanChunkBytes = Math.round(totalBytes / chunkCount);
    return { manifest, files, stats };
}

const CHUNK_FILE_RE = /^[0-9a-f]{3}\.txt$/;

function writeDictionary(outDir, built) {
    const chunksDir = path.join(outDir, "chunks");
    fs.mkdirSync(chunksDir, { recursive: true });
    // Remove chunk files from a previous build (chunkCount may have changed).
    for (const name of fs.readdirSync(chunksDir)) {
        if (CHUNK_FILE_RE.test(name)) {
            fs.unlinkSync(path.join(chunksDir, name));
        }
    }
    for (const f of built.files) {
        fs.writeFileSync(path.join(outDir, ...f.path.split("/")), f.data);
    }
}

// ------------------------------------------------------------------ verify

function verifyDictionary(dir) {
    const errors = [];
    const fail = (msg) => {
        errors.push(msg);
    };
    const cache = new Map();
    const read = (rel) => {
        if (!cache.has(rel)) {
            let data = null;
            try {
                data = fs.readFileSync(path.join(dir, ...rel.split("/")));
            } catch (e) {
                data = null;
            }
            cache.set(rel, data);
        }
        return cache.get(rel);
    };
    const result = { ok: false, errors, files: 0, keyCount: 0, groupCount: 0, totalBytes: 0, maxChunkBytes: 0 };

    const sumsData = read("SHA256SUMS");
    const listed = new Set();
    if (!sumsData) {
        fail("missing SHA256SUMS");
    } else {
        for (const line of sumsData.toString("utf8").split("\n")) {
            if (line === "") {
                continue;
            }
            const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(line);
            if (!m) {
                fail("SHA256SUMS: malformed line: " + line);
                continue;
            }
            listed.add(m[2]);
            const data = read(m[2]);
            if (!data) {
                fail(m[2] + ": missing");
            } else if (sha256(data) !== m[1]) {
                fail(m[2] + ": SHA-256 mismatch");
            }
            result.files++;
        }
    }

    const manifestData = read("manifest.json");
    let manifest = null;
    if (!manifestData) {
        fail("missing manifest.json");
    } else {
        try {
            manifest = JSON.parse(manifestData.toString("utf8"));
        } catch (e) {
            fail("manifest.json: invalid JSON");
        }
    }
    if (!listed.has("manifest.json")) {
        fail("SHA256SUMS does not cover manifest.json");
    }
    const cc = manifest && manifest.chunkCount;
    if (manifest && (manifest.format !== "rmdict" || manifest.version !== FORMAT_VERSION ||
        manifest.hash !== "fnv1a32-utf16" || manifest.normalization !== 1)) {
        fail("manifest.json: unsupported format/version/hash/normalization");
    }
    if (manifest && !(Number.isInteger(cc) && cc >= 1 && cc <= MAX_CHUNK_COUNT && (cc & (cc - 1)) === 0)) {
        fail("manifest.json: chunkCount must be a power of two <= " + MAX_CHUNK_COUNT);
        return result;
    }
    if (!manifest) {
        return result;
    }

    for (let i = 0; i < cc; i++) {
        const rel = chunkFileName(i);
        if (!listed.has(rel)) {
            fail("SHA256SUMS does not cover " + rel);
        }
        const data = read(rel);
        if (!data) {
            fail(rel + ": missing");
            continue;
        }
        result.totalBytes += data.length;
        result.maxChunkBytes = Math.max(result.maxChunkBytes, data.length);
        const text = data.toString("utf8");
        if (!Buffer.from(text, "utf8").equals(data)) {
            fail(rel + ": invalid UTF-8");
            continue;
        }
        if (text.indexOf("\r") >= 0 || text.charCodeAt(0) === 0xfeff) {
            fail(rel + ": contains CR or BOM");
        }
        const header = "#rmdict 1 " + hex3(i) + "\n";
        if (!text.startsWith(header)) {
            fail(rel + ": bad header");
            continue;
        }
        if (!text.endsWith("\n#end\n")) {
            fail(rel + ": bad footer (truncated?)");
            continue;
        }
        const body = text.slice(header.length, text.length - "#end\n".length);
        let prev = null;
        for (const line of body === "" ? [] : body.slice(0, -1).split("\n")) {
            const tab = line.indexOf("\t");
            const key = tab > 0 ? line.slice(0, tab) : "";
            if (!key) {
                fail(rel + ": malformed line");
                continue;
            }
            if (normalizeKey(key) !== key) {
                fail(rel + ": key not normalized: " + JSON.stringify(key));
            }
            if (chunkIndex(key, cc) !== i) {
                fail(rel + ": key in wrong chunk: " + JSON.stringify(key));
            }
            if (prev !== null && !(prev < key)) {
                fail(rel + ": keys not sorted/unique at " + JSON.stringify(key));
            }
            prev = key;
            let rec = null;
            try {
                rec = JSON.parse(line.slice(tab + 1));
            } catch (e) {
                fail(rel + ": record JSON does not parse for " + JSON.stringify(key));
                continue;
            }
            const valid = Array.isArray(rec) && rec.length > 0 && rec.every((g) =>
                Array.isArray(g) && g.length === 3 && typeof g[0] === "string" && g[0] !== "" &&
                Object.prototype.hasOwnProperty.call(POS_ORDER, g[1]) && Array.isArray(g[2]) && g[2].length > 0 &&
                g[2].every((d) => typeof d === "string" && d !== ""));
            if (!valid) {
                fail(rel + ": invalid record for " + JSON.stringify(key));
                continue;
            }
            result.keyCount++;
            result.groupCount += rec.length;
        }
    }

    const chunksDir = path.join(dir, "chunks");
    if (fs.existsSync(chunksDir)) {
        for (const name of fs.readdirSync(chunksDir)) {
            if (CHUNK_FILE_RE.test(name) && parseInt(name, 16) >= cc) {
                fail("chunks/" + name + ": unexpected chunk beyond chunkCount");
            }
        }
    }
    for (const field of ["keyCount", "groupCount", "totalBytes", "maxChunkBytes"]) {
        if (manifest[field] !== result[field]) {
            fail("manifest.json: " + field + " is " + manifest[field] + " but data has " + result[field]);
        }
    }
    result.ok = errors.length === 0;
    return result;
}

// --------------------------------------------------------------- download/CLI

async function downloadEdition(meta, cacheDir) {
    const file = path.join(cacheDir, meta.file);
    if (fs.existsSync(file)) {
        if (sha256(fs.readFileSync(file)) === meta.sha256) {
            return file;
        }
        console.warn("Cached " + file + " has an unexpected SHA-256; downloading again.");
    }
    fs.mkdirSync(cacheDir, { recursive: true });
    const problems = [];
    for (const url of [meta.url].concat(meta.mirrors)) {
        try {
            console.log("Downloading " + url);
            const res = await fetch(url, { redirect: "follow" });
            if (!res.ok) {
                throw new Error("HTTP " + res.status);
            }
            const data = Buffer.from(await res.arrayBuffer());
            const digest = sha256(data);
            if (digest !== meta.sha256) {
                throw new Error("SHA-256 mismatch (got " + digest + ")");
            }
            fs.writeFileSync(file + ".part", data);
            fs.renameSync(file + ".part", file);
            return file;
        } catch (e) {
            problems.push(url + ": " + e.message);
        }
    }
    throw new Error("Could not download " + meta.file + ":\n  " + problems.join("\n  "));
}

function parseArgs(argv) {
    const args = { edition: DEFAULT_EDITION, source: null, out: DEFAULT_OUT, verify: null, wordForms: true };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const value = () => {
            if (i + 1 >= argv.length) {
                throw new Error(a + " needs a value");
            }
            return argv[++i];
        };
        if (a === "--edition") {
            args.edition = value();
            if (!EDITIONS[args.edition]) {
                throw new Error("--edition must be one of: " + Object.keys(EDITIONS).join(", "));
            }
        } else if (a === "--source") {
            args.source = path.resolve(value());
        } else if (a === "--out") {
            args.out = path.resolve(value());
        } else if (a === "--verify") {
            args.verify = i + 1 < argv.length && !argv[i + 1].startsWith("--") ? path.resolve(argv[++i]) : DEFAULT_OUT;
        } else if (a === "--no-word-forms") {
            args.wordForms = false;
        } else if (a === "--help" || a === "-h") {
            args.help = true;
        } else {
            throw new Error("Unknown argument: " + a);
        }
    }
    return args;
}

const USAGE = [
    "Usage:",
    "  node tools/build-dictionary.js [--edition plus|base] [--source <file>] [--out <dir>] [--no-word-forms]",
    "  node tools/build-dictionary.js --verify [<dir>]",
    "",
    "Builds the rmdict v1 dictionary (default output: dictionary/) from Open English",
    "WordNet. Without --source the pinned release is downloaded to .cache/ and its",
    "SHA-256 verified. --source accepts a local WN-LMF .xml or .xml.gz file.",
    "The supplementary word forms in tools/word-forms.tsv are applied unless",
    "--no-word-forms is given."
].join("\n");

async function main(argv) {
    const args = parseArgs(argv);
    if (args.help) {
        console.log(USAGE);
        return 0;
    }
    if (args.verify) {
        const r = verifyDictionary(args.verify);
        for (const e of r.errors.slice(0, 50)) {
            console.error("FAIL " + e);
        }
        if (r.errors.length > 50) {
            console.error("... and " + (r.errors.length - 50) + " more errors");
        }
        console.log((r.ok ? "OK" : "FAILED") + ": " + args.verify + " (" + r.files + " checksummed files, " +
            r.keyCount + " keys, " + r.groupCount + " groups, " + r.totalBytes + " chunk bytes)");
        return r.ok ? 0 : 1;
    }

    const t0 = Date.now();
    let file = args.source;
    let meta = EDITIONS[args.edition];
    if (file) {
        const digest = sha256(fs.readFileSync(file));
        const known = Object.values(EDITIONS).find((m) => m.sha256 === digest);
        meta = known || { edition: "custom", url: path.basename(file), sha256: digest };
    } else {
        file = await downloadEdition(meta, CACHE_DIR);
    }
    const parsed = await parseLmfFile(file);
    if (meta.edition === "custom" && parsed.lexicon.version) {
        meta.edition = parsed.lexicon.version + " (custom source)";
    }
    const tParse = Date.now();
    const wordForms = args.wordForms ? parseWordForms(fs.readFileSync(WORD_FORMS_FILE, "utf8")) : [];
    const built = buildDictionary(parsed, { source: meta, wordForms });
    writeDictionary(args.out, built);
    const t1 = Date.now();
    const s = built.stats;
    console.log("Source:   " + SOURCE_NAME + " " + meta.edition + " (" + meta.url + ")");
    console.log("SHA-256:  " + meta.sha256);
    console.log("Input:    " + s.entries + " lexical entries, " + s.synsets + " synsets");
    console.log("Output:   " + args.out);
    console.log("Keys:     " + s.keyCount + " (" + s.groupCount + " groups, " + s.aliasLinks + " word-form aliases)");
    if (wordForms.length > 0) {
        console.log("Supplement: " + s.addedForms + " word forms added, " + s.removedForms + " removed (" +
            path.relative(REPO_ROOT, WORD_FORMS_FILE) + ")");
        if (s.unusedForms.length > 0) {
            console.log("Unused:   " + s.unusedForms.join(", ") + " (lemma missing or form already listed)");
        }
    }
    console.log("Chunks:   " + s.chunkCount + " (total " + s.totalBytes + " bytes, max " + s.maxChunkBytes +
        ", mean " + s.meanChunkBytes + ")");
    const skipped = Object.keys(s.skippedPos);
    if (skipped.length || s.droppedEmptyKey || s.noDefinitions || s.missingSynsets) {
        console.log("Skipped:  unsupported pos " + JSON.stringify(s.skippedPos) + ", empty keys " + s.droppedEmptyKey +
            ", entries without definitions " + s.noDefinitions + ", missing synsets " + s.missingSynsets);
    }
    console.log("Time:     " + (t1 - t0) + " ms (parse " + (tParse - t0) + " ms)");
    return 0;
}

if (require.main === module) {
    main(process.argv.slice(2)).then((code) => {
        process.exitCode = code;
    }, (err) => {
        console.error(err && err.message ? err.message : err);
        process.exitCode = 1;
    });
}

module.exports = {
    EDITIONS,
    DEFAULT_EDITION,
    decodeEntities,
    LmfReader,
    parseLmf,
    parseLmfFile,
    parseWordForms,
    buildDictionary,
    writeDictionary,
    verifyDictionary,
    main
};
