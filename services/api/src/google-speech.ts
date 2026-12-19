import { createHash } from "node:crypto";

/** Google Cloud Text-to-Speech. The key stays in the request header and is never put in a URL, log or error. */
export const GOOGLE_SPEECH_ORIGIN = "https://texttospeech.googleapis.com";
export const SPEECH_CREDENTIAL = "COURSE_PROVIDER_GOOGLE_CLOUD_SPEECH_API_KEY";
export const SPEECH_SAMPLE_RATE = 24000;
const MAX_SSML_BYTES = 4500;
const CALL_TIMEOUT_MS = 30_000;

export interface SpeechMark {
  name: string;
  timeMs: number;
}
export interface SpeechTake {
  wav: Buffer;
  durationMs: number;
  marks: SpeechMark[];
  sha256: string;
}
export interface SpeechSynthesizer {
  synthesize(input: { key: string; words: readonly string[]; languageCode: string; signal?: AbortSignal }): Promise<SpeechTake>;
}

export class SpeechProviderError extends Error {
  constructor(
    public readonly code: "SPEECH_PROVIDER_REJECTED" | "SPEECH_PROVIDER_UNKNOWN",
    public readonly definite: boolean,
  ) {
    super(code);
  }
}

const xml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");

/** SSML with one mark before each spoken word, so the service can return word times. */
export function ssmlForWords(words: readonly string[]) {
  return `<speak>${words.map((word, index) => `<mark name="w${index}"/>${xml(word)}`).join(" ")}</speak>`;
}

export function wavFromPcm(pcm: Buffer, sampleRate = SPEECH_SAMPLE_RATE) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

export function pcmFromWav(wav: Buffer) {
  if (wav.length < 44 || wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") {
    // Google LINEAR16 payloads are sometimes raw PCM. Accept either.
    return wav;
  }
  return wav.subarray(44);
}

export function durationMsOfPcm(pcm: Buffer, sampleRate = SPEECH_SAMPLE_RATE) {
  return Math.round((pcm.length / 2 / sampleRate) * 1000);
}

export function sha256Of(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

function definiteStatus(status: number) {
  return status === 400 || status === 401 || status === 403 || status === 404 || status === 429;
}

async function synthesizeOnce(
  fetcher: typeof fetch,
  key: string,
  ssml: string,
  languageCode: string,
  signal: AbortSignal,
): Promise<{ pcm: Buffer; marks: SpeechMark[] }> {
  let response: Response;
  try {
    response = await fetcher(`${GOOGLE_SPEECH_ORIGIN}/v1/text:synthesize`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        input: { ssml },
        voice: { languageCode },
        audioConfig: { audioEncoding: "LINEAR16", sampleRateHertz: SPEECH_SAMPLE_RATE },
        enableTimePointing: ["SSML_MARK"],
      }),
      signal,
    });
  } catch {
    throw new SpeechProviderError("SPEECH_PROVIDER_UNKNOWN", false);
  }
  if (!response.ok) {
    throw new SpeechProviderError(definiteStatus(response.status) ? "SPEECH_PROVIDER_REJECTED" : "SPEECH_PROVIDER_UNKNOWN", definiteStatus(response.status));
  }
  let body: { audioContent?: unknown; timepoints?: unknown };
  try {
    body = (await response.json()) as { audioContent?: unknown; timepoints?: unknown };
  } catch {
    throw new SpeechProviderError("SPEECH_PROVIDER_UNKNOWN", false);
  }
  if (typeof body.audioContent !== "string" || !body.audioContent) throw new SpeechProviderError("SPEECH_PROVIDER_UNKNOWN", false);
  const pcm = pcmFromWav(Buffer.from(body.audioContent, "base64"));
  const marks: SpeechMark[] = [];
  if (Array.isArray(body.timepoints)) {
    for (const point of body.timepoints) {
      if (!point || typeof point !== "object") continue;
      const markName = (point as { markName?: unknown }).markName;
      const timeSeconds = (point as { timeSeconds?: unknown }).timeSeconds;
      if (typeof markName === "string" && typeof timeSeconds === "number" && Number.isFinite(timeSeconds)) {
        marks.push({ name: markName, timeMs: Math.max(0, Math.round(timeSeconds * 1000)) });
      }
    }
  }
  return { pcm, marks };
}

/** Splits a long marked script so each request stays under the service SSML limit. */
export function chunkSpokenWords(words: readonly string[]) {
  const chunks: string[][] = [];
  let current: string[] = [];
  for (const word of words) {
    const next = [...current, word];
    if (current.length && Buffer.byteLength(ssmlForWords(next), "utf8") > MAX_SSML_BYTES) {
      chunks.push(current);
      current = [word];
    } else current = next;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

export function googleSpeechSynthesizer(fetcher: typeof fetch = fetch): SpeechSynthesizer {
  return {
    async synthesize({ key, words, languageCode, signal }) {
      const timeout = AbortSignal.timeout(CALL_TIMEOUT_MS);
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const chunks = chunkSpokenWords(words);
      const pcms: Buffer[] = [];
      const marks: SpeechMark[] = [];
      let offsetWords = 0;
      let offsetMs = 0;
      for (const chunk of chunks) {
        const result = await synthesizeOnce(fetcher, key, ssmlForWords(chunk), languageCode, combined);
        for (const mark of result.marks) {
          const index = Number(/^w(\d+)$/.exec(mark.name)?.[1]);
          if (Number.isInteger(index)) marks.push({ name: `w${offsetWords + index}`, timeMs: mark.timeMs + offsetMs });
        }
        pcms.push(result.pcm);
        offsetMs += durationMsOfPcm(result.pcm);
        offsetWords += chunk.length;
      }
      const pcm = Buffer.concat(pcms);
      const wav = wavFromPcm(pcm);
      return { wav, durationMs: durationMsOfPcm(pcm), marks, sha256: sha256Of(wav) };
    },
  };
}

/** A short silent WAV with evenly spaced marks, for tests that must not call a speech service. */
export function silentSpeechTake(words: readonly string[], msPerWord = 400): SpeechTake {
  const durationMs = Math.max(msPerWord, words.length * msPerWord);
  const pcm = Buffer.alloc(Math.round((durationMs / 1000) * SPEECH_SAMPLE_RATE) * 2);
  const wav = wavFromPcm(pcm);
  return {
    wav,
    durationMs,
    marks: words.map((_, index) => ({ name: `w${index}`, timeMs: index * msPerWord })),
    sha256: sha256Of(wav),
  };
}
