import { useEffect, useRef, useState } from "react";
import { Mic, Square } from "lucide-react";
import { Button } from "./ui/button";

type Result = { isFinal: boolean; 0?: { transcript?: string } };
type ResultEvent = { resultIndex: number; results: ArrayLike<Result> };
type Recognition = {
  processLocally?: boolean;
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: ResultEvent) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
};
export type RecognitionClass = {
  new (): Recognition;
  available?: (options: { langs: string[]; processLocally: true }) => Promise<string>;
};
type Status = "idle" | "checking" | "listening" | "unavailable" | "ended";
type DictationSession = { cancel: () => void };
type Callbacks = { status: (status: Status) => void; text: (text: string) => void };

// No cloud fallback, language-pack install, recording, or network client.
export function startLocalDictation(
  Ctor: RecognitionClass | undefined,
  callbacks: Callbacks,
): DictationSession {
  let active = true;
  let recognition: Recognition | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let started = false;
  const delivered = new Set<number>();
  const finish = (status: Status, abort: boolean, notify = true) => {
    if (!active) return;
    active = false;
    if (timer !== undefined) clearTimeout(timer);
    if (recognition) {
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      if (abort && started) {
        try { recognition.abort(); } catch { /* Already stopped. */ }
      }
    }
    if (notify) callbacks.status(status);
  };

  async function begin() {
    callbacks.status("checking");
    // Bound the entire session, including an unavailable browser check.
    timer = setTimeout(() => finish(started ? "ended" : "unavailable", true), 30_000);
    try {
      if (!Ctor || typeof Ctor.available !== "function") {
        finish("unavailable", false);
        return;
      }
      recognition = new Ctor();
      if (!("processLocally" in recognition)) {
        finish("unavailable", false);
        return;
      }
      recognition.processLocally = true;
      if (recognition.processLocally !== true) {
        finish("unavailable", false);
        return;
      }
      const availability = await Ctor.available({ langs: ["en-US"], processLocally: true });
      if (!active) return;
      if (availability !== "available" || recognition.processLocally !== true) {
        finish("unavailable", false);
        return;
      }
      recognition.lang = "en-US";
      recognition.continuous = true;
      recognition.interimResults = false;
      recognition.onresult = (event) => {
        if (!active || !started) return;
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          if (!result?.isFinal || delivered.has(i)) continue;
          const transcript = result[0]?.transcript?.trim();
          if (!transcript) continue;
          delivered.add(i);
          callbacks.text(transcript);
        }
      };
      recognition.onerror = () => finish("unavailable", true);
      recognition.onend = () => finish("ended", false);
      started = true;
      recognition.start();
      if (active) callbacks.status("listening");
    } catch {
      finish("unavailable", true);
    }
  }

  void begin();
  return { cancel: () => finish("ended", true, false) };
}

export function LocalDictation({
  disabled,
  onTranscript,
}: {
  disabled: boolean;
  onTranscript: (text: string) => void;
}) {
  const [status, setStatus] = useState<Status>("idle");
  const session = useRef<DictationSession | null>(null);
  const active = status === "checking" || status === "listening";

  useEffect(() => {
    if (disabled) session.current?.cancel();
    return () => session.current?.cancel();
  }, [disabled]);

  const toggle = () => {
    if (disabled) return;
    if (active && session.current) {
      session.current.cancel();
      setStatus("ended");
      return;
    }
    session.current?.cancel();
    const speech = window as unknown as {
      SpeechRecognition?: RecognitionClass;
      webkitSpeechRecognition?: RecognitionClass;
    };
    session.current = startLocalDictation(speech.SpeechRecognition ?? speech.webkitSpeechRecognition, {
      status: setStatus,
      text: onTranscript,
    });
  };

  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={disabled}
        onClick={toggle}
        aria-label={active && !disabled ? "Stop local dictation" : "Start local dictation"}
        aria-pressed={active && !disabled}
      >
        {active && !disabled ? <Square className="size-4" /> : <Mic className="size-4" />}
        {active && !disabled ? "Stop dictation" : "Dictate locally"}
      </Button>
      <span aria-live="polite" className="text-xs text-muted-foreground">
        {disabled ? "Local dictation paused." :
          status === "checking" ? "Checking installed English speech recognition..." :
          status === "listening" ? "Listening on-device for up to 30 seconds. Review before sending." :
          status === "unavailable" ? "On-device speech recognition unavailable. You can still type." :
          status === "ended" ? "Dictation ended. Review your editable draft." :
          "Uses only installed on-device recognition; never sends automatically."}
      </span>
    </div>
  );
}
