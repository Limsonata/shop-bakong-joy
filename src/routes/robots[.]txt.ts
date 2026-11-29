import { createFileRoute } from "@tanstack/react-router";

// /robots.txt — keep private and back-office pages out of search engines and
// point them at the sitemap.
// Keep `server` as a plain property so TanStack strips it from the browser bundle.
export const Route = createFileRoute("/robots.txt")({
  // @ts-expect-error `server` is typed by @tanstack/react-start, which augments a
  // different copy of router-core than the one react-router resolves here.
  server: {
    handlers: {
      GET: async () => {
        const { SITE_URL } = await import("@/lib/seo");
        const body = [
          "User-agent: *",
          "Allow: /",
          "Disallow: /admin",
          "Disallow: /api/",
          "Disallow: /account",
          "Disallow: /orders",
          "Disallow: /checkout",
          "Disallow: /pay/",
          "Disallow: /track",
          "Disallow: /login",
          "",
          `Sitemap: ${SITE_URL}/sitemap.xml`,
          "",
        ].join("\n");
        return new Response(body, {
          headers: {
            "content-type": "text/plain; charset=utf-8",
            "cache-control": "public, max-age=0, s-maxage=86400",
          },
        });
      },
    },
  },
});
