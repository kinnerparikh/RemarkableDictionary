"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { rmdCreateDictionary } = require("../src/dictionary-engine.js");

const ROOT = "mem://dict/";
const CHUNKS = 8;
const helper = rmdCreateDictionary();

const MSG_TOO_LONG = "Select a single word or short phrase.";
const MSG_NO_MANIFEST = "Dictionary data not found. Copy the dictionary folder to /home/root/.local/share/remarkable-dictionary/ (see README).";
const MSG_BAD_MANIFEST = "Dictionary data is incompatible or corrupt (manifest.json). Re-copy the dictionary folder.";

const ENTRIES = {
    "polish": [
        ["polish", "n", ["a preparation used to produce a smooth shiny surface", "the property of being smooth and shiny"]],
        ["polish", "v", ["make smooth and shiny by rubbing"]],
        ["Polish", "n", ["the Slavic language of Poland"]],
        ["Polish", "a", ["of or relating to Poland or its people or language"]]
    ],
    "went": [["go", "v", ["move from one place to another", "proceed", "be in the right place", "become"]]],
    "go": [
        ["go", "n", ["a board game for two players"]],
        ["go", "v", ["move from one place to another", "proceed", "be in the right place", "become"]]
    ],
    "cat": [["cat", "n", ["feline mammal"]], ["cat", "v", ["beat with a whip"]]],
    "fly": [["fly", "n", ["two-winged insect"]], ["fly", "v", ["travel through the air"]], ["fly", "a", ["not easily deceived"]]],
    "box": [["box", "n", ["a container"]], ["box", "v", ["put into a box"]]],
    "dictionary": [["dictionary", "n", ["a reference book listing words"]]],
    "ice cream": [["ice cream", "n", ["frozen dessert"]]],
    "well-known": [["well-known", "a", ["widely known"]]],
    "longword": [["longword", "n", [
        "first sense of a rather long definition text",
        "second sense, also quite long and wordy",
        "third sense that goes on and on"
    ]]]
};

function hex3(i) {
    return i.toString(16).padStart(3, "0");
}

function buildFixture(entries = ENTRIES, chunkCount = CHUNKS) {
    const buckets = Array.from({ length: chunkCount }, () => []);
    for (const key of Object.keys(entries)) {
        assert.equal(helper.normalizeKey(key), key, "fixture keys must be canonical");
        buckets[helper.chunkIndex(key, chunkCount)].push(key);
    }
    const files = {
        "manifest.json": JSON.stringify({ format: "rmdict", version: 1, chunkCount, hash: "fnv1a32-utf16", normalization: 1 })
    };
    buckets.forEach((keys, i) => {
        keys.sort();
        let s = "#rmdict 1 " + hex3(i) + "\n";
        for (const k of keys) {
            s += k + "\t" + JSON.stringify(entries[k]) + "\n";
        }
        files[helper.chunkFileName(i)] = s + "#end\n";
    });
    return files;
}

function chunkOf(key) {
    return helper.chunkFileName(helper.chunkIndex(key, CHUNKS));
}

// Mock readText over an in-memory file map. Sync mode answers immediately;
// async mode queues reads until flush()/deliver(). The file value is captured
// at request time.
function makeReader(files, async = false) {
    const calls = [];
    const queue = [];
    function readText(url, done) {
        assert.ok(url.startsWith(ROOT), url);
        const rel = url.slice(ROOT.length);
        calls.push(rel);
        const value = Object.prototype.hasOwnProperty.call(files, rel) ? files[rel] : null;
        if (async) {
            queue.push({ rel, done, value });
        } else {
            done(value);
        }
    }
    return {
        readText,
        calls,
        queue,
        count: (rel) => calls.filter((c) => c === rel).length,
        flush() {
            while (queue.length > 0) {
                const q = queue.shift();
                q.done(q.value);
            }
        },
        deliver(rel) {
            const i = queue.findIndex((q) => q.rel === rel);
            assert.ok(i >= 0, "no pending read for " + rel);
            const q = queue.splice(i, 1)[0];
            q.done(q.value);
        }
    };
}

