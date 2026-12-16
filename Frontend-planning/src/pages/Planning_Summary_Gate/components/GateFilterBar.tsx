import React, { useMemo, useState, useRef, useEffect } from "react";
import dayjs from "dayjs";
import {
  Search,
  RotateCw,
  Calendar,
  ChevronDown,
  X,
  Check,
} from "lucide-react";
import type { ProcessGroupFilter, PlanWindow } from "../types";

const PROCESS_GROUP_OPTIONS: { value: ProcessGroupFilter; label: string }[] = [
  { value: "ALL", label: "ALL" },
  { value: "EFPC_GEN", label: "FPC-GEN" },
  { value: "EFPC_AUTO", label: "FPC-AUTO" },
  { value: "EFPC_NON", label: "FPC-NON" },
  { value: "SMT", label: "SMT" },
];

interface GateFilterBarProps {
  todayStr: string;
  category: ProcessGroupFilter;
  onCategoryChange: (cat: ProcessGroupFilter) => void;
  planWindow: PlanWindow;
  onPlanWindowChange: (pw: PlanWindow) => void;
  products?: string[];
  search: string;
  onSearchChange: (val: string) => void;
  lastUpdated?: string;
  loading?: boolean;
  onRefresh: () => void;
}

export const GateFilterBar: React.FC<GateFilterBarProps> = ({
  todayStr,
  category,
  onCategoryChange,
  planWindow,
  onPlanWindowChange,
  products = [],
  search,
  onSearchChange,
  lastUpdated,
  loading,
  onRefresh,
}) => {
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return products;
    return products.filter((p) => p.toLowerCase().includes(q));
  }, [products, search]);

  const dateRangeDisplay = useMemo(() => {
    const start = dayjs(todayStr);
    const days = planWindow === "2w" ? 14 : 28;
    const end = start.add(days, "day");
    return `${start.format("DD/MM")} - ${end.format("DD/MM/YYYY")}`;
  }, [planWindow, todayStr]);

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-2xl bg-base-100 border border-base-content/9 shadow-xs">
      {/* Left controls: Process group, Plan window, Date range, Search */}
      <div className="flex flex-wrap items-center gap-2.5">
        {/* Process Group Pill Switcher */}
        <div role="group" aria-label="Process group" className="inline-flex h-8 items-center gap-0.5 bg-base-200/80 p-0.5 rounded-lg border border-base-content/9">
          {PROCESS_GROUP_OPTIONS.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              aria-pressed={category === value}
              onClick={() => onCategoryChange(value)}
              className={`btn btn-xs h-full min-h-0 rounded-md px-3 whitespace-nowrap font-bold transition-all ${
                category === value
                  ? "btn-primary shadow-xs"
                  : "btn-ghost text-base-content/70 hover:bg-base-300/50"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Plan Ahead (2 weeks / 1 month) */}
        <div className="flex items-center gap-1.5 text-xs text-base-content/70 pl-1">
          <span className="font-semibold">Plan ahead</span>
          <div className="inline-flex h-8 items-center gap-0.5 bg-base-200/80 p-0.5 rounded-lg border border-base-content/9">
            <button
              type="button"
              onClick={() => onPlanWindowChange("2w")}
              className={`btn btn-xs h-full min-h-0 rounded-md px-2.5 font-semibold transition-all ${
                planWindow === "2w"
                  ? "bg-primary text-primary-content shadow-xs"
                  : "btn-ghost text-base-content/70 hover:bg-base-300/50"
              }`}
            >
              2 weeks
            </button>
            <button
              type="button"
              onClick={() => onPlanWindowChange("1m")}
              className={`btn btn-xs h-full min-h-0 rounded-md px-2.5 font-semibold transition-all ${
                planWindow === "1m"
                  ? "bg-primary text-primary-content shadow-xs"
                  : "btn-ghost text-base-content/70 hover:bg-base-300/50"
              }`}
            >
              1 month
            </button>
          </div>
        </div>

        {/* Date Window Display */}
        <div className="inline-flex h-8 items-center gap-1.5 px-3 rounded-lg bg-base-200/60 border border-base-content/9 text-xs font-semibold text-base-content/80 tabular-nums">
          <Calendar size={13} className="text-primary opacity-80" />
          <span>{dateRangeDisplay}</span>
        </div>

        {/* Search Product / Lot No / SO, with a product list to pick from (as in Capacity Leveling) */}
        <div ref={dropdownRef} className="relative min-w-[210px] sm:min-w-[250px]">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 z-10 text-base-content/40" />
          <input
            type="text"
            placeholder="Search Product / Lot No / SO"
            value={search}
            onFocus={() => setDropdownOpen(true)}
            onClick={() => setDropdownOpen(true)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setDropdownOpen(false);
            }}
            onChange={(e) => {
              onSearchChange(e.target.value);
              setDropdownOpen(true);
            }}
            className={`input input-xs input-bordered border-base-content/9 w-full pl-8 pr-7 rounded-lg h-8 text-xs placeholder:text-base-content/40 ${
              search
                ? "bg-[#eef2ff] border-indigo-300 text-[#4f46e5] font-semibold focus:bg-base-100 focus:text-base-content"
                : "bg-base-200/40 focus:bg-base-100"
            }`}
          />
          {search ? (
            <button
              type="button"
              onClick={() => {
                onSearchChange("");
                setDropdownOpen(false);
              }}
              className="absolute right-2 top-1/2 -translate-y-1/2 z-10 text-base-content/40 hover:text-base-content cursor-pointer"
              title="Clear search"
            >
              <X size={13} />
            </button>
          ) : (
            <button
              type="button"
              tabIndex={-1}
              onClick={() => setDropdownOpen((prev) => !prev)}
              className="absolute right-2 top-1/2 -translate-y-1/2 z-10 text-base-content/40 hover:text-base-content cursor-pointer"
              aria-label="Toggle product list"
            >
              <ChevronDown size={13} className={`transition-transform ${dropdownOpen ? "rotate-180" : ""}`} />
            </button>
          )}

          {dropdownOpen && (
            <div className="absolute left-0 top-full z-50 mt-1 w-64 sm:w-72 rounded-xl border border-base-content/9 bg-base-100 shadow-xl overflow-hidden">
              <ul className="max-h-80 overflow-y-auto py-1 text-xs">
                {filteredProducts.length === 0 ? (
                  <li className="px-3 py-3 text-center text-base-content/40">
                    No matching product
                  </li>
                ) : (
                  filteredProducts.map((prd) => {
                    const isActive = search.trim().toLowerCase() === prd.toLowerCase();
                    return (
                      <li key={prd}>
                        <button
                          type="button"
                          onClick={() => {
                            onSearchChange(prd);
                            setDropdownOpen(false);
                          }}
                          className={`w-full flex items-center justify-between gap-2 px-3 py-1.5 text-left hover:bg-base-200 transition-colors cursor-pointer ${
                            isActive ? "font-bold text-[#4f46e5] bg-[#eef2ff]/60" : "text-base-content font-medium"
                          }`}
                        >
                          <span className="truncate">{prd}</span>
                          {isActive && <Check size={13} className="text-[#4f46e5] shrink-0" />}
                        </button>
                      </li>
                    );
                  })
                )}
              </ul>
            </div>
          )}
        </div>
      </div>

      {/* Right controls: updated timestamp, refresh */}
      <div className="flex items-center gap-2.5 text-xs">
        {lastUpdated && (
          <span className="text-base-content/60 tabular-nums font-medium text-[11.5px] hidden sm:inline">
            Updated {lastUpdated}
          </span>
        )}

        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="btn btn-xs btn-ghost btn-circle text-base-content/70 hover:text-base-content"
          title="Refresh data"
        >
          <RotateCw size={13} className={loading ? "animate-spin text-primary" : ""} />
        </button>
      </div>
    </div>
  );
};
