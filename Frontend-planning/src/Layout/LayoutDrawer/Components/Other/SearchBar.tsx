import React, { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Search, ExternalLink, LayoutDashboard } from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import {
  BASE,
  routes_External,
  routes_capacity,
  routes_hidden,
  routes_planning,
  type AppRoute,
} from "@/routes/config";

type RouteIcon = string | React.ComponentType<{ size?: number; className?: string }> | null | undefined;

interface SearchItem {
  type: "route" | "card";
  title: string;
  subtitle: string;
  searchText: string;
  path: string;
  icon: RouteIcon;
}

const buildSearchItems = (): SearchItem[] => {
  // Include visible menu routes plus unique in-page views (e.g. Planning Overview) without duplicate aliases.
  const overviewRoute = routes_hidden.find((r) => r.path === `${BASE}/planning_overview`);
  const internalRoutes: AppRoute[] = [
    ...routes_planning,
    ...(overviewRoute ? [overviewRoute] : []),
    ...routes_capacity,
  ];

  const seenPaths = new Set<string>();
  const internal: SearchItem[] = [];
  for (const r of internalRoutes) {
    if (seenPaths.has(r.path)) continue;
    seenPaths.add(r.path);
    const title = r.label || r.Title || r.path;
    const subtitle = r.Title && r.Title !== title ? r.Title : "Internal Page";
    internal.push({
      type: "route",
      title,
      subtitle,
      searchText: `${title} ${r.Title ?? ""} ${r.path}`.toLowerCase(),
      path: r.path,
      icon: r.icon as RouteIcon,
    });
  }

  const external: SearchItem[] = routes_External.map((c) => {
    const title = c.label || c.Title || c.path;
    return {
      type: "card",
      title,
      subtitle: "External App",
      searchText: `${title} ${c.Title ?? ""} ${c.path}`.toLowerCase(),
      path: c.path,
      icon: c.icon as RouteIcon,
    };
  });

  return [...internal, ...external];
};

const SEARCH_ITEMS = buildSearchItems();

const renderItemIcon = (item: SearchItem) => {
  if (typeof item.icon === "string" && item.icon) {
    return (
      <img
        src={item.icon}
        alt=""
        width={20}
        height={20}
        className="object-contain"
      />
    );
  }
  if (item.icon && (typeof item.icon === "function" || typeof item.icon === "object")) {
    const IconComponent = item.icon as React.ComponentType<{ size?: number; className?: string }>;
    return <IconComponent size={18} className="opacity-80" />;
  }
  return item.type === "route" ? (
    <LayoutDashboard size={18} className="opacity-70" />
  ) : (
    <ExternalLink size={18} className="opacity-70" />
  );
};

const SearchBar = () => {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isOpen]);

  const filteredResults = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return SEARCH_ITEMS.filter((item) => item.searchText.includes(q));
  }, [query]);

  const handleSelect = (item: SearchItem) => {
    setQuery("");
    setIsOpen(false);
    setActiveIndex(-1);
    if (item.type === "route") navigate(item.path);
    else window.open(item.path, "_blank", "noopener,noreferrer");
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      setIsOpen(false);
      setActiveIndex(-1);
      return;
    }
    if (!filteredResults.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setIsOpen(true);
      setActiveIndex((prev) => (prev + 1) % filteredResults.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setIsOpen(true);
      setActiveIndex((prev) => (prev <= 0 ? filteredResults.length - 1 : prev - 1));
    } else if (e.key === "Enter") {
      const target = filteredResults[activeIndex >= 0 ? activeIndex : 0];
      if (target) {
        e.preventDefault();
        handleSelect(target);
      }
    }
  };

  return (
    <div ref={wrapRef} className="relative">
      <div className="flex items-center bg-base-100 border border-base-300 rounded-lg px-2 h-9 w-72 shadow-sm transition-all focus-within:ring-1 ring-primary">
        <Search size={16} className="opacity-70 shrink-0" />
        <input
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setIsOpen(true);
            setActiveIndex(-1);
          }}
          onFocus={() => setIsOpen(true)}
          onKeyDown={handleKeyDown}
          placeholder="Search dashboards or applications..."
          aria-label="Search dashboards or applications"
          className="bg-transparent outline-none px-2 w-full text-sm"
        />
      </div>

      <AnimatePresence>
        {isOpen && filteredResults.length > 0 && (
          <motion.div
            key="results"
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.14 }}
            className="absolute right-0 mt-2 bg-base-100 border border-base-300 rounded-xl shadow-xl w-[22rem] max-h-72 overflow-y-auto z-50 p-2"
          >
            {filteredResults.map((item, index) => {
              const active = index === activeIndex;
              return (
                <button
                  key={item.path}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    handleSelect(item);
                  }}
                  onMouseEnter={() => setActiveIndex(index)}
                  className={`group flex w-full items-center gap-3 p-2 rounded-lg text-left cursor-pointer border transition-colors duration-150 ${
                    active
                      ? "border-primary/60 bg-base-200"
                      : "border-transparent hover:border-primary/60 hover:bg-base-200"
                  }`}
                >
                  <div className="w-8 h-8 flex items-center justify-center rounded-md bg-base-300/50 text-base-content shrink-0">
                    {renderItemIcon(item)}
                  </div>

                  <div className="flex flex-col min-w-0">
                    <span className="text-sm font-semibold text-base-content group-hover:text-primary transition-colors truncate">
                      {item.title}
                    </span>
                    <span className="text-xs opacity-70 truncate">{item.subtitle}</span>
                  </div>

                  <span
                    className={`ml-auto badge badge-sm shrink-0 ${
                      item.type === "route"
                        ? "badge-outline"
                        : "badge-primary/80 text-primary-content"
                    }`}
                  >
                    {item.type === "route" ? "Internal" : "External"}
                  </span>
                </button>
              );
            })}
          </motion.div>
        )}

        {isOpen && query.trim() && filteredResults.length === 0 && (
          <motion.div
            key="noresults"
            initial={{ opacity: 0, y: -5 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -5 }}
            className="absolute right-0 mt-2 bg-base-100 border border-base-300 rounded-xl shadow-lg w-[22rem] p-4 text-sm text-center opacity-70"
          >
            No results found for “{query}”
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default SearchBar;
