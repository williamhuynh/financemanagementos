import { z } from "zod";
import { extractModel, extractProvider, postOpenRouter } from "./openrouter";

const ChatResponse = z.object({
  choices: z.array(z.object({
    finish_reason: z.string().nullish(),
    message: z.object({ content: z.string().nullish() }),
  })).min(1),
});

type Prompt = {
  system: string; user: string; temperature?: number; timeoutMs?: number;
  /** A picture to read, as a data URL. */
  image?: string;
};

async function chat(prompt: Prompt, extra: Record<string, unknown> = {}): Promise<string> {
  const payload = await postOpenRouter("chat/completions", {
    model: extractModel(),
    temperature: prompt.temperature ?? 0,
    reasoning: { effort: "none" },
    messages: [
      { role: "system", content: prompt.system },
      {
        role: "user",
        content: prompt.image
          ? [{ type: "text", text: prompt.user }, { type: "image_url", image_url: { url: prompt.image } }]
          : prompt.user,
      },
    ],
    ...extra,
  }, {
    provider: { only: [extractProvider()], require_parameters: true },
    timeoutMs: prompt.timeoutMs,
  });
  const choice = ChatResponse.parse(payload).choices[0];
  // A cut-off list of transactions looks complete, so refuse it.
  if (choice.finish_reason === "length") throw new Error("OpenRouter response was cut off.");
  return choice.message.content ?? "";
}

/** Free-text answer, for callers that do their own lenient parsing. */
export const askText = (prompt: Prompt) => chat(prompt);

/** Answer checked against a schema. Throws rather than returning a partial result. */
export async function askStructured<T>(schema: z.ZodType<T>, name: string, prompt: Prompt): Promise<T> {
  const { $schema: _dialect, ...jsonSchema } = z.toJSONSchema(schema);
  const content = await chat(prompt, {
    response_format: { type: "json_schema", json_schema: { name, strict: true, schema: jsonSchema } },
  });
  return schema.parse(JSON.parse(content));
}
