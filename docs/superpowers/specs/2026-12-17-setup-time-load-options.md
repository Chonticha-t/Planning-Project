# นำ setup time และข้อมูล resource ใหม่มาคิด load ของ Capacity Leveling: ทางเลือกที่ต้องตัดสินใจ

วันที่: 2026-12-17 · สถานะ: รอตัดสินใจ (ยังไม่มีการแก้โค้ด) · อัปเดตด้วยคำตอบเรื่องข้อมูล ดู [คำตอบที่ได้แล้ว](#คำตอบที่ได้แล้ว)

ตัวเลขทั้งหมดในเอกสารนี้มาจากฐาน 10.17.87.244 ณ วันที่ 2026-12-17 (lot ที่อยู่บนบอร์ดเปลี่ยนทุก 5 นาที
ตัวเลขจึงขยับได้) วิธีคำนวณซ้ำอยู่ในหัวข้อ [คำนวณตัวเลขซ้ำ](#คำนวณตัวเลขซ้ำ)

## สรุปสั้น

ตอนนี้ load ของการ์ดแต่ละใบคิดจาก UPH ของ step สุดท้ายใน gate step เดียว และไม่มี setup time
ข้อมูลใหม่บอกว่าบาง gate มีหลาย process ที่ใช้เครื่องชุดเดียวกัน เช่น NON-FBLK มี FPIC แล้วตามด้วย FBLK
ทั้งสอง step ใช้เครื่อง BLK 35 TON ชุดเดียวกัน ถ้าจะเอา setup time มาคิดด้วย ต้องตัดสินใจก่อนว่า
**load ของ 1 lot ใน gate ที่มีหลาย process จะคิดอย่างไร** (ตัดสินใจที่ 1) ส่วนตัดสินใจที่ 2–4 เป็นรายละเอียด
ที่ต้องตอบตามมา และตัดสินใจที่ 5 เป็นงานถัดไปที่ใหญ่กว่า

| ตัดสินใจ | ทางเลือก | ที่ผู้เขียนแนะนำ |
|---|---|---|
| 1. load ต่อ lot ใน gate ที่มีหลาย process | A รวมทุก step ที่ใช้เครื่องของ gate / B step สุดท้าย + setup / C step ที่นานที่สุด | A |
| 2. setup คิดเมื่อไร | คำตอบ: เฉพาะตอนเปลี่ยน product ต้องเลือกวิธีประมาณ: S1 ทุก lot / S2 ครั้งเดียวต่อ product ต่อวัน / S3 ตามลำดับการ์ด | S2 |
| 3. step ที่นับแต่ไม่มี UPH | รวมเฉพาะ step ที่มีค่า + ธง / ทั้ง lot เป็น 0 + ธง | รวมเฉพาะ step ที่มีค่า + ธง |
| 4. lot ที่อยู่ใน gate แล้วและผ่าน step แรกไปแล้ว | นับทุก step / นับเฉพาะ step ที่เหลือ | นับทุก step ไปก่อน |
| 5. แยก load ตามชนิดเครื่อง | ทำ / ยังไม่ทำ | ทำเป็นงานถัดไป |
| 6. waste (ต่อ 10 แผ่น) | รวมในรอบนี้ / ทำทีหลัง | รวมในรอบนี้ แต่เก็บจำนวนแผ่นเป็นตัวเลข |

## ตอนนี้บอร์ดคิดอย่างไร

- **Capacity ต่อกะ** = หน่วย × efficiency × นาทีสุทธิ (`capacityLeveling.js`)
  - หน่วย = MC (FADL ของ FPC-GEN ใช้ MC × manpower; FIN, AT-FIN, NON-FIN, MFIN ใช้ manpower)
  - นาทีสุทธิ = นาทีของกะ − break − lunch − 10 นาทีคงที่ (+ OT ถ้าเปิด)
- **Load ต่อ lot** = pcs_lot / UPH ของ step ที่ `rem_proc_in_gate = 1` (step สุดท้ายของ gate)
  ถ้า step นั้นไม่มี UPH ใช้ `uph_wc` (`ROUTE_RUNTIME_SQL` ใน `capacityLevelingRouter.js`)
  step อื่นใน gate ไม่ถูกนับ และไม่มี setup หรือ waste
- การ์ดใน revision ไม่ได้เก็บนาที load ไว้ บอร์ดคิด load ใหม่จาก routing ทุกครั้งที่โหลด
  ถ้าเปลี่ยนสูตร revision ที่บันทึกไว้แล้วจะแสดง load ตามสูตรใหม่ด้วย

## ข้อมูลใหม่ 5 ตาราง (สถานะ ณ 2026-12-17)

ตารางสร้างโดย setup command ใน smartfactory (`machines_classify`, `prd_process_resource`,
`prd_process_machine`, `prd_process_setup_time`, `process_waste_time`) มีบนทั้ง 244 และ 88.61
และอยู่ใน `FULL_SYNC_TABLES` ของ `planning_db_sync` (ทั้งหมดนี้ยังไม่ได้ commit ใน smartfactory)

| ตาราง | ข้อมูล | มีค่าจริง |
|---|---|---|
| `machines_classify` | 31 เครื่อง: AT-FADL (Hot Press 2, Hot roller 2, Small roller 1), AT-FHPS (Hot Press 4), AT-FVAC (P-TYPE 9, Q-CURE 4), NON-FADL (Small roll 4), NON-FBLK (BLK 35 TON 5) | ครบตามที่กรอก |
| `prd_process_resource` | 1,140 แถว: product + process → ชนิดเครื่อง, mp, man_per_mc, man_per_line | เฉพาะ FPC-AUTO และ FPC-NON |
| `prd_process_machine` | 19 แถว: product ที่ต้องใช้เครื่องเฉพาะ | เฉพาะ AT-FVAC 9 product |
| `prd_process_setup_time` | 1,140 แถว: setup นาทีต่อ lot | **มีค่าเฉพาะ NON-FBLK** (FBLK, FPIC, FPIC2 = 14 นาที) gate อื่นว่าง |
| `process_waste_time` | 134 แถว | เฉพาะ NON-FBLK: `10 SHEET` 2 นาที, `times_per_day` ว่าง |

ข้อมูลที่แก้แล้ว (เช็กแล้วทั้งสองฐาน ผลตรงกัน):
- ชื่อชนิดเครื่องใน resource ตรงกับ `machines_classify` ทุก gate
- ลบแถวซ้ำ (product, process) ไปตารางละ 14 แถว ซึ่งเป็นสำเนาเหมือนกันทุกค่า
- ตัดช่องว่างท้ายชื่อ product และแก้ชื่อที่มีตัวอักษรเพี้ยนจากการ import (`�`, `?`) 5 แถว
- ตอนนี้ resource กับ setup_time จับคู่กันได้ครบทั้ง 1,140 แถว และเครื่องใน `prd_process_machine`
  มีอยู่ใน `machines_classify` ทุกเครื่อง

สิ่งที่ยังควรทำกับข้อมูล:
- เพิ่ม UNIQUE `(product, process)` ในคำสั่ง setup ของ smartfactory ทั้ง resource และ setup_time
  กันไม่ให้แถวซ้ำกลับมาเมื่อ import จาก Excel รอบหน้า และล้างตัวอักษรเพี้ยนตั้งแต่ตอน import
- มี 67 แถวใน resource ที่ product ไม่อยู่ใน routing (`prd_routing_master`) ไม่มีตัวไหนอยู่บนบอร์ด
  เมื่อใช้งานจะถูกข้ามไปเอง จะเก็บไว้หรือลบก็ได้

## ปัญหา: gate ที่มีหลาย process

### NON-FBLK: FPIC กับ FBLK ใช้เครื่องชุดเดียวกัน

ใน routing ของ product ที่ผ่าน NON-FBLK มี 3 แบบ (ไม่นับ step ที่ไม่ได้ใช้เครื่องของ gate เช่น FROL,
FOST, FRPR, FRPL):

| ลำดับ step ที่ใช้เครื่องของ gate | จำนวน product |
|---|---|
| FBLK อย่างเดียว | 83 |
| FPIC → FBLK | 15 |
| FPIC2 → FBLK | 1 |

ใน `prd_process_resource` ทั้ง FPIC, FPIC2 และ FBLK ระบุเครื่อง BLK 35 TON ซึ่งมี 5 เครื่อง
ปัจจุบันบอร์ดนับแค่ FBLK บนบอร์ดตอนนี้มี 292 lot ในจำนวนนี้ 20 lot (ของ `NDB-220S-1A` 10 lot และ
`NDN-158S-0B` 10 lot) มี FPIC ด้วย

### AT-FVAC: AT-FHPS ใช้เครื่องคนละชุด

ใน gate AT-FVAC มี step AT-FHPS ที่ใช้ Hot Press (4 เครื่อง) ก่อน step AT-FVAC ที่ใช้ Q-CURE/P-TYPE
(13 เครื่อง) โดยเฉลี่ย AT-FHPS ใช้ 12.2 ชม./lot ส่วน AT-FVAC ใช้ 8.8 ชม./lot ในข้อมูลได้แยก AT-FHPS
ไปไว้ใต้ gate `AT-FHPS` แล้ว (ทั้งใน `machines_classify`, resource และ setup_time) แต่ AT-FHPS ไม่ใช่ gate
บนบอร์ด เรื่องนี้จึงเกี่ยวกับตัดสินใจที่ 5

### AT-FADL2

resource ระบุ process `AT-FADL2` (Hot roller) ไว้ 5 product และทั้ง 5 product มีแถว `AT-FADL` ด้วย
คำตอบคือ ถ้า product ไม่มี AT-FADL2 ก็ใช้ AT-FADL ใน routing มี AT-FADL2 แค่ 3 product และอยู่ใน gate
**AT-FIN** ไม่ใช่ AT-FADL (ตอนนี้บนบอร์ดมีตัวเดียวคือ `VTNZ-010MS-0B`) ทางเลือก A นับ step ที่ gate ใน routing
ตรงกับ gate ใน resource เท่านั้น จึงไม่นับ AT-FADL2 ไปเข้าไหนเลย เหมือนตอนนี้ ผลกระทบเล็ก จึงปล่อยไว้ก่อน

## ตัดสินใจที่ 1: load ต่อ lot ใน gate ที่มีหลาย process

### ทางเลือก

| | สูตรต่อ lot | สมเหตุสมผลเมื่อ |
|---|---|---|
| **A. รวมทุก step ที่ใช้เครื่องของ gate** | Σ (pcs_lot / UPH + setup) ของทุก step ที่นับ | step ต่างๆ ใช้เครื่องชุดเดียวกัน เครื่องต้องทำทุก step |
| **B. step สุดท้าย + setup ของ step นั้น** | pcs_lot / UPH ของ step สุดท้าย + setup ของ step นั้น | gate มีเครื่องทำงานจริงแค่ step เดียว |
| **C. step ที่นานที่สุด** | max (pcs_lot / UPH + setup) ของแต่ละ step | step ต่างๆ ใช้เครื่องคนละชุดและทำงานคู่ขนานกัน |

ใน A และ C จะ "นับ" step ไหนบ้าง ใช้กฎเดียวกัน: *step ใน routing ของ product ที่มีแถวใน
`prd_process_resource` ระบุ gate เดียวกับ gate บนบอร์ด* routing เป็นตัวบอกว่า product ผ่าน step ไหน
ส่วน resource บอกว่า step ไหนใช้เครื่องของ gate นั้น แถวใน resource ที่ไม่มีใน routing (เช่น
`NDN-160S-0B` มี FPIC ใน resource แต่ routing ไม่มี) จะถูกข้ามไปเอง product ที่ไม่มีแถวใน resource
เลย (ทั้ง FPC-GEN และ SMT) คิดแบบเดิมทุกทางเลือก คือนับแค่ step สุดท้ายและไม่มี setup

### ตัวอย่างราย lot

| product | ตอนนี้ | A | B | C |
|---|---|---|---|---|
| `NDB-220S-1A` (FPIC 2.18h, FBLK 1.97h, setup 14m ทั้งคู่) | 1.97 ชม. | 4.62 ชม. | 2.20 ชม. | 2.41 ชม. |
| `NDN-158S-0B` (FPIC 2.18h, FBLK 2.19h, setup 14m ทั้งคู่) | 2.19 ชม. | 4.84 ชม. | 2.42 ชม. | 2.42 ชม. |
| product ที่มีแค่ FBLK | pcs_lot / UPH | + 14 นาที | + 14 นาที | + 14 นาที |

### ผลกับ NON-FBLK ทั้ง gate (292 lot)

capacity ของ NON-FBLK ตอนนี้คือวันละ 38.75 ชม.: กะกลางวัน 4 MC × 465 นาที บวกกะกลางคืน 1 MC × 465 นาที
(540 − break 10 − break 10 − lunch 45 − 10 คงที่ = 465 นาที, ไม่มี OT, efficiency 1)

| | load รวม | เพิ่มจากตอนนี้ | วันทำงานที่ต้องใช้ |
|---|---|---|---|
| ตอนนี้ (FBLK อย่างเดียว ไม่มี setup) | 626.0 ชม. | – | 16.2 วัน |
| B | 694.1 ชม. | +68.1 ชม. (+10.9%) | 17.9 วัน |
| C | ≈ 696 ชม. | ≈ +70 ชม. (+11.2%) | 18.0 วัน |
| **A** | **742.4 ชม.** | **+116.4 ชม. (+18.6%)** | **19.2 วัน** |

ส่วนที่ load ของ A เพิ่มขึ้น แยกได้ดังนี้: setup ของ FBLK +68.1 ชม., เวลาเดินเครื่อง FPIC/FPIC2 +43.6 ชม.
และ setup ของ FPIC +4.7 ชม.

ตัวเลขในหัวข้อนี้ (รวมตัวอย่างราย lot) คิด setup ทุก lot ซึ่งคือ S1 และยังไม่มี waste ตัวเลขที่คิดด้วย S2 และ waste
อยู่ในหัวข้อ [รวมทุกส่วน](#รวมทุกส่วน-non-fblk-292-lot-capacity-วันละ-3875-ชม)

### ข้อดีข้อเสีย

- **A**
  - ตรงกับหน้างาน เพราะเครื่องกดชุดเดียวกันต้องทำทั้ง FPIC และ FBLK
  - capacity ไม่ต้องแก้ และกฎเดียวใช้ได้ทุก gate
  - กฎนี้เข้ากับการแยก AT-FHPS ออกจาก AT-FVAC: AT-FVAC จะนับแค่ step AT-FVAC
  - ข้อเสียคือ load ของ lot ที่มี FPIC เพิ่มเกินสองเท่า ถ้าค่า UPH หรือ setup ใน routing ไม่ถูก
    ความผิดพลาดจะถูกบวกเพิ่มเป็นสองเท่าด้วย
- **B**
  - แก้น้อยที่สุด กฎเดิมแค่บวก setup เพิ่ม
  - ข้อเสียคือมองไม่เห็นเวลา FPIC (lot ละประมาณ 2 ชม. สำหรับ 20 lot ตอนนี้) และจะมองไม่เห็นต่อไปทุกครั้ง
    ที่มี product แบบ FPIC → FBLK เข้ามา
- **C**
  - เหมาะกับ step ที่ใช้เครื่องคนละชุด (เช่น Hot Press กับ Q-CURE ใน AT-FVAC)
  - ข้อเสียคือใช้กับ NON-FBLK แล้วผิด เพราะเครื่องชุดเดียวกันทำสองงานพร้อมกันไม่ได้ ผลจึงเกือบเท่า B

### สิ่งที่ต้องแก้ตามทางเลือก

- **ทุกทางเลือก**
  - `ROUTE_RUNTIME_SQL` ใน `capacityLevelingRouter.js` ให้ join `prd_process_setup_time`
  - ส่วนแสดงที่มาของ load ใน LotDetailSidePanel
  - test ใน `Backend-planning/test/` ที่ตรวจสูตร load
  - CLAUDE.md: เพิ่มว่า Node อ่านตารางเหล่านี้ของ smartfactory ถ้าตารางไม่มี router จะตอบ
    503 `SCHEMA_NOT_READY` ตามกฎเดิม (42P01)
- **A และ C** ต้อง join `prd_process_resource` เพิ่ม และส่งเวลาราย step กลับมา เพื่อแสดงเช่น
  `FPIC 2.18h + 14m | FBLK 1.97h + 14m` และใช้ตรวจหา step ที่ไม่มี UPH (ตัดสินใจที่ 3)
- **B** ต้องรู้แค่ setup ของ step สุดท้าย

## ตัดสินใจที่ 2: setup คิดเมื่อไร

คำตอบ: setup 14 นาทีต่อ lot **แต่ถ้า lot ของ product เดียวกันทำต่อกัน ไม่ต้อง setup** คือคิดเฉพาะตอนเปลี่ยน product
บอร์ดไม่รู้ว่า lot ไหนเดินบนเครื่องไหนต่อจากอะไร (บอร์ดวางงานรายวันและรายกะต่อ gate ไม่ได้วางรายเครื่อง)
จึงต้องเลือกวิธีประมาณ:

| วิธี | setup ของ NON-FBLK | ข้อดี | ข้อเสีย |
|---|---|---|---|
| **S1. ทุก lot** | +72.8 ชม. | ง่ายที่สุด load ของการ์ดเป็นค่าคงที่ แก้แค่ backend | สูงเกินจริงเมื่อมี lot ของ product เดียวกันหลาย lot ในวันเดียว |
| **S2. ครั้งเดียวต่อ product ต่อ gate ต่อวัน** | +14.0 ชม. (56 กลุ่ม product-วัน) | ตรงกับคำตอบที่ระดับรายวันที่บอร์ดมี ย้าย lot ไปวันที่มี product เดียวกันอยู่แล้ว ไม่เพิ่ม setup จึงให้รางวัลกับการจัดกลุ่ม | ต่ำเกินจริงเมื่อ product เดียวกันกระจายไปหลายเครื่องในวันเดียว (เช่นวันที่มี 28 lot ของ product เดียว ต้องใช้ราว 5 เครื่อง = 5 setup แต่นับ 1) และ setup ไม่ใช่ค่าคงที่ของการ์ดแล้ว ต้องแก้ทุกที่ที่รวม load |
| **S3. ตามลำดับการ์ดในกะ** | ขึ้นกับลำดับ | ใกล้คำว่า "ทำต่อกัน" ที่สุดบนบอร์ด | ลำดับบนบอร์ดไม่ใช่ลำดับบนเครื่องเมื่อมี 4–5 เครื่อง และซับซ้อนที่สุด |

ตัวเลข S2 นับกลุ่มจากวันที่ตาม Summary Gate (`arrive_by`) ถ้า planner ย้ายการ์ด กลุ่มจะเปลี่ยนและตัวเลขจะเปลี่ยนตาม

**ที่ต้องแก้เพิ่มถ้าเลือก S2 หรือ S3:** setup ย้ายจากการ์ดไปเป็นของกลุ่มในวัน ต้องคิดให้ตรงกันทุกที่ที่รวม load
ได้แก่ ช่องรายวันของบอร์ด (`fillCellLoad` ใน `levelingCalculations.ts`), การแบ่ง Day/Night
(`boardShiftAllocation.ts`: lot แรกของ product ในวันนั้นรับ setup), Excel export และ Planning In Gate
(`savedPlan.ts`) ผู้เขียนแนะนำ S2 เพราะตรงกับคำตอบที่สุดในระดับที่บอร์ดรู้ ถ้าต่อไปเห็นว่าต่ำเกินจริง
ปรับได้โดยนับ setup ของกลุ่มเท่ากับจำนวนเครื่องที่กลุ่มนั้นต้องใช้ (เวลาเดินเครื่องของกลุ่ม ÷ นาทีต่อเครื่องต่อวัน
ปัดขึ้น) แทนที่จะนับ 1

## ตัดสินใจที่ 3: step ที่นับแต่ไม่มี UPH (เฉพาะ A และ C)

- **รวมเฉพาะ step ที่มีค่า + ขึ้นธง `missing_uph`** (ผู้เขียนแนะนำ) load ยังใกล้ความจริงบางส่วน
  และ planner เห็นธง
- **ทั้ง lot เป็น 0 + ขึ้นธง** เหมือนพฤติกรรมตอนนี้เมื่อ step สุดท้ายไม่มี UPH แต่ step ที่มีค่าจะหายไปทั้งหมด

ห้ามข้ามไปเงียบๆ ทั้งสองแบบต้องขึ้นธง

## ตัดสินใจที่ 4: lot ที่อยู่ใน gate และผ่าน step แรกไปแล้ว (เฉพาะ A)

ถ้า lot ทำ FPIC เสร็จแล้วและรอ FBLK อยู่ใน gate ทางเลือก A แบบตรงไปตรงมาจะนับ FPIC ซ้ำ

- **นับทุก step ไปก่อน** (ผู้เขียนแนะนำ) ตอนนี้ไม่กระทบ เพราะ 6 lot ที่อยู่ใน NON-FBLK
  (NDB-210S-1B, NDN-165S-0A, NDB-205S-1B) มีแค่ FBLK ทั้งหมด
- **นับเฉพาะ step ที่เหลือ** ต้องคิด load ราย lot จาก step ปัจจุบันของ lot (`proc_disp` ของการ์ด)
  แทนการคิดราย product ทำทีหลังได้เมื่อเริ่มมีผลจริง

## ตัดสินใจที่ 5: แยก load ตามชนิดเครื่อง (งานถัดไป)

ทางเลือก A ยังคิด load และ capacity รวมทั้ง gate ถ้าอยากเห็นว่าเครื่องชนิดไหนล้น เช่น Hot Press ของ AT-FHPS
ซึ่งตอนนี้ไม่มีที่แสดงบนบอร์ด หรือแยก Q-CURE กับ P-TYPE ใน AT-FVAC ต้องเปลี่ยนโครงบอร์ด จากหนึ่ง load
ต่อ gate เป็นหนึ่ง load ต่อชนิดเครื่องใน gate โดยใช้:
- resource บอกว่า product ไหนลงเครื่องชนิดไหน
- `machines_classify` หรือเครื่องที่เลือกไว้ใน `capacity_setting.mc_nos` บอก capacity ต่อชนิดเครื่อง
  (หน้าเลือกเครื่องทำไว้แล้วใน branch `Tong`, commit 197fdb7)
- `prd_process_machine` ใช้เตือนเมื่อเครื่องที่ product ต้องใช้ไม่ได้เปิดในกะนั้น

งานนี้ใหญ่กว่าตัดสินใจที่ 1 มาก (ต้องแก้ทั้งบอร์ดและ Capacity Configuration) และควรรอ merge branch `Tong` ก่อน
ทางเลือก A ไม่ขวางงานนี้ เพราะกฎ "step ที่มีแถวใน resource ของ gate" ใช้ต่อได้

## ตัดสินใจที่ 6: waste

คำตอบ: waste `10 SHEET` 2 นาที คือเสีย 2 นาทีทุก 10 แผ่น ทุก step ที่มีแถว (ตอนนี้ NON-FBLK: FBLK, FPIC, FPIC2)

- สูตรต่อ step: `waste_min × แผ่นต่อ lot ÷ 10` โดยแผ่นต่อ lot = pcs_lot ของ routing ÷ `pcs_per_sheet`
  (เท่ากับ `sheet_per_lot` ของ Summary Gate และใช้ฐานเดียวกับ load ที่คิดจาก pcs_lot ของ routing)
- NON-FBLK lot ละ 80 แผ่น จึงเท่ากับ 16 นาทีต่อ step รวมทั้ง gate **+83.2 ชม.** มากกว่า setup ทุกวิธี
- waste เป็นสัดส่วนกับจำนวนแผ่นของการ์ดเอง จึงเป็นค่าคงที่ของการ์ด บวกเข้า load ของการ์ดได้ตรงๆ
  ไม่ต้องคิดเป็นกลุ่มแบบ setup
- จำนวนแผ่น (10) ตอนนี้อยู่ในข้อความ `waste_item` ควรเพิ่มคอลัมน์ตัวเลข (เช่น `per_sheets`) ในคำสั่ง setup
  `process_waste_time` ของ smartfactory แทนการแยกตัวเลขจากข้อความ
- `times_per_day` ยังว่าง ถ้าภายหลังมี waste แบบต่อวัน (ไม่ขึ้นกับจำนวนแผ่น) ให้หักจาก capacity แบบเดียวกับ break

## รวมทุกส่วน: NON-FBLK (292 lot, capacity วันละ 38.75 ชม.)

| วิธีคิด | load รวม | วันทำงานที่ต้องใช้ |
|---|---|---|
| ตอนนี้ (FBLK อย่างเดียว) | 626.0 ชม. | 16.2 วัน |
| A เวลาเดินเครื่องทุก step (ยังไม่มี setup และ waste) | 669.6 ชม. | 17.3 วัน |
| A + setup แบบ S2 | 683.6 ชม. | 17.6 วัน |
| A + setup แบบ S2 + waste | **766.8 ชม.** | **19.8 วัน** |
| A + setup แบบ S1 + waste | 825.6 ชม. | 21.3 วัน |

## ไม่ทำในรอบนี้

- ไม่แก้ capacity
- `mp` (manpower ต่อ product) ยังไม่ใช้ ภายหลังอาจใช้แปลง load ของ gate ที่คิด capacity จาก manpower
  (AT-FIN, NON-FIN) ให้เป็นคน-ชั่วโมง
- gate ที่ไม่มีข้อมูลใน resource (FPC-GEN, SMT) คิดแบบเดิม
- gate ที่ setup ยังว่างคิดเป็น 0

## คำตอบที่ได้แล้ว

| คำถาม | คำตอบ |
|---|---|
| setup 14 นาทีของ FBLK/FPIC | ต่อ lot แต่ถ้า product เดียวกันทำต่อกันไม่ต้อง setup (ตัดสินใจที่ 2) |
| waste `10 SHEET` 2 นาที | ต่อ 10 แผ่น (ตัดสินใจที่ 6) |
| `mp` | manpower |
| `AT-FADL2` | ถ้าไม่มี AT-FADL2 ก็คือ AT-FADL (ดูหัวข้อ AT-FADL2) |
| gate ที่ setup ยังว่าง | ปล่อยไว้ก่อน (นับเป็น 0) |
| ข้อมูลของ FPC-GEN และ SMT | ยังไม่รู้ (คิดแบบเดิมไปก่อน) |

## คำนวณตัวเลขซ้ำ

SQL นี้อ่านอย่างเดียว ใช้เทียบ load ของ NON-FBLK แบบตอนนี้กับทางเลือก A
(เปลี่ยน `'NON-FBLK'` เป็น gate อื่นได้)

```sql
WITH live AS (
  SELECT DISTINCT ON (TRIM(g.lot_no)) TRIM(g.lot_no) AS lot_no, g.prd_name
  FROM planning.planning_summary_gate g
  WHERE g.gate_name = 'NON-FBLK' AND g.gate_state NOT IN ('passed', 'need_wip')
    AND g.lot_no IS NOT NULL AND UPPER(TRIM(g.lot_no)) NOT IN ('NEED WIP', 'INPUT WIP', '')
  ORDER BY TRIM(g.lot_no)),
steps AS (
  SELECT l.lot_no, m.proc_disp, m.rem_proc_in_gate,
         m.pcs_lot / NULLIF(COALESCE(NULLIF(m.uph, 0), m.uph_wc), 0) AS hr,
         COALESCE(s.setup_min_per_lot, 0) / 60.0 AS setup_hr
  FROM live l
  JOIN planning.prd_routing_master m ON m.prd_name = l.prd_name AND m.gate_name = 'NON-FBLK'
  JOIN (SELECT DISTINCT product, process, gate FROM planning.prd_process_resource) r
    ON r.product = m.prd_name AND r.process = m.proc_disp AND r.gate = 'NON-FBLK'
  LEFT JOIN planning.prd_process_setup_time s ON s.product = m.prd_name AND s.process = m.proc_disp)
SELECT count(DISTINCT lot_no) AS lots,
       round(sum(hr) FILTER (WHERE rem_proc_in_gate = 1)::numeric, 1) AS now_last_step_only,
       round(sum(hr + setup_hr) FILTER (WHERE rem_proc_in_gate = 1)::numeric, 1) AS option_b,
       round(sum(hr + setup_hr)::numeric, 1) AS option_a
FROM steps;
```

SQL นี้นับเฉพาะ lot ที่ product มีแถวใน resource (product ที่ไม่มีแถวจะหายไปจากผล)
ใน NON-FBLK ตอนนี้ทุก product บนบอร์ดมีแถวใน resource ครบ
