/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import {
  cardPresenceKey,
  indexGatePeerActivities,
  peerColorForUser,
  shortPeerName,
  uniqueScopes,
  type EditingScope,
  type LivePeerActivity,
} from "./editingPresence.ts";

const scope = (gate = "FVAC", date: string | null = "2026-11-12", kind: "plan" | "capacity" = "plan"): EditingScope => ({ kind, gate, date });

test("scope lists are stable and bounded for large drafts", () => {
  assert.deepEqual(uniqueScopes([scope("FIN"), scope(), scope()]), uniqueScopes([scope(), scope("FIN")]));
  const large = Array.from({ length: 300 }, (_, index) => scope("FVAC", `2026-${index}`));
  assert.deepEqual(uniqueScopes(large), [scope("FVAC", null)]);
});

test("cardPresenceKey stays stable across dates for physical lots and uses workKey for Need WIP", () => {
  assert.equal(
    cardPresenceKey({ gate: "FVAC", label: " 2605-001 ", workKey: "w1", kind: "lot" }),
    "FVAC|lot|2605-001"
  );
  assert.equal(
    cardPresenceKey({ gate: "FVAC", label: "Need WIP", workKey: "need-42", kind: "need" }),
    "FVAC|work|need-42"
  );
  assert.equal(
    cardPresenceKey({ gate: "FVAC", label: "Input WIP", workKey: "need-43" }),
    "FVAC|work|need-43"
  );
  assert.equal(peerColorForUser("tong").solid, peerColorForUser("tong").solid);
  assert.equal(shortPeerName("Tong Jinda", "tong"), "Tong");
});

test("indexGatePeerActivities excludes self, prefers dragging tab per user, and indexes cards/targets/reorders", () => {
  const activities: LivePeerActivity[] = [
    {
      username: "me",
      fullName: "Me",
      role: "planner",
      tabId: "t0",
      gate: "FVAC",
      action: "dragging",
      cardKeys: ["FVAC|lot|1"],
      targetDate: "2026-11-15",
      updatedAt: 100,
    },
    {
      username: "tong",
      fullName: "Tong Jinda",
      role: "planner",
      tabId: "t1",
      gate: "FVAC",
      action: "viewing",
      cardKeys: [],
      updatedAt: 200,
    },
    {
      username: "tong",
      fullName: "Tong Jinda",
      role: "planner",
      tabId: "t2",
      gate: "FVAC",
      action: "dragging",
      cardKeys: ["FVAC|lot|2605-001"],
      primaryLabel: "PRD-A · 2605-001",
      targetDate: "2026-11-15",
      reorderCardKey: "FVAC|lot|2605-002",
      reorderPosition: "after",
      updatedAt: 150,
    },
    {
      username: "yo",
      fullName: "Yo Planner",
      role: "planner",
      tabId: "t3",
      gate: "FIN",
      action: "selecting",
      cardKeys: ["FIN|lot|99"],
      updatedAt: 300,
    },
  ];
  const indexed = indexGatePeerActivities(activities, "FVAC", "me");
  assert.equal(indexed.peersOnGate.length, 1);
  assert.equal(indexed.peersOnGate[0].action, "dragging");
  assert.equal(indexed.byCardKey.get("FVAC|lot|2605-001")?.[0].username, "tong");
  assert.equal(indexed.byTargetDate.get("2026-11-15")?.[0].username, "tong");
  assert.deepEqual(indexed.byReorderCardKey.get("FVAC|lot|2605-002")?.[0].position, "after");
});
