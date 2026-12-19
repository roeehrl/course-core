export interface SpeechToken {
  kind: "word" | "formula" | "code";
  text: string;
  startMs: number;
  endMs: number;
}

export type SpeechStatus =
  | { status: "unavailable"; grantsCredit: false; marksRead: false }
  | {
      status: "ready";
      grantsCredit: false;
      marksRead: false;
      recordingId: string;
      mimeType: string;
      sha256: string;
      audioUrl: string;
      tokens: SpeechToken[];
    };

export interface SpeechClient {
  status(enrollmentId: string, episodeId: string, blockId: string, signal?: AbortSignal): Promise<SpeechStatus>;
}

/** Same-origin learner speech. The browser never receives a speech key. */
export function createSpeechClient(fetcher: typeof fetch = fetch): SpeechClient {
  return {
    async status(enrollmentId, episodeId, blockId, signal) {
      const query = new URLSearchParams({ episodeId, blockId });
      const response = await fetcher(`/api/enrollments/${encodeURIComponent(enrollmentId)}/speech?${query}`, {
        credentials: "same-origin",
        cache: "no-store",
        ...(signal ? { signal } : {}),
        headers: { Accept: "application/json" },
      });
      if (!response.ok) return { status: "unavailable", grantsCredit: false, marksRead: false };
      const body = (await response.json()) as SpeechStatus;
      const prefix = `/api/enrollments/${encodeURIComponent(enrollmentId)}/speech/`;
      if (body.status !== "ready" || !Array.isArray(body.tokens) || typeof body.audioUrl !== "string" || !body.audioUrl.startsWith(prefix)) {
        return { status: "unavailable", grantsCredit: false, marksRead: false };
      }
      return body;
    },
  };
}