function setup(opts = {}) {
    const files = opts.files || buildFixture();
    const reader = makeReader(files, !!opts.async);
    const engine = rmdCreateDictionary(Object.assign({ root: ROOT, readText: reader.readText }, opts.engine));
    return { files, reader, engine };
}

// Synchronous lookup: asserts the callback ran exactly once before returning.
function lookupSync(engine, text) {
    const results = [];
    engine.lookup(text, (r) => results.push(r));
    assert.equal(results.length, 1, "expected exactly one synchronous callback for " + JSON.stringify(text));
    return results[0];
}

function found(engine, text) {
    const r = lookupSync(engine, text);
    assert.equal(r.status, "found", JSON.stringify(r));
    return r.text;
}

function heads(text) {
    return text.split("\n").map((line) => line.slice(0, line.indexOf(")") + 1));
}

test("shared normalization/hash vectors", () => {
    const data = JSON.parse(fs.readFileSync(path.join(__dirname, "vectors", "normalize.json"), "utf8"));
    assert.ok(data.vectors.length > 0);
    for (const v of data.vectors) {
        assert.equal(helper.normalizeKey(v.input), v.key, JSON.stringify(v.input));
        assert.equal(helper.hashKey(v.key), v.hash, v.key);
        assert.equal(helper.chunkIndex(v.key, 1024), v.chunk1024, v.key);
        assert.equal(helper.chunkFileName(v.chunk1024), v.file1024, v.key);
    }
});

test("exact lookup formats groups, labels and caps senses", () => {
    const { engine } = setup();
    const r = lookupSync(engine, "  Go. ");
    assert.deepEqual(r, {
        status: "found",
        key: "go",
        text: "go (n.) 1. a board game for two players\n" +
            "go (v.) 1. move from one place to another 2. proceed 3. be in the right place"
    });
});

test("groups whose headword equals the selection come first; maxGroups caps", () => {
    const { engine } = setup({ engine: { maxResultChars: 5000 } });
    assert.deepEqual(heads(found(engine, "Polish")), ["Polish (n.)", "Polish (adj.)", "polish (n.)", "polish (v.)"]);
    assert.deepEqual(heads(found(engine, "polish")), ["polish (n.)", "polish (v.)", "Polish (n.)", "Polish (adj.)"]);
    const capped = setup({ engine: { maxGroups: 2 } }).engine;
    assert.deepEqual(heads(found(capped, "Polish")), ["Polish (n.)", "Polish (adj.)"]);
});

test("alias records display the selection with an arrow", () => {
    const { engine } = setup();
    assert.equal(found(engine, "Went"),
        "Went \u2192 go (v.) 1. move from one place to another 2. proceed 3. be in the right place");
});

test("morphy candidates are validated and filtered by the rule's POS", () => {
    const { engine } = setup();
    assert.equal(found(engine, "cats"), "cats \u2192 cat (n.) 1. feline mammal\ncats \u2192 cat (v.) 1. beat with a whip");
    assert.deepEqual(heads(found(engine, "boxes")), ["boxes \u2192 box (n.)", "boxes \u2192 box (v.)"]);
    assert.deepEqual(heads(found(engine, "flies")), ["flies \u2192 fly (n.)", "flies \u2192 fly (v.)"]);
    // adj rule er -> "" yields "cat", which has no adjective groups.
    assert.deepEqual(lookupSync(engine, "cater"), { status: "not_found", text: "No definition found for \"cater\".", key: "cater" });
});

test("possessive 's is detached for any POS", () => {
    const { engine } = setup();
    assert.deepEqual(heads(found(engine, "cat\u2019s")), ["cat's \u2192 cat (n.)", "cat's \u2192 cat (v.)"]);
});

