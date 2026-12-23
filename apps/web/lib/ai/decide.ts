import { z } from "zod";
import { decisionModel, isAiConfigured, postOpenRouter } from "./openrouter";

const NONE = "none";

/** Confidence needed to act without asking. Re-check this when the model changes. */
export const DECISION_THRESHOLD = 0.8;

export type ChoiceQuestion = {
  instructions: string;
  /** Option key to description. Use generated keys, never raw names. */
  options: Record<string, string>;
};

const DecisionsResponse = z.object({ answers: z.record(z.string(), z.unknown()) });
const ChoiceAnswer = z.object({
  type: z.literal("choice"),
  choice: z.string(),
  probabilities: z.record(z.string(), z.number()).optional(),
  confidence: z.number().optional(),
});

/**
 * Ask Jev to choose between options. An answer is null when it is unsure,
 * declines, or the request fails, so callers always fall back to asking.
 */
export async function decide(
  state: unknown,
  questions: Record<string, ChoiceQuestion>
): Promise<Record<string, string | null>> {
  const ids = Object.keys(questions);
  const unsure = Object.fromEntries(ids.map((id) => [id, null]));
  if (!isAiConfigured() || ids.length === 0) return unsure;

  try {
    const payload = await postOpenRouter("decisions", {
      model: decisionModel(),
      state,
      questions: Object.fromEntries(ids.map((id) => [id, {
        type: "choice",
        instructions: questions[id].instructions,
        criteria: { ...questions[id].options, [NONE]: "None of the other options clearly fits." },
      }])),
    }, { timeoutMs: 20_000 });
    const { answers } = DecisionsResponse.parse(payload);

    return Object.fromEntries(ids.map((id) => {
      const parsed = ChoiceAnswer.safeParse(answers[id]);
      if (!parsed.success || !Object.hasOwn(questions[id].options, parsed.data.choice)) return [id, null];
      const { choice, probabilities, confidence } = parsed.data;
      return [id, (probabilities?.[choice] ?? confidence ?? 0) >= DECISION_THRESHOLD ? choice : null];
    }));
  } catch (error) {
    console.error("Decision request failed:", error instanceof Error ? error.message : "unknown error");
    return unsure;
  }
}
