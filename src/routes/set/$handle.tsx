import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import { ArrowLeft, Check, ChevronLeft, ChevronRight, Layers, ShoppingBag } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Separator } from "@/components/ui/separator";
import { useCartStore } from "@/stores/cartStore";
import {
  componentNeedsChoice,
  componentVariant,
  getProductSetByHandle,
  isSetAvailable,
  priceResolvedSet,
  setCurrency,
  setImages,
  setToProductEdge,
  type ResolvedProductSet,
} from "@/lib/setStore";
import { discountLabel, formatSetMoney } from "@/lib/setPricing";
import {
  NOINDEX,
  SITE_NAME,
  absoluteUrl,
  jsonLdScript,
  metaDescription,
  pageMeta,
  DEFAULT_OG_IMAGE,
  shareableImages,
} from "@/lib/seo";

function setHead(set: ResolvedProductSet | null | undefined) {
  if (!set) return { meta: [{ title: `Set not found — ${SITE_NAME}` }, NOINDEX] };
  const path = `/set/${set.handle}`;
  const images = setImages(set);
  const description = metaDescription(
    set.description,
    `${set.title}: a ${SITE_NAME} set, delivered across Cambodia.`,
  );
  const price = priceResolvedSet(set).total.toFixed(2);
  const currency = setCurrency(set);
  const base = pageMeta({
    title: `${set.title} — Sets — ${SITE_NAME}`,
    description,
    path,
    image: shareableImages(images)[0],
    type: "product",
  });
  return {
    ...base,
    scripts: [
      jsonLdScript({
        "@context": "https://schema.org",
        "@type": "Product",
        name: set.title,
        description,
        image: shareableImages(images).length ? shareableImages(images) : [DEFAULT_OG_IMAGE],
        sku: set.id,
        url: absoluteUrl(path),
        brand: { "@type": "Brand", name: SITE_NAME },
        offers: {
          "@type": "Offer",
          url: absoluteUrl(path),
          price,
          priceCurrency: currency,
          availability: isSetAvailable(set)
            ? "https://schema.org/InStock"
            : "https://schema.org/OutOfStock",
        },
      }),
    ],
  };
}

export const Route = createFileRoute("/set/$handle")({
  // Server-side load so the first HTML has the set and its meta tags.
  loader: async ({ params }) => {
    try {
      return { set: await getProductSetByHandle(params.handle) };
    } catch {
      return { set: null };
    }
  },
  head: ({ loaderData }) => setHead(loaderData?.set),
  component: SetDetail,
});

