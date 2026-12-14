# Keep Passed Lots on Full Sync / Reset Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** เมื่อ Update Lots ทั้ง gate, Reset to Required หรือ Update Lots แบบเลือก lot แล้ว Save ให้ lot ที่ผ่าน gate นั้นแล้วยังอยู่ใน revision ใหม่ที่วัน planned เดิม

**Architecture:** เพิ่ม helper แบบ pure ใน `capacityLeveling.js` ที่เลือก locked rows ที่ถูกแทนด้วย live แต่ผ่าน gate แล้ว แล้วให้ `composeSourceRows` ใน router ใช้ helper นี้ทั้งตอน `/load` (preview) และ `/save` ฝั่ง server เป็นเจ้าของวัน planned ของการ์ดที่ผ่านแล้วในทุกโหมด save ฝั่ง frontend เลิกนับการ์ดพวกนี้เป็น draft move และเลิกส่ง move ของมัน

**Tech Stack:** Node.js + Express (CommonJS), `node --test`, React 19 + TypeScript (Node type stripping สำหรับ test)

**Spec:** `docs/superpowers/specs/2026-12-14-keep-passed-lots-on-sync-design.md`

## Global Constraints

- "ผ่าน gate แล้ว" = แถวที่ได้ `passed_gate === true` จาก `mergeLiveStatusIntoLockedRows` ร่วมกับหลักฐานจาก `readPassedRows` (Summary Gate passed, lot อยู่ gate ถัดไป, `gate_output_log`) และไม่มีแถว live ที่ gate นั้น ห้ามเพิ่มหลักฐานแบบใหม่
- ช่วงที่เก็บ: วัน planned (การ์ดของ revision ก่อนหน้า ถ้าไม่มีใช้ `arrive_by`) `>=` วันที่ 1 ของเดือนก่อน เทียบกับ `CURRENT_DATE` ของ database
- วัน planned ของการ์ดที่ผ่านแล้วเป็นของ server ในทุก save mode (`normal`, `sync`, `reset`) และ `/save` ไม่สนใจ move จาก client สำหรับการ์ดนั้น
- `/load` (preview) และ `/save` ต้องเลือกแถวผ่าน `composeSourceRows` ตัวเดียวกัน ส่วน `/current` ไม่ยกแถวมา (ไม่มี live gate)
- ไม่แก้ database schema และไม่แก้ smartfactory
- Frontend test: import แบบ relative พร้อมนามสกุล `.ts`, ใช้ `import type` สำหรับ import ที่เป็น type เท่านั้น, ไม่มี enum/namespace/JSX
- ข้อมูลตั้งต้น: backend `npm test` มี test ที่ fail อยู่แล้ว 2 ตัว (`load cache reuses a complete view…` ใน `capacityLeveling.test.js` และ `unit switching uses cached quantities…` ใน `planningSummaryGateRealtime.test.js`) และควรยัง fail อยู่ 2 ตัวนี้เท่านั้น ส่วน frontend ผ่าน 189/189

## Review Focus

1. Lot ที่มีหลาย SO allocation (การ์ดใบเดียวแต่หลายแถว) ต้องถูกยกมาทุกแถวและได้ card key เดิม → test ใน Task 1 (`L-DONE` สองแถว)
2. Need WIP / unidentified บน gate ที่ reset ต้องไม่ถูกยกมา → test ใน Task 1 (แถว need_wip)
3. วัน planned เดิมของการ์ดที่ผ่านแล้วกลายเป็นวันปิด แต่ client เก่ายังส่ง move นั้นมา: save ต้องไม่ถูกปฏิเสธ → test ใน Task 2 (special day off วันที่ 2026-11-18)
4. ขอบช่วงเวลา: plan ไว้วันที่ 1 ของเดือนก่อนพอดีต้องเก็บ, วันก่อนหน้านั้นต้องตัด → test ใน Task 1 (`L-EDGE` / `L-OLD`)
5. Update Lots แบบเลือก lot ที่เลือก lot ที่เพิ่งผ่าน gate → test ใน Task 3 (`syncLots` กับ `L-WAIT`)

