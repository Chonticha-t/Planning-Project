import { useEffect } from "react";

/** A screen left open asks again this often, so what is saved elsewhere shows on it. */
const POLL_MS = 30_000;

/** Runs `check` every 30 seconds while the page is visible, and when it is looked at again. */
export function useAutoRefresh(enabled: boolean, check: () => void) {
  useEffect(() => {
    if (!enabled) return;
    const run = () => { if (document.visibilityState !== "hidden") check(); };
    const timer = window.setInterval(run, POLL_MS);
    window.addEventListener("focus", run);
    document.addEventListener("visibilitychange", run);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", run);
      document.removeEventListener("visibilitychange", run);
    };
  }, [enabled, check]);
}

/** Gives back the last answer while a new one says the same, so asking again draws nothing again. */
export function keepSame<T>(): (value: T) => T {
  let last: { text: string; value: T } | null = null;
  return (value) => {
    const text = JSON.stringify(value);
    if (last?.text !== text) last = { text, value };
    return last.value;
  };
}
