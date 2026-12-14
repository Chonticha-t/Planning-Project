export interface EditingScope {
  kind: "plan" | "capacity";
  gate: string;
  date: string | null;
}

export interface EditingUser {
  username: string;
  fullName: string;
  role: string;
  scopes: EditingScope[];
}

export type LiveActivityAction = "viewing" | "selecting" | "dragging";

export interface LiveBoardActivity {
  gate: string;
  action: LiveActivityAction;
  cardKeys: string[];
  primaryLabel?: string | null;
  targetDate?: string | null;
  reorderCardKey?: string | null;
  reorderPosition?: "before" | "after" | null;
}

export interface LivePeerActivity extends LiveBoardActivity {
  username: string;
  fullName: string;
  role: string;
  tabId: string;
  updatedAt: number;
}

export interface PeerColor {
  solid: string;
  border: string;
  softBg: string;
  text: string;
}

const PEER_PALETTE: readonly PeerColor[] = [
  { solid: "#e11d48", border: "#fb7185", softBg: "rgba(225, 29, 72, 0.08)", text: "#be123c" }, // rose
  { solid: "#059669", border: "#34d399", softBg: "rgba(5, 150, 105, 0.08)", text: "#047857" }, // emerald
  { solid: "#d97706", border: "#fbbf24", softBg: "rgba(217, 119, 6, 0.09)", text: "#b45309" }, // amber
  { solid: "#0284c7", border: "#38bdf8", softBg: "rgba(2, 132, 199, 0.08)", text: "#0369a1" }, // sky
  { solid: "#c026d3", border: "#e879f9", softBg: "rgba(192, 38, 211, 0.08)", text: "#a21caf" }, // fuchsia
  { solid: "#ea580c", border: "#fb923c", softBg: "rgba(234, 88, 12, 0.09)", text: "#c2410c" }, // orange
  { solid: "#0d9488", border: "#2dd4bf", softBg: "rgba(13, 148, 136, 0.08)", text: "#0f766e" }, // teal
  { solid: "#7c3aed", border: "#a78bfa", softBg: "rgba(124, 58, 237, 0.08)", text: "#6d28d9" }, // violet
];

export const uniqueScopes = (scopes: EditingScope[]): EditingScope[] => {
  let unique = [...new Map(scopes.map(scope => [JSON.stringify([scope.kind, scope.gate, scope.date]), scope])).values()];
  // Very large drafts use a whole-gate indication instead of exceeding the heartbeat limit.
  if (unique.length > 256) unique = [...new Map(unique.map(scope => [JSON.stringify([scope.kind, scope.gate]), { ...scope, date: null }])).values()];
  return unique.sort((a, b) => a.gate.localeCompare(b.gate) || a.kind.localeCompare(b.kind) || (a.date ?? "").localeCompare(b.date ?? ""));
};

export const scopesOverlap = (a: EditingScope, b: EditingScope): boolean =>
  a.gate === b.gate && (a.kind === "capacity" || b.kind === "capacity" || !a.date || !b.date || a.date === b.date);

export const conflictingEditors = (editors: EditingUser[], ownScopes: EditingScope[], username?: string): EditingUser[] =>
  editors.filter(editor => editor.username !== username && editor.scopes.some(scope => ownScopes.some(own => scopesOverlap(scope, own))));

export const describeScope = (scope: EditingScope): string =>
  scope.kind === "capacity" ? `Capacity · ${scope.gate}` : `Plan · ${scope.gate}${scope.date ? ` · ${scope.date.split("-").reverse().join("/")}` : ""}`;

export const peerColorForUser = (username: string): PeerColor => {
  let hash = 2166136261;
  for (let i = 0; i < username.length; i++) {
    hash ^= username.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return PEER_PALETTE[(hash >>> 0) % PEER_PALETTE.length];
};

export const shortPeerName = (fullName: string, username: string): string => {
  const source = (fullName || username || "Planner").trim();
  const firstToken = source.split(/\s+/)[0] || source;
  return firstToken.length > 16 ? `${firstToken.slice(0, 15)}…` : firstToken;
};

/**
 * Stable card identity key shared across browsers even when one user has an unsaved draft
 * moving the same lot to a different date.
 */
export const cardPresenceKey = (lot: {
  gate: string;
  label: string;
  workKey: string;
  kind?: "lot" | "need" | "unidentified";
}): string => {
  const trimmedLabel = (lot.label || "").trim();
  const upperLabel = trimmedLabel.toUpperCase();
  const isNeed =
    lot.kind === "need" ||
    lot.kind === "unidentified" ||
    !trimmedLabel ||
    upperLabel === "NEED WIP" ||
    upperLabel === "INPUT WIP";
  return isNeed ? `${lot.gate}|work|${lot.workKey}` : `${lot.gate}|lot|${trimmedLabel}`;
};

const ACTION_PRIORITY: Record<LiveActivityAction, number> = {
  viewing: 1,
  selecting: 2,
  dragging: 3,
};

export interface GatePeerActivityIndex {
  peersOnGate: LivePeerActivity[];
  byCardKey: Map<string, LivePeerActivity[]>;
  byTargetDate: Map<string, LivePeerActivity[]>;
  byReorderCardKey: Map<string, Array<{ peer: LivePeerActivity; position: "before" | "after" }>>;
}

/**
 * Indexes other planners' live activity on the currently displayed gate.
 * If the same colleague has multiple tabs open on the same gate, picks the highest-priority
 * (dragging > selecting > viewing) / most recently updated tab.
 */
export const indexGatePeerActivities = (
  activities: readonly LivePeerActivity[],
  gate: string,
  currentUsername?: string
): GatePeerActivityIndex => {
  const byUser = new Map<string, LivePeerActivity>();
  for (const item of activities) {
    if (item.gate !== gate) continue;
    if (currentUsername && item.username === currentUsername) continue;
    const prev = byUser.get(item.username);
    if (
      !prev ||
      ACTION_PRIORITY[item.action] > ACTION_PRIORITY[prev.action] ||
      (ACTION_PRIORITY[item.action] === ACTION_PRIORITY[prev.action] && item.updatedAt > prev.updatedAt)
    ) {
      byUser.set(item.username, item);
    }
  }

  const peersOnGate = [...byUser.values()].sort(
    (a, b) => ACTION_PRIORITY[b.action] - ACTION_PRIORITY[a.action] || a.username.localeCompare(b.username)
  );
  const byCardKey = new Map<string, LivePeerActivity[]>();
  const byTargetDate = new Map<string, LivePeerActivity[]>();
  const byReorderCardKey = new Map<string, Array<{ peer: LivePeerActivity; position: "before" | "after" }>>();

  for (const peer of peersOnGate) {
    if (peer.action === "selecting" || peer.action === "dragging") {
      for (const cardKey of peer.cardKeys) {
        const list = byCardKey.get(cardKey);
        if (list) list.push(peer);
        else byCardKey.set(cardKey, [peer]);
      }
    }
    if (peer.action === "dragging" && peer.targetDate) {
      const list = byTargetDate.get(peer.targetDate);
      if (list) list.push(peer);
      else byTargetDate.set(peer.targetDate, [peer]);
    }
    if (peer.action === "dragging" && peer.reorderCardKey && peer.reorderPosition) {
      const list = byReorderCardKey.get(peer.reorderCardKey);
      const entry = { peer, position: peer.reorderPosition };
      if (list) list.push(entry);
      else byReorderCardKey.set(peer.reorderCardKey, [entry]);
    }
  }

  return { peersOnGate, byCardKey, byTargetDate, byReorderCardKey };
};