---

### Task 1: Pure helpers สำหรับช่วงเวลาและการยกแถวที่ผ่านแล้ว

**Files:**
- Modify: `Backend-planning/routes/10.17.87.244/Planning System/Capacity Leveling/capacityLeveling.js` (เพิ่ม 2 ฟังก์ชันและ export)
- Test: `Backend-planning/test/capacityLeveling.test.js` (เพิ่มใน `require` ที่บรรทัด 4–8 และเพิ่ม test 2 ตัว)

**Interfaces:**
- Produces:
  - `firstDayOfPreviousMonth(today: string): string` คืนค่า `YYYY-MM-DD` ของวันที่ 1 ของเดือนก่อน `today` (คำนวณแบบ UTC)
  - `keepPassedLockedRows(droppedRows: object[], evidenceRows: object[], plannedDateByCard: Map<string, string>, since: string): object[]` คืน `mergeLiveStatusIntoLockedRows(droppedRows, evidenceRows)` เฉพาะแถวที่ `passed_gate === true` และ `(plannedDateByCard.get(\`${row.card_key}|${row.gate_name}\`) ?? row.arrive_by) >= since` โดยลำดับแถวเหมือนเดิม

- [ ] **Step 1: เขียน test ที่ fail**

```js
test("firstDayOfPreviousMonth crosses years and month lengths", () => {
  assert.equal(firstDayOfPreviousMonth("2026-12-14"), "2026-11-01");
  assert.equal(firstDayOfPreviousMonth("2026-01-05"), "2025-12-01");
  assert.equal(firstDayOfPreviousMonth("2026-03-31"), "2026-02-01");
});

test("keepPassedLockedRows keeps every allocation of a passed lot planned on or after the window start", () => {
  const at = (lot, extra = {}) => work({ gate_name: "FVAC", lot_no: lot, arrive_by: "2026-12-15",
    card_key: `LOT:${lot}@${extra.arrive_by ?? "2026-12-15"}`, ...extra });
  const dropped = [
    at("L-DONE"), at("L-DONE", { due_date: "2026-12-30" }), // two SO allocations of one lot
    at("L-BACK"),                                            // back at FVAC for rework
    at("L-GONE"),                                            // left without evidence
    at("L-EDGE", { arrive_by: "2026-10-31" }),               // its card is planned on the window start
    at("L-OLD", { arrive_by: "2026-10-30" }),                // no card date: arrive_by is before the window
    work({ gate_name: "FVAC", lot_no: null, gate_state: "need_wip", status: "need wip", arrive_by: "2026-12-15" }),
  ];
  const passedRow = (lot) => ({ gate_name: "FVAC", lot_no: lot, prd_name: "PRD-A", gate_state: "passed",
    current_gate: "FADL", proc_disp: "X", is_hold: false });
  const evidence = [passedRow("L-DONE"), passedRow("L-EDGE"), passedRow("L-OLD"), passedRow("L-BACK"),
    work({ gate_name: "FVAC", lot_no: "L-BACK", gate_state: "in_gate" })];
  const planned = new Map([["LOT:L-DONE@2026-12-15|FVAC", "2026-12-16"], ["LOT:L-EDGE@2026-10-31|FVAC", "2026-11-01"]]);
  const kept = keepPassedLockedRows(dropped, evidence, planned, "2026-11-01");
  assert.deepEqual(kept.map((row) => [row.lot_no, row.due_date, row.passed_gate, row.card_key]), [
    ["L-DONE", "2026-11-25", true, "LOT:L-DONE@2026-12-15"],
    ["L-DONE", "2026-12-30", true, "LOT:L-DONE@2026-12-15"],
    ["L-EDGE", "2026-11-25", true, "LOT:L-EDGE@2026-10-31"],
  ]);
  assert.deepEqual(keepPassedLockedRows(dropped, evidence, planned, "2026-11-02").map((row) => row.lot_no), ["L-DONE", "L-DONE"]);
});
```

