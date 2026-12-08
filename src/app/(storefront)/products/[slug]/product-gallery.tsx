"use client";

import { ArrowLeft, ArrowRight, ImageOff, Maximize2 } from "lucide-react";
import Image from "next/image";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type TouchEvent } from "react";
import { arrowButton } from "@/components/storefront/home/carousel";
import { Dialog } from "@/components/ui/dialog";
import { mediaUrl } from "@/lib/media";
import { cn } from "@/lib/utils/cn";
import type { StorefrontProduct } from "@/modules/catalog/storefront";

type Media = StorefrontProduct["media"][number];

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

function scrollBehavior(smooth: boolean): ScrollBehavior {
  return smooth && !window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "auto";
}

/** Shown in place of an image that is missing or failed to load. */
function Unavailable({ iconClassName }: { iconClassName: string }) {
  return (
    <span className="flex size-full items-center justify-center bg-surface-muted text-subtle-foreground">
      <ImageOff className={iconClassName} aria-hidden="true" />
      <span className="sr-only">Image unavailable</span>
    </span>
  );
}

/**
 * Product images: one main image at a time (swipeable scroll-snap track), a thumbnail strip
 * (vertical beside the image on desktop, horizontal below it on smaller screens) and a full-screen
 * lightbox. Images keep their stored order and are shown whole (object-contain).
 */
