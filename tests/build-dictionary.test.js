"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const { rmdCreateDictionary } = require("../src/dictionary-engine.js");
const { buildDictionary, parseLmf, parseWordForms } = require("../tools/build-dictionary.js");

const { chunkIndex, chunkFileName } = rmdCreateDictionary();
const SCRIPT = path.join(__dirname, "..", "tools", "build-dictionary.js");
const WORK = path.join(__dirname, "..", ".cache", "test-build-" + process.pid);

const FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE LexicalResource SYSTEM "http://globalwordnet.github.io/schemas/WN-LMF-1.5.dtd">
<LexicalResource xmlns:dc="https://globalwordnet.github.io/schemas/dc/">
  <Lexicon id="t" label="Test" language="en" email="t@example.org" license="https://creativecommons.org/licenses/by/4.0" version="2026" url="https://example.org/t">
    <LexicalEntry id="t-go-v">
      <Lemma writtenForm="go" partOfSpeech="v"/>
      <Form writtenForm="went"/>
      <Form writtenForm="gone"/>
      <Sense id="t-go-v-1" synset="t-move"/>
      <Sense id="t-go-v-2" synset="t-leave"/>
    </LexicalEntry>
    <LexicalEntry id="t-Polish-n"><Lemma writtenForm="Polish" partOfSpeech="n"/><Sense id="s1" synset="t-lang"/></LexicalEntry>
    <LexicalEntry id="t-Polish-a"><Lemma writtenForm="Polish" partOfSpeech="s"/><Sense id="s2" synset="t-of-poland"/></LexicalEntry>
    <LexicalEntry id="t-polish-v"><Lemma writtenForm="polish" partOfSpeech="v"/><Sense id="s3" synset="t-shine"/></LexicalEntry>
    <LexicalEntry id="t-polish-n-1">
      <Lemma writtenForm="polish" partOfSpeech="n"><Pronunciation>p</Pronunciation></Lemma>
      <Sense id="s4" synset="t-smooth"/>
      <Sense id="s5" synset="t-smooth-dup"/>
    </LexicalEntry>
    <LexicalEntry id="t-polish-n-2"><Lemma writtenForm="polish" partOfSpeech="n"/><Sense id="s6" synset="t-smooth"/><Sense id="s7" synset="t-prep"/></LexicalEntry>
    <LexicalEntry id="t-heel"><Lemma writtenForm="Achilles&apos; heel" partOfSpeech="n"/><Sense id="s8" synset="t-weak"/></LexicalEntry>
    <LexicalEntry id="t-dots"><Lemma writtenForm="..." partOfSpeech="n"/><Sense id="s9" synset="t-weak"/></LexicalEntry>
    <!-- <LexicalEntry id="t-ghost"><Lemma writtenForm="ghost" partOfSpeech="n"/></LexicalEntry> -->
    <Synset id="t-move" partOfSpeech="v"><Definition>change   location;
      move</Definition><Example>go away</Example></Synset>
    <Synset id="t-leave" partOfSpeech="v"><Definition>leave</Definition><Definition>depart</Definition></Synset>
    <Synset id="t-lang" partOfSpeech="n"><Definition>the Slavic language of Poland</Definition></Synset>
    <Synset id="t-of-poland" partOfSpeech="s"><Definition>of Poland</Definition></Synset>
    <Synset id="t-shine" partOfSpeech="v"><Definition>make shine</Definition></Synset>
    <Synset id="t-smooth" partOfSpeech="n"><Definition>smoothness</Definition></Synset>
    <Synset id="t-smooth-dup" partOfSpeech="n"><Definition> smoothness </Definition></Synset>
    <Synset id="t-prep" partOfSpeech="n"><ILIDefinition>ignored</ILIDefinition><Definition>a preparation</Definition></Synset>
    <Synset id="t-weak" partOfSpeech="n"><Definition>Tom &amp; Jerry&apos;s &lt;weak&gt; &quot;spot&quot; &#233;&#x2014;x</Definition></Synset>
  </Lexicon>