function SetDetail() {
  const { handle } = Route.useParams();
  const { set: loaded } = Route.useLoaderData() as { set: ResolvedProductSet | null };
  const addItem = useCartStore((s) => s.addItem);
  const [choices, setChoices] = useState<Record<number, string>>({});
  const [added, setAdded] = useState(false);
  const [imageIdx, setImageIdx] = useState(0);

  const { data: set, isLoading } = useQuery<ResolvedProductSet | null>({
    queryKey: ["set", handle],
    queryFn: () => getProductSetByHandle(handle),
    initialData: loaded ?? undefined,
  });

  useEffect(() => {
    setChoices({});
    setImageIdx(0);
  }, [set?.id]);

  const images = useMemo(() => (set ? setImages(set) : []), [set]);
  const pricing = useMemo(() => (set ? priceResolvedSet(set, choices) : null), [set, choices]);

  if (isLoading) {
    return (
      <div className="mx-auto grid max-w-6xl grid-cols-1 gap-10 px-4 py-12 sm:px-6 md:grid-cols-2">
        <Skeleton className="aspect-square rounded-3xl" />
        <div className="space-y-5">
          <Skeleton className="h-10 w-3/4" />
          <Skeleton className="h-7 w-1/3" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-14 w-full rounded-full" />
        </div>
      </div>
    );
  }

  if (!set || !pricing) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-24 text-center">
        <h1 className="text-2xl font-semibold">Set not found</h1>
        <p className="mt-2 text-muted-foreground">This set may have been removed.</p>
        <Button asChild className="mt-8 rounded-full px-8">
          <Link to="/sets">Back to sets</Link>
        </Button>
      </div>
    );
  }

  const currency = setCurrency(set);
  const missingChoice = set.components.some((c) => componentNeedsChoice(c) && !choices[c.index]);
  const available = isSetAvailable(set, choices);
  const label = discountLabel(set.discountType, set.discountValue, currency);

  const handleAdd = () => {
    if (missingChoice || !available) return;
    const variants = set.components.map((c) => componentVariant(c, choices[c.index]));
    const contents = set.components.map((c, i) => {
      const variant = variants[i];
      const option = variant && variant.title !== "Default" ? ` (${variant.title})` : "";
      return `${c.quantity > 1 ? `${c.quantity}× ` : ""}${c.product?.title ?? "Item"}${option}`;
    });
    const edge = setToProductEdge(set, pricing.total);
    addItem({
      product: edge,
      // One cart line per set + size combination.
      variantId: `set:${set.id}:${variants.map((v) => v?.id ?? "-").join("|")}`,
      variantTitle: "Set",
      price: edge.node.price,
      quantity: 1,
      selectedOptions: [],
      bundle: {
        setId: set.id,
        handle: set.handle,
        choices: Object.entries(choices).map(([index, variantId]) => ({
          index: Number(index),
          variantId,
        })),
        contents,
      },
    });
    toast.success(`Added ${set.title} to cart`);
    setAdded(true);
    setTimeout(() => setAdded(false), 2000);
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.4 }}
      className="mx-auto max-w-6xl px-4 py-10 sm:px-6"
    >
      <Link
        to="/sets"
        className="group mb-8 inline-flex items-center gap-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4 transition-transform group-hover:-translate-x-0.5" />
        Back to sets
      </Link>

      <div className="grid grid-cols-1 gap-10 md:grid-cols-2 lg:gap-16">
        {/* Photos */}
        <div className="relative aspect-square overflow-hidden rounded-3xl bg-muted">
          {images.length > 0 ? (
            <img
              key={images[imageIdx]?.url}
              src={images[imageIdx]?.url}
              alt={set.title}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center">
              <Layers className="h-16 w-16 text-muted-foreground/30" />
            </div>
          )}
          {label && (
            <span className="absolute top-4 left-4 rounded-full bg-neutral-900 px-3 py-1 text-xs font-medium uppercase tracking-wider text-white">
              {label}
            </span>
          )}
          {images.length > 1 && (
            <>
              <button
                type="button"
                aria-label="Previous photo"
                onClick={() => setImageIdx((i) => (i - 1 + images.length) % images.length)}
                className="absolute top-1/2 left-3 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-white/80 shadow"
              >
                <ChevronLeft className="h-5 w-5" />
              </button>
              <button
                type="button"
                aria-label="Next photo"
                onClick={() => setImageIdx((i) => (i + 1) % images.length)}
                className="absolute top-1/2 right-3 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-white/80 shadow"
              >
                <ChevronRight className="h-5 w-5" />
              </button>
            </>
          )}
        </div>

        {/* Info */}
        <div className="flex flex-col gap-6">
          <div>
            <p className="mb-2 text-sm font-medium uppercase tracking-widest text-accent">Set</p>
            <h1 className="text-3xl font-semibold leading-tight tracking-tight sm:text-4xl">
              {set.title}
            </h1>
            <div className="mt-3 flex flex-wrap items-baseline gap-3">
              <span className="text-3xl font-bold">{formatSetMoney(pricing.total, currency)}</span>
              {pricing.discount > 0 && (
                <>
                  <span className="text-lg text-muted-foreground line-through">
                    {formatSetMoney(pricing.subtotal, currency)}
                  </span>
                  <span className="rounded-full bg-green-100 px-2.5 py-0.5 text-sm font-medium text-green-800">
                    Save {formatSetMoney(pricing.discount, currency)}
                  </span>
                </>
              )}
            </div>
          </div>

          <Separator />

          {set.description && (
            <p className="whitespace-pre-line leading-relaxed text-muted-foreground">
              {set.description}
            </p>
          )}

          {/* What's in the set */}
          <div className="space-y-3">
            <p className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
              In this set
            </p>
            <ul className="divide-y rounded-2xl border">
              {set.components.map((c) => {
                const variant = componentVariant(c, choices[c.index]);
                const needsChoice = componentNeedsChoice(c);
                const unit = Number.parseFloat(
                  variant?.price.amount ?? c.product?.price.amount ?? "0",
                );
                return (
                  <li key={c.index} className="flex gap-3 p-3">
                    <div className="h-16 w-16 shrink-0 overflow-hidden rounded-lg bg-muted">
                      {c.product?.images[0] && (
                        <img
                          src={c.product.images[0].url}
                          alt={c.product.title}
                          className="h-full w-full object-cover"
                        />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-2">
                        {c.product ? (
                          <Link
                            to="/product/$handle"
                            params={{ handle: c.product.handle }}
                            className="truncate font-medium hover:underline"
                          >
                            {c.quantity > 1 ? `${c.quantity}× ` : ""}
                            {c.product.title}
                          </Link>
                        ) : (
                          <span className="text-muted-foreground">No longer available</span>
                        )}
                        <span className="shrink-0 text-sm text-muted-foreground">
                          {formatSetMoney(unit * c.quantity, currency)}
                        </span>
                      </div>
                      {c.product && !needsChoice && variant && variant.title !== "Default" && (
                        <p className="text-xs text-muted-foreground">{variant.title}</p>
                      )}
                      {c.product && needsChoice && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {c.product.variants.map((v) => (
                            <button
                              key={v.id}
                              type="button"
                              disabled={!v.availableForSale}
                              onClick={() => setChoices((prev) => ({ ...prev, [c.index]: v.id }))}
                              className={`cursor-pointer rounded-full border px-3 py-1 text-xs font-medium transition-all disabled:cursor-not-allowed disabled:opacity-40 ${
                                choices[c.index] === v.id
                                  ? "border-foreground bg-foreground text-background"
                                  : "border-border hover:border-foreground"
                              }`}
                            >
                              {v.title}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>

          <div className="mt-auto space-y-3 pt-2">
            <Button
              size="lg"
              className="w-full rounded-full py-6 text-base font-semibold"
              onClick={handleAdd}
              disabled={missingChoice || !available}
            >
              {added ? (
                <Check className="mr-2 h-5 w-5" />
              ) : (
                <ShoppingBag className="mr-2 h-5 w-5" />
              )}
              {!available && !missingChoice
                ? "Sold out"
                : missingChoice
                  ? "Choose sizes to continue"
                  : added
                    ? "Added!"
                    : "Add set to cart"}
            </Button>
            <Button
              variant="outline"
              size="lg"
              className="w-full rounded-full py-6 text-base"
              asChild
            >
              <Link to="/sets">See more sets</Link>
            </Button>
          </div>
        </div>
      </div>
    </motion.div>
  );
}