test("morphy bases do not chain through their own inflection aliases; possessives do", () => {
    const entries = Object.assign({}, ENTRIES, {
        "found": [["found", "v", ["set up or establish"]], ["find", "v", ["come upon"]]],
        "children": [["child", "n", ["a young person"]]]
    });
    const { engine } = setup({ files: buildFixture(entries) });
    assert.equal(found(engine, "founded"), "founded \u2192 found (v.) 1. set up or establish");
    assert.equal(found(engine, "found"), "found (v.) 1. set up or establish\nfound \u2192 find (v.) 1. come upon");
    assert.equal(found(engine, "children's"), "children's \u2192 child (n.) 1. a young person");
});

const SPELLING = {
    "stop": [["stop", "v", ["come to a halt"]]],
    "run": [["run", "v", ["move fast"]]],
    "big": [["big", "a", ["large"]]],
    "cry": [["cry", "v", ["shed tears"]]],
    "happy": [["happy", "a", ["glad"]]],
    "lie": [["lie", "v", ["be lying"]]],
    "die": [["die", "v", ["stop living"]]],
    "dye": [["dye", "v", ["color with dye"]]],
    "panic": [["panic", "v", ["be overcome by fear"]]],
    "wolf": [["wolf", "n", ["wild dog"]]],
    "hero": [["hero", "n", ["a brave person"]]],
    "quiz": [["quiz", "n", ["a test"]], ["quiz", "v", ["examine"]]],
    "hope": [["hope", "v", ["expect"]]],
    "hop": [["hop", "v", ["jump"]]],
    "sing": [["sing", "v", ["produce tones"]]],
    "singe": [["singe", "v", ["burn superficially"]]],
    "change": [["change", "v", ["make different"]]],
    "believe": [["believe", "v", ["accept as true"]]],
    "belief": [["belief", "n", ["something believed"]]]
};

test("spelling-change rules resolve inflections without wrong bases", () => {
    const { engine } = setup({ files: buildFixture(SPELLING) });
    const cases = {
        stopped: ["stopped \u2192 stop (v.)"],
        running: ["running \u2192 run (v.)"],
        bigger: ["bigger \u2192 big (adj.)"],
        biggest: ["biggest \u2192 big (adj.)"],
        cried: ["cried \u2192 cry (v.)"],
        happier: ["happier \u2192 happy (adj.)"],
        happiest: ["happiest \u2192 happy (adj.)"],
        lying: ["lying \u2192 lie (v.)"],
        dying: ["dying \u2192 die (v.)"],
        dyeing: ["dyeing \u2192 dye (v.)"],
        panicked: ["panicked \u2192 panic (v.)"],
        panicking: ["panicking \u2192 panic (v.)"],
        wolves: ["wolves \u2192 wolf (n.)"],
        believes: ["believes \u2192 believe (v.)"],
        heroes: ["heroes \u2192 hero (n.)"],
        quizzes: ["quizzes \u2192 quiz (n.)", "quizzes \u2192 quiz (v.)"],
        hoped: ["hoped \u2192 hope (v.)"],
        hoping: ["hoping \u2192 hope (v.)"],
        hopped: ["hopped \u2192 hop (v.)"],
        singing: ["singing \u2192 sing (v.)"],
        changing: ["changing \u2192 change (v.)"]
    };
    for (const word of Object.keys(cases)) {
        assert.deepEqual(heads(found(engine, word)), cases[word], word);
    }
});

test("fallback chunks are read only when the first pass leaves the part of speech unmatched", () => {
    const chunkCount = 1024;
    const file = (key) => helper.chunkFileName(helper.chunkIndex(key, chunkCount));
    const { engine, reader } = setup({ files: buildFixture(SPELLING, chunkCount) });
    // Preconditions: "hop" does not share a chunk with the first-pass keys of either word.
    for (const key of ["hoped", "hope", "hopped", "hoppe", "hopp"]) {
        assert.notEqual(file(key), file("hop"), key);
    }
    found(engine, "hoped");
    assert.equal(reader.count(file("hop")), 0);
    found(engine, "hopped");
    assert.equal(reader.count(file("hop")), 1);
});

