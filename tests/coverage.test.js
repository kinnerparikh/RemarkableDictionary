"use strict";
// Word-modification coverage against the generated dictionary/ data: every
// inflection resolves to its base, and known look-alike bases stay out.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { rmdCreateDictionary } = require("../src/dictionary-engine.js");

const DATA = path.join(__dirname, "..", "dictionary");
const skip = fs.existsSync(path.join(DATA, "manifest.json")) ? false : "dictionary/ has not been built";

// [selection, expected "base (pos.)", bases that must not appear]
const CASES = {
    "plural -s/-es": [
        ["boxes", "box (n.)"], ["cats", "cat (n.)"], ["churches", "church (n.)"], ["dishes", "dish (n.)"],
        ["buses", "bus (n.)"], ["glasses", "glass (n.)"], ["buzzes", "buzz (n.)"], ["heroes", "hero (n.)"],
        ["potatoes", "potato (n.)"], ["echoes", "echo (n.)"], ["quizzes", "quiz (n.)"]
    ],
    "possessive 's / s'": [
        ["dog's", "dog (n.)"], ["dog\u2019s", "dog (n.)"], ["dogs'", "dog (n.)"], ["children's", "child (n.)"],
        ["James's", "James (n.)"]
    ],
    "third person -s/-es": [
        ["runs", "run (v.)"], ["watches", "watch (v.)"], ["goes", "go (v.)"], ["fixes", "fix (v.)"],
        ["does", "do (v.)"], ["has", "have (v.)"]
    ],
    "past -ed": [
        ["walked", "walk (v.)"], ["played", "play (v.)"], ["visited", "visit (v.)"], ["fixed", "fix (v.)"]
    ],
    "past participle -en": [
        ["taken", "take (v.)"], ["written", "write (v.)"], ["eaten", "eat (v.)"], ["given", "give (v.)"],
        ["broken", "break (v.)"], ["chosen", "choose (v.)"], ["forgotten", "forget (v.)"], ["stricken", "strike (v.)"],
        ["shorn", "shear (v.)"]
    ],
    "present participle -ing": [
        ["singing", "sing (v.)", ["singe"]], ["walking", "walk (v.)"], ["reading", "read (v.)"],
        ["ringing", "ring (v.)"], ["changing", "change (v.)"]
    ],
    "comparative -er / superlative -est": [
        ["taller", "tall (adj.)"], ["tallest", "tall (adj.)"], ["older", "old (adj.)"], ["greatest", "great (adj.)"],
        ["sooner", "soon (adv.)"], ["soonest", "soon (adv.)"]
    ],
    "doubled final consonant": [
        ["running", "run (v.)"], ["stopped", "stop (v.)"], ["planned", "plan (v.)"], ["hopping", "hop (v.)"],
        ["beginning", "begin (v.)"], ["occurred", "occur (v.)"], ["bigger", "big (adj.)"], ["hottest", "hot (adj.)"],
        ["thinnest", "thin (adj.)"]
    ],
    "y -> i": [
        ["happier", "happy (adj.)"], ["happiest", "happy (adj.)"], ["cries", "cry (v.)"], ["cried", "cry (v.)"],
        ["studies", "study (v.)"], ["studied", "study (v.)"], ["babies", "baby (n.)"], ["earlier", "early (adv.)"],
        ["funnier", "funny (adj.)"]
    ],
    "dropped silent e": [
        ["making", "make (v.)"], ["hoped", "hope (v.)", ["hop"]], ["hoping", "hope (v.)", ["hop"]],
        ["dined", "dine (v.)", ["din"]], ["hated", "hate (v.)", ["hat"]], ["taped", "tape (v.)", ["tap"]],
        ["closer", "close (adj.)"], ["largest", "large (adj.)"]
    ],
    "f / fe -> v": [
        ["knives", "knife (n.)"], ["wolves", "wolf (n.)"], ["leaves", "leaf (n.)"], ["lives", "life (n.)"],
        ["halves", "half (n.)"], ["shelves", "shelf (n.)"], ["wives", "wife (n.)"], ["hooves", "hoof (n.)"],
        ["believes", "believe (v.)", ["belief"]], ["proves", "prove (v.)", ["prof"]]
    ],
    "added k after c": [
        ["panicked", "panic (v.)"], ["picnicking", "picnic (v.)"], ["mimicked", "mimic (v.)"],
        ["trafficking", "traffic (v.)"], ["frolicked", "frolic (v.)"]
    ],
    "ie -> y before -ing": [
        ["lying", "lie (v.)"], ["dying", "die (v.)", ["dye"]], ["tying", "tie (v.)"], ["vying", "vie (v.)"],
        ["dyeing", "dye (v.)"]
    ],
    "irregular verbs": [
        ["went", "go (v.)"], ["was", "be (v.)"], ["were", "be (v.)"], ["thought", "think (v.)"], ["ran", "run (v.)"],
        ["ate", "eat (v.)"], ["bought", "buy (v.)"], ["caught", "catch (v.)"], ["sang", "sing (v.)"], ["sung", "sing (v.)"],
        ["swam", "swim (v.)"], ["flew", "fly (v.)"], ["drove", "drive (v.)"], ["left", "leave (v.)"], ["felt", "feel (v.)"],
        ["brought", "bring (v.)"], ["overate", "overeat (v.)"]
    ],
    "irregular plurals": [
        ["mice", "mouse (n.)"], ["children", "child (n.)"], ["feet", "foot (n.)"], ["teeth", "tooth (n.)"],
        ["men", "man (n.)"], ["women", "woman (n.)"], ["geese", "goose (n.)"], ["oxen", "ox (n.)"],
        ["people", "person (n.)"], ["dice", "die (n.)"], ["firemen", "fireman (n.)"]
    ],
    "borrowed plurals": [
        ["criteria", "criterion (n.)"], ["cacti", "cactus (n.)"], ["phenomena", "phenomenon (n.)"],
        ["fungi", "fungus (n.)"], ["nuclei", "nucleus (n.)"], ["analyses", "analysis (n.)"], ["crises", "crisis (n.)"],
        ["theses", "thesis (n.)"], ["indices", "index (n.)"], ["matrices", "matrix (n.)"], ["larvae", "larva (n.)"],
        ["algae", "alga (n.)"], ["bacteria", "bacterium (n.)"], ["curricula", "curriculum (n.)"], ["data", "datum (n.)"]
    ],
    "irregular comparatives": [
        ["better", "good (adj.)"], ["best", "good (adj.)"], ["worse", "bad (adj.)"], ["worst", "bad (adj.)"],
        ["further", "far (adj.)"], ["farthest", "far (adj.)"], ["elder", "old (adj.)"], ["more", "much (adj.)"],
        ["less", "little (adj.)"]
    ]
};

