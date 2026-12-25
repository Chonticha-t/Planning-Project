import { useEffect, useRef, useState } from "react";
import axios from "axios";
import { useAuth } from "@/context/AuthContext";
import { getApiBaseUrl } from "@/utils/apiConfig";
import {
  uniqueScopes,
  type EditingScope,
  type EditingUser,
  type LiveBoardActivity,
  type LivePeerActivity,
} from "../utils/editingPresence";
import type { DraftVersions, NeedWipEvent, NoteUpdatedEvent, PlanSavedEvent, SharedDraftEvent } from "../utils/sharedDraft";

const BASE = `${getApiBaseUrl()}/capacity_leveling`;
const IDLE_MS = 120000;
const PRESENCE_STALE_MS = 20000;
const INITIAL_RETRY_MS = 5000;
const MAX_RETRY_MS = 30000;
const ACTIVITY_DEBOUNCE_MS = 60;

export interface PresenceStreamCallbacks {
  onDraft?: (event: SharedDraftEvent) => void;
  /** The draft numbers on the server: right after the stream opens (or opens again) and every few seconds. */
  onDraftVersions?: (versions: DraftVersions) => void;
  onPlanSaved?: (event: PlanSavedEvent) => void;
  onNoteUpdated?: (event: NoteUpdatedEvent) => void;
  onNeedWip?: (event: NeedWipEvent) => void;
}