test("hyphen + line break is joined before the exact key", () => {
    const { engine } = setup();
    assert.equal(found(engine, "dic-\ntionary"), "dictionary (n.) 1. a reference book listing words");
    assert.equal(found(engine, "dic\u00ad\r\n tionary"), "dictionary (n.) 1. a reference book listing words");
    assert.equal(found(engine, "well-\nknown"), "well-known (adj.) 1. widely known");
});

test("multi-word selections use the exact key only", () => {
    const { engine } = setup();
    assert.equal(found(engine, " Ice \n cream. "), "ice cream (n.) 1. frozen dessert");
    assert.deepEqual(lookupSync(engine, "ice creams"),
        { status: "not_found", text: "No definition found for \"ice creams\".", key: "ice creams" });
});

test("unknown word is not_found with the cleaned selection", () => {
    const { engine } = setup();
    assert.deepEqual(lookupSync(engine, " \u201cZzzq,\u201d "), { status: "not_found", text: "No definition found for \"Zzzq\".", key: "zzzq" });
});

test("too-long selections are rejected without any read", () => {
    const { engine, reader } = setup();
    for (const text of ["a".repeat(65), "one two three four five six", "", "x".repeat(5000)]) {
        const r = lookupSync(engine, text);
        assert.equal(r.status, "not_found");
        assert.equal(r.text, MSG_TOO_LONG);
    }
    assert.equal(reader.calls.length, 0);
    assert.equal(lookupSync(engine, "one two three four five").text, "No definition found for \"one two three four five\".");
});

test("missing and incompatible manifests are errors", () => {
    const missing = buildFixture();
    delete missing["manifest.json"];
    assert.deepEqual(lookupSync(setup({ files: missing }).engine, "cat"), { status: "error", text: MSG_NO_MANIFEST, key: "cat" });
    const bad = [
        "not json",
        JSON.stringify({ format: "rmdict", version: 2, chunkCount: 8 }),
        JSON.stringify({ format: "rmdict", version: 1, chunkCount: 3 }),
        JSON.stringify({ format: "other", version: 1, chunkCount: 8 })
    ];
    for (const manifest of bad) {
        const files = buildFixture();
        files["manifest.json"] = manifest;
        assert.deepEqual(lookupSync(setup({ files }).engine, "cat"), { status: "error", text: MSG_BAD_MANIFEST, key: "cat" }, manifest);
    }
});

test("missing chunk is an error naming the file", () => {
    const files = buildFixture();
    const file = chunkOf("cat");
    delete files[file];
    assert.deepEqual(lookupSync(setup({ files }).engine, "cat"), {
        status: "error",
        text: "Dictionary data is incomplete (missing " + file + "). Re-copy the dictionary folder.",
        key: "cat"
    });
});

test("corrupt chunks (header, footer, record JSON) are errors and not cached", () => {
    const file = chunkOf("cat");
    const expected = "Dictionary data is corrupt (" + file + "). Re-copy the dictionary folder.";
    const variants = [
        (s) => s.replace("#rmdict 1 " + file.slice(7, 10), "#rmdict 1 fff"),
        (s) => s.slice(0, -"#end\n".length),
        (s) => s.replace("\ncat\t[", "\ncat\t{")
    ];
    for (const corrupt of variants) {
        const files = buildFixture();
        files[file] = corrupt(files[file]);
        const { engine } = setup({ files });
        assert.deepEqual(lookupSync(engine, "cat"), { status: "error", text: expected, key: "cat" });
        assert.equal(engine.stats().cachedChunks, 0);
    }
});

