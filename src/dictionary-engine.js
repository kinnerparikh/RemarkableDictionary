// Offline dictionary lookup engine shared by the QMD extension (embedded at build
// time by tools/build-qmd.js) and the Node build/test tooling.
//
// Everything between the ENGINE-BEGIN and ENGINE-END markers is copied verbatim
// into the generated .qmd file, so it must follow the embedding rules in
// tools/build-qmd.js (ES5 syntax, no regex literals, full-line comments only,
// no raw non-ASCII or special characters in strings).
// @@ENGINE-BEGIN
function rmdCreateDictionary(options) {
    var WS = "\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000";
    var REMOVE = "\u00ad\u200b\u200c\u200d\ufeff";
    var APOS = "\u2018\u2019\u201b\u02bc\u2032\u00b4\u0060";
    var HYPH = "\u2010\u2011";
    var EDGE = WS + "\u002e\u002c\u003b\u003a\u0021\u003f\u0022\u0027\u0028\u0029\u005b\u005d\u007b\u007d\u003c\u003e\u00ab\u00bb\u201c\u201d\u201e\u201f\u2039\u203a\u2026\u002a\u005f\u007e\u002d\u2013\u2014\u002f\u005c\u007c\u00a1\u00bf\u2022\u00b7\u2020\u2021\u00a7\u00b6";

    // Canonical lookup key. Must stay byte-for-byte compatible with the data
    // build (tools/build-dictionary.js uses this same function) and with
    // tests/vectors/normalize.json.
    function normalizeKey(text) {
        return cleanText(text).toLowerCase();
    }

    // normalizeKey without the final lowercasing: the cleaned selection that
    // is shown to the user (case preserved).
    function cleanText(text) {
        if (typeof text !== "string") {
            return "";
        }
        var s = text;
        if (typeof s.normalize === "function") {
            s = s.normalize("NFC");
        }
        var out = "";
        var pendingSpace = false;
        for (var i = 0; i < s.length; i++) {
            var c = s.charAt(i);
            if (REMOVE.indexOf(c) >= 0) {
                continue;
            }
            if (WS.indexOf(c) >= 0) {
                pendingSpace = out.length > 0;
                continue;
            }
            if (APOS.indexOf(c) >= 0) {
                c = "\u0027";
            } else if (HYPH.indexOf(c) >= 0) {
                c = "\u002d";
            }
            if (pendingSpace) {
                out += " ";
                pendingSpace = false;
            }
            out += c;
        }
        var start = 0;
        var end = out.length;
        while (start < end && EDGE.indexOf(out.charAt(start)) >= 0) {
            start++;
        }
        while (end > start && EDGE.indexOf(out.charAt(end - 1)) >= 0) {
            end--;
        }
        return out.substring(start, end);
    }

    // 32-bit FNV-1a over UTF-16 code units. The multiply by the FNV prime
    // (16777619 = 2^24 + 2^8 + 2^7 + 2^4 + 2^1 + 1) is done with shifts so the
    // result is exact in any ES5 engine.
    function hashKey(key) {
        var h = 2166136261;
        for (var i = 0; i < key.length; i++) {
            h ^= key.charCodeAt(i);
            h = (h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)) >>> 0;
        }
        return h >>> 0;
    }

    function chunkIndex(key, chunkCount) {
        return hashKey(key) & (chunkCount - 1);
    }

    function hex3(index) {
        var hex = index.toString(16);
        while (hex.length < 3) {
            hex = "0" + hex;
        }
        return hex;
    }

    function chunkFileName(index) {
        return "chunks/" + hex3(index) + ".txt";
    }

    // ------------------------------------------------------------------
    // Lookup engine: options, manifest, chunk loading with an LRU cache of
    // raw chunk strings, candidate generation and result formatting.
    // ------------------------------------------------------------------

    var DEFAULT_ROOT = "file:///home/root/.local/share/remarkable-dictionary/";
    var NL = "\u000a";
    var TAB = "\u0009";
    var LINE_BREAKS = "\u000a\u000b\u000c\u000d\u2028\u2029";
    var JOIN_HYPHENS = "\u002d\u2010\u2011\u00ad";
    var TAIL_TRIM = "\u0020\u000a\u002c\u003b\u003a\u2192";
    var ARROW = " \u2192 ";
    var ELLIPSIS = "\u2026";
    var POSSESSIVE = "\u0027s";
    var CHUNK_HEADER = "\u0023rmdict 1 ";
    var CHUNK_FOOTER = "\u000a\u0023end\u000a";
    var MAX_RAW_SELECTION = 1024;
    var MAX_SELECTION_CHARS = 64;
    var MAX_SELECTION_WORDS = 5;
    // WordNet morphy detachment rules plus the y/i and ie/y spelling changes, as flat
    // (pos, suffix, replacement) triples. Irregular forms come from the data's alias groups.
    var MORPHY = [
        "n", "s", "",
        "n", "ses", "s",
        "n", "xes", "x",
        "n", "zes", "z",
        "n", "ches", "ch",
        "n", "shes", "sh",
        "n", "men", "man",
        "n", "ies", "y",
        "v", "s", "",
        "v", "ies", "y",
        "v", "es", "e",
        "v", "es", "",
        "v", "ied", "y",
        "v", "ed", "e",
        "v", "ed", "",
        "v", "ying", "ie",
        "v", "ing", "e",
        "v", "ing", "",
        "a", "er", "",
        "a", "est", "",
        "a", "er", "e",
        "a", "est", "e",
        "a", "ier", "y",
        "a", "iest", "y"
    ];
    // Fallback rules, tried for a part of speech only when nothing above matched it
    // (heroes -> hero, quizzes -> quiz, panicked -> panic).
    var MORPHY_FALLBACK = [
        "n", "oes", "o",
        "n", "zzes", "z",
        "v", "zzes", "z",
        "v", "cked", "c",
        "v", "cking", "c"
    ];
    // Last-resort rules, tried only when nothing else matched at all
    // (wolves -> wolf, but believes stays believe rather than belief).
    var MORPHY_LAST_RESORT = [
        "n", "ves", "f",
        "n", "ves", "fe"
    ];
    // Suffixes whose stem doubles a final consonant (stopped -> stop, bigger -> big).
    var DOUBLING = [
        "v", "ed",
        "v", "ing",
        "a", "er",
        "a", "est"
    ];
    var VOWELS = "aeiou";
    var UNDOUBLED = "aeiouwxy";
    var MSG_TOO_LONG = "Select a single word or short phrase.";
    var MSG_NO_MANIFEST = "Dictionary data not found. Copy the dictionary folder to /home/root/.local/share/remarkable-dictionary/ (see README).";
    var MSG_BAD_MANIFEST = "Dictionary data is incompatible or corrupt (manifest.json). Re-copy the dictionary folder.";

    var opts = (options !== null && typeof options === "object") ? options : {};
    var root = (typeof opts.root === "string" && opts.root.length > 0) ? opts.root : DEFAULT_ROOT;
    if (root.charAt(root.length - 1) !== "/") {
        root = root + "/";
    }
    var readText = typeof opts.readText === "function" ? opts.readText : defaultReadText;
    var maxCacheChars = numberOption(opts.maxCacheChars, 1500000, 0);
    var maxResultChars = numberOption(opts.maxResultChars, 420, 1);
    var maxSensesPerGroup = numberOption(opts.maxSensesPerGroup, 3, 0);
    var maxGroups = numberOption(opts.maxGroups, 4, 1);
    var latestOnly = opts.latestOnly !== false;
    var logFn = typeof opts.log === "function" ? opts.log : null;

    // generation is bumped by reset(); callbacks from older generations are ignored.
    var generation = 0;
    var lookupSeq = 0;
    var manifest = null;
    var manifestWaiters = null;
    var cacheSignature = null;
    // chunk index -> array of waiting callbacks while a read is in flight
    var inflight = {};
    var pendingReads = 0;
    // LRU: chunk index -> node, doubly linked list, head = most recently used
    var cacheMap = {};
    var lruHead = null;
    var lruTail = null;
    var cachedChunks = 0;
    var cachedChars = 0;

    function numberOption(value, fallback, min) {
        if (typeof value === "number" && value >= min) {
            return Math.floor(value);
        }
        return fallback;
    }

    function logMsg(msg) {
        if (logFn !== null) {
            logFn("rmdict: " + msg);
        }
    }

    // Fallback reader (QML XMLHttpRequest); the extension normally passes readText.
    function defaultReadText(url, done) {
        if (typeof XMLHttpRequest === "undefined") {
            done(null);
            return;
        }
        var xhr = new XMLHttpRequest();
        xhr.onreadystatechange = function () {
            if (xhr.readyState === 4) {
                done(xhr.responseText);
            }
        };
        xhr.open("GET", url);
        xhr.send();
    }

    function endsWith(s, suffix) {
        return s.length >= suffix.length && s.substring(s.length - suffix.length) === suffix;
    }

    // Calls every callback even if one throws, then rethrows the first error.
    function notifyAll(list, err, value) {
        var failed = false;
        var failure = null;
        for (var i = 0; i < list.length; i++) {
            var fn = list[i];
            try {
                fn(err, value);
            } catch (e) {
                if (!failed) {
                    failed = true;
                    failure = e;
                }
            }
        }
        if (failed) {
            throw failure;
        }
    }

    // Wraps readText: done-once guard, generation check, null for unreadable.
    function readFile(url, onText) {
        var gen = generation;
        var called = false;
        function done(text) {
            if (called) {
                return;
            }
            called = true;
            if (gen !== generation) {
                return;
            }
            pendingReads--;
            onText((typeof text === "string" && text.length > 0) ? text : null);
        }
        pendingReads++;
        try {
            readText(url, done);
        } catch (e) {
            if (called) {
                throw e;
            }
            logMsg("read failed " + url + " " + e);
            done(null);
        }
    }

    // ---- manifest ----

    function parseManifest(text) {
        var m;
        try {
            m = JSON.parse(text);
        } catch (e) {
            return null;
        }
        if (m === null || typeof m !== "object") {
            return null;
        }
        if (m.format !== "rmdict" || m.version !== 1) {
            return null;
        }
        var cc = m.chunkCount;
        if (typeof cc !== "number" || cc < 1 || cc > 4096 || Math.floor(cc) !== cc || (cc & (cc - 1)) !== 0) {
            return null;
        }
        if (m.hash !== undefined && m.hash !== "fnv1a32-utf16") {
            return null;
        }
        if (m.normalization !== undefined && m.normalization !== 1) {
            return null;
        }
        return { chunkCount: cc };
    }

    // cb(errorMessageOrNull, manifest). Success is cached; errors never are.
    function withManifest(cb) {
        if (manifest !== null) {
            cb(null, manifest);
            return;
        }
        if (manifestWaiters !== null) {
            manifestWaiters.push(cb);
            return;
        }
        var waiters = [cb];
        manifestWaiters = waiters;
        readFile(root + "manifest.json", function (text) {
            manifestWaiters = null;
            var err = null;
            var m = null;
            if (text === null) {
                err = MSG_NO_MANIFEST;
            } else {
                m = parseManifest(text);
                if (m === null) {
                    err = MSG_BAD_MANIFEST;
                } else {
                    // Cached chunks are only valid for the manifest they were read under.
                    if (cacheSignature !== text) {
                        clearCache();
                        cacheSignature = text;
                    }
                    manifest = m;
                }
            }
            if (err !== null) {
                logMsg(err);
            }
            notifyAll(waiters, err, m);
        });
    }

    // ---- LRU cache of raw chunk strings ----

    function lruUnlink(node) {
        if (node.prev !== null) {
            node.prev.next = node.next;
        } else {
            lruHead = node.next;
        }
        if (node.next !== null) {
            node.next.prev = node.prev;
        } else {
            lruTail = node.prev;
        }
        node.prev = null;
        node.next = null;
    }

    function lruPushFront(node) {
        node.prev = null;
        node.next = lruHead;
        if (lruHead !== null) {
            lruHead.prev = node;
        }
        lruHead = node;
        if (lruTail === null) {
            lruTail = node;
        }
    }

    function cacheRemove(node) {
        lruUnlink(node);
        delete cacheMap[node.index];
        cachedChunks--;
        cachedChars -= node.text.length;
    }

    function cachePut(index, text) {
        var old = cacheMap[index];
        if (old !== undefined) {
            cacheRemove(old);
        }
        // A chunk larger than the whole budget is used once but never cached.
        if (text.length > maxCacheChars) {
            return;
        }
        while (lruTail !== null && cachedChars + text.length > maxCacheChars) {
            cacheRemove(lruTail);
        }
        var node = { index: index, text: text, prev: null, next: null };
        cacheMap[index] = node;
        lruPushFront(node);
        cachedChunks++;
        cachedChars += text.length;
    }

    function cacheDrop(index, text) {
        var node = cacheMap[index];
        if (node !== undefined && node.text === text) {
            cacheRemove(node);
        }
    }

    function clearCache() {
        cacheMap = {};
        lruHead = null;
        lruTail = null;
        cachedChunks = 0;
        cachedChars = 0;
    }

    // ---- chunk loading ----

    function validChunk(text, index) {
        var header = CHUNK_HEADER + hex3(index) + NL;
        if (text.length < header.length + CHUNK_FOOTER.length - 1) {
            return false;
        }
        if (text.substring(0, header.length) !== header) {
            return false;
        }
        return text.substring(text.length - CHUNK_FOOTER.length) === CHUNK_FOOTER;
    }

    function missingChunkMessage(index) {
        return "Dictionary data is incomplete (missing " + chunkFileName(index) + "). Re-copy the dictionary folder.";
    }

    function corruptChunkMessage(index) {
        return "Dictionary data is corrupt (" + chunkFileName(index) + "). Re-copy the dictionary folder.";
    }

    // cb(errorMessageOrNull, chunkText). Cache hits call back synchronously;
    // concurrent requests for the same chunk share one read.
    function getChunk(index, cb) {
        var node = cacheMap[index];
        if (node !== undefined) {
            if (lruHead !== node) {
                lruUnlink(node);
                lruPushFront(node);
            }
            cb(null, node.text);
            return;
        }
        var waiting = inflight[index];
        if (waiting !== undefined) {
            waiting.push(cb);
            return;
        }
        var waiters = [cb];
        inflight[index] = waiters;
        readFile(root + chunkFileName(index), function (text) {
            delete inflight[index];
            var err = null;
            if (text === null) {
                err = missingChunkMessage(index);
            } else if (!validChunk(text, index)) {
                err = corruptChunkMessage(index);
                text = null;
            } else {
                cachePut(index, text);
            }
            if (err !== null) {
                logMsg(err);
            }
            notifyAll(waiters, err, text);
        });
    }

    // Returns the parsed record, null when the key is absent, false when corrupt.
    function findRecord(text, key) {
        var needle = NL + key + TAB;
        var at = text.indexOf(needle);
        if (at < 0) {
            return null;
        }
        var start = at + needle.length;
        var end = text.indexOf(NL, start);
        if (end < 0) {
            return false;
        }
        var rec;
        try {
            rec = JSON.parse(text.substring(start, end));
        } catch (e) {
            return false;
        }
        if (!Array.isArray(rec)) {
            return false;
        }
        for (var i = 0; i < rec.length; i++) {
            var g = rec[i];
            if (!Array.isArray(g) || g.length < 3 || typeof g[0] !== "string" || typeof g[1] !== "string") {
                return false;
            }
            var defs = g[2];
            if (!Array.isArray(defs)) {
                return false;
            }
            for (var k = 0; k < defs.length; k++) {
                if (typeof defs[k] !== "string") {
                    return false;
                }
            }
        }
        return rec;
    }

    // ---- candidates ----

    // Removes a hyphen followed by whitespace that contains a line break, as in
    // dic-(newline)tionary. Returns null when the text has no such break.
    function joinHyphenBreaks(text, keepHyphen) {
        var out = "";
        var changed = false;
        var n = text.length;
        var i = 0;
        while (i < n) {
            var c = text.charAt(i);
            if (JOIN_HYPHENS.indexOf(c) >= 0 && i > 0 && WS.indexOf(text.charAt(i - 1)) < 0) {
                var j = i + 1;
                var lineBreak = false;
                while (j < n && WS.indexOf(text.charAt(j)) >= 0) {
                    if (LINE_BREAKS.indexOf(text.charAt(j)) >= 0) {
                        lineBreak = true;
                    }
                    j++;
                }
                if (lineBreak && j < n) {
                    if (keepHyphen && c !== "\u00ad") {
                        out += "-";
                    }
                    changed = true;
                    i = j;
                    continue;
                }
            }
            out += c;
            i++;
        }
        return changed ? out : null;
    }

    // pos null = any part of speech, otherwise a string of allowed pos letters.
    // Returns the (possibly merged) candidate, or null when the key is unusable.
    function addCandidate(list, key, pos, surface, derived) {
        if (key.length === 0) {
            return null;
        }
        // A derived key that is not canonical (e.g. ends in an apostrophe) cannot exist.
        if (derived && normalizeKey(key) !== key) {
            return null;
        }
        for (var i = 0; i < list.length; i++) {
            var c = list[i];
            if (c.key === key) {
                if (c.pos !== null) {
                    if (pos === null) {
                        c.pos = null;
                    } else if (c.pos.indexOf(pos) < 0) {
                        c.pos = c.pos + pos;
                    }
                }
                return c;
            }
        }
        c = { key: key, pos: pos, surface: surface, derived: derived, chunk: 0, lastResort: false };
        list.push(c);
        return c;
    }

    function isVowelAt(s, i) {
        var c = s.charAt(i);
        if (VOWELS.indexOf(c) < 0) {
            return false;
        }
        // The u of "qu" acts as a consonant.
        return !(c === "u" && i > 0 && s.charAt(i - 1) === "q");
    }

    function isConsonantLetter(c) {
        return c >= "a" && c <= "z" && UNDOUBLED.indexOf(c) < 0;
    }

    // A one-syllable stem ending consonant-vowel-consonant (hop, din). Its -ed/-ing/-er/-est
    // forms double the final consonant (hopped), so "hoped" is never hop + ed.
    function isShortCvc(s) {
        var n = s.length;
        if (n < 2 || !isConsonantLetter(s.charAt(n - 1)) || !isVowelAt(s, n - 2)) {
            return false;
        }
        for (var i = 0; i < n - 2; i++) {
            if (isVowelAt(s, i)) {
                return false;
            }
        }
        return true;
    }

    // An -ing stem that more likely ends the base itself than drops an e from it
    // (singing is sing not singe, dying is die not dye).
    function weakSilentE(stem) {
        var n = stem.length;
        if (n === 0) {
            return true;
        }
        var last = stem.charAt(n - 1);
        return VOWELS.indexOf(last) >= 0 || last === "y" || (n > 1 && last === "g" && stem.charAt(n - 2) === "n");
    }

    function addMorphyCandidates(list, fallback, key, surface) {
        if (key.indexOf(" ") >= 0) {
            return;
        }
        var n = key.length;
        if (n > POSSESSIVE.length && endsWith(key, POSSESSIVE)) {
            addCandidate(list, key.substring(0, n - POSSESSIVE.length), null, surface, true);
        }
        // As in WordNet, nouns ending in "ss" and very short words are not detached.
        var nounOk = n > 2 && !endsWith(key, "ss");
        var i;
        var pos;
        var suffix;
        var stem;
        for (i = 0; i < MORPHY.length; i += 3) {
            pos = MORPHY[i];
            suffix = MORPHY[i + 1];
            if ((pos === "n" && !nounOk) || n <= suffix.length || !endsWith(key, suffix)) {
                continue;
            }
            stem = key.substring(0, n - suffix.length);
            var replacement = MORPHY[i + 2];
            if (replacement === "" && suffix !== "s" && suffix !== "es" && isShortCvc(stem)) {
                // Only a few verbs skip the doubling (bused, busing); adjectives never do.
                if (pos === "v") {
                    addCandidate(fallback, stem, pos, surface, true);
                }
                continue;
            }
            if (suffix === "ing" && replacement === "e" && weakSilentE(stem)) {
                addCandidate(fallback, stem + replacement, pos, surface, true);
            } else {
                addCandidate(list, stem + replacement, pos, surface, true);
            }
        }
        for (i = 0; i < MORPHY_FALLBACK.length; i += 3) {
            pos = MORPHY_FALLBACK[i];
            suffix = MORPHY_FALLBACK[i + 1];
            if ((pos !== "n" || nounOk) && n > suffix.length && endsWith(key, suffix)) {
                addCandidate(fallback, key.substring(0, n - suffix.length) + MORPHY_FALLBACK[i + 2], pos, surface, true);
            }
        }
        for (i = 0; i < MORPHY_LAST_RESORT.length; i += 3) {
            pos = MORPHY_LAST_RESORT[i];
            suffix = MORPHY_LAST_RESORT[i + 1];
            if ((pos !== "n" || nounOk) && n > suffix.length && endsWith(key, suffix)) {
                var c = addCandidate(fallback, key.substring(0, n - suffix.length) + MORPHY_LAST_RESORT[i + 2], pos, surface, true);
                if (c !== null && c.pos === pos) {
                    c.lastResort = true;
                }
            }
        }
        for (i = 0; i < DOUBLING.length; i += 2) {
            suffix = DOUBLING[i + 1];
            if (n < suffix.length + 3 || !endsWith(key, suffix)) {
                continue;
            }
            stem = key.substring(0, n - suffix.length);
            var last = stem.charAt(stem.length - 1);
            if (last === stem.charAt(stem.length - 2) && isConsonantLetter(last) && isVowelAt(stem, stem.length - 3)) {
                addCandidate(fallback, stem.substring(0, stem.length - 1), DOUBLING[i], surface, true);
            }
        }
    }

    function removeLetters(s, drop) {
        var out = "";
        for (var i = 0; i < s.length; i++) {
            if (drop.indexOf(s.charAt(i)) < 0) {
                out += s.charAt(i);
            }
        }
        return out;
    }

    // Fallback candidates never repeat a key and part of speech already tried first.
    function pruneFallback(list, fallback) {
        var kept = [];
        for (var i = 0; i < fallback.length; i++) {
            var f = fallback[i];
            var pos = f.pos;
            for (var k = 0; k < list.length && pos.length > 0; k++) {
                if (list[k].key === f.key) {
                    pos = list[k].pos === null ? "" : removeLetters(pos, list[k].pos);
                }
            }
            if (pos.length > 0) {
                f.pos = pos;
                kept.push(f);
            }
        }
        return kept;
    }

    function buildCandidates(raw, cleaned, key) {
        var list = [];
        var fallback = [];
        var base = cleaned;
        var joinedRaw = joinHyphenBreaks(raw, false);
        if (joinedRaw !== null) {
            var joined = cleanText(joinedRaw);
            var kept = cleanText(joinHyphenBreaks(raw, true));
            addCandidate(list, joined.toLowerCase(), null, joined, false);
            addCandidate(list, kept.toLowerCase(), null, kept, false);
            base = joined;
        }
        addCandidate(list, key, null, cleaned, false);
        addMorphyCandidates(list, fallback, base.toLowerCase(), base);
        return { list: list, fallback: pruneFallback(list, fallback) };
    }

    // ---- formatting ----

    function posLabel(pos) {
        if (pos === "n") {
            return "n.";
        }
        if (pos === "v") {
            return "v.";
        }
        if (pos === "a" || pos === "s") {
            return "adj.";
        }
        if (pos === "r") {
            return "adv.";
        }
        return pos + ".";
    }

    function collectGroups(groups, rec, cand) {
        for (var i = 0; i < rec.length; i++) {
            var g = rec[i];
            var headword = g[0];
            var pos = g[1];
            if (cand.pos !== null) {
                var p = pos === "s" ? "a" : pos;
                if (p.length !== 1 || cand.pos.indexOf(p) < 0) {
                    continue;
                }
            }
            var own = headword.toLowerCase() === cand.key || normalizeKey(headword) === cand.key;
            // A morphy base counts only as a lemma itself, never through its own inflection aliases
            // (founded -> found must not chain on to find).
            if (cand.derived && cand.pos !== null && !own) {
                continue;
            }
            var dup = false;
            for (var k = 0; k < groups.length; k++) {
                if (groups[k].headword === headword && groups[k].pos === pos) {
                    dup = true;
                    break;
                }
            }
            if (dup) {
                continue;
            }
            var lemma = !cand.derived && own;
            groups.push({ headword: headword, pos: pos, defs: g[2], prefix: lemma ? null : cand.surface, surface: cand.surface });
        }
    }

    function trimTail(s) {
        var end = s.length;
        while (end > 0 && TAIL_TRIM.indexOf(s.charAt(end - 1)) >= 0) {
            end--;
        }
        return s.substring(0, end);
    }

    function isSenseNumber(s) {
        if (s.length < 2 || s.charAt(s.length - 1) !== ".") {
            return false;
        }
        for (var i = 0; i < s.length - 1; i++) {
            var c = s.charCodeAt(i);
            if (c < 48 || c > 57) {
                return false;
            }
        }
        return true;
    }

    function truncate(text) {
        if (text.length <= maxResultChars) {
            return text;
        }
        var limit = maxResultChars - 1;
        var cut = Math.max(text.lastIndexOf(" ", limit), text.lastIndexOf(NL, limit));
        var kept;
        if (cut > 0) {
            kept = text.substring(0, cut);
        } else {
            var hard = limit;
            var code = hard > 0 ? text.charCodeAt(hard - 1) : 0;
            if (code >= 55296 && code <= 56319) {
                hard--;
            }
            kept = text.substring(0, hard);
        }
        kept = trimTail(kept);
        // Do not end on a dangling sense number such as 2.
        var sp = Math.max(kept.lastIndexOf(" "), kept.lastIndexOf(NL));
        if (sp >= 0 && isSenseNumber(kept.substring(sp + 1))) {
            kept = trimTail(kept.substring(0, sp));
        }
        return kept + ELLIPSIS;
    }

    function formatGroups(groups) {
        // Groups whose headword exactly matches the selection go first (stable).
        var ordered = [];
        var rest = [];
        var i;
        for (i = 0; i < groups.length; i++) {
            if (groups[i].headword === groups[i].surface) {
                ordered.push(groups[i]);
            } else {
                rest.push(groups[i]);
            }
        }
        ordered = ordered.concat(rest);
        var lines = [];
        for (i = 0; i < ordered.length && i < maxGroups; i++) {
            var g = ordered[i];
            var line = (g.prefix !== null ? g.prefix + ARROW : "") + g.headword + " (" + posLabel(g.pos) + ")";
            var defs = g.defs;
            for (var k = 0; k < defs.length && k < maxSensesPerGroup; k++) {
                line += " " + (k + 1) + ". " + defs[k];
            }
            lines.push(line);
        }
        return truncate(lines.join(NL));
    }

    // ---- lookup ----

    function isStale(job) {
        return job.done || job.gen !== generation || (latestOnly && job.id !== lookupSeq);
    }

    function finish(job, status, text, key) {
        if (isStale(job)) {
            job.done = true;
            return;
        }
        job.done = true;
        var cb = job.callback;
        job.callback = null;
        if (typeof cb === "function") {
            cb({ status: status, text: text, key: key });
        }
    }

    // Adds the groups of every candidate to groups; returns an error message or null.
    function gather(cands, texts, errors, groups) {
        var i;
        var c;
        for (i = 0; i < cands.length; i++) {
            c = cands[i];
            if (errors[c.chunk] !== undefined) {
                return errors[c.chunk];
            }
        }
        for (i = 0; i < cands.length; i++) {
            c = cands[i];
            var text = texts[c.chunk];
            var rec = findRecord(text, c.key);
            if (rec === false) {
                cacheDrop(c.chunk, text);
                logMsg(corruptChunkMessage(c.chunk));
                return corruptChunkMessage(c.chunk);
            }
            if (rec !== null) {
                collectGroups(groups, rec, c);
            }
        }
        return null;
    }

    function report(job, groups, cleaned, key) {
        if (groups.length === 0) {
            finish(job, "not_found", "No definition found for \u0022" + cleaned + "\u0022.", key);
            return;
        }
        finish(job, "found", formatGroups(groups), key);
    }

    // Fallback candidates restricted to the parts of speech no group has covered yet.
    function neededFallback(fallback, groups) {
        var found = "";
        var i;
        for (i = 0; i < groups.length; i++) {
            var p = groups[i].pos === "s" ? "a" : groups[i].pos;
            if (found.indexOf(p) < 0) {
                found += p;
            }
        }
        var out = [];
        for (i = 0; i < fallback.length; i++) {
            var f = fallback[i];
            if (f.lastResort && groups.length > 0) {
                continue;
            }
            var pos = removeLetters(f.pos, found);
            if (pos.length > 0) {
                out.push({ key: f.key, pos: pos, surface: f.surface, derived: true, chunk: 0 });
            }
        }
        return out;
    }

    function assemble(job, m, cands, texts, errors, cleaned, key) {
        if (isStale(job)) {
            job.done = true;
            return;
        }
        var groups = [];
        var err = gather(cands.list, texts, errors, groups);
        if (err !== null) {
            finish(job, "error", err, key);
            return;
        }
        var extra = neededFallback(cands.fallback, groups);
        if (extra.length === 0) {
            report(job, groups, cleaned, key);
            return;
        }
        // Second phase: only now read the chunks of the spelling-change fallbacks.
        loadChunks(extra, m, function (texts2, errors2) {
            if (isStale(job)) {
                job.done = true;
                return;
            }
            var err2 = gather(extra, texts2, errors2, groups);
            if (err2 !== null) {
                finish(job, "error", err2, key);
                return;
            }
            report(job, groups, cleaned, key);
        });
    }

    function loadChunks(cands, m, done) {
        var texts = {};
        var errors = {};
        var requested = {};
        // Starts at 1 so synchronous chunk callbacks cannot finish early.
        var remaining = 1;
        function arrived(index) {
            return function (err, text) {
                if (err !== null) {
                    errors[index] = err;
                } else {
                    texts[index] = text;
                }
                remaining--;
                if (remaining === 0) {
                    done(texts, errors);
                }
            };
        }
        for (var i = 0; i < cands.length; i++) {
            var c = cands[i];
            c.chunk = chunkIndex(c.key, m.chunkCount);
            if (requested[c.chunk] !== true) {
                requested[c.chunk] = true;
                remaining++;
                getChunk(c.chunk, arrived(c.chunk));
            }
        }
        remaining--;
        if (remaining === 0) {
            done(texts, errors);
        }
    }

    function lookup(text, callback) {
        lookupSeq++;
        var job = { id: lookupSeq, gen: generation, callback: callback, done: false };
        var raw = typeof text === "string" ? text : "";
        if (raw.length > MAX_RAW_SELECTION) {
            finish(job, "not_found", MSG_TOO_LONG, "");
            return;
        }
        var cleaned = cleanText(raw);
        var key = cleaned.toLowerCase();
        var words = 1;
        for (var i = 0; i < cleaned.length; i++) {
            if (cleaned.charAt(i) === " ") {
                words++;
            }
        }
        if (cleaned.length === 0 || cleaned.length > MAX_SELECTION_CHARS || words > MAX_SELECTION_WORDS) {
            finish(job, "not_found", MSG_TOO_LONG, key);
            return;
        }
        var cands = buildCandidates(raw, cleaned, key);
        withManifest(function (err, m) {
            if (isStale(job)) {
                job.done = true;
                return;
            }
            if (err !== null) {
                finish(job, "error", err, key);
                return;
            }
            loadChunks(cands.list, m, function (texts, errors) {
                assemble(job, m, cands, texts, errors, cleaned, key);
            });
        });
    }

    function reset() {
        generation++;
        manifest = null;
        manifestWaiters = null;
        inflight = {};
        pendingReads = 0;
    }

    function stats() {
        return { cachedChunks: cachedChunks, cachedChars: cachedChars, pending: pendingReads };
    }

    return {
        normalizeKey: normalizeKey,
        hashKey: hashKey,
        chunkIndex: chunkIndex,
        chunkFileName: chunkFileName,
        lookup: lookup,
        reset: reset,
        stats: stats
    };
}
// @@ENGINE-END

if (typeof module !== "undefined" && module.exports) {
    module.exports = { rmdCreateDictionary: rmdCreateDictionary };
}
