// Helpers for page <head> tags: absolute URLs, descriptions and JSON-LD.

/** Public site address. Set VITE_SITE_URL when the domain changes. */
export const SITE_URL = (
  (import.meta.env.VITE_SITE_URL as string | undefined) || "https://biiliegrace.vercel.app"
).replace(/\/+$/, "");

export const SITE_NAME = "BillieGrace Closet";

export const DEFAULT_OG_IMAGE = `${SITE_URL}/logo.png`;

/** Turn a site path ("/shop") or an already-absolute URL into an absolute URL. */
export function absoluteUrl(pathOrUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  return `${SITE_URL}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;
}

/**
 * Absolute URL for an image, or null when it can't be shared (for example a
 * base64 "data:" image saved inline). Search engines and link previews need a real URL.
 */
export function shareableImageUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith("/")) return absoluteUrl(url);
  return null;
}

/** All shareable image URLs from a list, for JSON-LD. */
export function shareableImages(images: Array<{ url: string }>): string[] {
  return images.map((img) => shareableImageUrl(img.url)).filter((u): u is string => Boolean(u));
}

/** One-line description, cut at a word boundary to fit search results. */
export function metaDescription(text: string | null | undefined, fallback: string, max = 160) {
  const clean = (text ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return fallback;
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max - 20))}…`;
}

/** Meta tag that keeps private pages (account, checkout, payment) out of search results. */
export const NOINDEX = { name: "robots", content: "noindex, nofollow" } as const;

/** <script type="application/ld+json"> entry for a route's head(). */
export function jsonLdScript(data: Record<string, unknown>) {
  return {
    type: "application/ld+json",
    // Escape "<" so text inside the data can never close the script tag.
    children: JSON.stringify(data).replace(/</g, "\\u003c"),
  };
}

interface PageMetaInput {
  title: string;
  description: string;
  path: string;
  image?: string | null;
  type?: "website" | "product";
}

/** Title, description, canonical link and Open Graph / Twitter tags for a public page. */
export function pageMeta({ title, description, path, image, type = "website" }: PageMetaInput) {
  const url = absoluteUrl(path);
  const ogImage = shareableImageUrl(image) ?? DEFAULT_OG_IMAGE;
  return {
    meta: [
      { title },
      { name: "description", content: description },
      { property: "og:title", content: title },
      { property: "og:description", content: description },
      { property: "og:type", content: type },
      { property: "og:url", content: url },
      { property: "og:image", content: ogImage },
      { name: "twitter:title", content: title },
      { name: "twitter:description", content: description },
      { name: "twitter:image", content: ogImage },
    ],
    links: [{ rel: "canonical", href: url }],
  };
}