- [ ] **Step 2: รัน test ให้เห็นว่า fail**

Run: `cd Backend-planning && node --test --test-name-pattern="firstDayOfPreviousMonth|keepPassedLockedRows" test/capacityLeveling.test.js`
Expected: FAIL (`firstDayOfPreviousMonth is not a function`)

- [ ] **Step 3: เขียน `firstDayOfPreviousMonth` และ `keepPassedLockedRows` ใน `capacityLeveling.js`** วางต่อจาก `mergeLiveStatusIntoLockedRows` แล้วเพิ่มทั้งสองตัวใน `module.exports`

- [ ] **Step 4: รัน test ให้ผ่าน**

Run: คำสั่งเดียวกับ Step 2
Expected: PASS 2 tests

- [ ] **Step 5: Commit**

```bash
git add "Backend-planning/routes/10.17.87.244/Planning System/Capacity Leveling/capacityLeveling.js" Backend-planning/test/capacityLeveling.test.js
git commit -m "feat(capacity-leveling): helpers to keep passed lots dropped by a live sync"
```

---

### Task 2: Server เป็นเจ้าของวัน planned ของการ์ดที่ผ่าน gate แล้ว ในทุก save

**Files:**
- Modify: `Backend-planning/routes/10.17.87.244/Planning System/Capacity Leveling/capacityLevelingRouter.js` (handler `POST /save`)
- Test: `Backend-planning/test/capacityLeveling.test.js`

**Interfaces:**
- Consumes: ไม่มี (ใช้ `cards` จาก `buildArrivalCards(sourceRows, [], today, config)` ที่มีอยู่แล้วใน `/save`)
- Produces: กติกาใน `/save`: ให้ `passedKeys = Set` ของ `` `${card.workKey}|${card.gate}` `` สำหรับการ์ดที่ `card.passedGate && modes.has(card.gate)`
  - move จาก client ที่ key อยู่ใน `passedKeys` ถูกตัดทิ้งก่อนตรวจ `missing`, lead time และวันปิด
  - ใน `keptMoves` move ก่อนหน้าที่ key อยู่ใน `passedKeys` ถูกเก็บไว้ทุกโหมด (รวม `reset`) และทุกวัน

- [ ] **Step 1: เขียน test ที่ fail**

```js
test("a passed card keeps its saved planned date on every save; a client move for it is ignored, even onto a closed day", async () => {
  const rowBase = { gate_name: "FVAC", prev_gate: null, prev_must_out: null, next_gate: null, next_must_out: null };
  const done = work({ ...rowBase, lot_no: "L-DONE", arrive_by: "2026-11-16", pri: 1 });
  const wait = work({ ...rowBase, lot_no: "L-WAIT", arrive_by: "2026-11-16", pri: 2 });
  let live = [done, wait];
  let passed = [];
  let specials = [];
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.capacity_special_day/, () => specials],
    [/gate_state = 'passed'/, () => passed],
    [/planning_summary_gate/, () => live],
  ]);
  const plannedOf = (revisionNo, lot) => pool.planTables.cards
    .find((card) => card.gate_name === "FVAC" && card.revisionNo === revisionNo && card.lot_no === lot)?.planned_date;
  await withApi(pool, async (api) => {
    const moveDone = { workKey: arrivalWorkKey(done), gate: "FVAC", plannedDate: "2026-11-18" };
    const moveWait = { workKey: arrivalWorkKey(wait), gate: "FVAC", plannedDate: "2026-11-17" };
    assert.equal((await api("/save", { method: "POST", body: saveBody({ moves: [moveDone] }) })).status, 200);
    live = [wait];
    passed = [{ gate_name: "FVAC", lot_no: "L-DONE", prd_name: "PRD-A", item: "94-1", po_no: null, due_date: "2026-11-25",
      gate_state: "passed", current_gate: "FADL", proc_disp: "A", is_hold: false }];
    // The client no longer sends the passed card's move: its date stays.
    assert.equal((await api("/save", { method: "POST", body: saveBody({ base: { FVAC: 1 }, moves: [moveWait] }) })).status, 200);
    assert.equal(plannedOf(2, "L-DONE"), "2026-11-18");
    // A stale client still sending the passed card's move, whose day is now closed, is ignored, not refused.
    specials = ["day", "night"].map((shift_code) => ({ gate_name: "FVAC", shift_code, special_date: "2026-11-18", day_type: "off", mc: null }));
    const stale = await api("/save", { method: "POST",
      body: saveBody({ base: { FVAC: 2 }, moves: [moveWait, moveDone] }) });
    assert.equal(stale.status, 200);
    assert.deepEqual((await stale.json()).data.unchanged, ["FVAC"]);
    assert.deepEqual(revisionsOf(pool, "FVAC"), [1, 2]);
  });
});
```

