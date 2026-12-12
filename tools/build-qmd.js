#!/usr/bin/env node
"use strict";
// Generates the xochitl dictionary extension from src/dictionary.qmd.in and the
// engine region of src/dictionary-engine.js:
//   original/dictionaryOffline.qmd   readable (~&name&~ / [[path]] tokens)
//   3.29.1.0/dictionaryEnglish.qmd   hashed (what qmldiff loads on the device)
// Usage: node tools/build-qmd.js [--check]
//
// The INSERT body is re-tokenized by asivery/qmldiff, so both the engine region
// and the template are linted for sequences its lexer/parser mishandles.

const fs = require("fs");
const path = require("path");
const { qmdHash, hashQmd, findUnhashedTokens } = require("./qmd-hash");

const REPO = path.resolve(__dirname, "..");
const FILES = {
    template: "src/dictionary.qmd.in",
    engine: "src/dictionary-engine.js",
    readable: "original/dictionaryOffline.qmd",
    hashed: "3.29.1.0/dictionaryEnglish.qmd"
};
const ENGINE_BEGIN = "// @@ENGINE-BEGIN";
const ENGINE_END = "// @@ENGINE-END";
const ENGINE_PLACEHOLDER = "@@ENGINE@@";
const ENGINE_DECLARATION = "function rmdCreateDictionary(options) {";

// Names the template may wrap in ~&..&~. Every hash below occurs in the 3.29.1.0
// extension that already loaded on xochitl 3.29, so qmldiff can resolve it on the
// device (an unresolvable hash aborts qmldiff).
const KNOWN_XOCHITL_HASHES = Object.freeze({
    ArkControls: "425121728314878811",
    ContextualMenu: "16765000136167945189",
    Button: "7081261925573",
    id: "5972374",
    focusPolicy: "481641799955318521",
    Qt: "5971598",
    NoFocus: "233696851602406",
    type: "6504337259",
    iconSource: "8399601734642709923",
    text: "6504315758",
    onClicked: "254542236275632405",
    console: "233724020023100",
    notificationBar: "8042775487372731173",
    messageTimer: "16233397387354133199",
    notification: "16299287846731412336",
    message: "233736549263054",
    showWithoutTimeout: "1005189986693850405",
    restart: "233743006639214",
    action: "7082453764199",
    stop: "6504295855",
    selectedText: "16536305558369206583",
    root: "6504254477",
    close: "214622501183",
    _menuReady: "8399151258996061234",
    selectionMenu: "10742505294233132260",
    open: "6504147419",
    send: "6504279475"
});
const KNOWN_XOCHITL_STRINGS = Object.freeze({
    "qrc:/ark/icons/lens": "15094524446771849602",
    " ": "180905"
});
const KNOWN_XOCHITL_PATHS = Object.freeze({
    "/qml/device/view/documentview/PdfTextSelectionHandler.qml": "12259112214001761982",
    selectionMenu: "10742505294233132260"
});

(function verifyKnownHashes() {
    [KNOWN_XOCHITL_HASHES, KNOWN_XOCHITL_STRINGS, KNOWN_XOCHITL_PATHS].forEach(function (table) {
        Object.keys(table).forEach(function (name) {
            if (qmdHash(name) !== table[name]) {
                throw new Error("build-qmd: known hash mismatch for " + JSON.stringify(name));
            }
        });
    });
})();

function normalizeNewlines(text) {
    return String(text).replace(/\r\n?/g, "\n");
}

function violation(file, line, message, text) {
    return { file: file, line: line, message: message, text: text === undefined ? "" : text };
}

function formatViolations(list) {
    return list.map(function (v) {
        return v.file + ":" + v.line + ": " + v.message + (v.text ? "\n    " + v.text.trim() : "");
    }).join("\n");
}

const REGEX_PREFIX_KEYWORDS = new Set([
    "return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield"
]);
const SAFE_STRING_CHAR = /[A-Za-z0-9 .,:;!?()\-_=+/]/;

