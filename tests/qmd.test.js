"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { qmdHash, hashQmd, findUnhashedTokens } = require("../tools/qmd-hash.js");
const build = require("../tools/build-qmd.js");

const REPO = path.resolve(__dirname, "..");

function read(rel) {
    return fs.readFileSync(path.join(REPO, rel), "utf8");
}

function canonical(text) {
    return text.replace(/\r\n?/g, "\n").split("\n").map(function (l) {
        return l.replace(/\s+$/, "");
    }).join("\n").replace(/\n+$/, "");
}

function lintLines(lines) {
    return build.lintEngine(lines, 1, "planted.js").map(function (v) {
        return v.message;
    });
}

test("qmldiff hash known answers", function () {
    assert.equal(qmdHash("id"), "5972374");
    assert.equal(qmdHash("Qt"), "5971598");
    assert.equal(qmdHash("text"), "6504315758");
    assert.equal(qmdHash("/qml/device/view/documentview/PdfTextSelectionHandler.qml"), "12259112214001761982");
    assert.equal(qmdHash("/qml/device/view/documentview/GlyphSelectionHandler.qml"), "2170432337220872387");
    assert.equal(qmdHash("root"), "6504254477");
    assert.equal(qmdHash("close"), "214622501183");
    assert.equal(qmdHash("_menuReady"), "8399151258996061234");
});

test("hashQmd handles names, string tokens, paths and numeric pass-through", function () {
    assert.equal(hashQmd("~&id&~: x"), "~&5972374&~: x");
    assert.equal(hashQmd("~&\"qrc:/ark/icons/lens&~"), "~&\"15094524446771849602&~");
    assert.equal(hashQmd("[[selectionMenu]]"), "[[10742505294233132260]]");
    assert.equal(hashQmd("~&5972374&~ [[123]]"), "~&5972374&~ [[123]]");
    assert.throws(function () {
        hashQmd("~&caf\u00e9&~");
    });
});

test("hashing original/original.qmd reproduces 3.27.X.X/dictionaryEnglish.qmd", function () {
    const hashed = hashQmd(read("original/original.qmd"));
    assert.equal(canonical(hashed), canonical(read("3.27.X.X/dictionaryEnglish.qmd")));
});

test("generated files are up to date (build-qmd --check)", function () {
    const result = build.buildFromRepo();
    assert.deepEqual(build.staleFiles(result), []);
    assert.equal(hashQmd(result.readable), result.hashed);
    assert.ok(!/\r/.test(read(build.FILES.hashed)), "hashed output must use LF line endings");
});

test("hashed output is clean", function () {
    const hashed = read(build.FILES.hashed);
    assert.deepEqual(findUnhashedTokens(hashed), []);
    assert.ok(!/anthropic/i.test(hashed));
    assert.ok(!/x-api-key/i.test(hashed));
    assert.ok(!/translate/i.test(hashed));
    assert.ok(!/https?:\/\//i.test(hashed));
    assert.ok(!/\/\/|\/\*/.test(hashed.replace(/"[^"\n]*"/g, "\"\"")), "no comments in generated output");
    assert.ok(/^AFFECT \[\[12259112214001761982\]\]$/m.test(hashed));
    assert.ok(/^TRAVERSE \?#\[\[10742505294233132260\]\]$/m.test(hashed));
    assert.equal((hashed.match(/function rmdCreateDictionary\(options\) \{/g) || []).length, 1);
    const allowed = new Set(Object.keys(build.KNOWN_XOCHITL_HASHES).map(function (k) {
        return build.KNOWN_XOCHITL_HASHES[k];
    }).concat(Object.keys(build.KNOWN_XOCHITL_STRINGS).map(function (k) {
        return build.KNOWN_XOCHITL_STRINGS[k];
    })));
    const tokens = hashed.match(/~&"?([0-9]+)&~/g) || [];
    tokens.forEach(function (t) {
        assert.ok(allowed.has(t.replace(/[~&"]/g, "")), "unexpected hash " + t);
    });
});

test("embedded engine region is valid ES5 that defines rmdCreateDictionary", function () {
    const engine = build.extractEngine(read(build.FILES.engine));
    assert.deepEqual(build.lintEngine(engine.lines, engine.begin + 1), []);
    const body = build.engineBody(engine.lines, "").join("\n");
    const factory = new Function(body + "\nreturn rmdCreateDictionary;")();
    assert.equal(typeof factory, "function");
});

test("engine lint catches planted violations with line numbers", function () {
    const ok = ["function rmdCreateDictionary(options) {", "    var a = 1;", "    return a / 2;", "}"];
    assert.deepEqual(lintLines(ok), []);

    function planted(line) {
        return lintLines(["function rmdCreateDictionary(options) {", line, "}"]);
    }
    const cases = [
        ["    let a = 1;", /let\/const/],
        ["    const a = 1;", /let\/const/],
        ["    var f = function (x) { return x; }; var g = (x) => x;", /arrow/],
        ["    var r = /ab+c/g;", /regex literal/],
        ["    var r = new RegExp(\"a\");", /RegExp/],
        ["    var s = `x`;", /backtick/],
        ["    var s = 'x';", /single-quoted/],
        ["    var v = a[b[0]];", /\[\[ or \]\]/],
        ["    var v = 1; // note", /trailing \/\/ comment/],
        ["    var v = 1; /* note */", /block comment/],
        ["    var v = 0xff;", /hex\/octal\/binary\/exponent/],
        ["    var v = 1e5;", /hex\/octal\/binary\/exponent/],
        ["    var v = \"~&x&~\";", /hash-token/],
        ["    var v = \"~{x}~\";", /slot/],
        ["    var v = \"caf\u00e9\";", /non-ASCII/],
        ["    var v = \"a#b\";", /must be written as a \\uXXXX escape/],
        ["    var v = \"a\\nb\";", /string escape/]
    ];
    cases.forEach(function (c) {
        const messages = planted(c[0]);
        assert.ok(messages.some(function (m) {
            return c[1].test(m);
        }), c[0] + " -> " + JSON.stringify(messages));
    });

    const located = build.lintEngine(["function rmdCreateDictionary(options) {", "    var x = 1;", "    let y = 2;", "}"], 40, "e.js");
    assert.equal(located.length, 1);
    assert.equal(located[0].line, 42);
    assert.match(build.formatViolations(located), /^e\.js:42: /);

    assert.ok(lintLines(["function rmdCreateDictionary(options) {", "}", "var extra = 1;"]).some(function (m) {
        return /exactly one top-level/.test(m);
    }));
});

test("build fails loudly on a bad engine region or unknown xochitl name", function () {
    const template = read(build.FILES.template);
    const engine = read(build.FILES.engine);
    const badEngine = engine.replace(/\r\n/g, "\n").replace("\n// @@ENGINE-END", "\n    var planted = (x) => x;\n// @@ENGINE-END");
    assert.throws(function () {
        build.build(template, badEngine);
    }, /Engine region violates the embedding rules:[\s\S]*arrow function/);
    assert.throws(function () {
        build.build(template.replace("~&notificationBar&~", "~&notificationBarX&~"), engine);
    }, /notificationBarX&~ is not a known xochitl name/);
    assert.throws(function () {
        build.build(template.replace("interval: 4000", "interval: 0xfa0"), engine);
    }, /hex\/octal\/binary\/exponent/);
});
