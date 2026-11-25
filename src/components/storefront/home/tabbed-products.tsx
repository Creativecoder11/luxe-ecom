"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils/cn";
import { rotate } from "./loop";

export interface ProductTab {
  key: string;
  label: string;
  /** Rendered on the server: an avatar (product image or category icon). */
  avatar: ReactNode;
  panel: ReactNode;
}

/**
 * Category tabs (circular avatars) that switch between pre-rendered product rails.
 * With `autoAdvanceMs`, moves to the next tab on that interval while the section is on screen.
 * It pauses while the pointer is over it or keyboard focus is inside it, and stays off under reduced motion.
 * A click restarts the countdown.
 */
export function TabbedProducts({ heading, tabs, autoAdvanceMs }: { heading: ReactNode; tabs: ProductTab[]; autoAdvanceMs?: number }) {
  const [active, setActive] = useState(tabs[0]?.key ?? "");
  const [paused, setPaused] = useState({ hover: false, focus: false, offscreen: true, hidden: false });
  const root = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    const el = root.current;
    if (!el || !autoAdvanceMs) return;
    const observer = new IntersectionObserver(([entry]) => setPaused((p) => ({ ...p, offscreen: !entry?.isIntersecting })), { threshold: 0.25 });
    observer.observe(el);
    // A hidden browser tab pauses; coming back re-arms the timer.
    const onVisibility = () => setPaused((p) => ({ ...p, hidden: document.hidden }));
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [autoAdvanceMs]);

  const halted = paused.hover || paused.focus || paused.offscreen || paused.hidden;
  useEffect(() => {
    if (!autoAdvanceMs || tabs.length < 2 || halted) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = setTimeout(() => {
      const index = tabs.findIndex((t) => t.key === active);
      setActive(tabs[rotate(index, tabs.length)]!.key);
    }, autoAdvanceMs);
    return () => clearTimeout(timer);
  }, [active, autoAdvanceMs, halted, tabs]);

  return (
    <div
      ref={root}
      onPointerEnter={() => setPaused((p) => ({ ...p, hover: true }))}
      onPointerLeave={() => setPaused((p) => ({ ...p, hover: false }))}
      // Only keyboard focus pauses: a mouse click also focuses the tab but should just restart the countdown.
      onFocus={(event) => {
        if (event.target.matches(":focus-visible")) setPaused((p) => ({ ...p, focus: true }));
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setPaused((p) => ({ ...p, focus: false }));
      }}
    >
      <div className="flex flex-col gap-8 lg:flex-row lg:items-end lg:justify-between">
        {heading}
        <div role="tablist" aria-label="Categories" className="flex gap-5 overflow-x-auto pb-1 sm:gap-7">
          {tabs.map((tab) => {
            const selected = tab.key === active;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                id={`${id}-tab-${tab.key}`}
                aria-selected={selected}
                aria-controls={`${id}-panel-${tab.key}`}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActive(tab.key)}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
                  const index = tabs.findIndex((t) => t.key === active);
                  const next = tabs[(index + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length]!;
                  setActive(next.key);
                  document.getElementById(`${id}-tab-${next.key}`)?.focus();
                }}
                className="group flex shrink-0 cursor-pointer flex-col items-center gap-2.5"
              >
                <span
                  className={cn(
                    "flex size-[4.75rem] items-center justify-center overflow-hidden rounded-full border-2 p-1 transition-colors",
                    selected ? "border-[#111]" : "border-[#c9c7c3] group-hover:border-[#8d8a85]",
                  )}
                >
                  <span className="flex size-full items-center justify-center overflow-hidden rounded-full bg-[#ecebe8] text-[#3b3936]">{tab.avatar}</span>
                </span>
                <span className={cn("text-[0.9375rem] transition-colors", selected ? "font-semibold text-[#111]" : "text-[#6f6c66] group-hover:text-[#111]")}>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>
      {tabs.map((tab) => (
        <div key={tab.key} role="tabpanel" id={`${id}-panel-${tab.key}`} aria-labelledby={`${id}-tab-${tab.key}`} hidden={tab.key !== active} className="mt-8">
          {tab.panel}
        </div>
      ))}
    </div>
  );
}