export function ProductGallery({ images, title }: { images: Media[]; title: string }) {
  const track = useRef<HTMLUListElement>(null);
  const strip = useRef<HTMLUListElement>(null);
  /** Target of a programmatic scroll still under way; swipes only update `index` once it is reached. */
  const pending = useRef<number | null>(null);
  const pendingTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [index, setIndex] = useState(0);
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [lightbox, setLightbox] = useState(false);
  const count = images.length;
  const multiple = count > 1;

  const markFailed = useCallback((key: string) => setFailed((prev) => new Set(prev).add(key)), []);

  /** Shows an image in the main track and keeps keyboard focus on the slide that is now visible. */
  const goTo = useCallback(
    (next: number, smooth = true) => {
      const target = Math.max(0, Math.min(count - 1, next));
      setIndex(target);
      const el = track.current;
      if (!el) return;
      pending.current = target;
      clearTimeout(pendingTimer.current);
      pendingTimer.current = setTimeout(() => (pending.current = null), 1000);
      el.scrollTo({ left: target * el.clientWidth, behavior: scrollBehavior(smooth) });
      if (el.contains(document.activeElement)) el.querySelectorAll("button")[target]?.focus({ preventScroll: true });
    },
    [count],
  );

  /** Next/previous step from where the gallery is heading, so quick repeated presses are not lost. */
  const step = (direction: 1 | -1) => goTo((pending.current ?? index) + direction);

  useEffect(() => {
    const el = track.current;
    if (!el || !multiple) return;
    const update = () => {
      if (!el.clientWidth) return;
      const at = Math.max(0, Math.min(count - 1, Math.round(el.scrollLeft / el.clientWidth)));
      if (pending.current !== null) {
        if (at !== pending.current) return;
        pending.current = null;
      }
      setIndex(at);
    };
    el.addEventListener("scroll", update, { passive: true });
    return () => {
      el.removeEventListener("scroll", update);
      clearTimeout(pendingTimer.current);
    };
  }, [count, multiple]);

  // Keep the active thumbnail visible inside its own strip without scrolling the page.
  useEffect(() => {
    const el = strip.current;
    const item = el?.children[index] as HTMLElement | undefined;
    if (!el || !item) return;
    el.scrollTo({
      left: item.offsetLeft - (el.clientWidth - item.offsetWidth) / 2,
      top: item.offsetTop - (el.clientHeight - item.offsetHeight) / 2,
      behavior: scrollBehavior(true),
    });
  }, [index]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (!multiple || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
    event.preventDefault();
    step(event.key === "ArrowLeft" ? -1 : 1);
  };

  if (count === 0) {
    return (
      <div className="flex aspect-square w-full items-center justify-center rounded-xl bg-surface-muted text-subtle-foreground">
        <ImageOff className="size-10" aria-hidden="true" />
        <span className="sr-only">No product image</span>
      </div>
    );
  }

  return (
    <>
      <div className={cn("grid min-w-0 gap-3", multiple && "lg:grid-cols-[4.5rem_minmax(0,1fr)] lg:gap-4")} onKeyDown={onKeyDown}>
        <section aria-roledescription="carousel" aria-label={`${title} images`} className="relative min-w-0 lg:col-start-2 lg:row-start-1">
          <ul
            ref={track}
            className="flex aspect-square snap-x snap-mandatory overflow-x-auto overscroll-x-contain rounded-xl bg-surface-muted [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {images.map((m, i) => (
              <li key={m.key} className="relative size-full shrink-0 snap-center" aria-roledescription="slide" aria-label={`${i + 1} of ${count}`}>
                <button
                  type="button"
                  tabIndex={i === index ? 0 : -1}
                  onClick={() => setLightbox(true)}
                  className={cn("relative block size-full cursor-zoom-in rounded-xl focus-visible:-outline-offset-2", focusRing)}
                >
                  {failed.has(m.key) ? (
                    <Unavailable iconClassName="size-10" />
                  ) : (
                    <Image
                      src={mediaUrl(m.key)}
                      alt={m.alt ?? title}
                      fill
                      sizes="(min-width: 1280px) 540px, (min-width: 1024px) 42vw, 100vw"
                      loading={i === 0 ? "eager" : "lazy"}
                      fetchPriority={i === 0 ? "high" : undefined}
                      onError={() => markFailed(m.key)}
                      className="object-contain"
                    />
                  )}
                  <span className="sr-only">, open full-screen view</span>
                </button>
              </li>
            ))}
          </ul>

          <button type="button" onClick={() => setLightbox(true)} aria-label="View images full screen" className={cn(arrowButton, focusRing, "absolute top-3 right-3")}>
            <Maximize2 className="size-4" aria-hidden="true" />
          </button>

          {multiple ? (
            <>
              <div className="pointer-events-none absolute inset-x-3 top-1/2 hidden -translate-y-1/2 justify-between sm:flex">
                <button type="button" onClick={() => step(-1)} disabled={index === 0} aria-label="Previous image" className={cn(arrowButton, focusRing, "pointer-events-auto")}>
                  <ArrowLeft className="size-4" aria-hidden="true" />
                </button>
                <button type="button" onClick={() => step(1)} disabled={index === count - 1} aria-label="Next image" className={cn(arrowButton, focusRing, "pointer-events-auto")}>
                  <ArrowRight className="size-4" aria-hidden="true" />
                </button>
              </div>
              <p aria-hidden="true" className="absolute right-3 bottom-3 rounded-full bg-surface/90 px-2.5 py-1 text-xs font-medium text-foreground tabular-nums lg:hidden">
                {index + 1} / {count}
              </p>
            </>
          ) : null}
        </section>

        {multiple ? (
          <div className="min-w-0 lg:relative lg:col-start-1 lg:row-start-1">
            {/* p-1 leaves room for the 4px focus ring inside the scrolling strip. */}
            <ul
              ref={strip}
              aria-label="Choose an image"
              className="relative flex gap-2 overflow-x-auto p-1 [scrollbar-width:none] lg:absolute lg:inset-0 lg:flex-col lg:overflow-x-hidden lg:overflow-y-auto [&::-webkit-scrollbar]:hidden"
            >
              {images.map((m, i) => (
                <li key={m.key} className="shrink-0">
                  <button
                    type="button"
                    onClick={() => goTo(i)}
                    aria-label={`Show image ${i + 1} of ${count}`}
                    aria-current={i === index ? "true" : undefined}
                    className={cn(
                      "relative block size-16 cursor-pointer overflow-hidden rounded-lg border bg-surface-muted transition-[border-color,opacity] duration-200",
                      focusRing,
                      i === index ? "border-foreground" : "border-border opacity-70 hover:border-border-strong hover:opacity-100",
                    )}
                  >
                    {failed.has(m.key) ? (
                      <Unavailable iconClassName="size-5" />
                    ) : (
                      <Image src={mediaUrl(m.key)} alt="" fill sizes="64px" onError={() => markFailed(m.key)} className="object-contain" />
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>

      {/* Outside the arrow-key handler above: the lightbox has its own, and keys must not move both. */}
      <Lightbox
        open={lightbox}
        images={images}
        title={title}
        index={index}
        failed={failed}
        onFailed={markFailed}
        onNavigate={(i) => goTo(i, false)}
        onClose={() => {
          setLightbox(false);
          // The dialog returns focus to the control that opened it, which can scroll the track back
          // to that slide; land on the image the shopper navigated to instead.
          const shown = index;
          requestAnimationFrame(() => {
            goTo(shown, false);
            const el = track.current;
            if (el?.contains(document.activeElement)) el.querySelectorAll("button")[shown]?.focus({ preventScroll: true });
          });
        }}
      />
    </>
  );
}

function Lightbox({
  open,
  images,
  title,
  index,
  failed,
  onFailed,
  onNavigate,
  onClose,
}: {
  open: boolean;
  images: Media[];
  title: string;
  index: number;
  failed: ReadonlySet<string>;
  onFailed: (key: string) => void;
  onNavigate: (index: number) => void;
  onClose: () => void;
}) {
  const count = images.length;
  const touchX = useRef<number | null>(null);

  useEffect(() => {
    if (!open || count < 2) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "ArrowLeft") onNavigate(Math.max(0, index - 1));
      else if (event.key === "ArrowRight") onNavigate(Math.min(count - 1, index + 1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, count, index, onNavigate]);

  const onTouchStart = (event: TouchEvent) => {
    touchX.current = event.touches[0]?.clientX ?? null;
  };
  const onTouchEnd = (event: TouchEvent) => {
    const start = touchX.current;
    const end = event.changedTouches[0]?.clientX;
    touchX.current = null;
    if (count < 2 || start === null || end === undefined || Math.abs(end - start) < 48) return;
    onNavigate(end < start ? Math.min(count - 1, index + 1) : Math.max(0, index - 1));
  };

  const image = images[index];

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      description={count > 1 ? `Image ${index + 1} of ${count}` : undefined}
      className="m-0 h-dvh max-h-none w-full max-w-none rounded-none border-0 [&_h2]:line-clamp-1"
    >
      {open && image ? (
        <div className="relative h-[calc(100dvh-8rem)] min-h-64" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
          {failed.has(image.key) ? (
            <Unavailable iconClassName="size-12" />
          ) : (
            <Image
              src={mediaUrl(image.key)}
              alt={image.alt ?? title}
              fill
              sizes="100vw"
              onError={() => onFailed(image.key)}
              className="object-contain"
            />
          )}
          {/* Shown at every size: the lightbox has no thumbnail strip, so these are its visible controls on phones too. */}
          {count > 1 ? (
            <div className="pointer-events-none absolute inset-x-0 top-1/2 flex -translate-y-1/2 justify-between">
              <button type="button" onClick={() => onNavigate(index - 1)} disabled={index === 0} aria-label="Previous image" className={cn(arrowButton, focusRing, "pointer-events-auto")}>
                <ArrowLeft className="size-4" aria-hidden="true" />
              </button>
              <button type="button" onClick={() => onNavigate(index + 1)} disabled={index === count - 1} aria-label="Next image" className={cn(arrowButton, focusRing, "pointer-events-auto")}>
                <ArrowRight className="size-4" aria-hidden="true" />
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  );
}
