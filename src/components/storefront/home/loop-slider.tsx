"use client";

import { ArrowLeft, ArrowRight } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { cn } from "@/lib/utils/cn";
import { arrowButton } from "./carousel";
import { cloneCount, positionOf, settle, slideAt } from "./loop";

const SWIPE_PX = 40;
/** Fallback in case `transitionend` never fires (tab hidden, transition interrupted). */
const SETTLE_FALLBACK_MS = 700;

/**
 * Infinite, centred slider: each arrow click or swipe moves exactly one slide, and the last
 * slide wraps to the first with the neighbours peeking in on both sides. Slide widths come
 * from CSS (`--slide-w`) so no layout is measured.
 */
export function LoopSlider({ label, slides, className }: { label: string; slides: ReactNode[]; className?: string }) {
  const count = slides.length;
  const clones = cloneCount(count);
  const [position, setPosition] = useState(positionOf(0, count));
  const [animate, setAnimate] = useState(true);
  // Mirrors `position` for handlers that run after a timeout or transition (no stale closures).
  const positionRef = useRef(position);
  const busy = useRef(false);
  const fallback = useRef<ReturnType<typeof setTimeout>>(undefined);
  const swipe = useRef<{ x: number; moved: boolean } | null>(null);

  function move(next: number, animated: boolean) {
    positionRef.current = next;
    setAnimate(animated);
    setPosition(next);
  }

  function finish() {
    clearTimeout(fallback.current);
    busy.current = false;
    const real = settle(positionRef.current, count);
    if (real !== positionRef.current) move(real, false);
  }

  // After a jump without animation, turn transitions back on once the browser has painted it.
  useEffect(() => {
    if (animate) return;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setAnimate(true));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [animate]);

  useEffect(() => () => clearTimeout(fallback.current), []);

  function go(direction: 1 | -1) {
    if (busy.current || count < 2) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      move(settle(positionRef.current + direction, count), false);
      return;
    }
    busy.current = true;
    move(positionRef.current + direction, true);
    fallback.current = setTimeout(finish, SETTLE_FALLBACK_MS);
  }

  if (count === 0) return null;

  const track = count > 1 ? [...slides.slice(-clones), ...slides, ...slides.slice(0, clones)] : slides;
  const current = slideAt(position, count);
  // Percentages are of the track's own width, the same box `--slide-w` is a percentage of.
  const style: CSSProperties = { transform: `translateX(calc(50% - var(--slide-w) / 2 - ${position} * (var(--slide-w) + 1.25rem)))` };

  return (
    <section aria-roledescription="carousel" aria-label={label} className={cn("relative overflow-hidden", className)}>
      <ul
        className={cn(
          // 42.75rem = 684px: the width at which a 856:493 banner reaches its 394px height cap.
          // Capping the slot (not just the image) keeps the gap between slides at gap-5 (20px).
          "flex touch-pan-y gap-5 [--slide-w:85%] md:[--slide-w:min(60%,42.75rem)]",
          animate ? "transition-transform duration-500 ease-out motion-reduce:transition-none" : "transition-none",
        )}
        style={style}
        onTransitionEnd={(event) => {
          if (event.target === event.currentTarget && event.propertyName === "transform") finish();
        }}
        onPointerDown={(event) => {
          swipe.current = { x: event.clientX, moved: false };
        }}
        onPointerUp={(event) => {
          const start = swipe.current;
          if (!start) return;
          const dx = event.clientX - start.x;
          if (Math.abs(dx) > SWIPE_PX) {
            start.moved = true;
            go(dx < 0 ? 1 : -1);
          }
        }}
        onClickCapture={(event) => {
          // A swipe that ends on a banner link must not also open it.
          if (swipe.current?.moved) event.preventDefault();
          swipe.current = null;
        }}
        onDragStart={(event) => event.preventDefault()}
      >
        {track.map((slide, i) => {
          const isClone = count > 1 && (i < clones || i >= clones + count);
          const real = slideAt(i, count);
          return (
            <li
              key={i}
              className="w-(--slide-w) shrink-0"
              aria-hidden={isClone || undefined}
              inert={isClone || undefined}
              aria-roledescription={isClone ? undefined : "slide"}
              aria-label={isClone ? undefined : `${real + 1} of ${count}`}
              // Tabbing to an off-centre slide brings it into view.
              // Only keyboard focus: a mouse press on a peeking slide also focuses its link, and a swipe follows.
              onFocus={
                isClone || real === current
                  ? undefined
                  : (event) => {
                      if (busy.current || !event.target.matches(":focus-visible")) return;
                      busy.current = true;
                      move(positionOf(real, count), true);
                      fallback.current = setTimeout(finish, SETTLE_FALLBACK_MS);
                    }
              }
            >
              {slide}
            </li>
          );
        })}
      </ul>
      {count > 1 ? (
        <div className="pointer-events-none absolute inset-x-6 top-1/2 hidden -translate-y-1/2 justify-between sm:flex lg:inset-x-10">
          <button type="button" onClick={() => go(-1)} aria-label={`Previous: ${label}`} className={cn(arrowButton, "pointer-events-auto")}>
            <ArrowLeft className="size-4" aria-hidden="true" />
          </button>
          <button type="button" onClick={() => go(1)} aria-label={`Next: ${label}`} className={cn(arrowButton, "pointer-events-auto")}>
            <ArrowRight className="size-4" aria-hidden="true" />
          </button>
        </div>
      ) : null}
      <p className="sr-only" aria-live="polite">{`Slide ${current + 1} of ${count}`}</p>
    </section>
  );
}
