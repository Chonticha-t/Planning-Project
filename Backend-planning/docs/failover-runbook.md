# Runbook: สลับฐานข้อมูล Planning (244 ⇄ 88.61)

| บทบาท | เครื่อง | หมายเหตุ |
|---|---|---|
| **primary** | `10.17.87.244:5432` | ตัวหลัก (Windows) |
| **mirror** | `10.17.88.61:9999` | ตัวสำรอง (Ubuntu) ใช้ร่วมกับระบบอื่น |

**ตัวตัดสินว่าใช้เครื่องไหนมีที่เดียว** คือแถว `planning.db_failover_state` บน 88.61 และเปลี่ยนได้ด้วย `planning_db_switch --activate` เท่านั้น

| ส่วนประกอบ | ทำงานอย่างไร |
|---|---|
| Node backend | อ่าน marker ทุก 5 วินาที แล้วส่งทุก request ไปเครื่องที่ active และล้าง cache ตอนสลับ ถ้าอ่าน marker ไม่ได้จะใช้เครื่องเดิมต่อ |
| `planning_db_sync` | ทุก 30 วินาที คัดลอกข้อมูลที่ planner เขียน (setting, note, users, lot skip/assign, revision, คิว In Gate) **จากเครื่องที่ active ไปอีกเครื่อง** กลับทิศเองเมื่อสลับ |
| job planning 9 ตัว | สร้างตารางที่คำนวณได้ (WIP, SO, summary, routing, forecast, output log) **ลงทั้งสองเครื่องเสมอ** ไม่สนใจ marker |

