import { describe, expect, it } from "vitest";
import { displayTokens, lessonSpeechScript } from "../src/lesson-speech-script.js";
import { googleSpeechSynthesizer, ssmlForWords } from "../src/google-speech.js";

describe("lesson speech script", () => {
  it("reads prose as prose, formulas with the screen-reader form, and announces code", () => {
    const script = lessonSpeechScript("Compare $x^2$ with the value.\n\n```python\nprint(total)\n```\n", "en");
    expect(script.script).toContain("Compare");
    expect(script.script).toContain("x squared");
    expect(script.script).toContain("Code example.");
    expect(script.script).not.toContain("print");
    expect(script.script).not.toContain("x^2");
    expect(displayTokens("Compare $x^2$ with the value.\n\n```python\nprint(total)\n```\n").map((token) => token.kind)).toEqual([
      "word", "formula", "word", "word", "word", "code",
    ]);
    expect(displayTokens("The loss is $x^2$. Next.").map((token) => token.text)).toEqual([
      "The", "loss", "is", "x^2", "Next.",
    ]);
  });

  it("reads a table row by row", () => {
    const script = lessonSpeechScript("| Item | Value |\n| --- | --- |\n| low | 2 |\n", "en");
    expect(script.script).toMatch(/^Table\. Row 1\./);
    expect(script.script).toContain("Row 2.");
    expect(script.script).toContain("low");
  });
});

describe("google speech request", () => {
  it("sends the key in a header, never in the URL, and keeps it out of failures", async () => {
    const calls: { url: string; key: string | null }[] = [];
    const speech = googleSpeechSynthesizer(async (url, init) => {
      const headers = new Headers(init?.headers);
      calls.push({ url: String(url), key: headers.get("x-goog-api-key") });
      return new Response("no", { status: 403 });
    });
    await expect(speech.synthesize({ key: "speech-test-key-not-real", words: ["Hello"], languageCode: "en-US" })).rejects.toMatchObject({
      code: "SPEECH_PROVIDER_REJECTED",
      definite: true,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://texttospeech.googleapis.com/v1/text:synthesize");
    expect(calls[0]!.url).not.toContain("speech-test-key-not-real");
    expect(calls[0]!.key).toBe("speech-test-key-not-real");
    expect(ssmlForWords(["a < b"])).toContain("a &lt; b");
  });
});
