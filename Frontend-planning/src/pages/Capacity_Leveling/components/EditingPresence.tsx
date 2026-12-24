import { useEffect, useMemo, useRef, useState } from "react";
import dayjs from "dayjs";
import {
  peerColorForUser,
  shortPeerName,
  type EditingScope,
  type EditingUser,
  type LivePeerActivity,
} from "../utils/editingPresence";

interface Props {
  editors: EditingUser[];
  activities?: readonly LivePeerActivity[];
  scopes?: EditingScope[];
  username?: string;
  connected: boolean;
  publishing?: boolean;
}

interface Participant {
  username: string;
  fullName: string;
  gate: string | null;
  action: LivePeerActivity["action"] | "editing";
  primaryLabel?: string | null;
  targetDate?: string | null;
  isSelf: boolean;
}

const ACTION_RANK: Record<LivePeerActivity["action"], number> = {
  viewing: 1,
  selecting: 2,
  dragging: 3,
};

const participantTooltip = (person: Participant): string => {
  const name = person.isSelf ? `${person.fullName} (you)` : person.fullName;
  if (person.action === "dragging") {
    const dest = person.targetDate ? ` → ${dayjs(person.targetDate).format("DD/MM")}` : "";
    return `${name} · Dragging ${person.primaryLabel || "card"}${dest}`;
  }
  if (person.gate) return `${name} · ${person.gate}`;
  return name;
};

const avatarInitials = (fullName: string, username: string): string => {
  const parts = (fullName || username || "?").trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return (parts[0] || "?").slice(0, 2).toUpperCase();
};

