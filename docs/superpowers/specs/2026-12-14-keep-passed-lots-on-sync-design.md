# เก็บ lot ที่ผ่าน gate แล้วไว้ใน plan เมื่อ Update Lots ทั้ง gate หรือ Reset to Required

วันที่: 2026-12-14 · สถานะ: รออนุมัติ

## ทำไม

เมื่อ planner กด Plan Updates แบบ refresh ทั้ง gate (ไม่ได้เลือก lot) หรือ Reset to Required แล้ว Save
revision ใหม่ของ gate นั้นถูกสร้างจาก Summary Gate live ซึ่งไม่มีแถวของ lot ที่ผ่าน gate ไปแล้ว
(`WORKS_SQL` กรอง `gate_state <> 'passed'` และ `composeSourceRows` ทิ้ง locked rows ทั้งหมดของ gate นั้น)
ผลคือ lot ที่ทำเสร็จไปแล้วหลุดจาก plan:

- Planning In Gate: lot ที่เสร็จวันนี้ใน Finished กลายเป็น "unplanned"
- Monthly "In Plan only" (plan ปัจจุบัน): output ของ lot เหล่านั้นไม่ถูกนับ ตัวเลขลดทันทีหลัง save
- Capacity Leveling: การ์ดหายจากส่วน Output ของวันนั้น

Plan Updates แบบเลือก lot มีกฎอยู่แล้วว่าไม่เสนอ lot ที่ผ่าน gate เป็น "Removed"
(`levelingCalculations.ts` ข้าม `card.passedGate`) งานนี้ทำให้ refresh ทั้ง gate และ Reset ใช้กฎเดียวกัน

## เป้าหมาย

- หลัง sync ทั้ง gate หรือ reset ของ gate ใด lot ที่ **ผ่าน gate นั้นแล้วและมีหลักฐาน** และอยู่ใน revision ก่อนหน้า
  ยังอยู่ใน revision ใหม่ ที่ **วัน planned เดิม** และแสดงเป็นการ์ดในส่วน Output (passed)
- Preview บน board หลังกด refresh/reset (ก่อน Save) แสดงผลเหมือนกับสิ่งที่จะถูก save
- Planning In Gate (Finished, Monthly "In Plan only" แบบ current) นับ lot เหล่านี้ว่าอยู่ใน plan ต่อไป โดยไม่ต้องแก้ฝั่ง In Gate

## ไม่ทำ (non-goals)

- ไม่เปลี่ยน save ปกติ, การเรียงลำดับ, รายการใน Plan Updates, การคำนวณ capacity/load
- ไม่ทำการเทียบกับ plan ย้อนหลัง ณ เวลาที่ output (แบบ B)
- ไม่กู้ lot ที่หลุดไปแล้วจาก sync/reset ก่อน deploy (กฎใช้กับ save หลัง deploy เท่านั้น)
- ไม่แก้ database schema และไม่แก้ smartfactory
- ไม่รวมจุดอื่นจากการรีวิว (Input WIP ใน In Gate, ตาราง excluded ใน failover, วัน Finished, TV mode, load ของ lot) แยกเป็นงานอื่น

## ห้ามเกิด (anti-goals)

- lot ที่ยังอยู่ใน gate หรือกลับมา rework (มีแถว live ที่ gate นั้น) ต้องไม่ถูกยกมาซ้ำหรือแสดงเป็นเสร็จแล้ว
- lot ที่ไม่มีหลักฐานว่าผ่าน gate (ออกจาก WIP ก่อนถึง gate, หลุดจาก SO) ต้องยังถูกตัดออก
- lot ที่ยกมาต้องไม่เพิ่ม load และไม่เปลี่ยนการแบ่ง D/S / N/S ของ lot อื่น
- Reset ยังต้องคืนการ์ดที่ยังไม่เสร็จทุกใบกลับไปวันตาม Summary Gate

## ข้อจำกัด

- "ผ่าน gate แล้ว" ใช้หลักฐานชุดเดิมของ board เท่านั้น: `readPassedRows` + `mergeLiveStatusIntoLockedRows`
  (แถว passed ใน Summary Gate, lot อยู่ gate ถัดไป, หรือมีแถวใน `gate_output_log`) และไม่มีแถว live ที่ gate นั้น
  คือแถวที่ได้ `passed_gate === true` หลัง merge
- `/load` (preview) และ `/save` ต้องใช้ฟังก์ชันเลือกแถวเดียวกัน เพื่อให้ preview ตรงกับที่ save
- "วันนี้" ใช้ `CURRENT_DATE` ของ database เหมือนส่วนอื่นของ router
- พฤติกรรม "gate ที่ save แล้วอยู่บน baseline เดิมจนกว่าจะ sync" ไม่เปลี่ยน มีแค่สิ่งที่ sync/reset เก็บไว้ที่เปลี่ยน
  (test เดิมเรื่อง sync/reset ที่คาดว่า lot ที่ผ่านแล้วหายจะต้องปรับ)

## แนวทางที่พิจารณา

