import { useState } from "react";
import type { SpeechAdminPort, SpeechLibrary } from "../domain/speech";
import { useRemote } from "../hooks/useAdmin";
import { Button, Card, Field, Notice } from "../components/ui";
import { randomId } from "../domain/webCrypto";
import { useT } from "../i18n";

/** Staff generate and review lesson recordings. Learners hear only an approved take. */
export function LessonSpeechCard({
  port,
  releaseId,
  workspaceId,
  onOpenAiServices,
}: {
  port: SpeechAdminPort;
  releaseId: string;
  workspaceId?: string;
  onOpenAiServices?: () => void;
}) {
  const t = useT();
  const library = useRemote(
    (signal) => port.library(releaseId, signal),
    [port, releaseId],
  );
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string>();
  const [price, setPrice] = useState("");
  const [review, setReview] = useState<
    Record<
      string,
      { equations: boolean; code: boolean; names: boolean; rationale: string }
    >
  >({});

  if (library.loading && !library.data)
    return (
      <Card title={t("lessonSpeechCard.title")}>
        {t("lessonSpeechCard.loading")}
      </Card>
    );
  if (library.error || !library.data)
    return <Notice tone="red">{t("lessonSpeechCard.loadFailed")}</Notice>;
  const data = library.data;

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setNote(undefined);
    try {
      await action();
      library.reload();
    } catch {
      setNote(t("lessonSpeechCard.actionFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={t("lessonSpeechCard.title")}>
      <p>{t("lessonSpeechCard.intro")}</p>
      {!data.credentialConfigured && (
        <Notice tone="gold">
          {t("lessonSpeechCard.keyMissing")}{" "}
          {onOpenAiServices && (
            <button
              type="button"
              className="button quiet"
              onClick={onOpenAiServices}
            >
              {t("lessonSpeechCard.openAiServices")}
            </button>
          )}
        </Notice>
      )}
      {workspaceId && (
        <Field
          htmlFor="speech-price"
          label={t("lessonSpeechCard.price")}
          hint={t("lessonSpeechCard.priceHint")}
        >
          <input
            id="speech-price"
            inputMode="numeric"
            value={
              price || String(data.price?.microUsdPerMillionCharacters ?? "")
            }
            onChange={(event) => setPrice(event.target.value)}
          />
        </Field>
      )}
      {workspaceId && (
        <Button
          disabled={
            busy || !Number(price || data.price?.microUsdPerMillionCharacters)
          }
          onClick={() =>
            void run(() =>
              port.setPrice(workspaceId, {
                expectedRevision: data.price?.revision ?? 0,
                idempotencyKey: randomId(),
                microUsdPerMillionCharacters: Number(
                  price || data.price?.microUsdPerMillionCharacters,
                ),
              }),
            )
          }
        >
          {t("lessonSpeechCard.savePrice")}
        </Button>
      )}
      {note && <Notice tone="red">{note}</Notice>}
      <ul className="speech-parts">
        {data.parts.map((part) => {
          const current = latest(data, part.episodeId, part.blockId);
          return (
            <li key={`${part.episodeId}/${part.blockId}`}>
              <p>
                {t("lessonSpeechCard.part", {
                  episode: part.episodeId,
                  block: part.blockId,
                  characters: part.characters,
                })}
                {part.estimateMicroUsd !== null
                  ? ` · ${t("lessonSpeechCard.estimate", { amount: part.estimateMicroUsd })}`
                  : ""}
              </p>
              {current && (
                <p>{t("lessonSpeechCard.state", { state: current.state })}</p>
              )}
              {current?.spokenScript && <p lang="en">{current.spokenScript}</p>}
              {current?.audioUrl && current.sha256 && (
                <audio controls preload="none" src={current.audioUrl}>
                  {t("lessonSpeechCard.preview")}
                </audio>
              )}
              <Button
                disabled={busy || !data.credentialConfigured || !data.price}
                onClick={() =>
                  void run(() =>
                    port.generate(releaseId, {
                      episodeId: part.episodeId,
                      blockId: part.blockId,
                      idempotencyKey: randomId(),
                    }),
                  )
                }
              >
                {t("lessonSpeechCard.generate")}
              </Button>
              {current?.state === "under_review" && current.sha256 && (
                <ReviewForm
                  busy={busy}
                  value={
                    review[current.id] ?? {
                      equations: false,
                      code: false,
                      names: false,
                      rationale: "",
                    }
                  }
                  onChange={(value) =>
                    setReview((all) => ({ ...all, [current.id]: value }))
                  }
                  onReview={(decision) => {
                    const form = review[current.id] ?? {
                      equations: false,
                      code: false,
                      names: false,
                      rationale: "",
                    };
                    void run(() =>
                      port.review(current.id, {
                        decision,
                        assetSha256: current.sha256!,
                        rationale: form.rationale,
                        findings: {
                          equations: form.equations,
                          code: form.code,
                          names: form.names,
                        },
                        idempotencyKey: randomId(),
                      }),
                    );
                  }}
                />
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function latest(data: SpeechLibrary, episodeId: string, blockId: string) {
  return data.recordings.find(
    (row) => row.episodeId === episodeId && row.blockId === blockId,
  );
}

function ReviewForm({
  busy,
  value,
  onChange,
  onReview,
}: {
  busy: boolean;
  value: {
    equations: boolean;
    code: boolean;
    names: boolean;
    rationale: string;
  };
  onChange: (value: {
    equations: boolean;
    code: boolean;
    names: boolean;
    rationale: string;
  }) => void;
  onReview: (decision: "approved" | "rejected") => void;
}) {
  const t = useT();
  return (
    <div>
      <label>
        <input
          type="checkbox"
          checked={value.equations}
          onChange={(event) =>
            onChange({ ...value, equations: event.target.checked })
          }
        />
        {t("lessonSpeechCard.findingEquations")}
      </label>
      <label>
        <input
          type="checkbox"
          checked={value.code}
          onChange={(event) =>
            onChange({ ...value, code: event.target.checked })
          }
        />
        {t("lessonSpeechCard.findingCode")}
      </label>
      <label>
        <input
          type="checkbox"
          checked={value.names}
          onChange={(event) =>
            onChange({ ...value, names: event.target.checked })
          }
        />
        {t("lessonSpeechCard.findingNames")}
      </label>
      <Field htmlFor="speech-rationale" label={t("lessonSpeechCard.rationale")}>
        <textarea
          id="speech-rationale"
          value={value.rationale}
          onChange={(event) =>
            onChange({ ...value, rationale: event.target.value })
          }
        />
      </Field>
      <Button disabled={busy} onClick={() => onReview("approved")}>
        {t("lessonSpeechCard.approve")}
      </Button>
      <Button disabled={busy} onClick={() => onReview("rejected")}>
        {t("lessonSpeechCard.reject")}
      </Button>
    </div>
  );
}
