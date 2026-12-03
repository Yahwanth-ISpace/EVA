import { useEffect, useMemo, useState } from "react";
import { api } from "./api";
import type { ActiveLiveCall } from "./appointmentRecord";
import {
  isCallActiveFromTrackers,
  type BotTrackerRecord,
} from "./botTracker";

const DEFAULT_ACTIVE_MS = 2000;
const DEFAULT_IDLE_MS = 8000;
/** Max payee ids per batched bot-tracker request (server caps at 200). */
const BATCH_CHUNK_SIZE = 100;

function anyCallActive(map: Record<string, BotTrackerRecord[]>): boolean {
  return Object.values(map).some((rows) => isCallActiveFromTrackers(rows));
}

/**
 * Polls bot-tracker lines for a payee. Polls faster while a verification call is active.
 */
export type LiveBotTrackersResult = {
  records: BotTrackerRecord[];
  /** False after the first fetch attempt for the current payeeId completes. */
  initialLoading: boolean;
};

export function useLiveBotTrackers(
  payeeId: string | undefined,
  options?: { activeIntervalMs?: number; idleIntervalMs?: number },
): LiveBotTrackersResult {
  const [records, setRecords] = useState<BotTrackerRecord[]>([]);
  const [initialLoading, setInitialLoading] = useState(() => Boolean(payeeId));
  const activeMs = options?.activeIntervalMs ?? DEFAULT_ACTIVE_MS;
  const idleMs = options?.idleIntervalMs ?? DEFAULT_IDLE_MS;

  useEffect(() => {
    if (!payeeId) {
      setRecords([]);
      setInitialLoading(false);
      return;
    }

    setInitialLoading(true);
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let firstFetch = true;

    const schedule = (delayMs: number, fn: () => void) => {
      timer = setTimeout(fn, delayMs);
    };

    const finishInitialLoad = () => {
      if (!firstFetch) return;
      firstFetch = false;
      setInitialLoading(false);
    };

    const tick = async () => {
      try {
        const data = await api.get<BotTrackerRecord[]>(
          `/bot-trackers/payee/${payeeId}`,
        );
        if (cancelled) return;
        setRecords(data);
        finishInitialLoad();
        const delay = isCallActiveFromTrackers(data) ? activeMs : idleMs;
        schedule(delay, tick);
      } catch {
        if (cancelled) return;
        // Keep the last known logs on a transient failure (e.g. HTTP 429);
        // wiping them made live activity / transcript vanish mid-call.
        finishInitialLoad();
        schedule(activeMs, tick);
      }
    };

    tick();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [payeeId, activeMs, idleMs]);

  return { records, initialLoading };
}

/** Polls bot-tracker lines for many payees (e.g. dashboard list). */
export type LiveBotTrackersByPayeeResult = {
  byPayee: Record<string, BotTrackerRecord[]>;
  /** False after the first fetch attempt for the current payee id set completes. */
  initialLoading: boolean;
};

export function useLiveBotTrackersByPayeeIds(
  payeeIds: string[],
  options?: { activeIntervalMs?: number; idleIntervalMs?: number },
): LiveBotTrackersByPayeeResult {
  const sortedKey = useMemo(
    () => [...payeeIds].filter(Boolean).sort().join("\0"),
    [payeeIds],
  );
  const ids = useMemo(
    () => (sortedKey ? sortedKey.split("\0") : []),
    [sortedKey],
  );

  const [byPayee, setByPayee] = useState<Record<string, BotTrackerRecord[]>>(
    {},
  );
  const [initialLoading, setInitialLoading] = useState(() => ids.length > 0);
  const activeMs = options?.activeIntervalMs ?? DEFAULT_ACTIVE_MS;
  const idleMs = options?.idleIntervalMs ?? DEFAULT_IDLE_MS;

  useEffect(() => {
    if (!ids.length) {
      setByPayee({});
      setInitialLoading(false);
      return;
    }

    setInitialLoading(true);
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let firstFetch = true;

    const schedule = (delayMs: number, fn: () => void) => {
      timer = setTimeout(fn, delayMs);
    };

    const finishInitialLoad = () => {
      if (!firstFetch) return;
      firstFetch = false;
      setInitialLoading(false);
    };

    const tick = async () => {
      try {
        // One batched request per tick (instead of one per payee) so polling
        // volume doesn't grow with the number of appointments / live calls.
        const chunks: string[][] = [];
        for (let i = 0; i < ids.length; i += BATCH_CHUNK_SIZE) {
          chunks.push(ids.slice(i, i + BATCH_CHUNK_SIZE));
        }
        const batches = await Promise.all(
          chunks.map((chunk) =>
            api.get<Record<string, BotTrackerRecord[]>>(
              `/bot-trackers/payees?ids=${chunk.map(encodeURIComponent).join(",")}`,
            ),
          ),
        );
        if (cancelled) return;
        const next: Record<string, BotTrackerRecord[]> = {};
        for (const payeeId of ids) {
          next[payeeId] = [];
        }
        for (const batch of batches) {
          for (const [payeeId, logs] of Object.entries(batch ?? {})) {
            if (Array.isArray(logs)) next[payeeId] = logs;
          }
        }
        setByPayee(next);
        finishInitialLoad();
        const delay = anyCallActive(next) ? activeMs : idleMs;
        schedule(delay, tick);
      } catch {
        if (cancelled) return;
        // Keep last known data on transient failures.
        finishInitialLoad();
        schedule(idleMs, tick);
      }
    };

    tick();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [ids, activeMs, idleMs]);

  return { byPayee, initialLoading };
}

/** In-memory active EVA calls from the media-stream handler (authoritative for per-appointment live state). */
export type ActiveLiveCallsResult = {
  calls: ActiveLiveCall[];
  /** False after the first poll attempt completes. */
  initialLoading: boolean;
};

export function useActiveLiveCalls(
  pollMs = 2000,
): ActiveLiveCallsResult {
  const [calls, setCalls] = useState<ActiveLiveCall[]>([]);
  const [initialLoading, setInitialLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let firstFetch = true;

    const finishInitialLoad = () => {
      if (!firstFetch) return;
      firstFetch = false;
      setInitialLoading(false);
    };

    const tick = async () => {
      try {
        const data = await api.get<ActiveLiveCall[]>("/twilio/active-calls");
        if (!cancelled) setCalls(Array.isArray(data) ? data : []);
      } catch {
        // Keep the last known active calls on transient failures.
      }
      if (!cancelled) finishInitialLoad();
      if (!cancelled) timer = setTimeout(tick, pollMs);
    };

    setInitialLoading(true);
    tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [pollMs]);

  return { calls, initialLoading };
}
