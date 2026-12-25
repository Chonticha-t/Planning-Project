# รายงานวิเคราะห์ข้อขัดแย้งระหว่างระบบและปัญหาที่กระทบผู้ใช้ (Full Planning System Audit)

รายงานนี้ตรวจสอบจากโค้ดจริงทั้งฝั่ง **Backend (`Backend-planning`)** และ **Frontend (`Frontend-planning`)** ครบทุกโมดูลในระบบ Planning รวมถึงผลรัน Unit Tests และ TypeScript Type-Check เพื่อแยกแยะ **ข้อขัดแย้งระหว่างระบบ (Cross-System Conflicts)**, **บั๊กที่กระทบผู้ใช้โดยตรง (Confirmed Bugs)** และ **ความเสี่ยงด้าน UX / Operational**

---

## ภาพรวมจุดขัดแย้งระหว่างระบบ (Cross-System Conflict Map)

```mermaid
flowchart LR
  SB["SO Balance<br/>(PO Return: 2Z / OPR)"] -->|"1. ไม่ล็อกร่วม & Assign ไม่เช็ก PO Return"| PS["Planning Summary<br/>(Skip Due / Assign Due)"]
  SB -->|"2. Total SO รวม OPR skipped<br/>แต่ Overview ตัดออก"| OV["Planning Overview"]
  PS -->|"3. ไม่ invalidate cache<br/>และไม่อัปเดต Summary Gate"| SG["Planning Summary Gate"]
  SG -->|"4. GateFlowCards ตัด overdue ออก<br/>Sheet Math.ceil ต่างจาก CL"| CL["Capacity Leveling"]
  CL -->|"5. Save/Reset/Restore ไม่เคลียร์ in_gate_order<br/>6. 00:00 ล้าง order กลางกะดึก"| IG["Planning In Gate"]
  CL -.->|"7. passedGate vs gate_output_log<br/>ซ่อนงาน Rework & 3 กฎ 'วันนี้' ชนกัน"| IG
  AUTH["Core: Auth 1h / Failover / PWA"] -.->|"8. Token หมดอายุกลางทางไม่ refresh<br/>9. Failover ไม่ล้าง memory cache ทุกตัว"| CL
```

---

## สรุปภาพรวมตามระดับความรุนแรง

| ระดับ | จำนวนจุดสำคัญ | ลักษณะผลกระทบต่อผู้ใช้ |
|---|---|---|
| **P0 — วิกฤต (ระบบพัง / ข้อมูลหาย / ล็อกตาย)** | **7 จุด** | Save ไม่ได้ถาวร (409 Deadlock), งานหายจากบอร์ด/คิว, ทับงานเพื่อนร่วมทีมเงียบ ๆ, ตัวเลขหน้างานผิดพลาดหนัก |
| **P1 — สูง (ขัดแย้งระหว่างระบบ / ตัวเลขไม่ตรงกัน)** | **14 จุด** | กฎข้ามหน้าขัดกัน, กะดึกเปลี่ยนคิวเองตอนเที่ยงคืน, ปุ่ม/ตัวกรอง/ค้นหาใช้งานไม่ได้จริง, แคช/Failover ค้าง |
| **P2 — กลาง (UX Trap / ข้อมูลคลาดเคลื่อนบางกรณี)** | **15+ จุด** | ป้ายกำกับหลอกตา, Export ไม่ตรงหน้าจอ, โมดูลยังสร้างไม่เสร็จแต่โชว์บนเมนูหลัก, Test/TS ซ่อนบั๊ก |

---

## ส่วนที่ 1: ข้อขัดแย้งระหว่างระบบที่กระทบผู้ใช้หนักที่สุด (Cross-System Conflicts)

### 1.1 `SO Balance` (PO Return OPR) ขัดแย้งกับ `Planning Summary` (Assign Due) — ตรวจทางเดียว & ลอตหายเงียบ
> [!CAUTION]
> สามารถเกิดสถานะข้อมูลขัดกันในฐานข้อมูล และทำให้ Lot ที่ Assign ไปแล้ว **หายไปจากหน้า Planning Summary แบบไม่มีปุ่ม Undo**