// Splits one source line into code (string bodies blanked) and string literals,
// flagging comments, quotes and regex literals. `state.prev` carries the last
// significant code token across lines for the regex-vs-division decision.
function scanLine(line, state, opts) {
    const problems = [];
    const strings = [];
    let code = "";
    let i = 0;
    while (i < line.length) {
        const c = line[i];
        const next = line[i + 1];
        if (c === "\"" || c === "'" || c === "`") {
            if (c !== "\"" && opts.doubleQuotesOnly) {
                problems.push(c === "`" ? "template literal / backtick" : "single-quoted string (use double quotes)");
            }
            let j = i + 1;
            let body = "";
            let closed = false;
            while (j < line.length) {
                if (line[j] === "\\") {
                    body += line.substr(j, 2);
                    j += 2;
                    continue;
                }
                if (line[j] === c) {
                    closed = true;
                    break;
                }
                body += line[j];
                j++;
            }
            if (!closed) {
                problems.push("unterminated string literal");
            }
            strings.push(body);
            code += c + c;
            state.prev = "\"";
            i = closed ? j + 1 : line.length;
            continue;
        }
        if (c === "/" && next === "/") {
            if (code.trim() !== "") {
                problems.push("trailing // comment (only full-line comments are allowed)");
            }
            break;
        }
        if (c === "/" && next === "*") {
            problems.push("block comment");
            code += c;
            i++;
            continue;
        }
        if (c === "/") {
            const prev = state.prev;
            const divides = prev !== "" && /[A-Za-z0-9_$)\]"]$/.test(prev) && !REGEX_PREFIX_KEYWORDS.has(prev);
            if (!divides) {
                problems.push("regex literal");
            }
            state.prev = "/";
            code += c;
            i++;
            continue;
        }
        if (/[A-Za-z0-9_$]/.test(c)) {
            const wordChars = /[0-9]/.test(c) ? /[0-9.A-Za-z_$]/ : /[A-Za-z0-9_$]/;
            let j = i + 1;
            while (j < line.length && wordChars.test(line[j])) {
                j++;
            }
            const word = line.slice(i, j);
            state.prev = word;
            code += word;
            i = j;
            continue;
        }
        if (!/\s/.test(c)) {
            state.prev = c;
        }
        code += c;
        i++;
    }
    return { code: code, strings: strings, problems: problems };
}

// Checks shared by the engine region and the template's QML/JS code.
function lintCodeLine(line, scanned, opts) {
    const problems = scanned.problems.slice();
    const code = scanned.code;
    if (/[^\x09\x20-\x7e]/.test(line)) {
        problems.push("non-ASCII or control character");
    }
    if (!opts.allowHashTokens && (line.indexOf("~&") >= 0 || line.indexOf("&~") >= 0)) {
        problems.push("qmldiff hash-token sequence ~& or &~");
    }
    if (line.indexOf("~{") >= 0) {
        problems.push("qmldiff slot sequence ~{");
    }
    if (line.indexOf("[[") >= 0 || line.indexOf("]]") >= 0) {
        problems.push("qmldiff path sequence [[ or ]] (use a temporary variable for nested indexing)");
    }
    if (line.indexOf("*/") >= 0) {
        problems.push("block comment terminator */");
    }
    if (/\bRegExp\b/.test(code)) {
        problems.push("RegExp");
    }
    if (code.indexOf("=>") >= 0) {
        problems.push("arrow function =>");
    }
    if (/\b(let|const|class)\b/.test(code)) {
        problems.push("ES6 declaration (let/const/class)");
    }
    if (code.indexOf("...") >= 0) {
        problems.push("spread/rest syntax");
    }
    const num = /(^|[^A-Za-z0-9_$.])(\d[\d.]*)([A-Za-z_$])/g;
    let m;
    while ((m = num.exec(code)) !== null) {
        problems.push("hex/octal/binary/exponent number literal " + JSON.stringify(m[2] + m[3]) +
            " (qmldiff mis-lexes it; write a plain decimal)");
    }
    if (/(^|[^A-Za-z0-9_$.])0\d/.test(code)) {
        problems.push("legacy octal number literal (leading zero)");
    }
    if (opts.strictStrings) {
        scanned.strings.forEach(function (s) {
            let k = 0;
            while (k < s.length) {
                if (s[k] === "\\") {
                    if (!/^\\u[0-9A-Fa-f]{4}/.test(s.substr(k, 6))) {
                        problems.push("string escape " + JSON.stringify(s.substr(k, 2)) + " (use \\uXXXX)");
                        k += 2;
                        continue;
                    }
                    k += 6;
                    continue;
                }
                if (!SAFE_STRING_CHAR.test(s[k])) {
                    problems.push("string character " + JSON.stringify(s[k]) + " must be written as a \\uXXXX escape");
                }
                k++;
            }
        });
    }
    return problems;
}