| | วิธี | ได้ | เสีย |
|---|---|---|---|
| **A (เลือก)** | ตอน sync/reset ยก lot ที่ผ่านแล้วจาก revision ก่อนหน้ามาไว้ใน revision ใหม่ | แก้ทั้ง board Output, In Gate และ Monthly; ไม่ต้องแก้ DB/Django; ใช้กฎเดียวกับ Plan Updates | แตะส่วน save/load ที่อ่อนไหว; ต้องจำกัดช่วงย้อนหลัง; ความหมาย Reset เปลี่ยนเล็กน้อย |
| B | ไม่แก้ save; In Gate/Monthly เทียบกับ revision ที่ใช้อยู่ ณ เวลา output | ถูกต้องตามประวัติที่สุด, ไม่ต้องจำกัดช่วง | Output บน board ยังหาย; query หนักขึ้น; แก้หลายจุด; ความหมาย "In Plan only" เปลี่ยน |
| C | ไม่แก้ logic แค่เตือนในหน้าต่างยืนยัน | ทำง่ายที่สุด | ตัวเลขยังวูบ |

เลือก A เพราะเป้าหมายคือให้ตัวเลขหน้างานตรงกับ plan และ planner ไม่ต้องคอยระวังเอง และแก้ได้ทั้งสองหน้า

## สิ่งที่ตัดสินแล้ว

1. **ช่วงที่เก็บ:** ยกมาเฉพาะ lot ที่วัน planned (จากการ์ดของ revision ก่อนหน้า ถ้าไม่มีใช้ `arrive_by`)
   ตั้งแต่ **วันที่ 1 ของเดือนก่อน** เป็นต้นไป lot ที่เก่ากว่านั้นหลุดเมื่อ sync ครั้งถัดไป
   (ดูเดือนเก่าแบบ plan ณ วันที่ยังได้ปกติ)
2. **Reset to Required ใช้กฎเดียวกับ sync ทั้ง gate**
3. **วัน planned ของ lot ที่ยกมาเป็นของ server:** ใช้ `planned_date` ของการ์ดใน revision ก่อนหน้าเสมอ ทั้ง sync และ reset
   ไม่รับจาก client และยกเว้นจากกฎ "ห้าม plan วันที่ผ่านมาแล้ว" แบบเดียวกับ `keptMoves`
4. **Plan Updates แบบเลือก lot:** ถ้า lot ที่เลือกกลายเป็นผ่าน gate แล้วตอน save ใช้กฎเดียวกัน (กันไว้ เพราะ modal ปกติไม่เสนอ lot แบบนี้)
5. **Baseline ของ revision ใหม่** รวมแถวที่ยกมาด้วย (ผ่าน `baselineRowsFor`) และคง `card_key` เดิม
   สถานะ passed ยังคำนวณใหม่ทุกครั้งที่อ่านจากหลักฐาน ไม่เก็บค่าตายตัว
   (ถ้าหลักฐานหายภายหลัง sync ครั้งถัดไปจะตัด lot นั้นออก เหมือนที่ sync ทำกับการ์ดค้างในปัจจุบัน)
6. **หน้าจอ Capacity Leveling:**
   - ตัวนับ Unsaved changes / Save modal / Draft popover ไม่นับ lot `passedGate` เป็น "การ์ดที่ถูกย้าย"
     (`summarizeGateDrafts` และตัวนับใน `Capacity_Leveling.tsx` ที่เทียบ `baseDate` สำหรับ reset gate)
   - `buildGateSaveEntries` ไม่ส่ง move ของ lot `passedGate`
   - หน้าต่างยืนยัน Reset to Required เพิ่มข้อความหนึ่งบรรทัดว่า lot ที่ทำเสร็จแล้วจะถูกเก็บไว้ที่วันเดิม (การตัดสินใจของผม)
7. **เอกสาร:** เพิ่มกฎนี้ในหัวข้อ Capacity Leveling ของ `CLAUDE.md` (ประโยคเรื่อง `/load` กับ sync)

## ปล่อยให้ผู้ลงมือตัดสินใจ

- ตำแหน่งโค้ด (ขยาย `composeSourceRows` หรือแยก helper) และวิธีส่งวัน planned ของ lot ที่ยกมาเข้า `moves` / `storedMoves`
- ลำดับในวัน (manual position) ของการ์ดที่ยกมา: ไม่จำเป็นต้องเก็บ เพราะอยู่ในส่วน Output และไม่อยู่ในคิว In Gate
- ข้อความแจ้งใน toast / Plan Updates (ถ้าจะเพิ่ม)

## การทดสอบ

Backend (`node --test`, fake pool):
- sync ทั้ง gate: lot ที่ผ่านแล้ว (หลักฐานแต่ละแบบ: Summary Gate passed, อยู่ gate ถัดไป, output log) ถูกเก็บที่วัน planned เดิม, เป็น passed, ไม่มี load
- reset: เหมือนกัน และการ์ดที่ยังไม่เสร็จกลับไปวันตาม Summary Gate
- lot ที่มีแถว live ที่ gate (ยังอยู่ / rework) ไม่ซ้ำ; lot ที่ไม่มีหลักฐานถูกตัด; lot ก่อนวันที่ 1 ของเดือนก่อนถูกตัด; Need WIP ไม่เปลี่ยน
- `/load?sync=` / `?reset=` (preview) ให้การ์ดชุดเดียวกับ revision ที่ `/save` เขียน
- revision cards ที่บันทึกมี lot ที่ยกมา และ `/current` แสดงเป็น passed
- ปรับ test เดิมใน `capacityLeveling.test.js` / `capacityLevelingV2.pg.test.js` ที่คาดว่า lot ที่ผ่านแล้วหายหลัง sync/reset

Frontend (`node --test`):
- `summarizeGateDrafts` ไม่นับ lot `passedGate` เป็น moved (รวม reset gate)
- `buildGateSaveEntries` ไม่ส่ง move ของ lot `passedGate`