> **ข้อมูลที่อาจหาย:** สิ่งที่ planner บันทึกบนเครื่องที่ล่มในช่วง **≤ 30 วินาที** ก่อนล่ม (mirror ยังคัดลอกไม่ทัน)
> ตอนสลับกลับ ข้อมูลในตารางเล็กของช่วงนั้นจะถูกเขียนทับ ส่วน revision จะกลายเป็น conflict ที่ต้องแก้ตาม [ภาคผนวก](#ภาคผนวก-แก้-revision-conflict)

---

## เครื่องมือ

รันจากโฟลเดอร์ `smartfactory` บนเครื่องที่ต่อ DB ได้ทั้งสองตัว **ไม่ต้องเข้าไปที่เครื่อง DB**

```powershell
cd "C:\Users\Fujikura\Desktop\New folder\smartfactory"
.venv\Scripts\activate
python manage.py planning_db_switch --status
#   หรือผ่าน container:
docker compose -f docker-compose.planning.yml run --rm planning_db_sync python manage.py planning_db_switch --status
```

| ใช้ทำอะไร | คำสั่ง |
|---|---|
| ดูสถานะ | `python manage.py planning_db_switch --status` |
| สลับไป 88.61 | `python manage.py planning_db_switch --activate mirror --reason "..."` |
| สลับกลับ 244 | `python manage.py planning_db_switch --activate primary --reason "..."` |
| สถานะจาก backend | `http://<backend-host>:3001/api_p1/planning/health/db` |
| log ของ mirror | `docker compose -f docker-compose.planning.yml logs --tail 30 planning_db_sync` |

**`--status` ปกติต้องได้:**
```
Active: primary (10.17.87.244:5432)
  primary  10.17.87.244:5432    reachable
  mirror   10.17.88.61:9999     reachable
Not yet copied primary -> mirror: nothing (in sync)
```
**`/health/db` ปกติต้องได้** `"status":"OK"`, `"active"` ตรงกับ `--status`, `databases.*.ok: true` และ `marker.ok: true` (ถ้า active ไม่ตอบจะได้ HTTP **503**)
**log ของ mirror** ต้องมีบรรทัด `alive:` ทุกชั่วโมง และ `direction` ต้องตรงกับเครื่องที่ active

---

## A. สลับตามแผน (ปิด 244 เพื่อซ่อมบำรุง)
ทำช่วงที่ไม่มีคนใช้งาน

1. `--status` ต้อง **in sync** ถ้ายังไม่ sync ให้รอ 30 วินาทีแล้วดูใหม่
2. `python manage.py planning_db_switch --activate mirror --reason "maintenance 244 <วันที่>"`
3. ภายใน 5 วินาที `/health/db` ต้องได้ `"active":"mirror"`
4. log ของ mirror ต้องเปลี่ยนทิศเป็น `10.17.88.61:9999 -> 10.17.87.244:5432`
5. ปิด 244 ได้ ระหว่างนั้น job และ mirror จะ log error ส่วนของ 244 ซึ่งเป็นเรื่องปกติ
6. 244 กลับมาแล้วทำ [D. สลับกลับ](#d-สลับกลับ-244)

## B. PostgreSQL บน 244 ล่ม (ฉุกเฉิน)

1. **ยืนยันว่าล่มจริง:**
   - `/health/db` ได้ **503** และ `databases.primary.ok:false`
   - `--status` ได้ `primary ... NOT reachable`
2. `python manage.py planning_db_switch --activate mirror --reason "244 down <เวลา>"`
   - ระบบยอมให้สลับได้ทันทีเพราะ 244 ไม่ตอบ
   - ข้อความเตือน `old active database unreachable` เป็นเรื่องปกติ
3. ตรวจ `/health/db` ต้องได้ `"active":"mirror"` และ `mirror.ok:true` แล้วให้ผู้ใช้ลองใช้งาน
4. แจ้งผู้ใช้ว่า **สิ่งที่บันทึกในประมาณ 30 วินาทีก่อนล่มอาจไม่มี** ให้ตรวจงานล่าสุดของตัวเอง
5. 244 กลับมาแล้วทำ [D](#d-สลับกลับ-244)

## C. เครื่อง 244 ดับทั้งเครื่อง
ทำเหมือน **B** แล้วตรวจเพิ่ม
- **ETL ที่เติม `smart.*` ยังเขียนลง 88.61 อยู่ไหม** ถ้าไม่ ข้อมูล WIP/SO บน 88.61 จะค้างที่เวลาก่อนล่ม ระบบยังใช้งานได้แต่ข้อมูลไม่สด
- **container planning ยังรันอยู่ไหม** (`docker compose -f docker-compose.planning.yml ps`) ถ้า container อยู่บนเครื่อง 244 ต้องย้ายไปรันที่อื่น

## D. สลับกลับ 244

1. **อย่าสลับทันทีที่ 244 กลับมา** ให้ mirror คัดลอกข้อมูลจาก 88.61 ไป 244 ก่อน (ทำเองทุก 30 วินาที)
2. ดู `--status` จนได้ `Not yet copied mirror -> primary: nothing (in sync)`
   - ถ้ามีบรรทัด **`conflict <GATE>: rN ...`** ให้ทำ [ภาคผนวก](#ภาคผนวก-แก้-revision-conflict) ก่อน
3. ช่วงที่ไม่มีคนใช้งาน รัน `python manage.py planning_db_switch --activate primary --reason "244 back <วันที่>"`
   - ถ้าข้อมูลยังไม่ทัน คำสั่งจะไม่ยอมสลับและบอกว่าค้างอะไร ให้รอแล้วรันใหม่
4. ตรวจ `/health/db` ต้องได้ `"active":"primary"` และ log ของ mirror ต้องกลับเป็น `10.17.87.244:5432 -> 10.17.88.61:9999`

## E. 88.61 ล่มขณะที่เป็นเครื่อง active
marker อยู่บน 88.61 จึงสลับด้วยคำสั่งไม่ได้

- **ถ้า 88.61 จะกลับมาเร็ว:** รอ
- **ถ้าต้องกลับไปใช้ 244 ทันที:**
  1. **หยุด mirror ก่อน** `docker compose -f docker-compose.planning.yml stop planning_db_sync`
     - ไม่อย่างนั้นตอน 88.61 กลับมา mirror จะเห็น marker ที่ยังเป็น mirror แล้วคัดลอก 88.61 มาทับงานใหม่บน 244
  2. เอา `POSTGRES_HOST_NAME_10_17_88_61` ออกจาก `Backend-planning/.env` (comment ไว้) แล้วรีสตาร์ท backend
     - backend จะใช้ 244 อย่างเดียว ตรวจด้วย `/health/db` ต้องได้ `mirrorConfigured:false`
  3. สิ่งที่บันทึกบน 88.61 ในประมาณ 30 วินาทีก่อนล่มจะไม่อยู่บน 244
- **เมื่อ 88.61 กลับมา** (mirror ยังหยุดอยู่):
  1. `python manage.py planning_db_switch --activate primary --force --reason "88.61 back, 244 kept"`
  2. ตรวจ `--status` ต้องได้ `Active: primary`
  3. `docker compose -f docker-compose.planning.yml start planning_db_sync` mirror จะคัดลอก 244 → 88.61 และทับข้อมูลค้างบน 88.61
  4. ใส่ `POSTGRES_HOST_NAME_10_17_88_61` กลับใน `.env` แล้วรีสตาร์ท backend
- ถ้ามี revision conflict ใน log ของ mirror ให้ใช้ภาคผนวกโดย**รันบน 88.61** (เปลี่ยนเครื่องในบล็อกกันรันผิดเครื่อง)

---

## ซ้อมสลับเครื่อง (ประมาณ 20 นาที ช่วงไม่มีคนใช้งาน)

| # | ทำ | ผลที่ต้องได้ |
|---|---|---|
| 1 | `--status` | active primary, ทั้งสองเครื่อง reachable, in sync |
| 2 | `--activate mirror --reason "drill"` | `Active database: primary -> mirror` |
| 3 | เปิด `/health/db` | `"active":"mirror"` ภายใน 5 วินาที |
| 4 | เปิดหน้า Capacity Leveling, Planning In Gate, SO Balance | ใช้งานได้ปกติ |
| 5 | แก้ lot note 1 ตัว และ Save plan 1 gate | สำเร็จ |
| 6 | รอ 30 วินาที แล้วดู log ของ mirror | `10.17.88.61:9999 -> 10.17.87.244:5432 changed: capacity_leveling_lot_note ..., capacity_leveling_revision +1 ...` |
| 7 | `--status` | `mirror -> primary: nothing (in sync)` |
| 8 | `--activate primary --reason "drill end"` | `mirror -> primary` |
| 9 | `/health/db` + เปิดหน้าเดิม | `"active":"primary"` และเห็น lot note กับ revision จากข้อ 5 |
| 10 | `SELECT * FROM planning.db_failover_history ORDER BY switch_id DESC LIMIT 2;` (บน 88.61) | มีประวัติการสลับไปและกลับ 2 แถว |

ถ้าข้อไหนไม่ได้ผลตามตาราง ให้หยุด, สลับกลับด้วย `--activate primary` และเก็บ log ไว้ตรวจ

---

## ภาคผนวก: แก้ revision conflict

**เกิดเมื่อ:** เครื่องที่ล่มมี revision ที่บันทึกในช่วงประมาณ 30 วินาทีสุดท้ายและยังไม่ถูกคัดลอก แล้วอีกเครื่องมี revision เลขเดียวกันหรือใหม่กว่า mirror จะข้าม gate นั้นและ log `gate FVAC revisions diverged (r4 only in target)`

**กติกา:** เครื่องที่ใช้งานต่อมา (ปกติคือ 88.61) ถือเป็นข้อมูลจริง ส่วน revision ที่ชนกันบนอีกเครื่อง**ให้เก็บสำรองไว้แล้วลบออก** จากนั้น mirror จะคัดลอกชุดที่ถูกต้องมาให้เอง

1. ดู `--status` ว่า gate ไหนชน และเลข revision ที่**น้อยที่สุด**ในรายการคือเท่าไร
2. รัน SQL ข้างล่างใน DBeaver **บน 244** (ทั้งหมดอยู่ใน transaction เดียว ถ้าพังกลางทางจะไม่มีอะไรเปลี่ยน)
3. รอ 30 วินาที แล้วดู `--status` ต้อง in sync จากนั้นทำต่อตาม D ข้อ 3

```sql
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
    IF host(inet_server_addr()) IS DISTINCT FROM '10.17.87.244' OR inet_server_port() <> 5432 THEN
        RAISE EXCEPTION 'Run only on 10.17.87.244:5432 (this is % port %)', inet_server_addr(), inet_server_port();
    END IF;
END $$;

-- ▼▼ แก้ 2 ค่านี้: gate และเลข revision ที่น้อยที่สุดที่ชนกัน ▼▼
CREATE TEMP TABLE pick ON COMMIT DROP AS SELECT 'FVAC'::varchar AS gate, 4 AS from_rev;

CREATE TABLE IF NOT EXISTS planning.failover_conflict_archive (
    archive_id bigserial PRIMARY KEY,
    archived_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    table_name text NOT NULL,
    row_data jsonb NOT NULL
);

-- 1) ประวัติ Save order ของ In Gate ที่อ้าง revision เหล่านั้น
CREATE TEMP TABLE pick_history ON COMMIT DROP AS
    SELECT h.history_id FROM planning.in_gate_order_history h
    JOIN pick p ON h.gate_name = p.gate AND h.plan_revision_no >= p.from_rev;
INSERT INTO planning.failover_conflict_archive (table_name, row_data)
    SELECT 'in_gate_order_history_card', to_jsonb(x) FROM planning.in_gate_order_history_card x WHERE x.history_id IN (SELECT history_id FROM pick_history)
    UNION ALL SELECT 'in_gate_order_history_lot', to_jsonb(x) FROM planning.in_gate_order_history_lot x WHERE x.history_id IN (SELECT history_id FROM pick_history)
    UNION ALL SELECT 'in_gate_order_history', to_jsonb(x) FROM planning.in_gate_order_history x WHERE x.history_id IN (SELECT history_id FROM pick_history);
DELETE FROM planning.in_gate_order_history_card WHERE history_id IN (SELECT history_id FROM pick_history);
DELETE FROM planning.in_gate_order_history_lot  WHERE history_id IN (SELECT history_id FROM pick_history);
DELETE FROM planning.in_gate_order_history      WHERE history_id IN (SELECT history_id FROM pick_history);

-- 2) คิวปัจจุบันที่อ้าง revision เหล่านั้น: ชี้กลับไป revision ล่าสุดที่ยังเก็บไว้ (mirror จะคัดลอกคิวจาก
--    เครื่องที่ใช้งานมาแทน) หรือลบออกถ้าไม่เหลือ revision ให้ชี้
CREATE TEMP TABLE pick_order ON COMMIT DROP AS
    SELECT o.order_id FROM planning.in_gate_order o
    JOIN pick p ON o.gate_name = p.gate AND o.plan_revision_no >= p.from_rev;
INSERT INTO planning.failover_conflict_archive (table_name, row_data)
    SELECT 'in_gate_order_card', to_jsonb(x) FROM planning.in_gate_order_card x WHERE x.order_id IN (SELECT order_id FROM pick_order)
    UNION ALL SELECT 'in_gate_order', to_jsonb(x) FROM planning.in_gate_order x WHERE x.order_id IN (SELECT order_id FROM pick_order);
UPDATE planning.in_gate_order o SET plan_revision_no = p.from_rev - 1
    FROM pick p WHERE o.order_id IN (SELECT order_id FROM pick_order) AND p.from_rev > 1;
DELETE FROM planning.in_gate_order_card c USING pick p
    WHERE p.from_rev = 1 AND c.order_id IN (SELECT order_id FROM pick_order);
DELETE FROM planning.in_gate_order o USING pick p
    WHERE p.from_rev = 1 AND o.order_id IN (SELECT order_id FROM pick_order);

-- 3) ตัว revision กับการ์ด, baseline และ change ลบจากเลขใหม่สุดลงไป เพราะ revision ใหม่อ้าง revision เก่า
INSERT INTO planning.failover_conflict_archive (table_name, row_data)
    SELECT 'capacity_leveling_change', to_jsonb(x) FROM planning.capacity_leveling_change x JOIN pick p ON x.gate_name = p.gate AND x.revision_no >= p.from_rev
    UNION ALL SELECT 'capacity_leveling_revision_card', to_jsonb(x) FROM planning.capacity_leveling_revision_card x JOIN pick p ON x.gate_name = p.gate AND x.revision_no >= p.from_rev
    UNION ALL SELECT 'capacity_leveling_baseline_row', to_jsonb(x) FROM planning.capacity_leveling_baseline_row x JOIN pick p ON x.gate_name = p.gate AND x.revision_no >= p.from_rev
    UNION ALL SELECT 'capacity_leveling_revision', to_jsonb(x) FROM planning.capacity_leveling_revision x JOIN pick p ON x.gate_name = p.gate AND x.revision_no >= p.from_rev;
DO $$
DECLARE r record;
BEGIN
    FOR r IN SELECT x.gate_name, x.revision_no FROM planning.capacity_leveling_revision x
             JOIN pick p ON x.gate_name = p.gate AND x.revision_no >= p.from_rev
             ORDER BY x.revision_no DESC LOOP
        DELETE FROM planning.capacity_leveling_change        WHERE gate_name = r.gate_name AND revision_no = r.revision_no;
        DELETE FROM planning.capacity_leveling_revision_card WHERE gate_name = r.gate_name AND revision_no = r.revision_no;
        DELETE FROM planning.capacity_leveling_baseline_row  WHERE gate_name = r.gate_name AND revision_no = r.revision_no;
        DELETE FROM planning.capacity_leveling_revision      WHERE gate_name = r.gate_name AND revision_no = r.revision_no;
    END LOOP;
END $$;

-- ตรวจก่อน COMMIT: ต้องไม่เหลือ revision ตั้งแต่ from_rev ของ gate นั้น (ต้องได้ 0)
SELECT count(*) AS remaining FROM planning.capacity_leveling_revision x JOIN pick p ON x.gate_name = p.gate AND x.revision_no >= p.from_rev;
COMMIT;
```
ข้อมูลที่ลบทั้งหมดถูกเก็บไว้ใน `planning.failover_conflict_archive` (เป็น jsonb) ถ้าต้องการงานเดิมกลับมา planner สามารถเปิดดูแล้วทำซ้ำบนเครื่องที่ใช้งานอยู่ได้