test("errors are never cached: fixing the data makes a retry succeed", () => {
    const files = buildFixture();
    const manifest = files["manifest.json"];
    const file = chunkOf("cat");
    const chunk = files[file];
    delete files["manifest.json"];
    files[file] = chunk.slice(0, -2);
    const { engine, reader } = setup({ files });
    assert.equal(lookupSync(engine, "cat").text, MSG_NO_MANIFEST);
    files["manifest.json"] = manifest;
    assert.equal(lookupSync(engine, "cat").status, "error");
    files[file] = chunk;
    assert.equal(lookupSync(engine, "cat").status, "found");
    assert.equal(reader.count("manifest.json"), 2);
    assert.equal(reader.count(file), 2);
});

test("LRU cache evicts the least recently used chunk within maxCacheChars", () => {
    const files = buildFixture();
    const [a, b, c] = ["polish", "dictionary", "ice cream"].map(chunkOf);
    assert.equal(new Set([a, b, c]).size, 3);
    const budget = files[a].length + Math.max(files[b].length, files[c].length);
    const { engine, reader } = setup({ files, engine: { maxCacheChars: budget } });
    found(engine, "polish");
    found(engine, "dictionary");
    found(engine, "polish");
    assert.equal(reader.count(a), 1);
    found(engine, "ice cream");
    assert.deepEqual(engine.stats(), { cachedChunks: 2, cachedChars: files[a].length + files[c].length, pending: 0 });
    found(engine, "polish");
    assert.equal(reader.count(a), 1);
    found(engine, "dictionary");
    assert.equal(reader.count(b), 2);

    const tiny = setup({ files, engine: { maxCacheChars: 10 } });
    found(tiny.engine, "polish");
    found(tiny.engine, "polish");
    assert.equal(tiny.reader.count(a), 2);
    assert.deepEqual(tiny.engine.stats(), { cachedChunks: 0, cachedChars: 0, pending: 0 });
});

test("concurrent lookups share one manifest read and one chunk read", () => {
    const { engine, reader } = setup({ async: true, engine: { latestOnly: false } });
    const results = [];
    engine.lookup("cat", (r) => results.push(r));
    engine.lookup("CAT", (r) => results.push(r));
    reader.flush();
    assert.equal(results.length, 2);
    assert.ok(results.every((r) => r.status === "found"));
    assert.equal(reader.count("manifest.json"), 1);
    assert.equal(reader.count(chunkOf("cat")), 1);

    // Manifest already cached: two words in the same uncached chunk.
    const file = chunkOf("polish");
    engine.lookup("polish", (r) => results.push(r));
    engine.lookup("Polish", (r) => results.push(r));
    assert.equal(engine.stats().pending, 1);
    reader.flush();
    assert.equal(results.length, 4);
    assert.equal(reader.count(file), 1);
});

test("latestOnly: superseded lookups never call back", () => {
    const { engine, reader } = setup({ async: true });
    const warm = [];
    engine.lookup("go", (r) => warm.push(r));
    reader.flush();
    assert.equal(warm.length, 1);

    const results = [];
    engine.lookup("cat", (r) => results.push(["cat", r.status]));
    engine.lookup("dictionary", (r) => results.push(["dictionary", r.status]));
    reader.deliver(chunkOf("dictionary"));
    reader.deliver(chunkOf("cat"));
    assert.deepEqual(results, [["dictionary", "found"]]);

    engine.lookup("polish", (r) => results.push(["polish", r.status]));
    engine.lookup("ice cream", (r) => results.push(["ice cream", r.status]));
    reader.deliver(chunkOf("polish"));
    reader.deliver(chunkOf("ice cream"));
    assert.deepEqual(results, [["dictionary", "found"], ["ice cream", "found"]]);
});

