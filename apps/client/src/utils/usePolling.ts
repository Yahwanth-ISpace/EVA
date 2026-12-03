import { useEffect, useRef } from "react";

/**
 * Runs `callback` every `intervalMs` while mounted and `enabled`.
 * Pauses while the browser tab is hidden and fires once immediately when it
 * becomes visible again, so lists stay live without a manual refresh.
 * Calls never overlap: the next tick is scheduled after the previous finishes.
 */
export function usePolling(
  callback: () => void | Promise<unknown>,
  intervalMs: number,
  enabled = true,
): void {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;

  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const clear = () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
    };

    const schedule = () => {
      clear();
      if (cancelled || document.hidden) return;
      timer = setTimeout(run, intervalMs);
    };

    const run = async () => {
      timer = undefined;
      try {
        await callbackRef.current();
      } catch {
        // polling errors are non-fatal; try again on the next tick
      }
      schedule();
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        clear();
      } else {
        void run();
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    schedule();

    return () => {
      cancelled = true;
      clear();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [intervalMs, enabled]);
}
