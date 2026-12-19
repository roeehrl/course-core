import { useEffect, useRef, useState } from "react";
import { MarkdownContent } from "../components/MarkdownContent";
import { createSpeechClient, type SpeechClient, type SpeechToken } from "../client/speechClient";
import { useT } from "../i18n";

const SPEEDS = [0.75, 1, 1.25, 1.5] as const;
const defaultClient = createSpeechClient();

export function LessonListen({
  enrollmentId,
  episodeId,
  blockId,
  markdown,
  client = defaultClient,
}: {
  enrollmentId: string;
  episodeId: string;
  blockId: string;
  markdown: string;
  client?: SpeechClient;
}) {
  const t = useT();
  const audio = useRef<HTMLAudioElement>(null);
  const [phase, setPhase] = useState<"loading" | "unavailable" | "ready">("loading");
  const [tokens, setTokens] = useState<SpeechToken[]>([]);
  const [audioUrl, setAudioUrl] = useState<string>();
  const [listening, setListening] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1);
  const [current, setCurrent] = useState(-1);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    const abort = new AbortController();
    setPhase("loading");
    setListening(false);
    setPlaying(false);
    setCurrent(-1);
    void client.status(enrollmentId, episodeId, blockId, abort.signal).then(
      (result) => {
        if (abort.signal.aborted) return;
        if (result.status !== "ready") {
          setPhase("unavailable");
          setTokens([]);
          setAudioUrl(undefined);
          return;
        }
        setTokens(result.tokens);
        setAudioUrl(result.audioUrl);
        setPhase("ready");
      },
      () => {
        if (!abort.signal.aborted) setPhase("unavailable");
      },
    );
    return () => {
      abort.abort();
      const node = audio.current;
      if (node) {
        node.pause();
        node.removeAttribute("src");
        node.load();
      }
    };
  }, [client, enrollmentId, episodeId, blockId]);

  useEffect(() => {
    const node = audio.current;
    if (!node) return;
    node.playbackRate = speed;
  }, [speed, audioUrl]);

  useEffect(() => {
    if (!listening || current < 0) return;
    const word = document.querySelector<HTMLElement>(`[data-listen-word="${current}"]`);
    if (!word) return;
    const box = word.getBoundingClientRect();
    if (box.top < 0 || box.bottom > window.innerHeight) word.scrollIntoView({ block: "nearest" });
  }, [current, listening]);

  const stop = () => {
    const node = audio.current;
    if (node) {
      node.pause();
      node.currentTime = 0;
    }
    setPlaying(false);
    setListening(false);
    setCurrent(-1);
  };

  const syncWord = (seconds: number) => {
    const ms = seconds * 1000;
    const index = tokens.findIndex((token) => ms >= token.startMs && ms < token.endMs);
    setCurrent(index);
    setTime(seconds);
  };

  const seekTo = (index: number) => {
    const node = audio.current;
    const token = tokens[index];
    if (!node || !token || !listening) return;
    node.currentTime = token.startMs / 1000;
    syncWord(node.currentTime);
    void node.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
  };

  const sentenceJump = (direction: -1 | 1) => {
    if (!tokens.length) return;
    const from = Math.max(0, current);
    if (direction < 0) {
      let index = from;
      while (index > 0 && !/[.!?]$/.test(tokens[index - 1]!.text)) index--;
      seekTo(Math.max(0, index - (index === from ? 1 : 0)));
      return;
    }
    let index = from;
    while (index < tokens.length - 1 && !/[.!?]$/.test(tokens[index]!.text)) index++;
    seekTo(Math.min(tokens.length - 1, index + 1));
  };

  const togglePlay = () => {
    const node = audio.current;
    if (!node || phase !== "ready") return;
    if (node.paused) void node.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
    else {
      node.pause();
      setPlaying(false);
    }
  };

  return (
    <div className="cc-listen" data-listen-part={blockId}>
      <MarkdownContent
        markdown={markdown}
        {...(listening && phase === "ready"
          ? { listen: { active: true, current, onTap: seekTo } }
          : {})}
      />
      <div
        className="cc-listen-bar"
        role="region"
        aria-label={t("lessonListen.player")}
        tabIndex={listening ? 0 : undefined}
        onKeyDown={(event) => {
          if (!listening) return;
          if (event.key === " " || event.key === "k") {
            event.preventDefault();
            togglePlay();
          } else if (event.key === "ArrowLeft") {
            event.preventDefault();
            sentenceJump(-1);
          } else if (event.key === "ArrowRight") {
            event.preventDefault();
            sentenceJump(1);
          }
        }}
      >
        {phase !== "ready" ? (
          <p className="cc-listen-status" role="status">
            {phase === "loading" ? t("lessonListen.loading") : t("lessonListen.unavailable")}
          </p>
        ) : !listening ? (
          <button
            type="button"
            className="cc-listen-control"
            onClick={() => {
              setListening(true);
              setPlaying(false);
            }}
          >
            {t("lessonListen.listen")}
          </button>
        ) : (
          <>
            <button type="button" className="cc-listen-control" onClick={togglePlay} aria-pressed={playing}>
              {playing ? t("lessonListen.pause") : t("lessonListen.play")}
            </button>
            <label className="cc-listen-speed">
              <span>{t("lessonListen.speed")}</span>
              <select
                aria-label={t("lessonListen.speed")}
                value={String(speed)}
                onChange={(event) => setSpeed(Number(event.target.value) as (typeof SPEEDS)[number])}
              >
                {SPEEDS.map((value) => (
                  <option key={value} value={value}>
                    {t("lessonListen.speedValue", { speed: value })}
                  </option>
                ))}
              </select>
            </label>
            <span className="cc-listen-time" aria-live="off">
              {t("lessonListen.time", { current: formatTime(time), duration: formatTime(duration) })}
            </span>
            <button type="button" className="cc-listen-control" onClick={stop}>
              {t("lessonListen.stop")}
            </button>
          </>
        )}
      </div>
      {audioUrl && (
        <audio
          ref={audio}
          src={audioUrl}
          preload="none"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onTimeUpdate={(event) => syncWord(event.currentTarget.currentTime)}
          onLoadedMetadata={(event) => setDuration(event.currentTarget.duration || 0)}
          onEnded={() => {
            setPlaying(false);
            setCurrent(-1);
          }}
        />
      )}
    </div>
  );
}

function formatTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}
