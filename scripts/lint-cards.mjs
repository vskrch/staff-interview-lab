#!/usr/bin/env node
/**
 * Mechanical card lint (SPEC §10, PLAN T6).
 *
 * Reads content/cards/*.json and content/policy.json, checks the card rules,
 * and runs every probe scenario and hint through the real checkUtterance from
 * lib/interview/policy.ts at each applicable level. Node's type stripping lets
 * us import that module directly; on an older Node we fall back to a small
 * inline port of the same normalize/contains/checkUtterance logic.
 *
 * Usage: node scripts/lint-cards.mjs [content-root]
 * Exit 0: "lint-cards: N cards clean". Exit 1: one line per violation.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const LEVELS = ["senior", "staff"];
const PHASES = [
  "requirements",
  "estimation",
  "api_data",
  "high_level",
  "deep_dive",
  "wrap_up",
];
// SPEC §16.2: hints cover levels 1..3 for each phase before wrap_up.
const HINT_PHASES = PHASES.filter((phase) => phase !== "wrap_up");

const repoRoot = resolve(import.meta.dirname, "..");
const contentRoot = resolve(process.argv[2] ?? join(repoRoot, "content"));

const violations = [];

function fail(lines) {
  for (const line of lines) process.stderr.write(`${line}\n`);
  process.exit(1);
}

const { checkUtterance, contains } = await loadPolicyFns();

async function loadPolicyFns() {
  try {
    return await import(
      new URL("../lib/interview/policy.ts", import.meta.url).href
    );
  } catch (error) {
    process.stderr.write(
      `lint-cards: policy.ts import failed (${error.code ?? error.message}); using inline port\n`,
    );
    return inlinePolicy();
  }
}

/** Mirror of lib/interview/policy.ts for Node versions without type stripping. */
function inlinePolicy() {
  const normalize = (text) =>
    text
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  const contains = (haystack, phrase) => {
    const needle = normalize(phrase);
    return needle !== "" && ` ${normalize(haystack)} `.includes(` ${needle} `);
  };
  const numbersIn = (text) => text.match(/\p{Nd}+/gu) ?? [];
  function checkUtterance(input, policy) {
    const { action, text, numberSources, candidateTexts, leakPhrases } = input;
    if (action === "wait") {
      return text.trim() ? ["wait_with_text"] : [];
    }
    const normalized = normalize(text);
    if (!normalized) return ["empty_text"];

    const reasons = new Set();
    if (text.split("?").length - 1 > policy.maxQuestionMarks) {
      reasons.add("multiple_questions");
    }
    if (normalized.split(" ").length > policy.maxWords) {
      reasons.add("too_long");
    }
    for (const phrase of leakPhrases) {
      if (
        contains(text, phrase) &&
        !candidateTexts.some((said) => contains(said, phrase))
      ) {
        reasons.add(`leak:${normalize(phrase)}`);
      }
    }
    if (policy.proposalPhrases.some((phrase) => contains(text, phrase))) {
      reasons.add("proposal");
    }
    if (policy.praisePhrases.some((phrase) => contains(text, phrase))) {
      reasons.add("praise");
    }

    const allowed = new Set(
      numbersIn(normalize([...numberSources, ...candidateTexts].join(" "))),
    );
    for (const number of numbersIn(normalize(text))) {
      if (!allowed.has(number)) reasons.add(`ungrounded_number:${number}`);
    }
    return [...reasons].sort();
  }
  return { checkUtterance, contains };
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

let policy;
try {
  policy = readJson(join(contentRoot, "policy.json"));
} catch (error) {
  fail([`policy.json: ${error.message}`]);
}
for (const key of [
  "maxQuestionMarks",
  "maxWords",
  "proposalPhrases",
  "praisePhrases",
]) {
  if (policy[key] === undefined) {
    fail([`policy.json: missing checkUtterance knob "${key}"`]);
  }
}

let cardFiles;
try {
  cardFiles = readdirSync(join(contentRoot, "cards"))
    .filter((file) => file.endsWith(".json"))
    .sort();
} catch (error) {
  fail([`cards: cannot read card directory: ${error.message}`]);
}
if (cardFiles.length === 0) fail(["cards: no card JSON files"]);

const seenIds = new Set();

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim() !== "";
}

function levelAllowed(levels, level) {
  return !Array.isArray(levels) || levels.includes(level);
}

function checkLevelList(rel, add, levels, allowedLevels, label) {
  if (!Array.isArray(levels)) {
    add(`${label} levels must be an array`);
    return;
  }
  if (levels.length === 0) add(`${label} levels must not be empty`);
  if (new Set(levels).size !== levels.length) {
    add(`${label} levels must not contain duplicates`);
  }
  for (const level of levels) {
    if (!LEVELS.includes(level)) {
      add(`${label} has unknown level ${JSON.stringify(level)}`);
    } else if (Array.isArray(allowedLevels) && !allowedLevels.includes(level)) {
      add(`${label} level ${JSON.stringify(level)} is not a card level`);
    }
  }
}

