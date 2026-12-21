import React, { useState, useEffect, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
import axios from "axios";
import {
  CircleDollarSign,
  X,
  Calendar as CalendarIcon,
  ChevronDown,
  ArrowLeftRight,
  ShieldCheck,
  Check,
  Pencil,
  RefreshCw,
  Database,
  AlertCircle,
  Trash2,
} from "lucide-react";
import toast from "react-hot-toast";
import { AnimatePresence, motion } from "motion/react";
import { SO_BALANCE_EXCHANGE_RATE_API } from "../hooks/api";
import { useConfirm } from "@/components/ConfirmDialog";
import { useAuth } from "@/context/AuthContext";

export interface ExchangeRateData {
  jpy: number;
  usd: number;
  updatedAt?: string;
}

interface ExchangeRateModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSaved?: (rates: ExchangeRateData) => void;
  dbVersion?: number;
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

// Allow only digits with at most one decimal point
const sanitizeRate = (value: string) => {
  const cleaned = value.replace(/[^0-9.]/g, "");
  const [intPart, ...rest] = cleaned.split(".");
  return rest.length ? `${intPart}.${rest.join("")}` : intPart;
};

// Plausible range of foreign currency per 1 THB. Wide on purpose: it catches a misplaced decimal
// point (3500 for 3.50) or an inverted rate (32 THB per USD), not ordinary market moves.
const RATE_RANGE = {
  jpy: { min: 1, max: 10, example: "4.50" },
  usd: { min: 0.01, max: 0.1, example: "0.03" },
} as const;

/** Error message for one rate field, or null when the value is acceptable. */
const rateError = (raw: string, key: keyof typeof RATE_RANGE): string | null => {
  if (!raw.trim()) return "Please enter a rate.";
  const n = parseFloat(raw);
  if (isNaN(n) || n <= 0) return "Rate must be greater than 0.";
  const { min, max, example } = RATE_RANGE[key];
  if (n < min || n > max) return `Expected ${min}–${max} (e.g. ${example}).`;
  return null;
};

const currentYear = new Date().getFullYear();
// Years starting from current year onwards (no past years)
const YEARS = Array.from({ length: 15 }, (_, i) => (currentYear + i).toString());

// Vector Flag Components (sharp on all OS and themes)
const ThaiFlag = () => (
  <svg
    viewBox="0 0 32 24"
    className="w-6 h-4.5 rounded-[3px] shadow-xs shrink-0 border border-base-300 overflow-hidden"
    aria-label="Thailand Flag"
  >
    <rect width="32" height="24" fill="#A51931" />
    <rect y="4" width="32" height="16" fill="#F4F5F8" />
    <rect y="8" width="32" height="8" fill="#2D2A4A" />
  </svg>
);

const JapanFlag = () => (
  <svg
    viewBox="0 0 32 24"
    className="w-6 h-4.5 rounded-[3px] shadow-xs shrink-0 border border-base-300 overflow-hidden"
    aria-label="Japan Flag"
  >
    <rect width="32" height="24" fill="#FFFFFF" />
    <circle cx="16" cy="12" r="6" fill="#BC002D" />
  </svg>
);

const USAFlag = () => (
  <svg
    viewBox="0 0 32 24"
    className="w-6 h-4.5 rounded-[3px] shadow-xs shrink-0 border border-base-300 overflow-hidden"
    aria-label="USA Flag"
  >
    <rect width="32" height="24" fill="#B22234" />
    <path
      d="M0 2.4h32M0 6h32M0 9.6h32M0 13.2h32M0 16.8h32M0 20.4h32"
      stroke="#FFFFFF"
      strokeWidth="1.85"
    />
    <rect width="14" height="12" fill="#3C3B6E" />
    <circle cx="3" cy="2.5" r="0.7" fill="#FFFFFF" />
    <circle cx="7" cy="2.5" r="0.7" fill="#FFFFFF" />
    <circle cx="11" cy="2.5" r="0.7" fill="#FFFFFF" />
    <circle cx="5" cy="5" r="0.7" fill="#FFFFFF" />
    <circle cx="9" cy="5" r="0.7" fill="#FFFFFF" />
    <circle cx="3" cy="7.5" r="0.7" fill="#FFFFFF" />
    <circle cx="7" cy="7.5" r="0.7" fill="#FFFFFF" />
    <circle cx="11" cy="7.5" r="0.7" fill="#FFFFFF" />
    <circle cx="5" cy="9.5" r="0.7" fill="#FFFFFF" />
    <circle cx="9" cy="9.5" r="0.7" fill="#FFFFFF" />
  </svg>
);

type CachedRate = {
  jpy: string;
  usd: string;
  isFromDb: boolean;
  updatedAt: string | null;
  savedMonths: string[];
};

export const ExchangeRateModal: React.FC<ExchangeRateModalProps> = ({
  isOpen,
  onClose,
  onSaved,
  dbVersion = 0,
}) => {
  const [selectedMonth, setSelectedMonth] = useState(() => MONTHS[new Date().getMonth()] || "October");
  const [selectedYear, setSelectedYear] = useState(() => new Date().getFullYear().toString());
  const [monthOpen, setMonthOpen] = useState(false);
  const [yearOpen, setYearOpen] = useState(false);

  // Edit & Data state
  const [isEditing, setIsEditing] = useState(false);
  const [jpyRate, setJpyRate] = useState<string>("");
  const [usdRate, setUsdRate] = useState<string>("");
  const [savedJpyRate, setSavedJpyRate] = useState<string>("");
  const [savedUsdRate, setSavedUsdRate] = useState<string>("");
  // A field shows its error once it was left (blur) or a save was attempted
  const [touched, setTouched] = useState({ jpy: false, usd: false });

  // DB Sync state
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [isFromDb, setIsFromDb] = useState(false);
  const [savedMonthsInYear, setSavedMonthsInYear] = useState<string[]>([]);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);

  const monthRef = useRef<HTMLDivElement>(null);
  const yearRef = useRef<HTMLDivElement>(null);
  const confirm = useConfirm();
  const { canEditPlanning, requirePlanner } = useAuth();
  const cacheRef = useRef<Map<string, CachedRate>>(new Map());
  const inFlightRef = useRef<Map<string, Promise<void>>>(new Map());

  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;

  const selectedYearRef = useRef(selectedYear);
  selectedYearRef.current = selectedYear;

  const selectedMonthRef = useRef(selectedMonth);
  selectedMonthRef.current = selectedMonth;

  // ป้องกัน SSE ของการบันทึกตัวเองมาล้างแคชทิ้ง
  const skipNextSseRef = useRef(false);

  // Close dropdowns on outside click
  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (monthRef.current && !monthRef.current.contains(e.target as Node)) {
        setMonthOpen(false);
      }
      if (yearRef.current && !yearRef.current.contains(e.target as Node)) {
        setYearOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, []);

  // Auto scroll to selected month/year when dropdown opens
  useEffect(() => {
    if (monthOpen && monthRef.current) {
      setTimeout(() => {
        const el = monthRef.current?.querySelector('[data-selected="true"]');
        el?.scrollIntoView({ block: "center" });
      }, 0);
    }
  }, [monthOpen]);

  useEffect(() => {
    if (yearOpen && yearRef.current) {
      setTimeout(() => {
        const el = yearRef.current?.querySelector('[data-selected="true"]');
        el?.scrollIntoView({ block: "center" });
      }, 0);
    }
  }, [yearOpen]);

  // Close modal on Escape
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (isEditing && isFromDb) {
          handleCancelEdit();
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, isEditing, isFromDb, onClose]);

  const applyRecord = useCallback((entry: CachedRate, editingState?: boolean) => {
    setTouched({ jpy: false, usd: false });
    setJpyRate(entry.jpy);
    setUsdRate(entry.usd);
    setSavedJpyRate(entry.jpy);
    setSavedUsdRate(entry.usd);
    setIsFromDb(entry.isFromDb);
    setLastUpdatedAt(entry.updatedAt);
    setSavedMonthsInYear(entry.savedMonths);
    setIsEditing(editingState !== undefined ? editingState : !entry.isFromDb);
  }, []);

  const fetchRate = useCallback(async (year: string, month: string, options?: { silent?: boolean; force?: boolean }) => {
    const key = `${year}-${month}`;
    const cached = cacheRef.current.get(key);

    // 1. ถ้ามี Cache อยู่แล้ว และไม่ใช่การบังคับดึงใหม่ (force)
    // ให้นำค่าจาก Cache มาใช้ทันที แล้วหยุดเลย -> 0 Network Requests!
    if (cached && !options?.force) {
      applyRecord(cached);
      setLoading(false);
      return;
    }

    // 2. In-flight Request Deduplication:
    // หากมีคำขอของเดือน/ปีนี้กำลังวิ่งอยู่บนเน็ตเวิร์กแล้ว ให้รอผลลัพธ์จากตัวเดิม ไม่ยิงเส้นใหม่ซ้อน
    const existingPromise = inFlightRef.current.get(key);
    if (existingPromise) {
      await existingPromise;
      return;
    }

    // 3. ถ้ายังไม่มีใน Cache หรือมีคำสั่ง force (SSE แจ้งว่า DB เปลี่ยน) -> ค่อยยิง API
    if (!cached && !options?.silent) {
      setLoading(true);
    }

    const requestPromise = (async () => {
      try {
        const response = await axios.get(SO_BALANCE_EXCHANGE_RATE_API, {
          params: { year, month },
          timeout: 8000,
        });

        const savedMonths = Array.isArray(response.data?.saved_months)
          ? response.data.saved_months
          : [];
        const record = response.data?.data;

        if (response.data?.status === "OK" && record?.rates && (record.rates.JPY || record.rates.USD)) {
          const jpy = record.rates.JPY != null ? record.rates.JPY.toString() : "";
          const usd = record.rates.USD != null ? record.rates.USD.toString() : "";
          const entry: CachedRate = {
            jpy,
            usd,
            isFromDb: true,
            updatedAt: record.updated_at || null,
            savedMonths,
          };
          const isSame =
            cached &&
            cached.jpy === jpy &&
            cached.usd === usd &&
            cached.isFromDb === true &&
            cached.updatedAt === entry.updatedAt;

          cacheRef.current.set(key, entry);
          if (!isSame) {
            applyRecord(entry, false);
          }
        } else {
          const entry: CachedRate = {
            jpy: "",
            usd: "",
            isFromDb: false,
            updatedAt: null,
            savedMonths,
          };
          const isSame =
            cached &&
            cached.jpy === "" &&
            cached.usd === "" &&
            cached.isFromDb === false;

          cacheRef.current.set(key, entry);
          if (!isSame) {
            applyRecord(entry, true);
          }
        }
      } catch (err) {
        console.warn("Could not fetch exchange rates from DB:", err);
        if (!cached && !options?.silent) {
          const entry: CachedRate = {
            jpy: "",
            usd: "",
            isFromDb: false,
            updatedAt: null,
            savedMonths: [],
          };
          applyRecord(entry, true);
        }
      } finally {
        inFlightRef.current.delete(key);
        if (!options?.silent) {
          setLoading(false);
        }
      }
    })();

    inFlightRef.current.set(key, requestPromise);
    await requestPromise;
  }, [applyRecord]);

  // Prefetch current period immediately on mount in background
  useEffect(() => {
    fetchRate(selectedYear, selectedMonth, { silent: true });
  }, [fetchRate]);

  // Fetch or apply from cache when modal opens or period changes
  useEffect(() => {
    if (!isOpen) {
      setIsEditing(false);
      return;
    }
    fetchRate(selectedYear, selectedMonth);
  }, [isOpen, selectedMonth, selectedYear, fetchRate]);

  // เมื่อ Backend แจ้งเตือนผ่าน SSE ว่า Database เปลี่ยนแปลง (ฟังเฉพาะ dbVersion เท่านั้น!)
  // ปลด isOpen ออกจาก dependency เพื่อไม่ให้ทำงานซ้อนกับตอนเปิด Modal
  useEffect(() => {
    if (dbVersion === 0) return;

    // ถ้าเป็นการแจ้งเตือนที่เกิดจากการบันทึกหรือลบของตัวเราเอง ให้ข้ามการล้างแคช
    if (skipNextSseRef.current) {
      skipNextSseRef.current = false;
      return;
    }

    // ล้างแคชเพื่อให้การเรียกครั้งถัดไปดึงข้อมูลใหม่ล่าสุดจาก DB
    cacheRef.current.clear();

    // หากขณะนั้นผู้ใช้กำลังเปิดหน้าต่าง Modal ค้างอยู่ ให้ดึงข้อมูลใหม่มาแสดงผลทันที
    if (isOpenRef.current) {
      fetchRate(selectedYearRef.current, selectedMonthRef.current, { force: true, silent: true });
    }
  }, [dbVersion, fetchRate]);

  const handleStartEdit = () => {
    void requirePlanner(() => {
      setIsEditing(true);
    });
  };

  const handleCancelEdit = () => {
    setJpyRate(savedJpyRate);
    setUsdRate(savedUsdRate);
    setTouched({ jpy: false, usd: false });
    setIsEditing(false);
  };

  // หาก Logout หรือหมดเวลา Session ขณะกำลังเปิดหน้าแก้ไข ให้กลับสู่โหมดอ่านอย่างเดียวทันที
  useEffect(() => {
    if (!canEditPlanning && isEditing) {
      setJpyRate(savedJpyRate);
      setUsdRate(savedUsdRate);
      setIsEditing(false);
    }
  }, [canEditPlanning, isEditing, savedJpyRate, savedUsdRate]);

  const handleSave = async () => {
    if (!(await requirePlanner())) return;

    const numJpy = parseFloat(jpyRate);
    const numUsd = parseFloat(usdRate);

    // If user cleared both fields or set both to 0 while editing an existing record, treat as Reset/Delete
    const isBothEmpty = (!jpyRate.trim() || numJpy === 0) && (!usdRate.trim() || numUsd === 0);
    if (isFromDb && isBothEmpty) {
      handleDelete();
      return;
    }

    if (rateError(jpyRate, "jpy") || rateError(usdRate, "usd")) {
      // Errors are shown under the fields themselves
      setTouched({ jpy: true, usd: true });
      return;
    }

    const ok = await confirm({
      variant: "save",
      size: "md",
      title: "Save exchange rates?",
      description: (
        <>
          <p>
            Please confirm the rates for{" "}
            <span className="font-semibold text-base-content">
              {selectedMonth} {selectedYear}
            </span>
            .
          </p>
          <div className="mt-3 rounded-xl border border-base-300 bg-base-200/40 divide-y divide-base-300">
            {[
              { pair: "THB → JPY", value: `¥${numJpy.toLocaleString("en-US", { minimumFractionDigits: 2 })}` },
              { pair: "THB → USD", value: `$${numUsd.toLocaleString("en-US", { minimumFractionDigits: 2 })}` },
            ].map((r) => (
              <div key={r.pair} className="flex items-center justify-between px-4 py-2.5">
                <span className="text-[12px] font-medium text-base-content/60">
                  <span className="text-sm font-bold text-base-content">1</span> {r.pair}
                </span>
                <span className="font-bold text-base-content tabular-nums">{r.value}</span>
              </div>
            ))}
          </div>
        </>
      ),
    });
    if (!ok) return;

    setSaving(true);

    try {
      const payload = {
        year: parseInt(selectedYear, 10),
        month_name: selectedMonth,
        rates: {
          JPY: numJpy,
          USD: numUsd,
        },
      };

      const res = await axios.post(SO_BALANCE_EXCHANGE_RATE_API, payload, {
        timeout: 10000,
      });

      if (res.data?.status !== "OK") {
        throw new Error(res.data?.message || "Failed to save into database.");
      }

      const jpyStr = numJpy.toString();
      const usdStr = numUsd.toString();

      setJpyRate(jpyStr);
      setUsdRate(usdStr);
      setSavedJpyRate(jpyStr);
      setSavedUsdRate(usdStr);
      setIsFromDb(true);
      setSavedMonthsInYear((prev) =>
        prev.includes(selectedMonth) ? prev : [...prev, selectedMonth]
      );
      skipNextSseRef.current = true;
      const updatedTime = new Date().toLocaleString("en-GB");
      setLastUpdatedAt(updatedTime);
      setIsEditing(false); // Lock into View Mode after saving

      cacheRef.current.set(`${selectedYear}-${selectedMonth}`, {
        jpy: jpyStr,
        usd: usdStr,
        isFromDb: true,
        updatedAt: updatedTime,
        savedMonths: savedMonthsInYear.includes(selectedMonth)
          ? savedMonthsInYear
          : [...savedMonthsInYear, selectedMonth],
      });

      toast.success(`Saved exchange rates for ${selectedMonth} ${selectedYear}.`);
      onSaved?.({ jpy: numJpy, usd: numUsd, updatedAt: new Date().toISOString() });
      onClose();
    } catch (e: any) {
      console.error("Save error:", e);
      const msg = e.response?.data?.message || e.message || "Failed to save exchange rates.";
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!(await requirePlanner())) return;

    const ok = await confirm({
      variant: "delete",
      title: "Delete exchange rates?",
      description: (
        <>
          <p>
            Are you sure you want to delete exchange rates for{" "}
            <span className="font-semibold text-base-content">
              {selectedMonth} {selectedYear}
            </span>
            ?
          </p>
          <p className="mt-2 text-xs text-base-content/60">
            This period will be reset to{" "}
            <span className="font-semibold text-warning">Not Set</span>, and calculations will fall back to the previous available exchange rate.
          </p>
        </>
      ),
      confirmText: "Delete",
    });
    if (!ok) return;

    setDeleting(true);
    try {
      const res = await axios.delete(SO_BALANCE_EXCHANGE_RATE_API, {
        params: {
          year: parseInt(selectedYear, 10),
          month: selectedMonth,
        },
        timeout: 10000,
      });

      if (res.data?.status !== "OK") {
        throw new Error(res.data?.message || "Failed to delete from database.");
      }

      setJpyRate("");
      setUsdRate("");
      setSavedJpyRate("");
      setSavedUsdRate("");
      setIsFromDb(false);
      setSavedMonthsInYear((prev) => prev.filter((m) => m !== selectedMonth));
      skipNextSseRef.current = true;
      setLastUpdatedAt(null);
      setIsEditing(true);

      cacheRef.current.set(`${selectedYear}-${selectedMonth}`, {
        jpy: "",
        usd: "",
        isFromDb: false,
        updatedAt: null,
        savedMonths: savedMonthsInYear.filter((m) => m !== selectedMonth),
      });

      toast.success(`Deleted exchange rates for ${selectedMonth} ${selectedYear}.`);
      onSaved?.({ jpy: 0, usd: 0, updatedAt: new Date().toISOString() });
    } catch (e: any) {
      console.error("Delete error:", e);
      const msg = e.response?.data?.message || e.message || "Failed to delete exchange rates.";
      toast.error(msg);
    } finally {
      setDeleting(false);
    }
  };

  // Real-time reciprocal calculations for user clarity (1 JPY = ? THB, 1 USD = ? THB)
  const numJpy = parseFloat(jpyRate);
  const thbPerJpy = !isNaN(numJpy) && numJpy > 0 ? (1 / numJpy).toFixed(4) : null;

  const numUsd = parseFloat(usdRate);
  const thbPerUsd = !isNaN(numUsd) && numUsd > 0 ? (1 / numUsd).toFixed(2) : null;

  // Input is active only when logged in as Admin AND (it's a new month or user clicked Edit)
  const isInputActive = canEditPlanning && (!isFromDb || isEditing);

  // Clearing both rates of a saved month means "delete it" (handleSave), so that is not an error
  const clearsSavedMonth = isFromDb && !jpyRate.trim() && !usdRate.trim();
  const showErrors = isInputActive && !clearsSavedMonth;
  const jpyError = showErrors && touched.jpy ? rateError(jpyRate, "jpy") : null;
  const usdError = showErrors && touched.usd ? rateError(usdRate, "usd") : null;
  const inputBoxClass = (hasError: boolean) =>
    `bg-base-200/80 border rounded-xl px-3 py-1.5 sm:py-2 flex items-center justify-between w-28 sm:w-32 transition-all shrink-0 focus-within:ring-2 ${
      hasError
        ? "border-red-600 focus-within:border-red-600 focus-within:ring-red-600/20"
        : "border-primary/60 focus-within:border-primary focus-within:ring-primary/20"
    }`;

  return createPortal(
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center p-3 sm:p-4">
          {/* Backdrop overlay without blur - prevents Chromium GPU whole-screen flicker */}
          <motion.div
            className="absolute inset-0 bg-black/40"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            onClick={onClose}
          />
          {/* Dialog Card */}
          <motion.div
            className="relative bg-base-100 text-base-content rounded-2xl sm:rounded-[22px] shadow-2xl w-full max-w-[480px] p-6 sm:p-7 border border-base-300 flex flex-col transform-gpu"
            initial={{ opacity: 0, scale: 0.97, y: -15 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: -15 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            style={{ willChange: "transform, opacity" }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="exchange-rate-title"
          >
        {/* Header */}
        <div className="flex items-start justify-between mb-6">
          <div className="flex items-center gap-3">
            <CircleDollarSign size={26} className="text-primary shrink-0" strokeWidth={2.2} />
            <div>
              <div className="flex items-center gap-2">
                <h2
                  id="exchange-rate-title"
                  className="text-[18px] sm:text-[19px] font-bold text-base-content tracking-tight leading-tight"
                >
                  Exchange Rate
                </h2>
                {loading ? (
                  <span className="badge badge-ghost badge-sm text-[11px] font-medium py-0.5">
                    Checking...
                  </span>
                ) : isFromDb && !isEditing ? (
                  <span className="badge bg-success/15 text-success border-success/30 badge-sm text-[11px] font-semibold py-0.5 flex items-center gap-1">
                    <Database size={10} />
                    <span>Saved</span>
                  </span>
                ) : isFromDb && isEditing ? (
                  <span className="badge badge-primary badge-sm text-[11px] font-semibold py-0.5">
                    Editing
                  </span>
                ) : (
                  <span className="badge bg-warning/15 text-warning border-warning/30 badge-sm text-[11px] font-semibold py-0.5 flex items-center gap-1">
                    <AlertCircle size={10} />
                    <span>Not Set</span>
                  </span>
                )}
              </div>
              <p className="text-[12px] text-base-content/60 mt-1">
                {loading
                  ? "Loading exchange rate from database..."
                  : !isFromDb
                  ? `No record for ${selectedMonth} ${selectedYear}.`
                  : isEditing
                  ? `Editing exchange rates for ${selectedMonth} ${selectedYear}.`
                  : `Saved exchange rates for ${selectedMonth} ${selectedYear}.`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="btn btn-circle btn-sm btn-ghost hover:bg-base-200 text-base-content/70 hover:text-base-content shrink-0"
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>

        {/* Record Period */}
        <div className="mb-5">
          <div className="flex items-center justify-between mb-2.5">
            <span className="text-[11px] font-bold text-base-content/50 tracking-wider uppercase">
              RECORD PERIOD
            </span>
            {isFromDb && isEditing && (
              <span className="text-[11px] text-primary/80 font-medium">
                (Cancel edit to switch period)
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            {/* Month Dropdown (always selectable unless editing an existing DB record) */}
            <div ref={monthRef} className="relative">
              <button
                type="button"
                disabled={(isFromDb && isEditing) || loading || saving}
                onClick={() => {
                  setMonthOpen((prev) => !prev);
                  setYearOpen(false);
                }}
                className={`w-full bg-base-200/60 hover:bg-base-200 border ${
                  monthOpen ? "border-primary ring-2 ring-primary/20" : "border-base-300"
                } ${
                  isFromDb && isEditing ? "opacity-60 cursor-not-allowed" : "cursor-pointer"
                } rounded-xl px-3.5 py-3 flex items-center justify-between text-base-content text-[13px] font-medium transition-all`}
              >
                <div className="flex items-center gap-2 truncate">
                  <CalendarIcon size={16} className="text-base-content/70 shrink-0" />
                  <span className="truncate">{selectedMonth}</span>
                </div>
                <ChevronDown
                  size={15}
                  className={`text-base-content/50 shrink-0 transition-transform duration-200 ${
                    monthOpen ? "rotate-180 text-primary" : ""
                  }`}
                />
              </button>

              {monthOpen && (
                <div className="absolute left-0 right-0 top-full mt-1.5 z-30 max-h-56 overflow-y-auto rounded-xl border border-base-300 bg-base-100 p-1.5 shadow-xl">
                  {MONTHS.map((m) => {
                    const isSelected = m === selectedMonth;
                    const hasSavedData = savedMonthsInYear.includes(m);
                    return (
                      <button
                        key={m}
                        type="button"
                        data-selected={isSelected}
                        onClick={() => {
                          setSelectedMonth(m);
                          setMonthOpen(false);
                        }}
                        className={`w-full flex items-center justify-between px-3 py-1.5 rounded-lg text-[13px] transition-colors cursor-pointer text-left ${
                          isSelected
                            ? "bg-primary/10 text-primary font-semibold"
                            : "text-base-content hover:bg-base-200 font-normal"
                        }`}
                      >
                        <span className="flex items-center gap-2">
                          <span>{m}</span>
                          {hasSavedData && (
                            <span
                              className="w-1.5 h-1.5 rounded-full bg-success inline-block"
                              title="Saved in DB"
                            />
                          )}
                        </span>
                        {isSelected && <Check size={14} className="text-primary" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Year Dropdown */}
            <div ref={yearRef} className="relative">
              <button
                type="button"
                disabled={(isFromDb && isEditing) || loading || saving}
                onClick={() => {
                  setYearOpen((prev) => !prev);
                  setMonthOpen(false);
                }}
                className={`w-full bg-base-200/60 hover:bg-base-200 border ${
                  yearOpen ? "border-primary ring-2 ring-primary/20" : "border-base-300"
                } ${
                  isFromDb && isEditing ? "opacity-60 cursor-not-allowed" : "cursor-pointer"
                } rounded-xl px-3.5 py-3 flex items-center justify-between text-base-content text-[13px] font-medium transition-all`}
              >
                <div className="flex items-center gap-2 truncate">
                  <CalendarIcon size={16} className="text-base-content/70 shrink-0" />
                  <span className="truncate">{selectedYear}</span>
                </div>
                <ChevronDown
                  size={15}
                  className={`text-base-content/50 shrink-0 transition-transform duration-200 ${
                    yearOpen ? "rotate-180 text-primary" : ""
                  }`}
                />
              </button>

              {yearOpen && (
                <div className="absolute left-0 right-0 top-full mt-1.5 z-30 max-h-56 overflow-y-auto rounded-xl border border-base-300 bg-base-100 p-1.5 shadow-xl">
                  {YEARS.map((y) => {
                    const isSelected = y === selectedYear;
                    return (
                      <button
                        key={y}
                        type="button"
                        data-selected={isSelected}
                        onClick={() => {
                          setSelectedYear(y);
                          setYearOpen(false);
                        }}
                        className={`w-full flex items-center justify-between px-3 py-1.5 rounded-lg text-[13px] transition-colors cursor-pointer text-left ${
                          isSelected
                            ? "bg-primary/10 text-primary font-semibold"
                            : "text-base-content hover:bg-base-200 font-normal"
                        }`}
                      >
                        <span>{y}</span>
                        {isSelected && <Check size={14} className="text-primary" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Currency Exchange Rates */}
        <div className="mb-6">
          <div className="flex items-center justify-between mb-2.5">
            <span className="text-[11px] font-bold text-base-content/50 tracking-wider uppercase">
              CURRENCY EXCHANGE RATES
            </span>
            <span className="text-[11px] text-base-content/50 font-medium">Base: 1 THB</span>
          </div>

          <div className="space-y-3">
            {/* THB to JPY */}
            <div className={`rounded-xl border bg-base-200/30 px-4 py-3.5 sm:py-4 flex items-center justify-between gap-2.5 shadow-2xs transition-colors ${jpyError ? "border-red-600/40" : "border-base-300 hover:border-base-content/20"}`}>
              <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
                {/* 1 THB */}
                <div className="flex items-center gap-2 shrink-0">
                  <ThaiFlag />
                  <div className="flex flex-col">
                    <span className="text-[14px] font-bold text-base-content leading-tight whitespace-nowrap">
                      1 THB
                    </span>
                    <span className="text-[10.5px] text-base-content/50 whitespace-nowrap">
                      Thai Baht
                    </span>
                  </div>
                </div>

                {/* Arrow */}
                <ArrowLeftRight size={14} className="text-primary mx-1 sm:mx-1.5 shrink-0" />

                {/* JPY */}
                <div className="flex items-center gap-2 shrink-0">
                  <JapanFlag />
                  <div className="flex flex-col">
                    <span className={`text-[14px] font-bold leading-tight whitespace-nowrap ${jpyError ? "text-red-600" : "text-base-content"}`}>
                      JPY
                    </span>
                    <span className="text-[10.5px] text-base-content/50 whitespace-nowrap">
                      Japan (Yen)
                    </span>
                  </div>
                </div>
              </div>

              {/* Input vs View for JPY */}
              <div className="flex flex-col items-end shrink-0">
                {loading ? (
                  <div className="bg-base-200/50 border border-base-300 rounded-xl px-3 py-1.5 sm:py-2 flex items-center justify-between w-28 sm:w-32 shrink-0">
                    <span className="text-primary font-semibold text-xs sm:text-sm mr-1.5 select-none">¥</span>
                    <div className="h-4 w-12 bg-base-300/80 rounded animate-pulse ml-auto" />
                  </div>
                ) : isInputActive ? (
                  <div className={inputBoxClass(!!jpyError)}>
                    <span className="text-primary font-semibold text-xs sm:text-sm mr-1.5 select-none">¥</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      autoFocus={isEditing}
                      value={jpyRate}
                      onChange={(e) => setJpyRate(sanitizeRate(e.target.value))}
                      onBlur={() => setTouched((t) => ({ ...t, jpy: true }))}
                      placeholder="0.00"
                      disabled={saving || deleting}
                      aria-invalid={!!jpyError}
                      aria-describedby={jpyError ? "jpy-rate-error" : undefined}
                      className="w-full min-w-0 text-right font-bold text-[16px] text-base-content placeholder:text-base-content/30 bg-transparent focus:outline-none"
                    />
                  </div>
                ) : (
                  <div className="bg-base-200/50 border border-base-300 rounded-xl px-3 py-1.5 sm:py-2 flex items-center justify-between w-28 sm:w-32 transition-all shrink-0">
                    <span className="text-primary font-semibold text-xs sm:text-sm mr-1.5 select-none">¥</span>
                    <span className="w-full text-right font-bold text-[16px] text-base-content select-text">
                      {jpyRate || <span className="text-base-content/30">-</span>}
                    </span>
                  </div>
                )}
                <div className="min-h-[16px] flex items-center">
                  {jpyError ? (
                    <span id="jpy-rate-error" role="alert" className="text-[10.5px] text-red-600 font-medium mt-1">
                      {jpyError}
                    </span>
                  ) : thbPerJpy && (
                    <span className="text-[10.5px] text-base-content/50 font-medium mt-1 select-none">
                      ≈ {thbPerJpy} THB / 1 JPY
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* THB to USD */}
            <div className={`rounded-xl border bg-base-200/30 px-4 py-3.5 sm:py-4 flex items-center justify-between gap-2.5 shadow-2xs transition-colors ${usdError ? "border-red-600/40" : "border-base-300 hover:border-base-content/20"}`}>
              <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
                {/* 1 THB */}
                <div className="flex items-center gap-2 shrink-0">
                  <ThaiFlag />
                  <div className="flex flex-col">
                    <span className="text-[14px] font-bold text-base-content leading-tight whitespace-nowrap">
                      1 THB
                    </span>
                    <span className="text-[10.5px] text-base-content/50 whitespace-nowrap">
                      Thai Baht
                    </span>
                  </div>
                </div>

                {/* Arrow */}
                <ArrowLeftRight size={14} className="text-primary mx-1 sm:mx-1.5 shrink-0" />

                {/* USD */}
                <div className="flex items-center gap-2 shrink-0">
                  <USAFlag />
                  <div className="flex flex-col">
                    <span className={`text-[14px] font-bold leading-tight whitespace-nowrap ${usdError ? "text-red-600" : "text-base-content"}`}>
                      USD
                    </span>
                    <span className="text-[10.5px] text-base-content/50 whitespace-nowrap leading-tight">
                      United States<br />(Dollar)
                    </span>
                  </div>
                </div>
              </div>

              {/* Input vs View for USD */}
              <div className="flex flex-col items-end shrink-0">
                {loading ? (
                  <div className="bg-base-200/50 border border-base-300 rounded-xl px-3 py-1.5 sm:py-2 flex items-center justify-between w-28 sm:w-32 shrink-0">
                    <span className="text-primary font-semibold text-xs sm:text-sm mr-1.5 select-none">$</span>
                    <div className="h-4 w-12 bg-base-300/80 rounded animate-pulse ml-auto" />
                  </div>
                ) : isInputActive ? (
                  <div className={inputBoxClass(!!usdError)}>
                    <span className="text-primary font-semibold text-xs sm:text-sm mr-1.5 select-none">$</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={usdRate}
                      onChange={(e) => setUsdRate(sanitizeRate(e.target.value))}
                      onBlur={() => setTouched((t) => ({ ...t, usd: true }))}
                      placeholder="0.00"
                      disabled={saving || deleting}
                      aria-invalid={!!usdError}
                      aria-describedby={usdError ? "usd-rate-error" : undefined}
                      className="w-full min-w-0 text-right font-bold text-[16px] text-base-content placeholder:text-base-content/30 bg-transparent focus:outline-none"
                    />
                  </div>
                ) : (
                  <div className="bg-base-200/50 border border-base-300 rounded-xl px-3 py-1.5 sm:py-2 flex items-center justify-between w-28 sm:w-32 transition-all shrink-0">
                    <span className="text-primary font-semibold text-xs sm:text-sm mr-1.5 select-none">$</span>
                    <span className="w-full text-right font-bold text-[16px] text-base-content select-text">
                      {usdRate || <span className="text-base-content/30">-</span>}
                    </span>
                  </div>
                )}
                <div className="min-h-[16px] flex items-center">
                  {usdError ? (
                    <span id="usd-rate-error" role="alert" className="text-[10.5px] text-red-600 font-medium mt-1">
                      {usdError}
                    </span>
                  ) : thbPerUsd && (
                    <span
                      className={`text-[10.5px] font-medium mt-1 select-none ${
                        numUsd > 1 ? "text-warning font-semibold" : "text-base-content/50"
                      }`}
                    >
                      ≈ {thbPerUsd} THB / 1 USD
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Footer Action Buttons */}
        {loading ? (
          <div className="flex items-center gap-3 mb-4">
            <button
              type="button"
              onClick={onClose}
              className="btn btn-outline border-base-300 hover:bg-base-200 hover:border-base-300 hover:text-base-content text-base-content flex-1 rounded-full text-[13px] font-semibold min-h-[44px] h-[44px] transition-all cursor-pointer"
            >
              Close
            </button>
            <button
              type="button"
              disabled
              className="btn btn-primary flex-1 rounded-full text-primary-content text-[13px] font-semibold min-h-[44px] h-[44px] transition-all shadow-sm opacity-60"
            >
              <div className="h-4 w-10 bg-primary-content/40 rounded animate-pulse" />
            </button>
          </div>
        ) : !isFromDb && canEditPlanning ? (
          // New Month (Not in DB yet) + Admin: Cancel + Save directly
          <div className="flex items-center gap-3 mb-4">
            <button
              type="button"
              disabled={saving || deleting}
              onClick={onClose}
              className="btn btn-outline border-base-300 hover:bg-base-200 hover:border-base-300 hover:text-base-content text-base-content flex-1 rounded-full text-[13px] font-semibold min-h-[44px] h-[44px] transition-all cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving || loading || deleting}
              onClick={handleSave}
              className="btn btn-primary flex-1 rounded-full text-primary-content text-[13px] font-semibold min-h-[44px] h-[44px] transition-all shadow-sm cursor-pointer gap-1.5"
            >
              {saving ? <RefreshCw size={15} className="animate-spin" /> : <Check size={16} />}
              <span>{saving ? "Saving..." : "Save"}</span>
            </button>
          </div>
        ) : isEditing ? (
          // Existing Month in DB + Editing: Cancel + Save
          <div className="flex items-center gap-3 mb-4">
            <button
              type="button"
              disabled={saving || deleting}
              onClick={handleCancelEdit}
              className="btn btn-outline border-base-300 hover:bg-base-200 hover:border-base-300 hover:text-base-content text-base-content flex-1 rounded-full text-[13px] font-semibold min-h-[44px] h-[44px] transition-all cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving || deleting}
              onClick={handleSave}
              className="btn btn-primary flex-1 rounded-full text-primary-content text-[13px] font-semibold min-h-[44px] h-[44px] transition-all shadow-sm cursor-pointer gap-1.5"
            >
              {saving ? <RefreshCw size={15} className="animate-spin" /> : <Check size={16} />}
              <span>{saving ? "Saving..." : "Save"}</span>
            </button>
          </div>
        ) : (
          // Existing Month in DB + View Mode: Close + Edit (Clean 2 buttons, identical to original)
          <div className="flex items-center gap-3 mb-4">
            <button
              type="button"
              disabled={deleting}
              onClick={onClose}
              className="btn btn-outline border-base-300 hover:bg-base-200 hover:border-base-300 hover:text-base-content text-base-content flex-1 rounded-full text-[13px] font-semibold min-h-[44px] h-[44px] transition-all cursor-pointer"
            >
              Close
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={handleStartEdit}
              className="btn btn-primary flex-1 rounded-full text-primary-content text-[13px] font-semibold min-h-[44px] h-[44px] transition-all shadow-sm cursor-pointer gap-1.5"
            >
              <Pencil size={15} />
              <span>Edit</span>
            </button>
          </div>
        )}

        {/* Audit / Security footer with Delete right next to it */}
        <div className="min-h-[22px] flex items-center justify-center">
          {lastUpdatedAt && (
            <div className="flex items-center justify-center gap-2.5 text-[11px] text-base-content/50 font-normal">
              <div className="flex items-center gap-1.5">
                <ShieldCheck size={14} className="text-primary shrink-0" />
                <span>Last saved to DB: {lastUpdatedAt}</span>
              </div>
              {isFromDb && (
                <>
                  <span className="text-base-content/30 select-none">•</span>
                  <button
                    type="button"
                    disabled={saving || deleting}
                    onClick={handleDelete}
                    className="text-red-600 hover:text-red-700 hover:underline flex items-center gap-1 font-semibold cursor-pointer transition-colors"
                    title="Delete exchange rates for this month"
                  >
                    {deleting ? <RefreshCw size={12} className="animate-spin" /> : <Trash2 size={12} />}
                    <span>Delete</span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body
  );
};

export default ExchangeRateModal;