export function EditingPresence({
  editors,
  activities = [],
  username,
  connected,
}: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", close);
    window.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", escape);
    };
  }, [open]);

  // Unified list of everyone currently planning (1 row per person, Figma-style).
  const participants = useMemo<Participant[]>(() => {
    const bestActivity = new Map<string, LivePeerActivity>();
    for (const item of activities) {
      const prev = bestActivity.get(item.username);
      if (
        !prev ||
        ACTION_RANK[item.action] > ACTION_RANK[prev.action] ||
        (ACTION_RANK[item.action] === ACTION_RANK[prev.action] && item.updatedAt > prev.updatedAt)
      ) {
        bestActivity.set(item.username, item);
      }
    }

    const byUser = new Map<string, Participant>();
    for (const act of bestActivity.values()) {
      byUser.set(act.username, {
        username: act.username,
        fullName: act.fullName || act.username,
        gate: act.gate,
        action: act.action,
        primaryLabel: act.primaryLabel,
        targetDate: act.targetDate,
        isSelf: act.username === username,
      });
    }
    for (const editor of editors) {
      if (!byUser.has(editor.username)) {
        byUser.set(editor.username, {
          username: editor.username,
          fullName: editor.fullName || editor.username,
          gate: editor.scopes[0]?.gate ?? null,
          action: "editing",
          isSelf: editor.username === username,
        });
      }
    }

    return [...byUser.values()].sort((a, b) => {
      // Teammates first (most active first), then yourself at the end — like Figma's avatar stack.
      if (a.isSelf !== b.isSelf) return a.isSelf ? 1 : -1;
      const aDrag = a.action === "dragging" ? 1 : 0;
      const bDrag = b.action === "dragging" ? 1 : 0;
      if (aDrag !== bDrag) return bDrag - aDrag;
      return a.fullName.localeCompare(b.fullName);
    });
  }, [activities, editors, username]);

  const maxVisible = 4;
  const visible = participants.slice(0, maxVisible);
  const overflow = participants.length - visible.length;

  return (
    <div ref={root} className="relative flex items-center">
      {!connected ? (
        <span
          title="Reconnecting live presence…"
          className="inline-flex h-7 items-center gap-1.5 rounded-full border border-base-300 bg-base-100 px-2.5 text-[11px] font-medium text-base-content/55"
        >
          <span className="size-1.5 rounded-full bg-amber-400 animate-pulse" />
          <span>Connecting…</span>
        </span>
      ) : participants.length === 0 ? (
        <span
          title="Live presence connected"
          className="inline-flex h-7 items-center gap-1.5 rounded-full border border-base-300/80 bg-base-100 px-2.5 text-[11px] font-medium text-base-content/55"
        >
          <span className="size-1.5 rounded-full bg-emerald-500" />
          <span>Live</span>
        </span>
      ) : (
        <button
          type="button"
          aria-expanded={open}
          aria-controls="leveling-participants"
          onClick={() => setOpen((prev) => !prev)}
          title={participants.map(participantTooltip).join("\n")}
          className="group inline-flex items-center rounded-full p-0.5 transition-opacity hover:opacity-95 cursor-pointer focus-visible:outline-2 focus-visible:outline-primary"
        >
          <div className="flex items-center -space-x-1.5">
            {visible.map((person) => {
              const color = person.isSelf ? null : peerColorForUser(person.username);
              return (
                <span
                  key={person.username}
                  title={participantTooltip(person)}
                  style={
                    color
                      ? { backgroundColor: color.solid, color: "#ffffff" }
                      : undefined
                  }
                  className={`relative flex size-7 items-center justify-center rounded-full text-[10.5px] font-bold ring-2 ring-base-100 shadow-xs transition-transform group-hover:translate-y-[-1px] ${
                    person.isSelf ? "bg-[#4f46e5] text-white" : ""
                  }`}
                >
                  {avatarInitials(person.fullName, person.username)}
                  {person.action === "dragging" && (
                    <span className="absolute -bottom-0.5 -right-0.5 flex size-2.5 items-center justify-center rounded-full bg-base-100">
                      <span
                        className="size-1.5 rounded-full animate-ping"
                        style={{ backgroundColor: color?.solid ?? "#4f46e5" }}
                      />
                    </span>
                  )}
                </span>
              );
            })}
            {overflow > 0 && (
              <span className="flex size-7 items-center justify-center rounded-full bg-base-200 text-[10.5px] font-bold text-base-content/75 ring-2 ring-base-100 shadow-xs tabular-nums">
                +{overflow}
              </span>
            )}
          </div>
        </button>
      )}

      {open && connected && participants.length > 0 && (
        <div
          id="leveling-participants"
          className="absolute right-0 top-full z-[120] mt-2 w-64 max-w-[88vw] rounded-xl border border-base-300 bg-base-100 p-2 shadow-xl text-base-content"
        >
          <div className="flex items-center justify-between px-2 py-1 text-[10.5px] font-semibold text-base-content/55">
            <span>Planning now ({participants.length})</span>
            <span className="inline-flex items-center gap-1 text-emerald-600">
              <span className="size-1.5 rounded-full bg-emerald-500" />
              Live
            </span>
          </div>

          <ul className="mt-0.5 flex flex-col gap-0.5 max-h-64 overflow-y-auto thin-scrollbar">
            {participants.map((person) => {
              const color = person.isSelf ? null : peerColorForUser(person.username);
              return (
                <li
                  key={person.username}
                  className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-base-200/60 transition-colors"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      style={
                        color
                          ? { backgroundColor: color.solid, color: "#ffffff" }
                          : undefined
                      }
                      className={`flex size-6 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                        person.isSelf ? "bg-[#4f46e5] text-white" : ""
                      }`}
                    >
                      {avatarInitials(person.fullName, person.username)}
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1 text-xs font-semibold truncate">
                        <span className="truncate">
                          {shortPeerName(person.fullName, person.username)}
                        </span>
                        {person.isSelf && (
                          <span className="text-[10px] font-medium text-base-content/45 shrink-0">
                            (you)
                          </span>
                        )}
                      </div>
                      {person.action === "dragging" && (
                        <div
                          className="text-[10px] font-medium truncate text-(--peer)"
                          style={{ "--peer": color?.text ?? "#4f46e5" } as React.CSSProperties}
                        >
                          Dragging{person.targetDate ? ` → ${dayjs(person.targetDate).format("DD/MM")}` : "…"}
                        </div>
                      )}
                    </div>
                  </div>

                  {person.gate && (
                    <span className="shrink-0 rounded-md bg-base-200/80 px-1.5 py-0.5 text-[10px] font-semibold text-base-content/70">
                      {person.gate}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