function checkUtteranceAt(rel, add, label, action, text, level, card) {
  const numberSources = [];
  for (const constraint of card.constraints) {
    if (
      isObject(constraint) &&
      isNonEmptyString(constraint.text) &&
      levelAllowed(constraint.levels, level)
    ) {
      numberSources.push(constraint.text);
    }
  }
  for (const probe of card.probes) {
    if (
      isObject(probe) &&
      isNonEmptyString(probe.scenario) &&
      levelAllowed(probe.levels, level)
    ) {
      numberSources.push(probe.scenario);
    }
  }
  const leakPhrases = card.leakPhrases.filter(
    (phrase) => typeof phrase === "string",
  );
  const reasons = checkUtterance(
    {
      action,
      text,
      numberSources,
      candidateTexts: [],
      leakPhrases,
    },
    policy,
  );
  for (const reason of reasons) {
    add(`${label} fails checkUtterance at ${level}: ${reason}`);
  }
}

function lintCard(rel, file, card) {
  const add = (message) => violations.push(`${rel}: ${message}`);
  if (!isObject(card)) {
    add("card must be a JSON object");
    return;
  }

  const expectedId = file.replace(/\.json$/, "");
  if (!isNonEmptyString(card.id)) {
    add("id must be a non-empty string");
  } else {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(card.id)) {
      add(
        "id must be kebab-case (lowercase letters, digits and single hyphens)",
      );
    }
    if (card.id !== expectedId) {
      add(
        `id ${JSON.stringify(card.id)} does not match file name ${JSON.stringify(expectedId)}`,
      );
    }
    if (seenIds.has(card.id))
      add(`duplicate card id ${JSON.stringify(card.id)}`);
    else seenIds.add(card.id);
  }

  if (!Number.isInteger(card.version) || card.version <= 0) {
    add("version must be a positive integer");
  }
  if (!isNonEmptyString(card.title)) add("title must be a non-empty string");
  if (!isNonEmptyString(card.prompt)) add("prompt must be a non-empty string");

  const cardLevels = Array.isArray(card.levels) ? card.levels : [];
  checkLevelList(rel, add, card.levels, undefined, "card");

  // Constraints.
  if (!Array.isArray(card.constraints) || card.constraints.length === 0) {
    add("constraints must be a non-empty array");
  } else {
    const ids = new Set();
    for (const constraint of card.constraints) {
      if (!isObject(constraint)) {
        add("constraint must be an object");
        continue;
      }
      if (!isNonEmptyString(constraint.id)) add("constraint is missing its id");
      else if (ids.has(constraint.id)) {
        add(`duplicate constraint id ${JSON.stringify(constraint.id)}`);
      } else ids.add(constraint.id);
      if (!isNonEmptyString(constraint.text)) {
        add(`constraint ${JSON.stringify(constraint.id)} is missing text`);
      }
      if (constraint.levels !== undefined) {
        checkLevelList(
          rel,
          add,
          constraint.levels,
          cardLevels,
          `constraint ${JSON.stringify(constraint.id)}`,
        );
      }
    }
  }

  // Ambiguities.
  if (!Array.isArray(card.ambiguities) || card.ambiguities.length === 0) {
    add("ambiguities must be a non-empty array");
  }

  // Probes.
  if (!Array.isArray(card.probes) || card.probes.length === 0) {
    add("probes must be a non-empty array");
  } else {
    const ids = new Set();
    for (const probe of card.probes) {
      if (!isObject(probe)) {
        add("probe must be an object");
        continue;
      }
      const id = isNonEmptyString(probe.id) ? probe.id : "(missing id)";
      if (!isNonEmptyString(probe.id)) add("probe is missing its id");
      else if (ids.has(probe.id)) {
        add(`duplicate probe id ${JSON.stringify(probe.id)}`);
      } else ids.add(probe.id);
      if (!PHASES.includes(probe.phase)) {
        add(
          `probe ${JSON.stringify(id)} has unknown phase ${JSON.stringify(probe.phase)}`,
        );
      }
      if (!isNonEmptyString(probe.scenario)) {
        add(`probe ${JSON.stringify(id)} is missing a scenario`);
      }
      if (probe.levels !== undefined) {
        checkLevelList(
          rel,
          add,
          probe.levels,
          cardLevels,
          `probe ${JSON.stringify(id)}`,
        );
      }
      if (isNonEmptyString(probe.scenario) && cardLevels.length > 0) {
        const levels = Array.isArray(probe.levels) ? probe.levels : cardLevels;
        for (const level of levels) {
          if (LEVELS.includes(level)) {
            checkUtteranceAt(
              rel,
              add,
              `probe ${JSON.stringify(id)}`,
              "probe",
              probe.scenario,
              level,
              card,
            );
          }
        }
      }
    }
  }

  // Hints. P0 cards have none (hints arrive in P1, SPEC §16.2); when a card
  // declares hints, require every phase before wrap_up at levels 1..3.
  const hasHints = Object.prototype.hasOwnProperty.call(card, "hints");
  if (hasHints) {
    if (!Array.isArray(card.hints)) {
      add("hints must be an array");
    } else {
      const present = new Set();
      for (const hint of card.hints) {
        if (!isObject(hint)) {
          add("hint must be an object");
          continue;
        }
        if (!PHASES.includes(hint.phase)) {
          add(`hint has unknown phase ${JSON.stringify(hint.phase)}`);
        }
        if (!Number.isInteger(hint.level) || hint.level < 1 || hint.level > 3) {
          add(
            `hint ${JSON.stringify(hint.phase)}/${String(hint.level)} must have an integer level 1..3`,
          );
        }
        if (!isNonEmptyString(hint.text)) {
          add(
            `hint ${JSON.stringify(hint.phase)}/${String(hint.level)} has empty text`,
          );
        }
        const key = `${String(hint.phase)}/${String(hint.level)}`;
        if (present.has(key)) add(`duplicate hint for ${key}`);
        else present.add(key);
        if (isNonEmptyString(hint.text) && Number.isInteger(hint.level)) {
          for (const level of cardLevels) {
            if (LEVELS.includes(level)) {
              checkUtteranceAt(
                rel,
                add,
                `hint ${key}`,
                "probe",
                hint.text,
                level,
                card,
              );
            }
          }
        }
      }
      for (const phase of HINT_PHASES) {
        for (const level of [1, 2, 3]) {
          const hint = Array.isArray(card.hints)
            ? card.hints.find(
                (item) =>
                  isObject(item) &&
                  item.phase === phase &&
                  item.level === level &&
                  isNonEmptyString(item.text),
              )
            : undefined;
          if (!hint) add(`missing hint for ${phase}/level ${String(level)}`);
        }
      }
    }
  }

  // Leak phrases.
  if (!Array.isArray(card.leakPhrases) || card.leakPhrases.length === 0) {
    add("leakPhrases must be a non-empty array");
  } else {
    for (const phrase of card.leakPhrases) {
      if (!isNonEmptyString(phrase))
        add("leakPhrases must hold non-empty strings");
    }
    if (isNonEmptyString(card.prompt)) {
      for (const phrase of card.leakPhrases) {
        if (typeof phrase === "string" && contains(card.prompt, phrase)) {
          add(`leak phrase ${JSON.stringify(phrase)} appears in the prompt`);
        }
      }
    }
  }

  // Author notes.
  if (!Object.prototype.hasOwnProperty.call(card, "authorNotes")) {
    add("authorNotes is required");
  } else if (typeof card.authorNotes !== "string") {
    add("authorNotes must be a string");
  }
}

