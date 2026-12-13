/**
 * JSON schema for one TurnDecision (SPEC §6.3), used as the structured-output
 * schema. Strict mode requires every property listed in `required`, so the two
 * optional fields are nullable here; the engine strips nulls before validation
 * and the SPEC rules are enforced by `validateDecision`, not the schema.
 */
import { PHASES } from "./types";

export const DECISION_SCHEMA_NAME = "turn_decision";

const RATIONALES = [
  "requirement_gap",
  "ambiguity",
  "capacity",
  "api_contract",
  "data_model",
  "consistency",
  "failure_mode",
  "overload",
  "isolation",
  "security",
  "operations",
  "cost",
  "migration",
  "contradiction",
  "overclaim",
  "self_correction",
  "answer_constraint",
  "time_management",
  "silence_checkin",
] as const;

export const DECISION_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: [
    "action",
    "utterance",
    "revealConstraintIds",
    "phase",
    "evidenceEventIds",
    "rationaleCode",
    "ledger",
  ],
  properties: {
    action: {
      type: "string",
      enum: ["wait", "answer", "clarify", "probe", "transition"],
    },
    utterance: { type: "string" },
    revealConstraintIds: { type: "array", items: { type: "string" } },
    phase: {
      anyOf: [{ type: "string", enum: [...PHASES] }, { type: "null" }],
    },
    evidenceEventIds: { type: "array", items: { type: "string" } },
    rationaleCode: { type: "string", enum: [...RATIONALES] },
    ledger: {
      anyOf: [
        {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["op", "text", "eventIds"],
            properties: {
              op: {
                type: "string",
                enum: ["assume", "retract", "contradiction", "repair"],
              },
              text: { type: "string" },
              eventIds: { type: "array", items: { type: "string" } },
            },
          },
        },
        { type: "null" },
      ],
    },
  },
};