- [ ] **Step 2: รัน test ให้เห็นว่า fail**

Run: `cd Backend-planning && node --test --test-name-pattern="a passed card keeps its saved planned date" test/capacityLeveling.test.js`
Expected: FAIL (`plannedOf(2, "L-DONE")` ได้ `undefined`/`2026-11-16` แทน `2026-11-18`)

- [ ] **Step 3: ทำตามกติกา `passedKeys` ใน handler `POST /save`** ต่อจากบรรทัดที่สร้าง `source` ใน `capacityLevelingRouter.js`: กรอง `moves` และเพิ่มเงื่อนไขใน `keptMoves` ตาม Interfaces

- [ ] **Step 4: รัน test ให้ผ่าน และรัน capacityLeveling ทั้งไฟล์**

Run: `cd Backend-planning && node --test test/capacityLeveling.test.js`
Expected: test ใหม่ PASS ส่วนที่ fail มีแค่ `load cache reuses a complete view…` ที่ fail อยู่ก่อนแล้ว

- [ ] **Step 5: Commit**

```bash
git add "Backend-planning/routes/10.17.87.244/Planning System/Capacity Leveling/capacityLevelingRouter.js" Backend-planning/test/capacityLeveling.test.js
git commit -m "feat(capacity-leveling): a passed card keeps its saved planned date on every save"
```

---

### Task 3: Full sync, reset และ selective sync เก็บ lot ที่ผ่านแล้ว

**Files:**
- Modify: `Backend-planning/routes/10.17.87.244/Planning System/Capacity Leveling/capacityLevelingRouter.js` (`composeSourceRows`, caller ใน `handleLoad` และ `POST /save`)
- Modify: `CLAUDE.md` (bullet `/load keeps every saved gate…` บรรทัดที่ 73)
- Test: `Backend-planning/test/capacityLeveling.test.js`

**Interfaces:**
- Consumes: `firstDayOfPreviousMonth`, `keepPassedLockedRows` (Task 1) และกติกา `passedKeys` (Task 2) ซึ่งทำให้ reset ได้วัน planned เดิม
- Produces: `composeSourceRows(state, liveRows, liveGates = new Set(), syncLotsByGate = new Map(), passedRows = [], keepPassedSince = null)`
  - `keepPassedSince` เป็น `null` แปลว่าไม่ยกแถว ใช้กับ `/current`
  - ถ้าไม่เป็น `null` จะต่อท้ายผลด้วย `keepPassedLockedRows(state.lockedRows ที่ถูกตัด, [...liveRows, ...passedRows], plannedDateByCard, keepPassedSince)`
  - "ถูกตัด" คือแถวของ gate ใน `liveGates` หรือแถวที่ตรงกับ `syncLotsByGate`
  - `plannedDateByCard` สร้างจาก `state.gateCards` โดย key เป็น `` `${card.card_key}|${card.gate_name}` `` และ value เป็น `card.planned_date`
  - `handleLoad` และ `/save` ส่ง `firstDayOfPreviousMonth(today)`

- [ ] **Step 1: เขียน test ที่ fail**