</LexicalResource>
`;

const SOURCE = { edition: "test", url: "https://example.org/t.xml", sha256: "0".repeat(64) };

function fileMap(built) {
    return new Map(built.files.map((f) => [f.path, f.data]));
}

function lookup(built, key) {
    const files = fileMap(built);
    const text = files.get(chunkFileName(chunkIndex(key, built.manifest.chunkCount))).toString("utf8");
    const i = text.indexOf("\n" + key + "\t");
    if (i < 0) {
        return null;
    }
    return JSON.parse(text.slice(i + key.length + 2, text.indexOf("\n", i + 1)));
}

test.after(() => {
    fs.rmSync(WORK, { recursive: true, force: true });
});

test("builds lemma and alias groups with merged, ordered, deduplicated definitions", () => {
    const built = buildDictionary(FIXTURE, { source: SOURCE });
    assert.deepEqual(lookup(built, "go"), [["go", "v", ["change location; move", "leave; depart"]]]);
    assert.deepEqual(lookup(built, "went"), [["go", "v", ["change location; move", "leave; depart"]]]);
    assert.deepEqual(lookup(built, "gone"), lookup(built, "went"));
    assert.deepEqual(lookup(built, "polish"), [
        ["polish", "n", ["smoothness", "a preparation"]],
        ["polish", "v", ["make shine"]],
        ["Polish", "n", ["the Slavic language of Poland"]],
        ["Polish", "a", ["of Poland"]]
    ]);
    assert.deepEqual(lookup(built, "achilles' heel"),
        [["Achilles' heel", "n", ["Tom & Jerry's <weak> \"spot\" \u00e9\u2014x"]]]);
    assert.equal(lookup(built, "ghost"), null);
    assert.equal(built.manifest.keyCount, 5);
    assert.equal(built.manifest.groupCount, 8);
    assert.equal(built.stats.droppedEmptyKey, 1);
    assert.deepEqual(parseLmf(require("zlib").gzipSync(FIXTURE)).entries, parseLmf(FIXTURE).entries);
});

test("supplementary word forms add and remove aliases; rows without effect are reported", () => {
    const rows = parseWordForms("# comment\r\nwent\tgo\tv\r\ngoes\tgo\tv\n\nshined\tpolish\tv\n-gone\tgo\tv\nx\tghost\tn\n");
    assert.deepEqual(rows[3], { form: "gone", lemma: "go", pos: "v", remove: true });
    const built = buildDictionary(FIXTURE, { source: SOURCE, wordForms: rows });
    assert.deepEqual(lookup(built, "goes"), lookup(built, "went"));
    assert.deepEqual(lookup(built, "shined"), [["polish", "v", ["make shine"]]]);
    assert.equal(lookup(built, "gone"), null);
    assert.equal(built.stats.addedForms, 2);
    assert.equal(built.stats.removedForms, 1);
    assert.deepEqual(built.stats.unusedForms, ["went go v", "x ghost n"]);
    assert.match(fileMap(built).get("NOTICE.md").toString("utf8"), /tools\/word-forms\.tsv/);
    assert.throws(() => parseWordForms("people person\n"), /line 1/);
    assert.throws(() => parseWordForms("people\tperson\tx\n"), /line 1/);
});

test("chunks are well-formed, correctly placed, checksummed and deterministic", () => {
    const built = buildDictionary(FIXTURE, { source: SOURCE });
    const again = buildDictionary(Buffer.from(FIXTURE, "utf8"), { source: SOURCE });
    assert.deepEqual(again.files, built.files);

    const files = fileMap(built);
    const { manifest } = built;
    assert.equal(manifest.chunkCount, 1024);
    assert.deepEqual(JSON.parse(files.get("manifest.json").toString("utf8")), manifest);
    let keys = 0;
    for (let i = 0; i < manifest.chunkCount; i++) {
        const text = files.get(chunkFileName(i)).toString("utf8");
        const header = "#rmdict 1 " + i.toString(16).padStart(3, "0") + "\n";
        assert.ok(text.startsWith(header) && text.endsWith("#end\n") && !text.includes("\r"));
        for (const line of text.slice(header.length, -"#end\n".length).split("\n").filter(Boolean)) {
            assert.equal(chunkIndex(line.split("\t")[0], manifest.chunkCount), i);
            keys++;
        }
    }
    assert.equal(keys, manifest.keyCount);

    const sums = files.get("SHA256SUMS").toString("utf8").trimEnd().split("\n");
    assert.equal(sums.length, manifest.chunkCount + 1);
    for (const line of sums) {
        const [hash, rel] = line.split("  ");
        assert.equal(crypto.createHash("sha256").update(files.get(rel)).digest("hex"), hash);
    }
});

test("doubles chunkCount until every chunk fits", () => {
    const built = buildDictionary(FIXTURE, { source: SOURCE, initialChunkCount: 1, maxChunkBytes: 200 });
    assert.ok(built.manifest.chunkCount > 1);
    assert.ok(built.manifest.maxChunkBytes <= 200);
    assert.equal(lookup(built, "went")[0][0], "go");
});

test("CLI builds from --source and --verify rejects a tampered chunk", () => {
    fs.mkdirSync(WORK, { recursive: true });
    const src = path.join(WORK, "fixture.xml");
    const out = path.join(WORK, "out");
    fs.writeFileSync(src, FIXTURE);

    const build = spawnSync(process.execPath, [SCRIPT, "--source", src, "--out", out], { encoding: "utf8" });
    assert.equal(build.status, 0, build.stderr);
    const manifest = JSON.parse(fs.readFileSync(path.join(out, "manifest.json"), "utf8"));
    assert.equal(manifest.source.edition, "2026 (custom source)");
    assert.equal(spawnSync(process.execPath, [SCRIPT, "--verify", out]).status, 0);

    const chunk = path.join(out, ...chunkFileName(chunkIndex("went", manifest.chunkCount)).split("/"));
    fs.writeFileSync(chunk, fs.readFileSync(chunk, "utf8").replace("depart", "arrive"));
    const verify = spawnSync(process.execPath, [SCRIPT, "--verify", out], { encoding: "utf8" });
    assert.equal(verify.status, 1);
    assert.match(verify.stderr, /SHA-256 mismatch/);
});