function isFullLineComment(line) {
    return line.trim().indexOf("//") === 0;
}

// Returns { begin, end, lines } (1-based line numbers of the markers).
function extractEngine(engineText) {
    const lines = normalizeNewlines(engineText).split("\n");
    const begins = [];
    const ends = [];
    lines.forEach(function (l, i) {
        if (l.trim() === ENGINE_BEGIN) {
            begins.push(i);
        } else if (l.trim() === ENGINE_END) {
            ends.push(i);
        }
    });
    if (begins.length !== 1 || ends.length !== 1 || begins[0] >= ends[0]) {
        throw new Error(FILES.engine + ": expected exactly one " + ENGINE_BEGIN + " followed by one " + ENGINE_END);
    }
    return { begin: begins[0] + 1, end: ends[0] + 1, lines: lines.slice(begins[0] + 1, ends[0]) };
}

// Lints the engine region against the embedding rules. `firstLine` is the
// 1-based file line of region.lines[0]. Returns a list of violations.
function lintEngine(regionLines, firstLine, file) {
    file = file || FILES.engine;
    const out = [];
    const state = { prev: "" };
    const codeLines = [];
    regionLines.forEach(function (line, idx) {
        const lineNo = firstLine + idx;
        if (/[^\x09\x20-\x7e]/.test(line)) {
            out.push(violation(file, lineNo, "non-ASCII or control character", line));
        }
        if (isFullLineComment(line)) {
            ["~&", "&~", "~{", "[[", "]]", "/*", "*/", "`"].forEach(function (seq) {
                if (line.indexOf(seq) >= 0) {
                    out.push(violation(file, lineNo, "forbidden sequence " + seq + " in comment", line));
                }
            });
            return;
        }
        if (line.trim() === "") {
            return;
        }
        const scanned = scanLine(line, state, { doubleQuotesOnly: true });
        lintCodeLine(line, scanned, { strictStrings: true }).forEach(function (p) {
            if (p !== "non-ASCII or control character") {
                out.push(violation(file, lineNo, p, line));
            }
        });
        codeLines.push({ lineNo: lineNo, line: line, code: scanned.code });
    });
    if (codeLines.length === 0) {
        out.push(violation(file, firstLine, "engine region is empty"));
        return out;
    }
    if (codeLines[0].line.trim() !== ENGINE_DECLARATION || /^\s/.test(codeLines[0].line)) {
        out.push(violation(file, codeLines[0].lineNo,
            "region must start with a column-0 \"" + ENGINE_DECLARATION + "\"", codeLines[0].line));
    }
    let depth = 0;
    codeLines.forEach(function (cl, idx) {
        for (const ch of cl.code) {
            if (ch === "{") {
                depth++;
            } else if (ch === "}") {
                depth--;
            }
        }
        if (depth < 0) {
            out.push(violation(file, cl.lineNo, "unbalanced closing brace", cl.line));
            depth = 0;
        }
        if (depth === 0 && idx < codeLines.length - 1) {
            out.push(violation(file, cl.lineNo,
                "code after the end of rmdCreateDictionary (exactly one top-level declaration is allowed)", cl.line));
        }
    });
    if (depth !== 0) {
        const last = codeLines[codeLines.length - 1];
        out.push(violation(file, last.lineNo, "unbalanced braces in engine region", last.line));
    }
    return out;
}