```js
test("full sync, reset and selective sync keep the gate's passed lots planned since the 1st of last month on their saved date", async () => {
  const at = (lot, extra = {}) => work({ gate_name: "FVAC", lot_no: lot, arrive_by: "2026-12-15", prev_gate: null,
    prev_must_out: null, next_gate: null, next_must_out: null, ...extra });
  const first = [at("L-DONE"), at("L-WAIT"), at("L-BACK"), at("L-GONE"), at("L-OLD", { arrive_by: "2026-10-30" })];
  const passedRow = (lot) => ({ gate_name: "FVAC", lot_no: lot, prd_name: "PRD-A", item: "94-1", po_no: null,
    due_date: "2026-11-25", gate_state: "passed", current_gate: "FADL", proc_disp: "A", is_hold: false });
  let live = first;
  let passed = [];
  let outputLog = [];
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-12-14" }]],
    [/FROM planning\.gate_output_log/, () => outputLog],
    [/gate_state = 'passed'/, () => passed],
    [/planning_summary_gate/, () => live],
  ]);
  const lotsOf = (cards) => cards.map((card) => card.lotNo ?? card.lot_no).sort();
  const revisionCards = (revisionNo) => pool.planTables.cards.filter((card) => card.gate_name === "FVAC" && card.revisionNo === revisionNo);
  const url = "/load?startdate=2026-12-14&stopdate=2026-12-27&refresh=true";
  await withApi(pool, async (api) => {
    const moveDone = { workKey: arrivalWorkKey(first[0]), gate: "FVAC", plannedDate: "2026-12-16" };
    assert.equal((await api("/save", { method: "POST", body: saveBody({ moves: [moveDone] }) })).status, 200);
    // L-DONE and L-OLD passed FVAC; L-BACK is back for rework; L-GONE left without passing; L-NEW is new.
    live = [at("L-WAIT"), at("L-BACK"), at("L-NEW", { arrive_by: "2026-12-17" })];
    passed = [passedRow("L-DONE"), passedRow("L-OLD")];
    outputLog = [{ gate_name: "FVAC", lot_no: "L-BACK", prd_name: "PRD-A", next_gate: "FADL" }];

    const preview = (await (await api(`${url}&sync=FVAC`)).json()).data;
    assert.deepEqual(lotsOf(preview.cards), ["L-BACK", "L-DONE", "L-NEW", "L-WAIT"]);
    const doneCard = preview.cards.find((card) => card.lotNo === "L-DONE");
    assert.deepEqual([doneCard.passedGate, doneCard.plannedDate], [true, "2026-12-16"]);
    assert.equal(preview.cards.find((card) => card.lotNo === "L-BACK").passedGate, false);

    assert.equal((await api("/save", { method: "POST", body: saveBody({ base: { FVAC: 1 }, mode: "sync", gates: ["FVAC"] }) })).status, 200);
    assert.deepEqual(lotsOf(revisionCards(2)), lotsOf(preview.cards));
    assert.equal(revisionCards(2).find((card) => card.lot_no === "L-DONE").planned_date, "2026-12-16");
    const current = (await (await api("/current")).json()).data;
    assert.equal(current.snapshot.cards.find((card) => card.lotNo === "L-DONE").passedGate, true);

    // Reset: the passed lot keeps its date.
    const reset = (await (await api(`${url}&reset=FVAC`)).json()).data;
    assert.equal(reset.cards.find((card) => card.lotNo === "L-DONE").plannedDate, "2026-12-16");
    assert.equal((await api("/save", { method: "POST", body: saveBody({ base: { FVAC: 2 }, mode: "reset", gates: ["FVAC"] }) })).status, 200);
    assert.equal(revisionCards(3).find((card) => card.lot_no === "L-DONE").planned_date, "2026-12-16");

    // Selective Update Lots naming a lot that just passed keeps it; one with no evidence still goes.
    live = [at("L-BACK")];
    passed = [passedRow("L-DONE"), passedRow("L-WAIT")];
    const selective = (await (await api("/load", { method: "POST", body: { startdate: "2026-12-14", stopdate: "2026-12-27",
      refresh: true, syncLots: { FVAC: ["L-WAIT", "L-NEW"] } } })).json()).data;
    assert.deepEqual(lotsOf(selective.cards), ["L-BACK", "L-DONE", "L-WAIT"]);
    assert.equal(selective.cards.find((card) => card.lotNo === "L-WAIT").passedGate, true);
  }, { cacheOptions: { ttlMs: 0 }, inGateCacheOptions: { ttlMs: 0 } });
});
```

