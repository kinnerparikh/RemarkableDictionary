#!/usr/bin/env node
"use strict";
// qmldiff identifier hashing (asivery/qmldiff src/hash.rs):
//   h = 5481; for each char c: h = h * 33 + (c as u8)   (u64, wrapping)
// qmldiff iterates Unicode chars and truncates each code point to its low
// byte; for ASCII this equals the UTF-8 byte rule. Hashes print as unsigned
// decimal.
//
// Readable -> hashed .qmd transform:
//   ~&name&~      -> ~&<hash>&~
//   ~&"str&~      -> ~&"<hash>&~   (also ' and ` quotes)
//   [[path]]      -> [[<hash>]]
// Tokens that are already purely numeric pass through unchanged.

const fs = require("fs");

const MASK = (1n << 64n) - 1n;
const SEED = 5481n;

function qmdHashBig(str) {
    let h = SEED;
    for (const ch of String(str)) {
        h = (h * 33n + BigInt(ch.codePointAt(0) & 0xff)) & MASK;
    }
    return h;
}

function qmdHash(str) {
    return qmdHashBig(str).toString();
}

const NUMERIC = /^[0-9]+$/;
const HASH_TOKEN = /~&(["'`]?)([^\r\n]*?)&~/g;
const PATH_TOKEN = /\[\[([^\r\n]*?)\]\]/g;

function hashName(name, where) {
    if (name.length === 0) {
        throw new Error("Empty hash token" + (where ? " in " + where : ""));
    }
    if (NUMERIC.test(name)) {
        return name;
    }
    if (/[^\x20-\x7e]/.test(name)) {
        throw new Error("Non-ASCII hash token " + JSON.stringify(name) +
            (where ? " in " + where : "") + " (qmldiff hashes only the low byte of each char)");
    }
    return qmdHash(name);
}

function hashQmd(text, where) {
    return String(text)
        .replace(HASH_TOKEN, function (m, quote, name) {
            return "~&" + quote + hashName(name, where) + "&~";
        })
        .replace(PATH_TOKEN, function (m, path) {
            return "[[" + hashName(path, where) + "]]";
        });
}

// Sanity check for already-hashed output: every ~&..&~ / [[..]] token numeric.
function findUnhashedTokens(text) {
    const bad = [];
    const lines = String(text).split(/\r?\n/);
    lines.forEach(function (line, i) {
        let m;
        const re1 = new RegExp(HASH_TOKEN.source, "g");
        while ((m = re1.exec(line)) !== null) {
            if (!NUMERIC.test(m[2])) {
                bad.push({ line: i + 1, token: m[0] });
            }
        }
        const re2 = new RegExp(PATH_TOKEN.source, "g");
        while ((m = re2.exec(line)) !== null) {
            if (!NUMERIC.test(m[1])) {
                bad.push({ line: i + 1, token: m[0] });
            }
        }
    });
    return bad;
}

module.exports = { qmdHash, qmdHashBig, hashQmd, findUnhashedTokens };

function usage() {
    return [
        "Usage:",
        "  node tools/qmd-hash.js <name> [<name>...]        print qmldiff hashes",
        "  node tools/qmd-hash.js --file <in.qmd> [--out <out.qmd>]",
        "                                                   hash a readable .qmd (stdout if no --out)"
    ].join("\n");
}

function main(argv) {
    if (argv.length === 0 || argv[0] === "-h" || argv[0] === "--help") {
        console.log(usage());
        return argv.length === 0 ? 1 : 0;
    }
    if (argv[0] === "--file") {
        const input = argv[1];
        if (!input) {
            console.error(usage());
            return 1;
        }
        const outIdx = argv.indexOf("--out");
        const out = hashQmd(fs.readFileSync(input, "utf8"), input);
        if (outIdx >= 0 && argv[outIdx + 1]) {
            fs.writeFileSync(argv[outIdx + 1], out);
        } else {
            process.stdout.write(out);
        }
        return 0;
    }
    for (const name of argv) {
        console.log(qmdHash(name) + "\t" + name);
    }
    return 0;
}

if (require.main === module) {
    process.exitCode = main(process.argv.slice(2));
}
