"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiFailure, call } from "./api";
import { MAX_RECORDING_S } from "./languages";
import type { Transcript } from "./types";

export type RecorderState = "idle" | "starting" | "recording" | "transcribing";

/** Hold-to-talk or tap-to-start recording. `level` is 0..1 loudness for the meter. */
export function useRecorder<T = Transcript>(onText: (t: T) => void, { before, send }: { before?: () => Promise<unknown>; send?: (audio: Blob, seconds: number) => Promise<T> } = {}) {
  const [state, setState] = useState<RecorderState>("idle");
  const [seconds, setSeconds] = useState(0);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const live = useRef<{ rec: MediaRecorder; stream: MediaStream; ctx: AudioContext | null; raf: number; cancelled: boolean } | null>(null);
  const wantStop = useRef(false);
  const callbacks = useRef({ onText, before, send });
  callbacks.current = { onText, before, send };

  const cleanup = useCallback(() => {
    const l = live.current;
    if (!l) return;
    cancelAnimationFrame(l.raf);
    l.stream.getTracks().forEach((t) => t.stop());
    void l.ctx?.close().catch(() => undefined);
    live.current = null;
    setLevel(0);
  }, []);
  useEffect(() => () => { if (live.current) { live.current.cancelled = true; if (live.current.rec.state !== "inactive") live.current.rec.stop(); } cleanup(); }, [cleanup]);

  const stop = useCallback(() => {
    wantStop.current = true;
    if (live.current?.rec.state === "recording") live.current.rec.stop();
  }, []);

  const start = useCallback(async () => {
    if (live.current) return;
    setError(null); setSeconds(0); wantStop.current = false;
    if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setError("This browser cannot record sound. You can type instead.");
      return;
    }
    setState("starting");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
    } catch (e) {
      setState("idle");
      setError((e as DOMException).name === "NotFoundError" ? "No microphone found. You can type instead." : "The microphone is blocked. Allow it in your browser's address bar, or type instead.");
      return;
    }
    const type = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"].find((t) => MediaRecorder.isTypeSupported(t));
    const rec = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 48000 } : undefined);
    const chunks: Blob[] = [];
    let ctx: AudioContext | null = null;
    let analyser: AnalyserNode | null = null;
    try {
      ctx = new AudioContext();
      analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(analyser);
    } catch { /* the meter is optional */ }
    const session = { rec, stream, ctx, raf: 0, cancelled: false };
    live.current = session;
    const began = performance.now();
    const data = new Uint8Array(512);
    const tick = () => {
      const t = (performance.now() - began) / 1000;
      setSeconds(t);
      if (analyser) {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (const v of data) sum += ((v - 128) / 128) ** 2;
        setLevel(Math.min(1, Math.sqrt(sum / data.length) * 4));
      }
      if (t >= MAX_RECORDING_S - 0.2) { stop(); return; }
      session.raf = requestAnimationFrame(tick);
    };
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = () => {
      const length = (performance.now() - began) / 1000;
      cleanup();
      if (session.cancelled) return;
      if (length < 0.4 || !chunks.length) { setState("idle"); setError("That was too short to hear. Hold the button while you talk."); return; }
      setState("transcribing");
      void (async () => {
        try {
          await callbacks.current.before?.();
          const audio = new Blob(chunks, { type: (rec.mimeType || "audio/webm").split(";")[0] });
          const custom = callbacks.current.send;
          callbacks.current.onText(custom ? await custom(audio, length) : ((await call((api) => api.transcribe(audio, length))) as T));
        } catch (e) {
          setError(e instanceof ApiFailure ? e.message : "The recording could not be read. Try again, or type instead.");
        } finally { setState("idle"); }
      })();
    };
    rec.start(250);
    setState("recording");
    tick();
    if (wantStop.current) stop();
  }, [cleanup, stop]);

  const cancel = useCallback(() => { if (live.current) live.current.cancelled = true; stop(); setState("idle"); }, [stop]);
  return { state, seconds, level, error, start, stop, cancel, clearError: () => setError(null) };
}

/** Read a line aloud in the person's language. One voice at a time. */
export function useSpeech() {
  const [speaking, setSpeaking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const turn = useRef(0);
  const stop = useCallback(() => {
    turn.current++;
    if (audio.current) { audio.current.pause(); URL.revokeObjectURL(audio.current.src); audio.current = null; }
    setSpeaking(null);
  }, []);
  useEffect(() => stop, [stop]);
  const speak = useCallback(async (id: string, text: string, language: string) => {
    stop();
    const mine = turn.current;
    setError(null); setSpeaking(id);
    try {
      const blob = await call((api) => api.speak(text, language));
      if (mine !== turn.current) return;
      const el = new Audio(URL.createObjectURL(blob));
      audio.current = el;
      el.onended = stop;
      await el.play();
    } catch (e) {
      if (mine !== turn.current) return;
      stop();
      setError(e instanceof ApiFailure ? e.message : "The browser would not play the sound. Press the speaker button to hear it.");
    }
  }, [stop]);
  return { speaking, speak, stop, error };
}
