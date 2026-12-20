import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LessonListen } from "../src/connected/LessonListen.web";
import { ConnectedLesson } from "../src/connected/ConnectedLesson.web";
import { connectedSnapshot } from "./connectedFixtures";
import { pressWhenReady } from "./pressWhenReady";
import type { SpeechClient } from "../src/client/speechClient";

const ready: SpeechClient = {
  async status() {
    return {
      status: "ready",
      grantsCredit: false,
      marksRead: false,
      recordingId: "rec-1",
      mimeType: "audio/wav",
      sha256: "a".repeat(64),
      audioUrl: "/api/enrollments/enrollment-1/speech/rec-1/audio",
      tokens: [
        { kind: "word", text: "Observe", startMs: 0, endMs: 400 },
        { kind: "word", text: "Patterns", startMs: 400, endMs: 800 },
        { kind: "word", text: "change.", startMs: 800, endMs: 1200 },
      ],
    };
  },
};

function mockAudio() {
  const proto = HTMLMediaElement.prototype;
  if (!proto.play) proto.play = () => Promise.resolve();
  if (!proto.pause) proto.pause = () => undefined;
  const play = vi.spyOn(proto, "play").mockImplementation(function (this: HTMLMediaElement) {
    Object.defineProperty(this, "paused", { configurable: true, get: () => false });
    this.dispatchEvent(new Event("play"));
    return Promise.resolve();
  });
  const pause = vi.spyOn(proto, "pause").mockImplementation(function (this: HTMLMediaElement) {
    Object.defineProperty(this, "paused", { configurable: true, get: () => true });
    this.dispatchEvent(new Event("pause"));
  });
  return { play, pause };
}

describe("lesson listen player", () => {
  it("plays, pauses, changes speed, and seeks only while Listen is active", async () => {
    const audio = mockAudio();
    const { unmount } = render(
      <LessonListen enrollmentId="enrollment-1" episodeId="intro" blockId="reading" markdown={"Observe\n\nPatterns change."} client={ready} />,
    );
    expect(await screen.findByRole("button", { name: "Listen" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Patterns" })).toBeNull();
    await pressWhenReady(screen.getByRole("button", { name: "Listen" }));
    await pressWhenReady(screen.getByRole("button", { name: "Play" }));
    await waitFor(() => expect(audio.play).toHaveBeenCalled());
    await pressWhenReady(screen.getByRole("button", { name: "Pause" }));
    expect(audio.pause).toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Speed"), { target: { value: "1.25" } });
    const node = document.querySelector("audio")!;
    expect(node.playbackRate).toBe(1.25);
    const word = await screen.findByRole("button", { name: "Patterns" });
    await pressWhenReady(word);
    expect(node.currentTime).toBeCloseTo(0.4);
    unmount();
    expect(audio.pause).toHaveBeenCalled();
  });

  it("lets a code example be tapped only while Listen is active", async () => {
    mockAudio();
    const client: SpeechClient = {
      async status() {
        return {
          status: "ready",
          grantsCredit: false,
          marksRead: false,
          recordingId: "rec-1",
          mimeType: "audio/wav",
          sha256: "a".repeat(64),
          audioUrl: "/api/enrollments/enrollment-1/speech/rec-1/audio",
          tokens: [
            { kind: "word", text: "See", startMs: 0, endMs: 400 },
            { kind: "code", text: "print(total)", startMs: 400, endMs: 800 },
          ],
        };
      },
    };
    render(
      <LessonListen
        enrollmentId="enrollment-1"
        episodeId="intro"
        blockId="reading"
        markdown={"See\n\n```python\nprint(total)\n```\n"}
        client={client}
      />,
    );
    expect(await screen.findByRole("button", { name: "Listen" })).toBeTruthy();
    expect(document.querySelector("[data-listen-unit='code']")).toBeNull();
    await pressWhenReady(screen.getByRole("button", { name: "Listen" }));
    const code = document.querySelector<HTMLElement>("[data-listen-unit='code']");
    expect(code).toBeTruthy();
    await pressWhenReady(code!);
    expect(document.querySelector("audio")!.currentTime).toBeCloseTo(0.4);
  });

  it("says the recording is unavailable and does not mark the part read", async () => {
    const onRead = vi.fn();
    const server = connectedSnapshot();
    render(
      <ConnectedLesson
        server={server}
        episode={server.course.chapters[0]!.episodes[0]!}
        placement={false}
        pending={false}
        now={Date.now()}
        answer=""
        onAnswerChange={vi.fn()}
        onRead={onRead}
        check={{ onStart: vi.fn(), onAnswer: vi.fn(), onSolution: vi.fn() }}
        onComplete={vi.fn()}
        onNormal={vi.fn()}
        onRefresh={vi.fn()}
        onBlockChange={vi.fn()}
      />,
    );
    expect(await screen.findByText("Listen: the recording is unavailable")).toBeTruthy();
    expect(onRead).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "I've read this · continue" })).toBeTruthy();
  });
});