export function useEditingPresence(
  scopes: EditingScope[],
  enabled: boolean,
  activity?: LiveBoardActivity | null,
  callbacks?: PresenceStreamCallbacks
) {
  const { user, canEditPlanning } = useAuth();
  const username = user?.username;
  const [editors, setEditors] = useState<EditingUser[]>([]);
  const [activities, setActivities] = useState<LivePeerActivity[]>([]);
  const [connected, setConnected] = useState(false);
  const [publishing, setPublishing] = useState(true);
  const tabIdRef = useRef<string | null>(null);
  if (!tabIdRef.current) {
    tabIdRef.current =
      crypto.randomUUID?.() ??
      "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
        const r = Math.floor(Math.random() * 16);
        return (c === "x" ? r : (r & 3) | 8).toString(16);
      });
  }
  const callbacksRef = useRef<PresenceStreamCallbacks | undefined>(callbacks);
  callbacksRef.current = callbacks;
  const scopesKey = JSON.stringify(uniqueScopes(scopes));
  const activityKey = activity === undefined ? "" : JSON.stringify(activity);
  const currentScopes = useRef(scopesKey);
  currentScopes.current = scopesKey;
  const currentActivity = useRef<string>(activityKey);
  currentActivity.current = activityKey;
  const activityProvided = activity !== undefined;
  const hasActivityProp = useRef(activityProvided);
  hasActivityProp.current = activityProvided;
  const notify = useRef<(() => void) | null>(null);
  const notifyActivity = useRef<(() => void) | null>(null);
  const activityAt = useRef(Date.now());

  useEffect(() => {
    if (!enabled) return;
    let stream: EventSource | null = null;
    let watchdog: number | undefined;
    let retryTimer: number | undefined;
    let retryAt = 0;
    let retryDelay = INITIAL_RETRY_MS;
    const canWatch = () => document.visibilityState === "visible" && navigator.onLine;

    const clearPresence = () => {
      setConnected(false);
      setEditors([]);
      setActivities([]);
    };
    const stopWatching = () => {
      window.clearTimeout(retryTimer);
      window.clearTimeout(watchdog);
      retryTimer = undefined;
      const source = stream;
      stream = null;
      source?.close();
    };
    function retry() {
      stopWatching();
      clearPresence();
      // Spread retries from tabs that disconnected at the same time.
      retryAt = Date.now() + Math.min(MAX_RETRY_MS, retryDelay + Math.floor(Math.random() * 1000));
      retryDelay = Math.min(MAX_RETRY_MS, retryDelay * 2);
      connect();
    }
    const awaitPresence = () => {
      window.clearTimeout(watchdog);
      watchdog = window.setTimeout(retry, PRESENCE_STALE_MS);
    };
    function connect() {
      if (stream || retryTimer !== undefined || !canWatch()) return;
      const remaining = retryAt - Date.now();
      if (remaining > 0) {
        retryTimer = window.setTimeout(() => {
          retryTimer = undefined;
          connect();
        }, remaining);
        return;
      }

      let source: EventSource;
      try {
        source = new EventSource(`${BASE}/presence/events`);
      } catch {
        retry();
        return;
      }
      stream = source;
      awaitPresence();
      source.addEventListener("presence", event => {
        if (stream !== source) return;
        try {
          const body = JSON.parse((event as MessageEvent).data) as {
            editors: EditingUser[];
            activities?: LivePeerActivity[];
            draftVersions?: DraftVersions;
          };
          if (!Array.isArray(body?.editors)) {
            retry();
            return;
          }
          retryAt = 0;
          retryDelay = INITIAL_RETRY_MS;
          setEditors(body.editors);
          if (Array.isArray(body.activities)) {
            setActivities(body.activities);
          }
          setConnected(true);
          awaitPresence();
          if (body.draftVersions) callbacksRef.current?.onDraftVersions?.(body.draftVersions);
        } catch { retry(); }
      });
      source.addEventListener("activity", event => {
        if (stream !== source) return;
        try {
          const body = JSON.parse((event as MessageEvent).data) as {
            activities?: LivePeerActivity[];
          };
          if (!Array.isArray(body?.activities)) return;
          setActivities(body.activities);
          setConnected(true);
          awaitPresence();
        } catch {
          // Ignore malformed activity frames; next presence snapshot resyncs.
        }
      });
      source.addEventListener("draft", event => {
        if (stream !== source) return;
        try {
          const body = JSON.parse((event as MessageEvent).data) as SharedDraftEvent;
          if (!body || typeof body.gate !== "string") return;
          callbacksRef.current?.onDraft?.(body);
          awaitPresence();
        } catch {
          // Ignore malformed draft event.
        }
      });
      source.addEventListener("plan_saved", event => {
        if (stream !== source) return;
        try {
          const body = JSON.parse((event as MessageEvent).data) as PlanSavedEvent;
          if (!body || !Array.isArray(body.saved)) return;
          callbacksRef.current?.onPlanSaved?.(body);
          awaitPresence();
        } catch {
          // Ignore malformed plan_saved event.
        }
      });
      source.addEventListener("note", event => {
        if (stream !== source) return;
        try {
          const body = JSON.parse((event as MessageEvent).data) as NoteUpdatedEvent;
          if (!body || (body.kind !== "lot" && body.kind !== "shift")) return;
          callbacksRef.current?.onNoteUpdated?.(body);
          awaitPresence();
        } catch {
          // Ignore malformed note event.
        }
      });
      source.addEventListener("need_wip", event => {
        if (stream !== source) return;
        try {
          const body = JSON.parse((event as MessageEvent).data) as NeedWipEvent;
          if (!body || typeof body.gate !== "string") return;
          callbacksRef.current?.onNeedWip?.(body);
          awaitPresence();
        } catch {
          // Ignore malformed need_wip event.
        }
      });
      source.onerror = () => { if (stream === source) retry(); };
    }
    const sync = () => {
      if (canWatch()) connect();
      else {
        stopWatching();
        clearPresence();
      }
    };
    clearPresence();
    connect();
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      stopWatching();
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !canEditPlanning || !username) return;
    setPublishing(true);
    // Each mounted page has its own lease; closing one tab cannot remove another.
    const tabId = tabIdRef.current!;
    let stopped = false, busy = false, queued = false, hadLease = false;
    let activityBusy = false, activityQueued = false, hadActivity = false;
    let debounce: number | undefined;
    let activityDebounce: number | undefined;
    const controller = new AbortController();
    const isActiveTab = () =>
      document.visibilityState !== "hidden" && Date.now() - activityAt.current < IDLE_MS;

    const send = async () => {
      if (stopped) return;
      if (busy) { queued = true; return; }
      const scopes = isActiveTab() ? JSON.parse(currentScopes.current) as EditingScope[] : [];
      if (!scopes.length && !hadLease) return;
      busy = true;
      hadLease = true;
      try {
        await axios.post(`${BASE}/presence`, { tabId, scopes }, { signal: controller.signal, timeout: 6000 });
        if (!stopped) { setPublishing(true); hadLease = scopes.length > 0; }
      } catch { if (!stopped) setPublishing(false); }
      finally {
        busy = false;
        if (queued && !stopped) { queued = false; void send(); }
      }
    };

    const sendActivity = async () => {
      if (stopped || !hasActivityProp.current) return;
      if (activityBusy) { activityQueued = true; return; }
      const nextActivity =
        isActiveTab() && currentActivity.current
          ? (JSON.parse(currentActivity.current) as LiveBoardActivity | null)
          : null;
      if (!nextActivity && !hadActivity) return;
      activityBusy = true;
      hadActivity = true;
      try {
        await axios.post(
          `${BASE}/presence/activity`,
          { tabId, activity: nextActivity },
          { signal: controller.signal, timeout: 4000 }
        );
        if (!stopped) { hadActivity = Boolean(nextActivity); }
      } catch {
        // Ephemeral activity is best-effort; do not mark DB presence publishing as failed.
      } finally {
        activityBusy = false;
        if (activityQueued && !stopped) { activityQueued = false; void sendActivity(); }
      }
    };

    const schedule = () => {
      window.clearTimeout(debounce);
      debounce = window.setTimeout(() => void send(), 200);
    };
    const scheduleActivity = () => {
      if (!hasActivityProp.current) return;
      window.clearTimeout(activityDebounce);
      activityDebounce = window.setTimeout(() => void sendActivity(), ACTIVITY_DEBOUNCE_MS);
    };
    notify.current = () => { activityAt.current = Date.now(); schedule(); };
    notifyActivity.current = () => { activityAt.current = Date.now(); scheduleActivity(); };
    const interaction = () => {
      activityAt.current = Date.now();
      schedule();
      if (hasActivityProp.current && !hadActivity && currentActivity.current) {
        scheduleActivity();
      }
    };
    const visibility = () => {
      void send();
      void sendActivity();
    };
    const leave = () => {
      // Best effort on exit; the server lease also expires if the tab closes abruptly.
      void axios.delete(`${BASE}/presence/${tabId}`, { timeout: 3000 }).catch(() => {});
    };
    for (const event of ["pointerdown", "keydown", "input", "dragstart", "drop"]) window.addEventListener(event, interaction, true);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", leave);
    const heartbeat = window.setInterval(() => {
      if (document.visibilityState === "visible" && navigator.onLine) {
        void send();
        void sendActivity();
      }
    }, 15000);
    void send();
    void sendActivity();
    return () => {
      stopped = true;
      controller.abort();
      notify.current = null;
      notifyActivity.current = null;
      window.clearTimeout(debounce);
      window.clearTimeout(activityDebounce);
      window.clearInterval(heartbeat);
      for (const event of ["pointerdown", "keydown", "input", "dragstart", "drop"]) window.removeEventListener(event, interaction, true);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, [enabled, canEditPlanning, username]);

  useEffect(() => { notify.current?.(); }, [scopesKey]);
  useEffect(() => { if (activityProvided) notifyActivity.current?.(); }, [activityKey, activityProvided]);

  return {
    editors: enabled ? editors : [],
    activities: enabled ? activities : [],
    connected: enabled && connected,
    publishing,
    tabId: tabIdRef.current,
  };
}
