import { z } from "zod";

const recording = z.object({
  id: z.string().uuid(),
  episodeId: z.string(),
  blockId: z.string(),
  state: z.string(),
  sha256: z.string().nullable(),
  spokenScript: z.string(),
  characterCount: z.number(),
  estimateMicroUsd: z.number(),
  failureCode: z.string().nullable(),
  audioUrl: z.string(),
  createdAt: z.string().optional(),
  reviewedAt: z.string().nullable().optional(),
});

export const speechLibrarySchema = z.object({
  releaseId: z.string().uuid(),
  courseDigest: z.string(),
  credentialConfigured: z.boolean(),
  price: z
    .object({
      microUsdPerMillionCharacters: z.number(),
      revision: z.number(),
    })
    .nullable(),
  budget: z
    .object({ limitMicroUsd: z.number(), usedMicroUsd: z.number() })
    .nullable(),
  parts: z.array(
    z.object({
      episodeId: z.string(),
      blockId: z.string(),
      characters: z.number(),
      estimateMicroUsd: z.number().nullable(),
    }),
  ),
  recordings: z.array(recording),
});
export type SpeechLibrary = z.infer<typeof speechLibrarySchema>;

export const speechGenerateSchema = recording.pick({
  id: true,
  episodeId: true,
  blockId: true,
  state: true,
  sha256: true,
  spokenScript: true,
  characterCount: true,
  estimateMicroUsd: true,
  failureCode: true,
  audioUrl: true,
});

export const speechReviewSchema = z.object({
  id: z.string().uuid(),
  state: z.string(),
  sha256: z.string(),
});

export const speechPriceSchema = z.object({
  revision: z.number(),
  microUsdPerMillionCharacters: z.number(),
});

export interface SpeechAdminPort {
  library(releaseId: string, signal?: AbortSignal): Promise<SpeechLibrary>;
  generate(
    releaseId: string,
    input: { episodeId: string; blockId: string; idempotencyKey: string },
  ): Promise<z.infer<typeof speechGenerateSchema>>;
  review(
    recordingId: string,
    input: {
      decision: "approved" | "rejected";
      assetSha256: string;
      rationale: string;
      findings: { equations: boolean; code: boolean; names: boolean };
      idempotencyKey: string;
    },
  ): Promise<z.infer<typeof speechReviewSchema>>;
  setPrice(
    workspaceId: string,
    input: {
      expectedRevision: number;
      idempotencyKey: string;
      microUsdPerMillionCharacters: number;
    },
  ): Promise<z.infer<typeof speechPriceSchema>>;
}