test("reset() drops in-flight work and the manifest but keeps the cache", () => {
    const { engine, reader } = setup({ async: true });
    const results = [];
    engine.lookup("polish", (r) => results.push(r));
    reader.flush();
    assert.equal(results.length, 1);

    engine.lookup("cat", (r) => results.push(r));
    assert.equal(engine.stats().pending, 1);
    engine.reset();
    assert.equal(engine.stats().pending, 0);
    reader.flush();
    assert.equal(results.length, 1);
    assert.equal(engine.stats().cachedChunks, 1);

    engine.lookup("polish", (r) => results.push(r));
    assert.equal(reader.count("manifest.json"), 2);
    reader.flush();
    assert.equal(results.length, 2);
    assert.equal(results[1].status, "found");
    assert.equal(reader.count(chunkOf("polish")), 1);
});

test("result text is truncated at a word boundary with an ellipsis", () => {
    const full = found(setup({ engine: { maxResultChars: 5000 } }).engine, "longword");
    const max = 60;
    assert.ok(full.length > max);
    const text = found(setup({ engine: { maxResultChars: max } }).engine, "longword");
    assert.ok(text.length <= max, text);
    assert.ok(text.endsWith("\u2026"), text);
    const kept = text.slice(0, -1);
    assert.ok(full.startsWith(kept), text);
    assert.match(full.charAt(kept.length), /[\s,;:]/);
    assert.doesNotMatch(kept, /\s\d+\.$/);
});

test("fully cached lookups call back synchronously without reads", () => {
    const { engine, reader } = setup({ async: true });
    const results = [];
    engine.lookup("boxes", (r) => results.push(r));
    reader.flush();
    const reads = reader.calls.length;
    engine.lookup("boxes", (r) => results.push(r));
    assert.equal(results.length, 2);
    assert.equal(results[1].status, "found");
    assert.equal(reader.calls.length, reads);
});

test("engine region follows the QML embedding rules", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "src", "dictionary-engine.js"), "utf8");
    const begin = src.indexOf("// @@ENGINE-BEGIN");
    const end = src.indexOf("// @@ENGINE-END");
    assert.ok(begin >= 0 && end > begin);
    const region = src.slice(src.indexOf("\n", begin) + 1, end);
    for (const banned of ["RegExp", "=>", "`", "[[", "]]", "~&", "&~", "~{", "/*", "*/"]) {
        assert.ok(!region.includes(banned), "contains " + banned);
    }
    assert.doesNotMatch(region, /\b(let|const|class)\s/);
    assert.doesNotMatch(region, /[^\x00-\x7f]/);

    let code = "";
    region.split(/\r?\n/).forEach((line, n) => {
        if (line.trim().startsWith("//")) {
            return;
        }
        let i = 0;
        while (i < line.length) {
            const ch = line[i];
            if (ch === "\"") {
                let j = i + 1;
                while (line[j] !== "\"") {
                    assert.ok(j < line.length, "unterminated string on line " + (n + 1));
                    if (line[j] === "\\") {
                        assert.match(line.slice(j, j + 6), /^\\u[0-9a-fA-F]{4}$/, "bad escape on line " + (n + 1));
                        j += 6;
                    } else {
                        assert.match(line[j], /[A-Za-z0-9 .,:;!?()\-_=+/]/, "bad char in string on line " + (n + 1));
                        j++;
                    }
                }
                code += "\"\"";
                i = j + 1;
            } else {
                assert.ok(ch !== "'" && ch !== "/", "single quote or slash outside a string/comment on line " + (n + 1));
                code += ch;
                i++;
            }
        }
        code += "\n";
    });

    let depth = 0;
    let top = "";
    for (const ch of code) {
        if (ch === "}") {
            depth--;
        }
        if (depth === 0) {
            top += ch;
        }
        if (ch === "{") {
            depth++;
        }
    }
    assert.equal(depth, 0);
    // qmldiff mis-lexes hex and exponent numeric literals.
    assert.doesNotMatch(code, /\b0[xX]|\b\d+(\.\d*)?[eE][+-]?\d/);
    assert.equal(top.replace(/\s+/g, " ").trim(), "function rmdCreateDictionary(options) {}");
});