// Engine code lines with comments/blank lines removed, re-indented by `indent`.
function engineBody(regionLines, indent) {
    return regionLines
        .filter(function (l) {
            return l.trim() !== "" && !isFullLineComment(l);
        })
        .map(function (l) {
            return (indent + l).replace(/\s+$/, "");
        });
}

const HASH_TOKEN = /~&(["'`]?)([^\r\n]*?)&~/g;
const PATH_TOKEN = /\[\[([^\r\n]*?)\]\]/g;

// Lints the template's INSERT body (comment lines already removed).
function lintTemplateBody(bodyLines, file) {
    file = file || FILES.template;
    const out = [];
    const state = { prev: "" };
    bodyLines.forEach(function (entry) {
        const line = entry.text;
        if (line.trim() === ENGINE_PLACEHOLDER) {
            return;
        }
        let m;
        const re = new RegExp(HASH_TOKEN.source, "g");
        while ((m = re.exec(line)) !== null) {
            const table = m[1] === "" ? KNOWN_XOCHITL_HASHES : KNOWN_XOCHITL_STRINGS;
            if (!Object.prototype.hasOwnProperty.call(table, m[2])) {
                out.push(violation(file, entry.lineNo, "hash token " + m[0] +
                    " is not a known xochitl name (add it to KNOWN_XOCHITL_HASHES only if xochitl 3.29 defines it)", line));
            }
        }
        const plain = line.replace(new RegExp(HASH_TOKEN.source, "g"), "rmdToken");
        if (plain.indexOf("~&") >= 0 || plain.indexOf("&~") >= 0) {
            out.push(violation(file, entry.lineNo, "malformed hash token", line));
        }
        const scanned = scanLine(plain, state, { doubleQuotesOnly: true });
        lintCodeLine(plain, scanned, { strictStrings: false, allowHashTokens: true }).forEach(function (p) {
            out.push(violation(file, entry.lineNo, p, line));
        });
    });
    return out;
}

// Builds { readable, hashed } from the template and engine sources.
function build(templateText, engineText) {
    const engine = extractEngine(engineText);
    const engineProblems = lintEngine(engine.lines, engine.begin + 1);
    if (engineProblems.length > 0) {
        const err = new Error("Engine region violates the embedding rules:\n" + formatViolations(engineProblems));
        err.violations = engineProblems;
        throw err;
    }

    const lines = normalizeNewlines(templateText).split("\n");
    if (lines[lines.length - 1] === "") {
        lines.pop();
    }
    let first = 0;
    while (first < lines.length && (lines[first].indexOf(";") === 0 || lines[first].trim() === "")) {
        first++;
    }
    const insertIdx = lines.indexOf("INSERT {");
    const closeIdx = lines.lastIndexOf("}");
    const problems = [];
    if (insertIdx < first || closeIdx <= insertIdx) {
        throw new Error(FILES.template + ": expected a column-0 \"INSERT {\" line and a closing column-0 \"}\" line");
    }
    lines.forEach(function (l, i) {
        if (i >= first && (i < insertIdx || i > closeIdx)) {
            if (l.indexOf(";") === 0 || l.indexOf("//") >= 0) {
                problems.push(violation(FILES.template, i + 1, "comments are only allowed in the leading ; header", l));
            }
            let m;
            const re = new RegExp(PATH_TOKEN.source, "g");
            while ((m = re.exec(l)) !== null) {
                if (!Object.prototype.hasOwnProperty.call(KNOWN_XOCHITL_PATHS, m[1])) {
                    problems.push(violation(FILES.template, i + 1, "unknown path token " + m[0], l));
                }
            }
            if (/~&|&~|~\{/.test(l)) {
                problems.push(violation(FILES.template, i + 1, "hash token outside INSERT body", l));
            }
        }
    });

    const body = [];
    for (let i = insertIdx + 1; i < closeIdx; i++) {
        if (!isFullLineComment(lines[i])) {
            body.push({ lineNo: i + 1, text: lines[i] });
        }
    }
    lintTemplateBody(body).forEach(function (p) {
        problems.push(p);
    });
    const placeholders = body.filter(function (e) {
        return e.text.trim() === ENGINE_PLACEHOLDER;
    });
    if (placeholders.length !== 1) {
        problems.push(violation(FILES.template, insertIdx + 1, "expected exactly one " + ENGINE_PLACEHOLDER + " line in the INSERT body"));
    }
    if (problems.length > 0) {
        const err = new Error("Template violates the qmldiff rules:\n" + formatViolations(problems));
        err.violations = problems;
        throw err;
    }

    const out = lines.slice(first, insertIdx + 1);
    body.forEach(function (e) {
        if (e.text.trim() === ENGINE_PLACEHOLDER) {
            const indent = e.text.slice(0, e.text.indexOf(ENGINE_PLACEHOLDER));
            engineBody(engine.lines, indent).forEach(function (l) {
                out.push(l);
            });
        } else if (e.text.trim() !== "") {
            out.push(e.text.replace(/\s+$/, ""));
        }
    });
    lines.slice(closeIdx).forEach(function (l) {
        out.push(l.replace(/\s+$/, ""));
    });
    const readable = out.join("\n") + "\n";
    const hashed = hashQmd(readable, FILES.readable);

    const leftovers = findUnhashedTokens(hashed);
    if (leftovers.length > 0) {
        throw new Error("Hashed output still contains readable tokens: " + JSON.stringify(leftovers));
    }
    const banned = /anthropic|x-api-key|translate|https?:\/\//i;
    [readable, hashed].forEach(function (text, k) {
        const hit = banned.exec(text);
        if (hit) {
            throw new Error((k === 0 ? FILES.readable : FILES.hashed) + " contains forbidden text " + JSON.stringify(hit[0]));
        }
    });
    return { readable: readable, hashed: hashed };
}

function readRepoFile(rel) {
    return fs.readFileSync(path.join(REPO, rel), "utf8");
}

function buildFromRepo() {
    return build(readRepoFile(FILES.template), readRepoFile(FILES.engine));
}

// Returns the list of generated files whose content differs from `result`.
function staleFiles(result) {
    const stale = [];
    [[FILES.readable, result.readable], [FILES.hashed, result.hashed]].forEach(function (pair) {
        let current = null;
        try {
            current = normalizeNewlines(readRepoFile(pair[0]));
        } catch (e) {
            current = null;
        }
        if (current !== pair[1]) {
            stale.push(pair[0]);
        }
    });
    return stale;
}

function main(argv) {
    const check = argv.indexOf("--check") >= 0;
    let result;
    try {
        result = buildFromRepo();
    } catch (e) {
        console.error("build-qmd: " + e.message);
        return 2;
    }
    const stale = staleFiles(result);
    if (check) {
        if (stale.length > 0) {
            console.error("build-qmd: out of date: " + stale.join(", ") + " (run node tools/build-qmd.js)");
            return 1;
        }
        console.log("build-qmd: generated files are up to date");
        return 0;
    }
    [[FILES.readable, result.readable], [FILES.hashed, result.hashed]].forEach(function (pair) {
        const target = path.join(REPO, pair[0]);
        if (stale.indexOf(pair[0]) >= 0) {
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, pair[1]);
        }
        console.log((stale.indexOf(pair[0]) >= 0 ? "wrote " : "unchanged ") + pair[0] + " (" + Buffer.byteLength(pair[1]) + " bytes)");
    });
    return 0;
}

module.exports = {
    FILES,
    KNOWN_XOCHITL_HASHES,
    KNOWN_XOCHITL_STRINGS,
    KNOWN_XOCHITL_PATHS,
    extractEngine,
    lintEngine,
    lintTemplateBody,
    engineBody,
    build,
    buildFromRepo,
    staleFiles,
    formatViolations
};

if (require.main === module) {
    process.exitCode = main(process.argv.slice(2));
}