- [ ] **Step 2: รัน test ให้เห็นว่า fail**

Run: `cd Backend-planning && node --test --test-name-pattern="full sync, reset and selective sync keep" test/capacityLeveling.test.js`
Expected: FAIL ที่ `lotsOf(preview.cards)` (ไม่มี `L-DONE`)

- [ ] **Step 3: แก้ `composeSourceRows` ตาม Interfaces และส่ง `firstDayOfPreviousMonth(today)` จาก `handleLoad` และ `POST /save`** ส่วน `/current` ไม่ต้องแก้

- [ ] **Step 4: รัน test ทั้ง backend**

Run: `cd Backend-planning && npm test`
Expected: test ใหม่ PASS ส่วนที่ fail มีแค่ 2 ตัวเดิม (ดู Global Constraints) ถ้ามี test เรื่อง sync/reset ตัวอื่นที่ fail เพราะคาดว่า lot ที่มีหลักฐานว่าผ่านแล้วจะหาย ให้แก้ค่าที่คาดตามกติกาใหม่ แล้วรายงานชื่อ test นั้น

- [ ] **Step 5: แก้ `CLAUDE.md`** เพิ่มต่อท้าย bullet ที่ขึ้นต้นด้วย `` `/load` keeps every saved gate on its revision's locked baseline `` (หลังคำว่า "so ask before changing it."):

```
A sync or reset of a gate keeps the lots of its current revision that already passed the gate (the same evidence as `passedGate`, and no live row at the gate) and are planned on or after the 1st of the previous month, on their saved planned date (`keepPassedLockedRows`). A passed card's planned date always comes from the previous revision; `/save` ignores client moves for it.
```

- [ ] **Step 6: Commit**

```bash
git add "Backend-planning/routes/10.17.87.244/Planning System/Capacity Leveling/capacityLevelingRouter.js" Backend-planning/test/capacityLeveling.test.js CLAUDE.md
git commit -m "feat(capacity-leveling): full sync and reset keep lots that already passed the gate"
```

---

### Task 4: Frontend ไม่นับการ์ดที่ผ่านแล้วเป็น draft, reset ไม่ย้ายวันของการ์ดเหล่านั้น และแก้ข้อความ Reset

**Files:**
- Modify: `Frontend-planning/src/pages/Capacity_Leveling/utils/gateDraft.ts`
- Modify: `Frontend-planning/src/pages/Capacity_Leveling/main/Capacity_Leveling.tsx` (บรรทัด 330, 763, 922, 980)
- Modify: `Frontend-planning/src/pages/Capacity_Leveling/components/ResetRequiredModal.tsx` (ย่อหน้าแรกของ description)
- Test: `Frontend-planning/src/pages/Capacity_Leveling/utils/gateDraft.test.ts`

**Interfaces:**
- Consumes: กติกาจาก Task 2 (server เก็บวันของการ์ดที่ผ่านแล้วเอง จึงไม่ต้องส่ง move ของมัน)
- Produces:
  - `draftCompareDate(lot: Pick<LotItem, "gate" | "baseDate" | "savedDate" | "passedGate">, resetGates: ReadonlySet<string>): string` คืน `lot.baseDate` เมื่อ gate อยู่ใน `resetGates` และ `!lot.passedGate` ไม่อย่างนั้นคืน `lot.savedDate`
  - `summarizeGateDrafts` ใช้ `draftCompareDate`
  - `buildGateSaveEntries` ข้าม lot ที่ `passedGate`

