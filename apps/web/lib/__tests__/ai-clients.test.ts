import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { decide } from "../ai/decide";
import { askStructured } from "../ai/extract";

const fetchMock = vi.fn();
const reply = (body: unknown, status = 200) =>
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));
const sent = () => {
  const [url, init] = fetchMock.mock.calls[0];
  return { url, body: JSON.parse(init.body) };
};

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("OPENROUTER_API_KEY", "test-key");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("askStructured", () => {
  const schema = z.object({ total: z.number() });
  const ask = () => askStructured(schema, "total", { system: "s", user: "u" });
  const chat = (content: string, finish_reason = "stop") => ({ choices: [{ finish_reason, message: { content } }] });

  it("sends a picture with the same privacy rules", async () => {
    reply(chat('{"total":3}'));
    await askStructured(schema, "total", { system: "s", user: "u", image: "data:image/png;base64,AA" });
    expect(sent().body.messages[1].content[1]).toEqual({ type: "image_url", image_url: { url: "data:image/png;base64,AA" } });
    expect(sent().body.provider).toMatchObject({ only: ["fireworks"], zdr: true, data_collection: "deny" });
  });

  it("pins one zero-retention provider and returns the checked answer", async () => {
    reply(chat('{"total":3}'));
    await expect(ask()).resolves.toEqual({ total: 3 });
    expect(sent().url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(sent().body.model).toBe("deepseek/deepseek-v4.1-flash-1214");
    expect(sent().body.provider).toEqual({
      only: ["fireworks"], require_parameters: true, zdr: true, data_collection: "deny",
    });
    expect(sent().body.response_format.json_schema.schema.additionalProperties).toBe(false);
  });

  it.each([
    ["the wrong shape", chat('{"total":"3"}')],
    ["text that is not JSON", chat("three")],
    ["a cut-off answer", chat('{"total":3}', "length")],
    ["no answer", { choices: [] }],
  ])("rejects %s", async (_name, body) => {
    reply(body);
    await expect(ask()).rejects.toThrow();
  });

  it("reports an API failure", async () => {
    reply({ error: { message: "no endpoint" } }, 404);
    await expect(ask()).rejects.toThrow("404 — no endpoint");
  });
});

describe("decide", () => {
  const ask = () => decide("state", { q: { instructions: "Which?", options: { a0: "One", a1: "Two" } } });
  const answer = (value: unknown) => ({ answers: { q: value } });

  it("uses the Decisions API with zero retention and a way to decline", async () => {
    reply(answer({ type: "choice", choice: "a1", probabilities: { a1: 0.95 } }));
    await expect(ask()).resolves.toEqual({ q: "a1" });
    expect(sent().url).toBe("https://openrouter.ai/api/v1/decisions");
    expect(sent().body.model).toBe("~typesafe/jev-latest");
    expect(sent().body.provider).toEqual({ zdr: true, data_collection: "deny" });
    expect(Object.keys(sent().body.questions.q.criteria)).toEqual(["a0", "a1", "none"]);
  });

  it.each([
    ["a low probability", answer({ type: "choice", choice: "a1", probabilities: { a1: 0.6 }, confidence: 0.99 })],
    ["no probability", answer({ type: "choice", choice: "a1" })],
    ["none of the options", answer({ type: "choice", choice: "none", probabilities: { none: 1 } })],
    ["an unknown option", answer({ type: "choice", choice: "toString", probabilities: { toString: 1 } })],
    ["a refusal", answer({ type: "refusal" })],
    ["a missing answer", { answers: {} }],
    ["a malformed response", { nope: true }],
  ])("is unsure on %s", async (_name, body) => {
    reply(body);
    await expect(ask()).resolves.toEqual({ q: null });
  });

  it("is unsure when the request fails or no key is set", async () => {
    reply({}, 500);
    await expect(ask()).resolves.toEqual({ q: null });
    vi.stubEnv("OPENROUTER_API_KEY", "");
    fetchMock.mockClear();
    await expect(ask()).resolves.toEqual({ q: null });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
