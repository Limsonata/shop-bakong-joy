import { createFileRoute } from "@tanstack/react-router";

// /sitemap.xml — every public page, published product and active set, so
// search engines can find them. Uses the public (anon) Supabase client: it
// only reads data the storefront already shows.
// Keep `server` as a plain property so TanStack strips it from the browser bundle.
export const Route = createFileRoute("/sitemap.xml")({
  // @ts-expect-error `server` is typed by @tanstack/react-start, which augments a
  // different copy of router-core than the one react-router resolves here.
  server: {
    handlers: {
      GET: async () => {
        const { SITE_URL } = await import("@/lib/seo");
        const { supabase } = await import("@/lib/supabase");

        const paths = ["/", "/shop", "/sets", "/faq"];
        if (supabase) {
          const [products, sets] = await Promise.all([
            supabase.from("products").select("handle").eq("in_stock", true).limit(5000),
            supabase.from("product_sets").select("handle").eq("active", true).limit(1000),
          ]);
          for (const row of products.data ?? []) paths.push(`/product/${row.handle}`);
          for (const row of sets.data ?? []) paths.push(`/set/${row.handle}`);
          if (products.error) console.error("[sitemap] products:", products.error.message);
          if (sets.error) console.error("[sitemap] sets:", sets.error.message);
        }

        const escapeXml = (value: string) =>
          value.replace(/[<>&'"]/g, (c) => `&#${c.charCodeAt(0)};`);
        const body = [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
          ...paths.map(
            (path) => `  <url><loc>${escapeXml(SITE_URL + encodeURI(path))}</loc></url>`,
          ),
          "</urlset>",
        ].join("\n");

        return new Response(body, {
          headers: {
            "content-type": "application/xml; charset=utf-8",
            "cache-control": "public, max-age=0, s-maxage=3600",
          },
        });
      },
    },
  },
});
