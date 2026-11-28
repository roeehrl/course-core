import React from "react";
import { Icon } from "../components/icons/Icon.web";
import type { IconName } from "../components/icons/icons";
import { useT, type Translate } from "../i18n";
import { nowAndNext, type LessonStepView } from "./lessonSteps";

/** What the learner can do with a step from the rail. */
export function stepOpens(step: LessonStepView): boolean {
  if (step.kind === "part") return step.status === "completed" || step.status === "current";
  if (step.kind === "finish") return step.status === "current";
  return step.status !== "locked" && step.status !== "closed_with_gaps";
}

const marks: Partial<Record<LessonStepView["status"], IconName>> = {
  completed: "check",
  locked: "lock",
  under_review: "clock",
};

function shortTitle(step: LessonStepView, siblings: LessonStepView[], t: Translate) {
  const number = siblings.filter((row) => row.kind === step.kind).indexOf(step) + 1;
  return step.kind === "part"
    ? t("connectedLesson.part", { number })
    : step.kind === "activity"
      ? t("connectedLesson.rail.activity", { number })
      : step.kind === "check"
        ? t("connectedLesson.rail.check")
        : t("connectedLesson.rail.finish");
}

/** The line under a step's name: where the learner is, what is on screen, or what the step waits for. */
function note(step: LessonStepView, place: LessonStepView | undefined, viewing: boolean, rereading: boolean, questions: number, t: Translate) {
  if (viewing && step !== place) return t("connectedLesson.rail.viewing");
  if (step === place && step.status !== "under_review") return t(rereading ? "connectedLesson.rail.place" : "connectedLesson.rail.here");
  switch (step.status) {
    case "completed":
      return t(step.kind === "part" ? "connectedLesson.rail.read" : "connectedLesson.rail.done");
    case "under_review":
      return t("connectedLesson.rail.review");
    case "closed_with_gaps":
      return t("connectedLesson.rail.closed");
    case "optional_help":
      return t("connectedLesson.rail.optional");
    case "locked":
      return step.kind === "check"
        ? t("connectedLesson.rail.questionsLater", { count: questions })
        : t("connectedLesson.rail.afterSteps");
    default:
      return t("connectedLesson.rail.notYet");
  }
}

/**
 * The lesson's steps as one labelled row: every part, activity, the questions and the finish, each
 * with its name, a mark and a line saying its state, so the row never rests on colour. A step the
 * learner can open is a button: a read part opens to re-read, the others come into view. The step
 * on screen is marked apart from the learner's place, so the row and the card below always agree.
 */
export function LessonRail({ steps, viewingId, questionsLeft, questionsTotal, completed, onOpen }: {
  steps: LessonStepView[];
  /** The part shown in the reading card, if one is. */
  viewingId: string | undefined;
  questionsLeft: number;
  questionsTotal: number;
  completed: boolean;
  onOpen: (step: LessonStepView) => void;
}) {
  const t = useT();
  const parts = steps.filter((step) => step.kind === "part"), activities = steps.filter((step) => step.kind === "activity");
  const check = steps.find((step) => step.kind === "check");
  const { now } = nowAndNext(steps);
  const viewed = steps.find((step) => step.kind === "part" && step.id === viewingId);
  const then = check && check.status !== "completed"
    ? t("connectedLesson.progress.thenQuestions", { count: questionsLeft || questionsTotal })
    : "";
  const rereading = Boolean(viewed && viewed !== now);
  const summary = completed && !rereading
    ? t("connectedLesson.progress.complete")
    : rereading
      ? t("connectedLesson.progress.rereading", { number: parts.indexOf(viewed!) + 1, total: parts.length })
      : !now || now.kind === "finish"
        ? t("connectedLesson.progress.ready")
        : now.status === "under_review"
          ? t("connectedLesson.progress.underReview", { title: now.title })
          : now.kind === "part"
            ? t("connectedLesson.progress.part", { number: parts.indexOf(now) + 1, total: parts.length, then })
            : now.kind === "activity"
              ? t("connectedLesson.progress.activity", { number: activities.indexOf(now) + 1, total: activities.length, then })
              : t("connectedLesson.progress.questions", { done: questionsTotal - questionsLeft, total: questionsTotal });
  return (
    <nav className="connected-lesson-progress cc-nav-rail" aria-label={t("connectedLesson.place.label")}>
      <p id="connected-steps-summary">{summary}</p>
      <ol className="connected-steps" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
        {steps.map((step) => {
          const viewing = step === viewed;
          const isPlace = step === now;
          const mark = marks[step.status];
          const body = (
            <>
              <span className="cc-nav-bar" aria-hidden="true" />
              <span className="cc-nav-name">
                {isPlace && step.status !== "under_review" ? <span className="cc-nav-dot" aria-hidden="true" /> : mark ? <Icon name={mark} size={16} /> : null}
                <span>{shortTitle(step, steps, t)}</span>
              </span>
              <span className="cc-nav-note">{note(step, now, viewing, rereading, questionsLeft || questionsTotal, t)}</span>
            </>
          );
          return (
            <li
              key={step.id}
              className={`connected-step is-${step.status.replace(/_/g, "-")}${viewing && !isPlace ? " is-viewing" : ""}${isPlace ? " is-place" : ""}`}
              aria-current={step.status === "current" ? "step" : undefined}
              data-step={step.id}
            >
              {stepOpens(step) ? (
                <button type="button" className="cc-nav-step" aria-pressed={step.kind === "part" ? viewing : undefined} onClick={() => onOpen(step)}>
                  {body}
                </button>
              ) : (
                <div className="cc-nav-step is-static">{body}</div>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