function lookupAll(engine, word) {
    let result = null;
    engine.lookup(word, (r) => {
        result = r;
    });
    assert.ok(result !== null, "synchronous reader must call back: " + word);
    if (result.status !== "found") {
        return [];
    }
    return result.text.split("\n").map((line) => {
        const arrow = line.indexOf("\u2192 ");
        const s = arrow >= 0 ? line.slice(arrow + 2) : line;
        return s.slice(0, s.indexOf(")") + 1);
    });
}

test("word modifications resolve to their base word", { skip }, () => {
    const engine = rmdCreateDictionary({
        root: DATA.split(path.sep).join("/") + "/",
        readText(url, done) {
            let text = null;
            try {
                text = fs.readFileSync(url, "utf8");
            } catch (e) {
                text = null;
            }
            done(text);
        },
        maxGroups: 50,
        maxResultChars: 100000
    });
    const failures = [];
    for (const category of Object.keys(CASES)) {
        for (const [word, want, unwanted] of CASES[category]) {
            const heads = lookupAll(engine, word);
            const bad = (unwanted || []).filter((u) => heads.some((h) => h.startsWith(u + " (")));
            if (!heads.includes(want) || bad.length > 0) {
                failures.push(category + ": " + word + " -> " + (heads.join(" | ") || "not found") +
                    " (want " + want + (bad.length ? ", unwanted " + bad.join(",") : "") + ")");
            }
        }
    }
    assert.deepEqual(failures, []);
});
