/**
 * Product video (Products.videoProvider/videoUrl). Only YouTube, Vimeo and Dailymotion are
 * accepted, and the storefront embeds a URL rebuilt from the parsed video id, never the URL the
 * admin typed, so no arbitrary page can be framed (CSP frame-src lists exactly these hosts).
 */
import type { VideoProvider } from "@/generated/prisma/enums";

export const VIDEO_PROVIDERS: readonly VideoProvider[] = ["YOUTUBE", "VIMEO", "DAILYMOTION"];

export const VIDEO_PROVIDER_LABEL: Record<VideoProvider, string> = { YOUTUBE: "YouTube", VIMEO: "Vimeo", DAILYMOTION: "Dailymotion" };

/** Origins the product page may frame (used by the CSP in next.config.ts). */
export const VIDEO_FRAME_ORIGINS = ["https://www.youtube-nocookie.com", "https://player.vimeo.com", "https://www.dailymotion.com"] as const;

export interface ParsedVideo {
  provider: VideoProvider;
  id: string;
  embedUrl: string;
}

function parseUrl(raw: string): URL | null {
  try {
    const url = new URL(raw.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const VIMEO_ID = /^\d{6,12}$/;
const DAILYMOTION_ID = /^[A-Za-z0-9]{5,12}$/;

function youtubeId(url: URL): string | null {
  const host = url.hostname.replace(/^www\.|^m\./, "");
  let id: string | null = null;
  if (host === "youtu.be") id = url.pathname.slice(1).split("/")[0] ?? null;
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (url.pathname === "/watch") id = url.searchParams.get("v");
    else {
      const [, kind, value] = url.pathname.split("/");
      if (kind === "embed" || kind === "shorts" || kind === "live" || kind === "v") id = value ?? null;
    }
  }
  return id && YOUTUBE_ID.test(id) ? id : null;
}

function vimeoId(url: URL): string | null {
  const host = url.hostname.replace(/^www\./, "");
  if (host !== "vimeo.com" && host !== "player.vimeo.com") return null;
  const id = url.pathname.split("/").filter(Boolean).find((part) => VIMEO_ID.test(part)) ?? null;
  return id;
}

function dailymotionId(url: URL): string | null {
  const host = url.hostname.replace(/^www\./, "");
  let id: string | null = null;
  if (host === "dai.ly") id = url.pathname.slice(1);
  else if (host === "dailymotion.com") {
    const parts = url.pathname.split("/").filter(Boolean);
    const i = parts.indexOf("video");
    id = i >= 0 ? (parts[i + 1] ?? null) : null;
  }
  id = id?.split("_")[0] ?? null;
  return id && DAILYMOTION_ID.test(id) ? id : null;
}

export function parseVideo(provider: VideoProvider, raw: string): ParsedVideo | null {
  const url = parseUrl(raw);
  if (!url) return null;
  if (provider === "YOUTUBE") {
    const id = youtubeId(url);
    return id ? { provider, id, embedUrl: `https://www.youtube-nocookie.com/embed/${id}` } : null;
  }
  if (provider === "VIMEO") {
    const id = vimeoId(url);
    return id ? { provider, id, embedUrl: `https://player.vimeo.com/video/${id}` } : null;
  }
  const id = dailymotionId(url);
  return id ? { provider, id, embedUrl: `https://www.dailymotion.com/embed/video/${id}` } : null;
}

/** Guesses the provider from a pasted link (the editor pre-selects it). */
export function detectVideoProvider(raw: string): VideoProvider | null {
  return VIDEO_PROVIDERS.find((p) => parseVideo(p, raw) !== null) ?? null;
}