- **ต้นเหตุในโค้ด:**
  - `SO Balance` ([SO Balance.js](Backend-planning/routes/10.17.87.244/Planning%20System/SO%20Balance/SO%20Balance.js#L664-L679)) ป้องกันไม่ให้กด PO Return (OPR) ถ้ามี Lot ถูก Assign อยู่ที่ Due Date นั้น (`planning_lot_assign`)
  - แต่ฝั่ง `Planning Summary` ([Planning Summary.js](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20Summary/Planning%20Summary.js#L1621-L1708)) **ไม่เคยเช็ก `planning.so_balance_po_return`** และไม่เช็กด้วยว่า `target_due_date` ยังมีอยู่จริงหรือไม่ รวมถึง `POST /stock_skip` ไม่ได้ใช้ advisory lock (`SUMMARY_WRITE_LOCK_KEY`) ร่วมกัน
  - เมื่อ `target_due_date` หายไป (เพราะเป็น PO Return, Ready, 2Z, หรือ SO ปิดไปแล้ว) `reallocateProductWithSkips` ([Planning Summary.js](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20Summary/Planning%20Summary.js#L488-L556)) จะ **ลบ Lot นั้นทิ้งจาก `planning_summary` โดยไม่สร้างแถวรอ (waiting row)** ต่างจาก Skip Due
  - ซ้ำร้าย `POST /assign_wip_due` บรรทัด 1682 ส่ง `200 OK` หลอกว่า Assign สำเร็จแม้ Lot ไม่ถูกจัดลง Due ใดเลย
- **ผลต่อ User:** Lot ที่มี WIP จริงหายไปจากตาราง เกิด `Need WIP` ปลอม และผู้ใช้ไม่มีปุ่มกด Undo Insert ใน UI

> **✅ แก้แล้ว (2026-12-16):**
> - เพิ่ม shared advisory lock (`SUMMARY_WRITE_LOCK_KEY`) ใน `POST /stock_skip` และ `POST /stock_skip/bulk` ([SO Balance.js](Backend-planning/routes/10.17.87.244/Planning%20System/SO%20Balance/SO%20Balance.js)) พร้อมคืน `503 SUMMARY_BUSY` เมื่อรอ lock เกินเวลา เพื่อป้องกัน race condition ระหว่างกด PO Return กับ Assign Due พร้อมกัน
> - เพิ่มการตรวจ `planning.so_balance_po_return` (รองรับตารางยังไม่ถูกสร้างด้วย `SAVEPOINT`) และตรวจว่า `target_due_date` ยัง active (ไม่ใช่ `ready` / ถูกปิด) ใน `POST /assign_wip_due` ([Planning Summary.js](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20Summary/Planning%20Summary.js)) หากไม่ผ่านจะ ROLLBACK และคืน `409 PO_RETURN_DUE_DATE` หรือ `409 DUE_DATE_NOT_AVAILABLE`
> - เปลี่ยน `POST /assign_wip_due` ไม่ให้ส่ง `200 OK` หลอกเมื่อจัดลง `target_due_date` ไม่ได้จริง (ROLLBACK และคืน `409 ASSIGN_NOT_APPLIED`) พร้อมขยายเวลาแสดง error toast ในหน้าบ้าน ([usePlanningSummary.ts](Frontend-planning/src/pages/Planning_Summary/hooks/usePlanningSummary.ts))
> - Assign Due ที่ Due เป้าหมายไม่ต้องใช้ WIP แล้ว (Ready, PO Return, SO ปิด/เลื่อน) จะถูก **ข้าม ไม่ลบ** ทั้งใน Node (`reallocateProductWithSkips`) และ Django (`planning_summary.py` / `.sql`): Lot กลับเข้าคิว FIFO ทันทีในรอบ Django ถัดไป (ไม่ต้องรอให้มีคนเปิดหน้า Planning Summary) และ Assign กลับมามีผลเองเมื่อ Due นั้นต้องใช้ WIP อีกครั้ง; conflict poller ไม่นับ Assign ที่ถูกข้ามเป็น conflict
> - เพิ่ม Unit Tests ครอบคลุมทุกเคสใน `planningSummarySkipUndo.test.js` และ `soBalanceHistory.test.js` (ผ่านครบ 50/50)

---

### 1.2 กฎ "วันนี้ (Today)" และรอยต่อกะดึกขัดแย้งกัน 3 แบบ ระหว่าง `Capacity Leveling`, `Planning In Gate` และ `Summary Gate`
> [!WARNING]
> ช่วง **00:00 – 07:59 น. (กะดึกกำลังรันอยู่)** คิวงานหน้างานสลับเอง และยอด Finished ระหว่างหน้า Day View กับ Monthly Summary **ไม่ตรงกัน**

- **กฎที่ชนกัน 4 จุด:**
  1. **Monthly Summary** ([inGateMonthly.js](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20In%20Gate/inGateMonthly.js#L9-L126)) ใช้วันทำงานโรงงาน `work_date` (**ตัดวัน 08:00 น.** Asia/Bangkok)
  2. **Day View "Finished today"** ([inGateFinished.js](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20In%20Gate/inGateFinished.js#L24-L30)) กรอง `source_in_date` แบบ **00:00–23:59 น.** (ไม่ใช้ `work_date`) → Lot ที่จบตี 2 ของคืนวันที่ 16 ไปโผล่ Monthly เป็นวันที่ 16 (N/S) แต่ไปโผล่ Day View เป็นวันที่ 17
  3. **Capacity Leveling `/current` ตัด `boardCardOrder` ทิ้งตอน 00:00 น.:** [capacityLeveling.js](Backend-planning/routes/10.17.87.244/Planning%20System/Capacity%20Leveling/capacityLeveling.js#L1025-L1031) ทิ้งลำดับการ์ดทุกวันที่ `group.date < today` (`CURRENT_DATE` ตัดเที่ยงคืน) ทำให้ **พอเลย 00:00 น. กะดึกที่ยังไม่เลิกกะโดนสลับลำดับคิวกลับไปเป็น default ทันที** และทำให้ Monthly Summary ย้อนหลังคำนวณยอดแบ่งกะ D/S vs N/S เพี้ยนจากที่แพลนไว้
  4. **Browser Clock vs DB Clock (`CURRENT_DATE`):**
     - `Capacity Leveling` ([Capacity_Leveling.tsx](Frontend-planning/src/pages/Capacity_Leveling/main/Capacity_Leveling.tsx#L270-L271), [L850-L857](Frontend-planning/src/pages/Capacity_Leveling/main/Capacity_Leveling.tsx#L850-L857)) ส่ง `startdate` จากนาฬิกาเครื่อง User (`dayjs()`), แต่ Server ส่ง `data.today` จาก DB `CURRENT_DATE` → ถ้านาฬิกาเครื่อง User ล้ำหน้า DB 1 วัน (หรือช่วง 00:00–06:59 ถ้า DB เป็น UTC) **การ์ดของวัน `data.today` จะหลุดทั้งช่วงบอร์ดและช่วง Past หายไปจากหน้าจอทั้งหมด**
     - `Planning Summary Gate` ([gateViewCalc.js](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20Summary%20Gate/gateViewCalc.js#L382-L384)) fallback ใช้ `new Date().toISOString().slice(0, 10)` (UTC) ซึ่งช้ากว่าไทย 7 ชม. และ `Planning In Gate` TV Mode ([usePlanningInGate.ts](Frontend-planning/src/pages/Planning_In_Gate/hooks/usePlanningInGate.ts#L49-L71)) พลิกวันตอน 00:00 น. ทำให้จอ TV ซ่อนคิวกะดึกที่ยังทำอยู่

> **✅ แก้แล้ว (2026-12-16):**
> - **Day View "Finished today" (`inGateFinished.js`):** เปลี่ยนมากรอง `g.work_date = ($1::text)::date` ให้ตรงกับ Monthly Summary (`08:00–07:59` Asia/Bangkok) พร้อมส่ง `workDate` / `shift` และแสดงป้ายกะ (`D/S` / `N/S`) ข้างเวลาบน [ApiWorkListTable.tsx](Frontend-planning/src/pages/Planning_In_Gate/components/ApiWorkListTable.tsx)
> - **`Planning In Gate` Factory-Day Rollover (`08:00 น.`):** เพิ่ม `factoryWorkDate()` ใน [todayRollover.ts](Frontend-planning/src/pages/Planning_In_Gate/utils/todayRollover.ts) และใช้ใน [usePlanningInGate.ts](Frontend-planning/src/pages/Planning_In_Gate/hooks/usePlanningInGate.ts) เพื่อให้ TV Mode / Day View / Monthly คงอยู่วันทำงานกะดึกช่วง `00:00–07:59 น.` และพลิกวันใหม่ตอน `08:00 น.`
> - **รักษา `boardCardOrder` บน `/current`:** เพิ่ม option `includePastOrder: true` เฉพาะตอนสร้าง `/current` ([capacityLeveling.js](Backend-planning/routes/10.17.87.244/Planning%20System/Capacity%20Leveling/capacityLeveling.js), [capacityLevelingView.js](Backend-planning/routes/10.17.87.244/Planning%20System/Capacity%20Leveling/capacityLevelingView.js), [capacityLevelingRouter.js](Backend-planning/routes/10.17.87.244/Planning%20System/Capacity%20Leveling/capacityLevelingRouter.js)) เพื่อไม่ให้คิวกะดึกสลับตอน `00:00 น.` และให้ Monthly ย้อนหลังแบ่งกะ D/S vs N/S ตรงตามแผนเดิม โดยไม่กระทบ `GET /load` และ `POST /save` ของหน้า Capacity Leveling
> - **กันการ์ดวันนี้หายจาก Clock Skew & แก้ UTC Fallback:** รองรับ `?days=28` บน `GET /load` ให้บอร์ด `Capacity Leveling` เริ่มจาก DB `CURRENT_DATE` โดยตรง และปรับ `pastBoardLots` เทียบ `firstRangeDate` ([Capacity_Leveling.tsx](Frontend-planning/src/pages/Capacity_Leveling/main/Capacity_Leveling.tsx), [api.ts](Frontend-planning/src/pages/Capacity_Leveling/hooks/api.ts)); เปลี่ยน fallback ใน [gateViewCalc.js](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20Summary%20Gate/gateViewCalc.js) เป็นเวลาไทย (`Asia/Bangkok`)
> - อัปเดตและเพิ่ม Unit Tests ครบ (Backend 159/159 ผ่าน, Frontend 205/205 ผ่าน, TypeScript 0 error ในไฟล์ที่แก้)

---

### 1.3 `Capacity Leveling` vs `Planning In Gate`: นิยาม "ผ่าน Gate แล้ว" ขัดกัน (ซ่อนงาน Rework + หลุด Unreleased Plan)
- **ต้นเหตุในโค้ด:**
  - `Capacity Leveling` ([capacityLeveling.js](Backend-planning/routes/10.17.87.244/Planning%20System/Capacity%20Leveling/capacityLeveling.js#L488-L519)) ถือว่าถ้า Lot กลับมามีแถว live ใน `planning_summary_gate` (เช่น **Rework**) ต้องให้ `passedGate = false` เพื่อให้ยังอยู่ในแผน
  - แต่ `inGateFinished.js` ([inGateFinished.js](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20In%20Gate/inGateFinished.js#L22-L30)) อ่าน `gate_output_log` ตรง ๆ โดยไม่เช็ก live WIP และ `finishedPlan.ts` ([finishedPlan.ts](Frontend-planning/src/pages/Planning_In_Gate/utils/finishedPlan.ts#L58-L63)) ตัด Lot นั้นออกจาก `In queue` ทันที
  - **ผลต่อ User:** งาน Rework ถูกนับอยู่ในตัวเลข Tab/Summary/Excel และอยู่ใน Capacity Leveling แต่ **หายไปจากตาราง `In queue` ของหน้างาน และไปโชว์เป็น `Finished` แทน**
- **ข้อขัดแย้งอื่นในจุดเดียวกัน:**
  - `inGateFinished.js` ([L6-L17](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20In%20Gate/inGateFinished.js#L6-L17)) ไม่เช็ก `released_through_date` (ต่างจาก `/current`) จึงมี Lot ที่ยังไม่ถูก Release โผล่ใน Finished เป็น `"Unplanned"`
  - `inGateFinished.js` ([L51](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20In%20Gate/inGateFinished.js#L51)) ฮาร์ดโค้ด `scanType: "SCAN IN"` ทับ `g.scan_type` จาก DB ทำให้ `"SCAN OUT"` แสดงผิดเป็น `"SCAN IN"` เสมอ
  - `Capacity Leveling` เมื่อ Save / Sync / Reset / Restore **ไม่เคลียร์หรือแจ้งเตือน `in_gate_order`** ([inGateOrder.ts](Frontend-planning/src/pages/Planning_In_Gate/utils/inGateOrder.ts#L33-L47)) ทำให้การจัดลำดับใหม่หรือ Reset ใน Capacity Leveling ถูกคิวเก่าของ In Gate ทับเงียบ ๆ โดยไม่โชว์ว่า `in_gate_order` ผูกกับ revision เก่าตัวไหน

---

### 1.4 ยอด `Total SO` และหน่วย `Sheet` ไม่ตรงกันระหว่างระบบ
1. **`SO Balance` vs `Planning Overview`:**
   - ใน `SO Balance` ([SummaryCards.tsx](Frontend-planning/src/pages/SO_Balance/components/SummaryCards.tsx#L45-L47)), `Total SO → SO Balance` **รวมยอด OPR PO Return (`status = 'skipped'`) เข้าไปด้วย** (ต่างจาก 2Z ที่ตัดออก) แต่ใน `Planning Overview` ([overviewRouter.js](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20Overview/overviewRouter.js#L88-L90)) ตัด `skipped` ออก → ยอด Total SO ของ 2 แท็บในหน้าเดียวกันไม่เท่ากัน
2. **`Planning Summary Gate` vs `Capacity Leveling` (Sheet Rounding):**
   - `Summary Gate` ([gateUnits.ts](Frontend-planning/src/pages/Planning_Summary_Gate/utils/gateUnits.ts#L81), [GateMustOutChart.tsx](Frontend-planning/src/pages/Planning_Summary_Gate/components/GateMustOutChart.tsx#L162-L178)) บวกทศนิยมแล้วค่อย `Math.ceil` แยกทีละค่า (ทำให้ tooltip แสดงเช่น `In gate: 2 + Coming: 2 = Total: 3 sheets`)
   - `Capacity Leveling` ([capacityLevelingRouter.js](Backend-planning/routes/10.17.87.244/Planning%20System/Capacity%20Leveling/capacityLevelingRouter.js#L130)) ปัด `CEIL()` รายลอตตั้งแต่ SQL → ยอดแผ่นของสองหน้าไม่เท่ากัน
3. **Cache ข้ามระบบไม่เชื่อมกัน:**
   - การกด Skip / Assign ใน `Planning Summary` หรือ PO Return ใน `SO Balance` ไม่ invalidate cache ของ `Summary Gate` หรือ `Capacity Leveling` ([Planning Summary Gate.js](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20Summary%20Gate/Planning%20Summary%20Gate.js#L14-L17)) ทำให้ข้อมูลข้ามหน้าไม่ตรงกันได้นานถึง ~6 นาที (รอบ Django 5 นาที + TTL 1 นาที)

---

## ส่วนที่ 2: ปัญหาเชิงลึกแยกรายระบบ (Confirmed Bugs & High Risks)

### 2.1 Core Infrastructure (Auth, Failover, Calendar, PWA)

| # | ปัญหาที่พบ | พิกัดโค้ด | ผลกระทบต่อ User |
|---|---|---|---|
| **C1** | **Session 1 ชม. ตัดขาดไม่มี Refresh + ไม่ Sync ข้ามแท็บ** | [Auth.js](Backend-planning/routes/10.17.87.244/Planning%20System/Auth/Auth.js#L9), [AuthContext.tsx](Frontend-planning/src/context/AuthContext.tsx#L124-L165) | แพลนเนอร์ที่นั่งจัดแผน Capacity Leveling เกิน 1 ชม. จะถูกดีดเป็น Viewer กลางคันทันที (และถ้าโดน 401 จาก API ตัว interceptor ลบ session เงียบ ๆ ไม่เด้ง LoginModal); ถ้าเปิด 2 แท็บแล้วล็อกเอาต์แท็บหนึ่ง อีกแท็บไม่รู้ตัว **(✅ แก้แล้ว ดูหมายเหตุ C1 ใต้ตาราง)** |
| **C2** | **Failover ไม่ล้าง In-Memory State ของ `Planning Summary` และ `SO Balance`** | [planning.js](Backend-planning/Config/Main/planning/planning.js#L20-L23), [Planning Summary.js](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20Summary/Planning%20Summary.js#L63-L114), [SO Balance.js](Backend-planning/routes/10.17.87.244/Planning%20System/SO%20Balance/SO%20Balance.js#L262) | `failover.onSwitch` ล้างแค่ `gateTableCache` แต่ไม่ล้าง `unallocatedLotSnapshotsByPrd`, `stockSkipTableReady`, `isAssignTableReady` → หลังสลับ DB 244 ⇄ 88.61 อาจดึง snapshot ค้างจาก DB เก่า หรือค้าง 500 ถาวรถ้าตารางยังไม่พร้อม |
| **C3** | **Hardcoded Fallback Secret + `admin/admin` default + ไม่เช็ก `is_active` ใน JWT** (~~Password เก็บ Plain Text~~ ตัดออก: ผู้ใช้ขอเอง ดูหมายเหตุ C3) | [Auth.js](Backend-planning/routes/10.17.87.244/Planning%20System/Auth/Auth.js#L13-L16), [L175-L183](Backend-planning/routes/10.17.87.244/Planning%20System/Auth/Auth.js#L175-L183), [L225-L226](Backend-planning/routes/10.17.87.244/Planning%20System/Auth/Auth.js#L225-L226) | ความเสี่ยงด้านความปลอดภัย: ถ้า `.env` ไม่ได้ตั้ง `PLANNING_JWT_SECRET`/`JWT_SECRET` จะใช้ secret ที่อยู่ในโค้ด ใครเห็นโค้ดก็ปลอม token เป็น admin ได้, มี `admin/admin` default, ถ้าปิดการใช้งาน user (`is_active=false`) token เก่ายังเขียนข้อมูลได้ต่อจนหมดอายุ (ไม่เกิน 2 ชม. หลังแก้ C1) |
| **C4** | **`gateCalendarCache` เมิน `?refresh=true` ถ้ารอบเก่ากำลังรันอยู่** | [gateCalendarCache.js](Backend-planning/routes/10.17.87.244/Planning%20System/WorkingDayCalendar/gateCalendarCache.js#L8-L12) | กด Refresh หลังแก้ปฏิทินวันหยุด `tbl_date` ยังอาจได้ข้อมูลเก่าถ้าจังหวะชนกับการโหลดปกติ |
| **C5** | **PWA `autoUpdate` + `skipWaiting` เปิดแม้ใน Dev + `sourcemap: true` บน Production** | [vite.config.ts](Frontend-planning/vite.config.ts#L10-L20), [L43-L45](Frontend-planning/vite.config.ts#L43-L45) | ตอน Deploy ใหม่ระหว่างผู้ใช้เปิดหน้าค้างไว้ อาจเกิด Lazy-chunk โหลดพังหรือได้โค้ดเก่าค้างใน Service Worker |

> **ทบทวนความรุนแรงของ C1 (2026-12-17):** ข้อเท็จจริงถูกต้อง แต่ผลกระทบเบากว่าที่เขียนไว้ คือ **ไม่มีงานหายและไม่มีปัญหาความปลอดภัย** เพราะ draft ของ Capacity Leveling เก็บไว้ที่ server (`/drafts/:gate/op`) และทุก action ที่ต้องเป็นแพลนเนอร์ (ลากการ์ด, Draft Changes, Save) เรียก `requirePlanner(action)` ซึ่งจะเปิด LoginModal ให้ แล้วทำ action นั้นต่อทันทีหลังล็อกอิน จึงเป็นปัญหาด้าน UX
>
> **✅ แก้แล้ว (2026-12-17):** ใน [AuthContext.tsx](Frontend-planning/src/context/AuthContext.tsx)
> - **401 ไม่เงียบแล้ว:** response interceptor แสดง toast "Session expired. Switched to Viewer mode…" (ใช้ toast id เดียว 401 ที่มาพร้อมกันหลายตัวจึงขึ้นแค่อันเดียว) โดยตั้งใจไม่เปิด LoginModal อัตโนมัติ เพราะ 401 จาก request เบื้องหลัง (poll/SSE) จะทำให้ modal เด้งขึ้นมาเอง การแก้ไขครั้งถัดไปจะเปิด modal ผ่าน `requirePlanner` ตามปกติ
> - **Sync ข้ามแท็บ:** ฟัง event `storage` ของคีย์ `planning_auth_session` ถ้าแท็บอื่น logout แท็บนี้จะเปลี่ยนเป็น Viewer พร้อม toast "Signed out in another tab" ถ้าแท็บอื่นล็อกอิน แท็บนี้ได้ session ใหม่ตามไปทันที ส่วนกรณีหมดอายุพร้อมกันทุกแท็บ จะให้ timer ของแต่ละแท็บจัดการเองและแสดงข้อความ "Session expired" ตามเดิม
>
> **✅ แก้แล้ว: Sliding session (2026-12-17):** idle 2 ชม. เพดาน 12 ชม.
> - **Backend ([Auth.js](Backend-planning/routes/10.17.87.244/Planning%20System/Auth/Auth.js)):** token มีอายุ 2 ชม. (`TOKEN_TTL_SECONDS`) และเก็บเวลาล็อกอินไว้ใน `login_at` เพิ่ม `POST /auth/refresh` สำหรับต่ออายุ token ที่ยังไม่หมด โดย `exp` ไม่เกิน `login_at + 12 ชม.` (`SESSION_MAX_SECONDS`) ถ้าเลยเพดานจะตอบ `401 SESSION_MAX_REACHED` และตอนต่ออายุจะอ่าน user จาก DB ใหม่ ถ้า user ถูกปิด (`is_active = false`) ถูกลบ หรือ role ต่ำกว่า planner จะตอบ `401 SESSION_REVOKED` ถ้า role เปลี่ยน token ใหม่จะใช้ role ใหม่ ส่วน login คืน `sessionExpiresAt` เพิ่ม และ token รุ่นเก่าที่ไม่มี `login_at` จะนับจาก `iat`
> - **Frontend ([AuthContext.tsx](Frontend-planning/src/context/AuthContext.tsx)):** เมื่อผู้ใช้คลิก พิมพ์ เลื่อน ขยับเมาส์ หรือกลับมาที่แท็บ จะต่ออายุ token เองเงียบ ๆ (อย่างมากทุก 5 นาที) **poll/SSE เบื้องหลังไม่นับเป็นการใช้งาน** แท็บที่เปิดทิ้งไว้จึงหมดอายุ 2 ชม. หลังใช้งานครั้งสุดท้าย token ใหม่ sync ไปทุกแท็บผ่าน `storage` event ตอนหมดอายุจะแยกข้อความ "2 hours without activity" กับ "12-hour session has ended" ถ้าต่ออายุไม่ผ่านเพราะ network จะลองใหม่ในการใช้งานครั้งถัดไป
> - **Tests:** เพิ่ม [authRefresh.test.js](Backend-planning/test/authRefresh.test.js) 6 เคส (TTL/เพดานตอน login, ต่ออายุแล้ว `login_at` คงเดิม, token ผิดหรือหมดอายุ, ตัดที่เพดาน 12 ชม., token รุ่นเก่า, ปิดสิทธิ์/เปลี่ยน role/ลบ user) ผ่านครบรวมกับ test auth เดิม 19/19
> - **ยังไม่ทำ:** logout ยังไม่ได้ทำให้ token ใช้ไม่ได้ทันที (ยังเป็นแค่การลบในเบราว์เซอร์) และ route อื่นนอกจาก refresh ยังไม่เช็ก `is_active` (C3) token ที่หลุดไปจึงใช้ได้ไม่เกิน 2 ชม. ถ้าต้องการตัดทันทีต้องเพิ่มคอลัมน์ `token_version` (แก้ที่ smartfactory)

> **หมายเหตุ C3 (2026-12-21):** การเก็บรหัสผ่านเป็น plain text **เป็นข้อกำหนดของผู้ใช้ ไม่ถือเป็นข้อบกพร่อง** (`hashPassword`/`verifyPassword` ใน Auth.js ตั้งใจไม่ hash) จึงตัดออกจาก C3 ข้อที่ยังเหลือคือ fallback secret ในโค้ด, user `admin/admin` ที่ seed ไว้ และ route เขียนข้อมูลที่ยังไม่เช็ก `is_active`

---

### 2.2 Planning In Gate & Machine Loading

| # | ระดับ | ปัญหาที่พบ | พิกัดโค้ด | ผลกระทบต่อ User |
|---|---|---|---|---|
| **IG1** | **P0** | **`GET /in_gate/order` เรียง `ASC LIMIT 2000` โดยไม่กรองวัน (ระเบิดเวลา)** | [inGateOrderRouter.js](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20In%20Gate/inGateOrderRouter.js#L252-L265), [inGateOrderApi.ts](Frontend-planning/src/pages/Planning_In_Gate/hooks/inGateOrderApi.ts#L41-L45) | แถวใน `in_gate_order` ไม่เคยถูกลบ (Reset แค่อัปเดตแถว) พอสะสมเกิน 2,000 แถว (~5–6 เดือน) API จะส่งคืนเฉพาะ **2,000 วันเก่าสุด** ตัดวันปัจจุบันทิ้งทั้งหมด → UI ส่ง `baseRevision: 0` → โดน **409 Deadlock ถาวร เซฟคิวไม่ได้อีกเลย** |
| **IG2** | **P1** | **คอลัมน์ `ROUTE · WHERE NOW` ค้างถาวร ไม่รีเฟรชใน TV Mode / ปุ่ม Refresh** | [useLotRouting.ts](Frontend-planning/src/pages/Planning_In_Gate/hooks/useLotRouting.ts#L37-L88), [usePlanningInGate.ts](Frontend-planning/src/pages/Planning_In_Gate/hooks/usePlanningInGate.ts#L100-L102) | จอ TV หน้างานที่เปิดทิ้งไว้หรือกด Refresh ถ้าชุด Lot ไม่เปลี่ยน ตำแหน่ง WIP ล่าสุดจะค้างอยู่ที่ตอนเปิดหน้าครั้งแรกตลอดไป |
| **IG3** | **P1** | **`inGateRouting.js` ไม่ `TRIM(lot)` ต่างจาก Capacity Leveling** | [inGateRouting.js](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20In%20Gate/inGateRouting.js#L12-L31) | Lot ที่มีช่องว่างนำหน้า/ต่อท้ายใน `wip_in_process` จะโชว์ `"Not in WIP"` ใน In Gate ทั้งที่ Capacity Leveling มองเห็นปกติ |
| **IG4** | **P1** | **Tooltip `CapacityBar` ขัดกับเกณฑ์สี `loadStatus`** | [ApiWorkListTable.tsx](Frontend-planning/src/pages/Planning_In_Gate/components/ApiWorkListTable.tsx#L284-L293) | `loadStatus` ตัดสีแดงที่ `>90%` และเหลืองที่ `>80%` แต่ tooltip เขียนว่าสีแดงคือ `Over capacity (>100%)` และเหลือง `86–100%` → โหลด 91% ขึ้นแดงและฟ้องว่าเกิน 100% |
| **IG5** | **P1** | **Reset Scope ที่ว่างแล้วค้าง + Multi-Scope Save เก็บประวัติอันดับผิด** | [usePlanningInGate.ts](Frontend-planning/src/pages/Planning_In_Gate/hooks/usePlanningInGate.ts#L378-L452), [inGateOrderRouter.js](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20In%20Gate/inGateOrderRouter.js#L133) | ถ้า Reset วันซึ่งถูกย้าย Lot ออกหมดแล้ว กด Save จะขึ้น `"saved for 0 gates/days"` และไม่เคลียร์ state; ถ้าจัดคิวหลายวันพร้อมกัน วันอื่นที่ไม่ใช่วันที่เลือกอยู่จะได้ `inactiveCardIds` ไม่ครบ ทำให้ประวัติลำดับเพี้ยน |
| **IG6** | **P2** | **ป้าย `"Status at save"` / `"HOLD at save"` แสดงข้อมูล Live + ยอด Header/Excel ไม่ตรงตาราง** | [Planning_In_Gate.tsx](Frontend-planning/src/pages/Planning_In_Gate/main/Planning_In_Gate.tsx#L61-L69), [L133-L141](Frontend-planning/src/pages/Planning_In_Gate/main/Planning_In_Gate.tsx#L133-L141) | `/current` เอาสถานะ Live มาทับแต่หน้าจอยังติดป้าย `"at save"`; ยอด Tab/Summary/Excel ไม่หักลอตจาก `finishedRows` และ Excel ไม่สนใจ Tab ที่เลือก |
| **IG7** | **P2** | **`IN_GATE_ORDER_LOCK_KEY` เกิน `Number.MAX_SAFE_INTEGER`** | [inGateOrderRouter.js](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20In%20Gate/inGateOrderRouter.js#L11) | ค่า `0x494e474154455752` โดนปัดเศษ float64 (ต่างจาก `Planning Summary` ที่ส่งเป็น string) เสียความแม่นยำ 10 บิตล่าง |
| **ML1** | **P2** | **`Machine Loading` ยังเป็นหน้าเปล่า "Under Construction" แต่อยู่บนเมนูหลักบนสุด** | [Machine_Loading.tsx](Frontend-planning/src/pages/Machine_Loading/main/Machine_Loading.tsx#L1-L40), [config.tsx](Frontend-planning/src/routes/config.tsx#L46-L61) | วางอยู่ในกลุ่ม `CAPACITY` ด้านบนสุดเหนือ Planning System โดยไม่มีป้าย Coming Soon / Disabled ทำให้ User กดเข้าไปเจอหน้าเปล่า |

---

### 2.3 Capacity Leveling (ระบบที่ซับซ้อนที่สุด)

| # | ระดับ | ปัญหาที่พบ | พิกัดโค้ด | ผลกระทบต่อ User |
|---|---|---|---|---|
| **CL1** | **P0** | **Race Condition ใน Shared Draft Op แรก → ทับงานเพื่อนร่วมทีม & หน้าจอแยกทางถาวร** | [capacityLevelingSharedDraft.js](Backend-planning/routes/10.17.87.244/Planning%20System/Capacity%20Leveling/capacityLevelingSharedDraft.js#L21-L26), [L316-L373](Backend-planning/routes/10.17.87.244/Planning%20System/Capacity%20Leveling/capacityLevelingSharedDraft.js#L316-L373), [Capacity_Leveling.tsx](Frontend-planning/src/pages/Capacity_Leveling/main/Capacity_Leveling.tsx#L1458-L1460) | `SELECT ... FOR UPDATE` ไม่ล็อกอะไรเลยเมื่อยังไม่มีแถว draft (และไม่ถือ `PLAN_LOCK_KEY`) ถ้า 2 คนแก้พร้อมกัน คนที่สองทับ `draftSeq=1` ของคนแรก แล้วคนแรกทิ้ง SSE event เพราะ `1 <= 1` → งานหายเงียบและเห็นบอร์ดไม่ตรงกันจนกว่าจะรีเฟรช |
| **CL2** | **P0** | **Multi-Gate Save แอบเขียนทับ `releasedThroughDate` ของ Gate อื่นทั้งหมด** | [SavePlanModal.tsx](Frontend-planning/src/pages/Capacity_Leveling/components/SavePlanModal.tsx#L65-L86), [Capacity_Leveling.tsx](Frontend-planning/src/pages/Capacity_Leveling/main/Capacity_Leveling.tsx#L2035-L2037) | เลือก Save หลาย Gate พร้อมกัน ระบบจะเอาค่า `releasedThroughDate` ของ Gate ปัจจุบันไปแปะทับทุก Gate ที่เลือก → อาจเผลอปล่อยแผนหลายสัปดาห์ล่วงหน้าขึ้น In Gate หรือเผลอซ่อนวันของ Gate อื่นโดยไม่รู้ตัว |
| **CL3** | **P0** | **`POST /save` พัง HTTP 400 (ติดค้าง) ถ้า Lot ผ่าน Gate ก่อน Save บนวันที่มีการจัดลำดับ (`boardCardOrder`)** | [capacityLevelingRouter.js](Backend-planning/routes/10.17.87.244/Planning%20System/Capacity%20Leveling/capacityLevelingRouter.js#L1051-L1117), [capacityLeveling.js](Backend-planning/routes/10.17.87.244/Planning%20System/Capacity%20Leveling/capacityLeveling.js#L1058) | ระบบตั้งใจเก็บ Lot ที่เพิ่งผ่าน Gate ไว้วันเดิม (`passedKept`) แต่ขั้นตอนตรวจ `resolveBoardCardOrder(..., strict=true)` ดันโยน 400 เพราะ `boardCardOrder` ยังชี้วันใหม่ที่ User ย้ายไป และ UI ไม่ auto-reload บน 400 ทำให้ User กด Save ไม่ผ่านจนกว่าจะรีเฟรชเอง |
| **CL4** | **P0** | **Shift Allocation แจก Capacity ซ้ำ 2–3 เท่าเมื่อ Gate เดียวมีหลาย `processGroup`** | [boardShiftAllocation.ts](Frontend-planning/src/pages/Capacity_Leveling/utils/boardShiftAllocation.ts#L73-L97), [api.ts](Frontend-planning/src/pages/Capacity_Leveling/hooks/api.ts#L102-L115) | `hydrateCompactCapacity` เติม `capacityByGroup` ตลอดเวลา ทำให้ `allocateBoardShifts` แยก budget ตาม `[resourceGroup, gate, date]` ทั้งที่ Gate แชร์ Capacity เดียวกัน → ขัดกับ % Load บน `GateLoadGrid` |
| **CL5** | **P1** | **`CapacityModal`: ทา `Custom MC` บังคับเปิดวันหยุด/กะปิด และแอบปิด OT ประจำ + หลอกตาบนกลุ่ม FIN** | [CapacityModal.tsx](Frontend-planning/src/pages/Capacity_Leveling/components/CapacityModal.tsx#L513-L515), [L1352-L1392](Frontend-planning/src/pages/Capacity_Leveling/components/CapacityModal.tsx#L1352-L1392), [L1480-L1488](Frontend-planning/src/pages/Capacity_Leveling/components/CapacityModal.tsx#L1480-L1488) | 1) ลากทา Custom MC ข้ามสัปดาห์จะบังคับเซฟ `day_type = "work"` เปิดวันอาทิตย์/วันหยุดและกะปิดโดยไม่ได้ตั้งใจ และปิด OT ประจำของ Gate นั้น<br>2) กลุ่ม `FIN / AT-FIN / NON-FIN / MFIN` คำนวณจาก Manpower เท่านั้น แต่หน้าต่างยังให้ทา Custom MC และโชว์ป้าย MC ทั้งที่ไม่มีผลกับกำลังผลิต<br>3) `"Match Night to Day"` ไม่คัดลอก `efficiency` |
| **CL6** | **P1** | **Optimistic Draft ไม่ Rollback + Undo/Redo ทับงานเพื่อนร่วมทีม + Restore ล้าง Undo ทุก Gate** | [Capacity_Leveling.tsx](Frontend-planning/src/pages/Capacity_Leveling/main/Capacity_Leveling.tsx#L646-L663), [L1226-L1298](Frontend-planning/src/pages/Capacity_Leveling/main/Capacity_Leveling.tsx#L1226-L1298), [L2093-L2105](Frontend-planning/src/pages/Capacity_Leveling/main/Capacity_Leveling.tsx#L2093-L2105) | ถ้า Push Draft พลาด (เช่น JWT หมดอายุ 401) หน้าจอไม่ Rollback; การกด `Ctrl+Z` ส่งทั้ง array เก่าไปทับการเรียงลำดับใหม่ของเพื่อนร่วมทีม; หลังเจอ 409 conflict การ์ดที่ carry-over ไว้ในเครื่องจะหายวับทันทีที่มี SSE draft จากคนอื่น |
| **CL7** | **P1** | **ข้อผิดพลาดของ Sync / Passed / Excluded Need WIP หลายจุด** | [Capacity_Leveling.tsx](Frontend-planning/src/pages/Capacity_Leveling/main/Capacity_Leveling.tsx#L1016-L1055), [capacityLevelingRouter.js](Backend-planning/routes/10.17.87.244/Planning%20System/Capacity%20Leveling/capacityLevelingRouter.js#L256-L261), [L356-L359](Backend-planning/routes/10.17.87.244/Planning%20System/Capacity%20Leveling/capacityLevelingRouter.js#L356-L359), [L1037-L1047](Backend-planning/routes/10.17.87.244/Planning%20System/Capacity%20Leveling/capacityLevelingRouter.js#L1037-L1047), [L1531](Backend-planning/routes/10.17.87.244/Planning%20System/Capacity%20Leveling/capacityLevelingRouter.js#L1531) | 1) `DraftChangesPopover` เช็ก `"need|"` แต่ token จริงคือ `"NEED:"` ทำให้แสดงชื่อดิบและคลิกข้ามไปการ์ดไม่ได้<br>2) เลือก Sync Input WIP แค่ 1 Due Date ของสินค้า X จะไป Sync ทุก Due Date ของสินค้า X บน Gate นั้นทั้งหมด<br>3) `/source-check` ไม่เช็ก `gate_output_log` ทำให้ Lot ที่จบเข้า FG แล้วขึ้นป้ายแดง `"REMOVED"` ปลอม<br>4) Restore Input WIP ที่เคย Exclude หลัง Sync/Reset การ์ดไม่กลับมาบนบอร์ด (ถูกตัดทิ้งก่อนเขียน baseline) และถ้า Exclude การ์ดที่เคยย้ายใน Draft จะขึ้นแบนเนอร์หลอกว่า `"lot already passed this gate"` ทุกครั้งที่โหลด<br>5) OPR ที่กด PO Return (`status='skipped'`) ถูก `/removed-need-wip-details` รายงานเหตุผลผิดเป็น `"covered_fg"`<br>6) `excludedNeedWipStore.list(client).catch(() => [])` ใน transaction ไม่มี `SAVEPOINT` (ทำ DB transaction abort `25P02`) |
| **CL8** | **P1** | **ลิมิต Validation ไม่เท่ากันระหว่าง Draft/Load กับ Save + `PUT /capacity` ไม่มี SSE** | [capacityLevelingRouter.js](Backend-planning/routes/10.17.87.244/Planning%20System/Capacity%20Leveling/capacityLevelingRouter.js#L426), [L809-L811](Backend-planning/routes/10.17.87.244/Planning%20System/Capacity%20Leveling/capacityLevelingRouter.js#L809-L811), [capacityLeveling.js](Backend-planning/routes/10.17.87.244/Planning%20System/Capacity%20Leveling/capacityLeveling.js#L961), [capacityLevelingSharedDraft.js](Backend-planning/routes/10.17.87.244/Planning%20System/Capacity%20Leveling/capacityLevelingSharedDraft.js#L5-L10) | 1) `syncLots` ยอมรับ 5,000 ใน Load/Draft แต่ Save รับแค่ 2,000 → จัดเสร็จแล้ว Save ไม่ได้<br>2) ย้ายเกิน 256 ใบ หรือ `cardId > 260` ตัวอักษร โดน Draft ปฏิเสธ 400 แต่หน้าจอหลอกว่า `"Connection error — please refresh"` (รีเฟรชแล้วงานหาย)<br>3) แก้ Capacity แล้วไม่ broadcast SSE เพื่อนร่วมทีมยังเห็นกำลังผลิตเก่า |
| **CL9** | **P1** | **Shift Notes / Lot Notes ผูก Dependency ตาย (`data?.plan?.planId`) + `hasPassedGate` พลาดกับ Gate ต้นน้ำ** | [Capacity_Leveling.tsx](Frontend-planning/src/pages/Capacity_Leveling/main/Capacity_Leveling.tsx#L465-L494), [capacityLeveling.js](Backend-planning/routes/10.17.87.244/Planning%20System/Capacity%20Leveling/capacityLeveling.js#L426-L450) | `data.plan` ถูกลบไปตั้งแต่ v2 แล้ว ทำให้ Notes ไม่โหลดใหม่เมื่อเปลี่ยนแผน/ดู History ย้อนหลัง; และ `hasPassedGate` กันแค่ `PRE_FFPC`/`FFPC` (ไม่กัน `MFPC`) อาจตีความ Lot ที่อยู่ต้นน้ำว่าผ่าน Gate แล้ว |

---

### 2.4 Planning Summary Gate

| # | ระดับ | ปัญหาที่พบ | พิกัดโค้ด | ผลกระทบต่อ User |
|---|---|---|---|---|
| **SG1** | **P0** | **`GateFlowCards` ตัดงาน Overdue (`arrive_by < today`) ทิ้งทั้งหมด** | [gateViewCalc.js](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20Summary%20Gate/gateViewCalc.js#L463-L504) | `gateFlowList` อ่านจาก `rowsByGate` ที่กรองเฉพาะ `visibleDates` (`today .. +2w/+1m`) → Lot ที่กำลังค้างอยู่ **in_gate จริง ๆ** แต่วันมาถึงเกินกำหนดแล้ว (และงาน `must_out_today` ที่ `lead_days >= 1`) **หายจากยอดการ์ดด้านบนทั้งหมด** การ์ดขึ้น `0 in gate` แต่ตารางด้านล่างโชว์เป็นสิบลอต และเปลี่ยนช่วง `2w ⇄ 1m` ทำให้ยอด `in gate` เปลี่ยนตาม! |
| **SG2** | **P1** | **ค้นหาด้วย SO / PO ไม่เคยเจอข้อมูล (`po_no` ไม่ถูก SELECT)** | [Planning Summary Gate.js](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20Summary%20Gate/Planning%20Summary%20Gate.js#L108-L224), [GateFilterBar.tsx](Frontend-planning/src/pages/Planning_Summary_Gate/components/GateFilterBar.tsx#L137) | ช่องค้นหาเขียนว่า `"Search Product / Lot No / SO"` และ `gateViewCalc` พยายามกรอง `r.po_no` แต่ SQL ไม่ได้เลือก `po_no` มาเลย |
| **SG3** | **P1** | **เลือก Product จาก Dropdown กลายเป็นการค้นหา Substring** | [GateFilterBar.tsx](Frontend-planning/src/pages/Planning_Summary_Gate/components/GateFilterBar.tsx#L193), [Planning_Summary_Gate.tsx](Frontend-planning/src/pages/Planning_Summary_Gate/main/Planning_Summary_Gate.tsx#L12-L86) | `setSelectedProduct` ไม่ถูกต่อสายไฟ การเลือก `ABC-100` จึงดึง `ABC-100-REV2` ติดมาด้วย |
| **SG4** | **P1** | **Cache 64 MiB แย่งพื้นที่กันเองระหว่าง `/table` (~39.5 MiB) กับ `/view` + Double `JSON.stringify`** | [Planning Summary Gate.js](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20Summary%20Gate/Planning%20Summary%20Gate.js#L12-L17), [gateTableCache.js](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20Summary%20Gate/gateTableCache.js#L17), [L121-L124](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20Summary%20Gate/gateTableCache.js#L121-L124) | 2 endpoint แชร์งบ 64 MiB เดียวกัน ทำให้ผลัดกันดีดแคชออก (cache thrashing), แปลง JSON ซ้ำ 2 รอบต่อ request, และถ้าตั้ง env เป็น `""` จะกลายเป็น `0` ปิดแคชเงียบ ๆ |
| **SG5** | **P2** | **Route Timeline เติมวันที่ขาดด้วยวันปฏิทิน (ไม่ข้ามวันหยุด) + เวลา "Updated" โชว์เวลาปัจจุบันแม้ได้ Cache Hit** | [gateViewCalc.js](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20Summary%20Gate/gateViewCalc.js#L326-L338), [usePlanningSummaryGate.ts](Frontend-planning/src/pages/Planning_Summary_Gate/hooks/usePlanningSummaryGate.ts#L254) | เส้นทางที่เติมวันอาจตรงวันหยุด; และผู้ใช้เข้าใจผิดว่าข้อมูลเพิ่งรีเฟรชสด ๆ ทั้งที่มาจาก cache |

---

### 2.5 Planning Summary

| # | ระดับ | ปัญหาที่พบ | พิกัดโค้ด | ผลกระทบต่อ User |
|---|---|---|---|---|
| **PS1** | **P0** | **KPI คำนวณซ้ำทวีคูณ + สี Priority สลับกันระหว่างการ์ดกับตาราง + ซ่อน `HOLD`** | [usePlanningSummary.ts](Frontend-planning/src/pages/Planning_Summary/hooks/usePlanningSummary.ts#L56-L105), [Planning Summary.js](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20Summary/Planning%20Summary.js#L1788-L1804), [SummaryCards.tsx](Frontend-planning/src/pages/Planning_Summary/components/SummaryCards.tsx#L60-L96), [PlanningSummaryTable.tsx](Frontend-planning/src/pages/Planning_Summary/components/PlanningSummaryTable.tsx#L122-L144) | `net_required_pcs` และ `net_wip_qty` ถูกซ้ำในทุกแถวของ Due/Lot ที่แตกออก แต่ KPI นำมาบวกดื้อ ๆ ทุกแถวทำให้ยอดคูณจำนวนแถว; `wip_count`/`pending_count` นับจำนวนแถวแต่ติดป้าย `"lots"`; `HOLD` หายจากการ์ด; และการ์ดโชว์ `Top=แดง, Urgent=เหลือง` แต่ตารางโชว์ `Urgent=แดง, Top=ฟ้า` |
| **PS2** | **P1** | **Timeout หน้าบ้าน (10s) สั้นกว่า Lock หลังบ้าน (30s) → ฟ้อง Error แต่บันทึกจริง!** | [Planning Summary.js](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20Summary/Planning%20Summary.js#L28-L34), [usePlanningSummary.ts](Frontend-planning/src/pages/Planning_Summary/hooks/usePlanningSummary.ts#L53) | ถ้ารอบ Django ถือ lock 11–29 วิ หน้าเว็บตัด timeout ขึ้น error toast แต่หลังบ้านยังรอจนได้ lock และ commit สำเร็จเงียบ ๆ ทำให้ User กดซ้ำหรือเข้าใจผิด |
| **PS3** | **P1** | **WIP ส่วนเกินจาก Lot ที่ Assign ถูกทิ้ง + Surplus WIP ไม่ถูกดึงมาใช้ทันที** | [Planning Summary.js](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20Summary/Planning%20Summary.js#L429-L435), [L488-L556](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20Summary/Planning%20Summary.js#L488-L556), [L795-L799](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20Summary/Planning%20Summary.js#L795-L799) | ถ้า Assign ลอตใหญ่กว่ายอดของ Due เป้าหมาย เศษ `remaining_wip` ไม่ไหลไป Due ถัดไป (และ Conflict Poller 2.5 วิจะลบแถว spillover ทิ้งด้วย); และเมื่อ Skip ลอต PENDING ระบบไม่ดึง surplus WIP จาก `wip_in_process` มาแทนทันที เกิด Need WIP ปลอมจนกว่าจะครบรอบ 5 นาที |
| **PS4** | **P1** | **ลอตที่ Skip เปลี่ยนสถานะเป็น `WIP`/`HOLD` แล้วไม่มีปุ่ม Undo + `WipAssignModal` ซ่อน Due เป้าหมายเมื่อกรองตาราง** | [PlanningSummaryTable.tsx](Frontend-planning/src/pages/Planning_Summary/components/PlanningSummaryTable.tsx#L180-L226), [WipAssignModal.tsx](Frontend-planning/src/pages/Planning_Summary/components/WipAssignModal.tsx#L36-L64) | 1) ปุ่ม Undo Skip อยู่ใน Modal ของ `PENDING` เท่านั้น พอลอตกลายเป็น `WIP`/`HOLD` จะเอา Skip ออกไม่ได้<br>2) ถ้า User กรองตารางเหลือ `Lot Status = WIP` หรือค้นหาเลข Lot แล้วกด Assign จะไม่เห็น Due ที่เป็น `Need WIP` ให้เลือก |
| **PS5** | **P1** | **`ship_to_p1 = NULL` ทำ Skip/Assign พัง 500 + Race Condition ในการโหลดข้อมูล + Export & Sort เพี้ยน** | [Planning Summary.js](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20Summary/Planning%20Summary.js#L358), [L972-L1063](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20Summary/Planning%20Summary.js#L972-L1063), [usePlanningSummary.ts](Frontend-planning/src/pages/Planning_Summary/hooks/usePlanningSummary.ts#L176-L232), [Planning_Summary.tsx](Frontend-planning/src/pages/Planning_Summary/main/Planning_Summary.tsx#L97-L116) | 1) สินค้าที่มีแถว `ship_to_p1 IS NULL` จะโยน `CalendarError` 500<br>2) กด Filter เร็ว ๆ คำตอบเก่ามาทีหลังทับข้อมูลใหม่ได้ และทุก POST ทำให้รีเฟรชซ้ำ 3 รอบ<br>3) Sort Priority เรียงตามตัวอักษร (A-Z) ไม่ใช่ความด่วน, Waiting skipped lot หายเวลา Export Excel และหลุด filter `gate_name` (ไปเทียบ `ls.process`) |

---

### 2.6 SO Balance, Planning Overview & Forecast

| # | ระดับ | ปัญหาที่พบ | พิกัดโค้ด | ผลกระทบต่อ User |
|---|---|---|---|---|
| **SB1** | **P1** | **Filter `Status = PO Return` ซ่อนแถว OPR ที่เพิ่งกด (`Pending PO Return`) + แท็บ `Pending` ตันเป็นหน้าขาว** | [SO Balance.js](Backend-planning/routes/10.17.87.244/Planning%20System/SO%20Balance/SO%20Balance.js#L200-L227), [SOBalanceTable.tsx](Frontend-planning/src/pages/SO_Balance/components/SOBalanceTable.tsx#L931-L944), [L1071-L1073](Frontend-planning/src/pages/SO_Balance/components/SOBalanceTable.tsx#L1071-L1073), [SO_Balance.tsx](Frontend-planning/src/pages/SO_Balance/main/SO_Balance.tsx#L35) | 1) กด PO Return แล้วกรอง Status=PO Return จะไม่เห็นแถวตัวเองนานสูงสุด 5 นาที<br>2) `SOBalanceTable` ปิดทั้ง `loadingOverlay` และ `overlayWrapper` (`display: none !important`) ทำให้ตอนโหลดไม่มี spinner และตอน 0 แถว (หรือแท็บ Pending หมดแล้วปุ่มหาย) ค้างเป็นกล่องขาวเปล่าไร้ข้อความ<br>3) แถวลูก `└ PO Return 2Z` โดนตัดข้ามหน้า (Page 2 แถวแรกขาดหัวแถวแม่) |
| **SB2** | **P1** | **SSE ส่ง 2 Event ต่อ 1 การเปลี่ยนแปลง + `ExchangeRateModal` มี Race Condition ทับค่าผิดเดือน** | [SO Balance.js](Backend-planning/routes/10.17.87.244/Planning%20System/SO%20Balance/SO%20Balance.js#L50-L51), [useSOBalance.ts](Frontend-planning/src/pages/SO_Balance/hooks/useSOBalance.ts#L270-L278), [ExchangeRateModal.tsx](Frontend-planning/src/pages/SO_Balance/components/ExchangeRateModal.tsx#L59-L61), [L226-L325](Frontend-planning/src/pages/SO_Balance/components/ExchangeRateModal.tsx#L226-L325) | 1) ทุกครั้งที่ข้อมูลอัปเดต ยิง `/table` พร้อมกัน 2–3 ครั้งต่อแท็บ<br>2) สลับเดือนเร็ว ๆ ใน ExchangeRateModal คำตอบของเดือนเก่ามาทับช่องกรอกของเดือนใหม่ เสี่ยงเซฟเรตผิดเดือน; ข้ามปีใหม่แล้วดู/แก้เรตปีเก่าไม่ได้ (`YEARS` เริ่มจากปีปัจจุบัน) |
| **SB3** | **P1** | **`/distinct_product` คืน 200 ตอน Error (ล้าง Dropdown) + Route `/planning_overview` ไม่สลับแท็บ + Export ไม่เรียงตาม Sort** | [SO Balance.js](Backend-planning/routes/10.17.87.244/Planning%20System/SO%20Balance/SO%20Balance.js#L451-L458), [SO_Balance.tsx](Frontend-planning/src/pages/SO_Balance/main/SO_Balance.tsx#L29-L30), [L106-L161](Frontend-planning/src/pages/SO_Balance/main/SO_Balance.tsx#L106-L161) | DB error ชั่วคราวทำให้รายการ Product ว่างเปล่าโดยไม่มีแจ้งเตือน; นำทางไป `/planning/planning_overview` จาก SO Balance แท็บไม่เปลี่ยน; Bulk PO Return ล้างรายการที่ติ๊กไว้ทันทีแม้ยังไม่ได้กดยืนยัน |
| **OV1** | **P1** | **`Planning Overview` ตัด PO ที่ครบกำหนดในวันหยุดปลายช่วงทิ้ง + 2 Query ชนกับรอบลบ/แทรก 5 นาทีของ Django** | [overviewRouter.js](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20Overview/overviewRouter.js#L65-L115) | 1) ถ้าวันสุดท้ายของช่วง (`end`) เป็นวันอาทิตย์/วันหยุด PO ในวันนั้นจะหายไปจากยอดทั้งที่หัวข้อเขียนว่า `"covered to {end}"` (ในทางกลับกัน PO ค้างเก่าก่อน `start` ถูกบวกรวมในยอดด้วย)<br>2) `poRes` และ `supplyRes` รันแยกนอก transaction ถ้ารอบ 5 นาทีของ Django commit กลางคัน จะเกิดสินค้าขาด 100% ปลอม (`fg_stock = 0`) |
| **FC1** | **P1** | **`Forecast` รั่วข้อความ Error ของ DB + `customer` ค้างเป็น `OTHERS` + ตารางค้างคอลัมน์เมื่อเปลี่ยน Filter** | [Forecast.js](Backend-planning/routes/10.17.87.244/Planning%20System/Forecast/Forecast.js#L22-L34), [L98-L111](Backend-planning/routes/10.17.87.244/Planning%20System/Forecast/Forecast.js#L98-L111), [L147-L151](Backend-planning/routes/10.17.87.244/Planning%20System/Forecast/Forecast.js#L147-L151), [useForecast.ts](Frontend-planning/src/pages/Forecast/hooks/useForecast.ts#L89-L91), [L289-L290](Frontend-planning/src/pages/Forecast/hooks/useForecast.ts#L289-L290) | 1) ส่ง `err.message` (เช่น ชื่อ user/DB error) กลับ Browser<br>2) ถ้าสัปดาห์แรก customer ว่าง สัปดาห์ถัดไปมีชื่อจริง สินค้ายังติดกลุ่ม `'OTHERS'` ตลอด<br>3) กางแถวลูกค้าไว้แล้วเปลี่ยน filter จะค้างปุ่ม `"Collapse all"` กับคอลัมน์ PRODUCT ว่างเปล่า; โหมด `ALL` แสดงสินค้าซ้ำชื่อ 2 แถวโดยไม่มีป้าย FPC/SMT ทำให้ยอด KPI ไม่ตรงท้ายตาราง |

---

## ส่วนที่ 3: สุขภาพของ Test และ TypeScript Build (Blind Spots)

จากการรันชุดทดสอบและ TypeScript Check จริงในเครื่องพบจุดที่ซ่อนบั๊กไว้ไม่ให้เห็นตอน Build:

1. **Backend Tests (`328 pass / 1 fail / 1 todo`):**
   - **FAIL:** [planningSummaryGateRealtime.test.js](Backend-planning/test/planningSummaryGateRealtime.test.js#L19) พังเพราะยังอ้าง path เก่า `Planning_Summary_Gate/gateUnits.ts` (ไฟล์ย้ายไปอยู่ที่ `utils/gateUnits.ts` แล้ว)
   - **TODO (เตือนไว้แล้ว):** [forecast.test.js](Backend-planning/test/forecast.test.js#L121-L125) ฟ้องว่า `Forecast.js` รั่ว DB error message กลับหน้าบ้าน
2. **Frontend Tests (`204 pass / 0 fail`):** ผ่านทั้งหมด แต่หลายเคสเทสแยกจากสภาพจริง (เช่น `savedPlan.test.ts` ไม่ได้ส่ง `capacityByGroup` ทำให้ไม่เจอบั๊ก **CL4** ที่เกิดขึ้นจริงหลัง `hydrateCompactCapacity`)
3. **Frontend TypeScript (`noCheck: true` ซ่อน 33 Type Errors):**
   - `tsconfig.app.json` ตั้ง `"noCheck": true` ทำให้ `npm run build` ไม่ตรวจ Type เลย
   - เมื่อรัน `--noCheck false` พบ error จริงที่นำไปสู่บั๊กจริง เช่น `data?.plan?.planId` ที่ไม่มีอยู่จริงใน v2 ([Capacity_Leveling.tsx](Frontend-planning/src/pages/Capacity_Leveling/main/Capacity_Leveling.tsx#L494)), `prdCategory` ขาดจาก `ApiCard` ([levelingCalculations.ts](Frontend-planning/src/pages/Capacity_Leveling/utils/levelingCalculations.ts#L951)), และ `itemKind` อาจเป็น `undefined` ใน [inGateOrder.ts](Frontend-planning/src/pages/Planning_In_Gate/utils/inGateOrder.ts#L130)
4. **Collation Hazard (DB Primary 244 `Thai_Thailand.874` vs Mirror 88.61 `en_US.UTF-8`):**
   - `Forecast.js` (`MAX(customer)`) และ `overviewRouter.js` (`MAX(TRIM(item))`) ยังไม่ได้ใส่ `COLLATE "C"` ตามกฎใน `CLAUDE.md` ซึ่งอาจให้ค่าต่างกันตอนสลับ Failover
5. **Debug Endpoint ไม่ล็อกสิทธิ์:**
   - `GET /api_p1/planning/test_notify` ([SO Balance.js](Backend-planning/routes/10.17.87.244/Planning%20System/SO%20Balance/SO%20Balance.js#L164)) และ `GET /api_p1/planning/planning_summary/test_notify` ([Planning Summary.js](Backend-planning/routes/10.17.87.244/Planning%20System/Planning%20Summary/Planning%20Summary.js#L903)) เปิดโล่งโดยไม่มี Auth ใครก็ยิงสั่งให้ทุก Browser รีโหลดพร้อมกันได้

---

## ส่วนที่ 4: ลำดับความสำคัญแนะนำในการแก้ไข (Action Roadmap)

### ระยะที่ 1 — แก้ด่วน (P0: ป้องกันข้อมูลพัง/หาย/ตัวเลขผิดหนัก)
1. **Planning In Gate (`IG1`):** เปลี่ยน `GET /in_gate/order` ให้รับ/ส่งช่วงวันที่ (`from`/`to`) หรือเรียง `DESC` + จัดการ pagination เพื่อปิดระเบิดเวลา 409 Deadlock
2. **Capacity Leveling (`CL1`, `CL2`, `CL3`, `CL4`):**
   - ใช้ advisory lock ใน `POST /drafts/:gate/op` ป้องกัน lost update ของ op แรกและ race กับ `POST /save`
   - ปรับ `SavePlanModal` ให้ไม่ทับ `releasedThroughDate` ของ Gate อื่นตอน Save หลาย Gate
   - แก้ `POST /save` ให้กรอง/ปรับ `boardCardOrder` สำหรับลอตที่เข้าเคส `passedKept` ก่อนเช็ก strict (ไม่โยน 400)
   - แก้ `allocateBoardShifts` ให้ใช้ key `[gate, plannedDate]` เดียวกันตามโมเดล shared capacity
3. **Summary Gate (`SG1`):** เปลี่ยน `gateFlowList` ให้อ่านจาก `detailRowsByGate` (รวม overdue `in_gate`) แทน `rowsByGate`
4. **Planning Summary (`PS1` + Cross-System `1.1`):**
   - แก้ KPI ไม่ให้บวกซ้ำแถวที่แตกออก, แก้สี Priority ให้ตรงกัน, เพิ่ม `HOLD`
   - เพิ่มการเช็ก `so_balance_po_return` ใน `POST /assign_wip_due`, ใช้ lock ร่วมกับ `POST /stock_skip`, และรองรับการแสดง/Undo ลอตที่ Assign ค้าง (orphaned)

### ระยะที่ 2 — แก้ความขัดแย้งระหว่างระบบและกะดึก (P1)
1. **ปรับกฎ "วันนี้" ให้เป็นมาตรฐานเดียว (`1.2`):** ตัดสินใจใช้ Factory Day 08:00 หรือเลื่อนการตัด `boardCardOrder` ไม่ให้ทิ้งวันปัจจุบันกลางกะดึก (`00:00–07:59`), แก้ `inGateFinished.js` ให้ใช้ `work_date` ตรงกับ Monthly, และใช้ `data.today` จาก Server เป็นหลัก
2. **ปรับ `inGateFinished.js` ให้ตรงกับ `Capacity Leveling` (`1.3`):** เช็ก live WIP กันงาน Rework ถูกซ่อน, เคารพ `released_through_date`, เลิกฮาร์ดโค้ด `"SCAN IN"`, และแสดงสถานะว่า `in_gate_order` เก่ากว่า revision ปัจจุบัน
3. **แก้ `CapacityModal` (`CL5`) & Sync/Excluded (`CL7`, `CL8`):** แยก Custom MC ไม่ให้บังคับเปิดวันหยุด/ปิด OT, ซ่อน MC บนกลุ่ม FIN, แก้ token `"NEED:"` และเพิ่ม `dueDate` ใน selective sync, เพิ่ม `gate_output_log` ใน `/source-check`, ปรับลิมิต `syncLots` ให้ตรงกัน, และยิง SSE หลัง `PUT /capacity`
4. **แก้ `SO Balance` / `Overview` / `Summary Gate` (`SB1`, `SB2`, `OV1`, `SG2`, `SG3`, `SG4`):** เปิด Loading/NoRows overlay คืน, รวม `k.prd_name IS NOT NULL` ใน filter `po return`, ลด SSE double-broadcast, ใส่ `REPEATABLE READ` ใน `overviewRouter`, แก้ `lastDay` vs `end`, เพิ่ม `po_no` ใน Summary Gate, และแก้ Timeout 10s vs 30s ใน Planning Summary

### ระยะที่ 3 — เก็บงานคุณภาพและป้องกันระยะยาว (P2)
- เพิ่ม Token sliding refresh หรือเตือนก่อนหมดอายุ 1 ชม. ใน `AuthContext`
- ล้าง In-memory state ของทุกโมดูลใน `failover.onSwitch` และเติม `COLLATE "C"`
- ปิด/ติดป้าย "Coming Soon" ให้เมนู `Machine Loading`
- แก้ `planningSummaryGateRealtime.test.js`, ซ่อน DB error ใน `Forecast.js`, และทยอยแก้ TypeScript 33 จุดเพื่อเปิด type-check จริงตอน build