const lintedCards = [];
for (const file of cardFiles) {
  const rel = `cards/${file}`;
  let card;
  try {
    card = readJson(join(contentRoot, "cards", file));
  } catch (error) {
    violations.push(`${rel}: invalid JSON: ${error.message}`);
    continue;
  }
  lintCard(rel, file, card);
  lintedCards.push({ rel, card });
}

// SPEC §16.3: every drill opening must pass checkUtterance against every card
// at each of that card's levels, with the card's numbers as the only sources.
const drill = policy.drill;
if (!isObject(drill) || !isObject(drill.openings)) {
  violations.push("policy.json: drill.openings must be an object");
} else {
  for (const [focus, text] of Object.entries(drill.openings)) {
    if (!isNonEmptyString(text)) {
      violations.push(
        `policy.json: drill opening ${focus} must be a non-empty string`,
      );
      continue;
    }
    for (const { rel, card } of lintedCards) {
      const cardLevels = Array.isArray(card.levels) ? card.levels : [];
      for (const level of cardLevels) {
        if (LEVELS.includes(level)) {
          checkUtteranceAt(
            rel,
            (message) => violations.push(message),
            `drill opening ${focus}`,
            "probe",
            text,
            level,
            card,
          );
        }
      }
    }
  }
}

if (violations.length > 0) {
  fail(violations);
}

process.stdout.write(`lint-cards: ${String(cardFiles.length)} cards clean\n`);
