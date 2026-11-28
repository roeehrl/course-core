import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ConnectedLesson, type ConnectedLessonProps } from "../src/connected/ConnectedLesson.web";
import { connectedSnapshot } from "./connectedFixtures";

function props(read: string[] = []): ConnectedLessonProps {
  const server = connectedSnapshot();
  server.lessons[0]!.completedBlockIds = read;
  return {
    server, episode: server.course.chapters[0]!.episodes[0]!, placement: false, pending: false, now: Date.now(), answer: "",
    onAnswerChange: vi.fn(), onRead: vi.fn(), check: { onStart: vi.fn(), onAnswer: vi.fn(), onSolution: vi.fn() },
    onComplete: vi.fn(), onNormal: vi.fn(), onRefresh: vi.fn(), onBlockChange: vi.fn(),
  };
}
const rail = () => screen.getByRole("navigation", { name: "Your place in this lesson" });
const step = (id: string) => rail().querySelector<HTMLElement>(`[data-step="${id}"]`)!;

describe("the lesson's step row", () => {
  it("names every step with its state in words, and only read or current parts open", () => {
    render(<ConnectedLesson {...props(["reading"])} />);
    expect(within(rail()).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Part 1Read", "Part 2You are here", "Part 3Not yet", "Questions2 questions · after the reading", "FinishAfter the steps before it",
    ]);
    expect(within(rail()).getAllByRole("button").map((button) => button.textContent)).toEqual(["Part 1Read", "Part 2You are here"]);
    expect(step("picture")).toHaveAttribute("aria-current", "step");
    expect(screen.getByText("Part 2 of 3 · then 2 questions")).toBeVisible();
  });

  it("opens a read part to re-read: the row, the summary and the card agree, and the place is kept", () => {
    render(<ConnectedLesson {...props(["reading"])} />);
    expect(screen.queryByTestId("rereading")).toBeNull();
    fireEvent.click(within(rail()).getByRole("button", { name: /Part 1/ }));
    expect(screen.getByRole("article", { name: "Reading part 1" })).toBeVisible();
    expect(document.getElementById("connected-steps-summary")).toHaveTextContent("Re-reading Part 1 of 3");
    expect(step("reading")).toHaveClass("is-viewing");
    expect(step("reading")).toHaveTextContent("Viewing now");
    expect(step("picture")).toHaveTextContent("Your place");
    expect(step("picture")).toHaveAttribute("aria-current", "step");
    expect(screen.getByTestId("rereading")).toHaveTextContent("Your place is saved at Part 2.");
    // A read part has no "I've read this" button, and the next part is one press away.
    expect(screen.queryByRole("button", { name: "I've read this · continue" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to Part 2" }));
    expect(screen.getByRole("article", { name: "Reading part 2" })).toBeVisible();
    expect(screen.queryByTestId("rereading")).toBeNull();
    expect(step("picture")).toHaveTextContent("You are here");
  });

  it("steps back and forward between parts from the foot of the card", () => {
    render(<ConnectedLesson {...props(["reading", "picture"])} />);
    const card = () => screen.getByRole("article");
    expect(card()).toHaveAccessibleName("Reading part 3");
    fireEvent.click(within(card()).getByRole("button", { name: "Part 2" }));
    expect(card()).toHaveAccessibleName("Reading part 2");
    fireEvent.click(within(card()).getByRole("button", { name: "Part 1" }));
    expect(card()).toHaveAccessibleName("Reading part 1");
    expect(within(card()).queryByRole("button", { name: /^Part 0/ })).toBeNull();
    fireEvent.click(within(card()).getByRole("button", { name: "Part 2" }));
    fireEvent.click(within(card()).getByRole("button", { name: "Part 3" }));
    expect(card()).toHaveAccessibleName("Reading part 3");
    expect(screen.queryByTestId("rereading")).toBeNull();
    expect(within(card()).getByRole("button", { name: "I've read this · continue" })).toBeEnabled();
  });

  it("after every part is read the place is the questions, and a part still opens to re-read", () => {
    render(<ConnectedLesson {...props(["reading", "picture", "movie"])} />);
    expect(screen.queryByRole("article", { name: /Reading part/ })).toBeNull();
    expect(step("check")).toHaveTextContent("You are here");
    fireEvent.click(within(rail()).getByRole("button", { name: /Part 2/ }));
    expect(screen.getByRole("article", { name: "Reading part 2" })).toBeVisible();
    expect(screen.getByTestId("rereading")).toHaveTextContent("Your place is saved at the questions.");
    fireEvent.click(screen.getByRole("button", { name: "Back to the questions" }));
    expect(screen.queryByRole("article", { name: /Reading part/ })).toBeNull();
  });
});