- [ ] **Step 1: เขียน test ที่ fail** ใน `gateDraft.test.ts` (เพิ่ม `draftCompareDate` ใน import)

```ts
test("a passed card on a reset gate is compared with its saved date and never sent as a move", () => {
  const passed = { ...lot("FIN", "P", { base: "2026-12-05", saved: "2026-12-08" }), passedGate: true } as LotItem;
  const open = lot("FIN", "Q", { base: "2026-12-05", saved: "2026-12-08" });
  const reset = new Set(["FIN"]);
  assert.equal(draftCompareDate(passed, reset), "2026-12-08");
  assert.equal(draftCompareDate(open, reset), "2026-12-05");
  assert.equal(draftCompareDate(open, new Set()), "2026-12-08");
  assert.deepEqual(summarizeGateDrafts([passed], [], new Map(), new Map(), [], ["FIN"], reset)
    .map((item) => [item.gate, item.movedCards]), [["FIN", 0]]);
  const [entry] = buildGateSaveEntries([passed, open], [], new Map(), TODAY, ["FIN"], () => 1, () => "normal");
  assert.deepEqual(entry.moves, [{ workKey: "LOT:Q@2026-12-05", gate: "FIN", plannedDate: "2026-12-08" }]);
});
```

- [ ] **Step 2: รัน test ให้เห็นว่า fail**

Run: `cd Frontend-planning && node --test src/pages/Capacity_Leveling/utils/gateDraft.test.ts`
Expected: FAIL (`draftCompareDate` ไม่ได้ถูก export)

- [ ] **Step 3: เขียน `draftCompareDate` ใน `gateDraft.ts`** ให้ `summarizeGateDrafts` ใช้ และเพิ่ม `!lot.passedGate` ในเงื่อนไข moves ของ `buildGateSaveEntries`

- [ ] **Step 4: รัน test ให้ผ่าน**

Run: `cd Frontend-planning && node --test src/pages/Capacity_Leveling/utils/gateDraft.test.ts`
Expected: PASS ทุก test ในไฟล์

- [ ] **Step 5: แก้ `Capacity_Leveling.tsx` และ `ResetRequiredModal.tsx`**
  - บรรทัด 330: `reset.has(item.gate) && !item.passedGate ? { ...item, plannedDate: item.baseDate } : item`
  - บรรทัด 763 และ 922: เปลี่ยน `(resetGates.has(lot.gate) ? lot.baseDate : lot.savedDate)` เป็น `draftCompareDate(lot, resetGates)`
  - บรรทัด 980: `const fromDate = draftCompareDate(lot, resetGates);`
  - `ResetRequiredModal.tsx` ย่อหน้าแรกเปลี่ยนเป็น `Arrival dates and card ordering of the chosen gates go back to the latest <strong>Summary Gate</strong> schedule, including new lots. Lots that already passed the gate stay on their planned date. Other gates keep their plan and draft.` (คง `<strong className="text-base-content">` เดิมไว้)

- [ ] **Step 6: ตรวจทั้ง frontend**

Run: `cd Frontend-planning && npm test && npm run lint && npx tsc -p tsconfig.app.json --noCheck false --noEmit`
Expected: `npm test` ผ่าน 190/190, lint ไม่มี error ใหม่ในไฟล์ที่แก้, tsc ไม่มี error ใหม่ในไฟล์ที่แก้ (ไฟล์อื่นมี error อยู่ก่อนแล้ว ให้อ่านเฉพาะไฟล์ที่แก้)

- [ ] **Step 7: Commit**

```bash
git add Frontend-planning/src/pages/Capacity_Leveling/utils/gateDraft.ts Frontend-planning/src/pages/Capacity_Leveling/utils/gateDraft.test.ts Frontend-planning/src/pages/Capacity_Leveling/main/Capacity_Leveling.tsx Frontend-planning/src/pages/Capacity_Leveling/components/ResetRequiredModal.tsx
git commit -m "feat(capacity-leveling): passed cards are not draft moves and keep their date on reset"
```
