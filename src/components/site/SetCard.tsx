import { Link } from "@tanstack/react-router";
import { motion } from "framer-motion";
import { Layers } from "lucide-react";
import {
  isSetAvailable,
  priceResolvedSet,
  setCurrency,
  setImages,
  type ResolvedProductSet,
} from "@/lib/setStore";
import { discountLabel, formatSetMoney } from "@/lib/setPricing";

/** Storefront card for a SET — same editorial frame as ProductCard. */
export function SetCard({ set }: { set: ResolvedProductSet }) {
  const pricing = priceResolvedSet(set);
  const currency = setCurrency(set);
  const images = setImages(set);
  const available = isSetAvailable(set);
  const label = discountLabel(set.discountType, set.discountValue, currency);

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5 }}
      className="group"
    >
      <Link to="/set/$handle" params={{ handle: set.handle }} className="block">
        <div className="relative aspect-[4/5] overflow-hidden bg-muted">
          {set.images.length > 0 || images.length === 1 ? (
            <img
              src={images[0]?.url}
              alt={set.title}
              loading="lazy"
              className="h-full w-full object-cover transition-transform duration-700 ease-out group-hover:scale-[1.02]"
            />
          ) : images.length > 1 ? (
            // No set photo yet: show the products side by side.
            <div className="grid h-full w-full grid-cols-2 gap-px">
              {images.slice(0, 4).map((img, i) => (
                <img
                  key={`${i}-${img.url}`}
                  src={img.url}
                  alt=""
                  loading="lazy"
                  className={`h-full w-full object-cover ${
                    images.length === 3 && i === 0 ? "row-span-2" : ""
                  } ${images.length === 2 ? "row-span-2" : ""}`}
                />
              ))}
            </div>
          ) : (
            <div className="flex h-full w-full items-center justify-center">
              <Layers className="h-10 w-10 text-muted-foreground/40" />
            </div>
          )}

          {label && (
            <span className="absolute top-3 left-3 bg-neutral-900 px-2.5 py-1 text-[11px] uppercase tracking-[0.15em] text-white">
              {label}
            </span>
          )}
          {!available && (
            <span className="absolute top-3 right-3 bg-white/90 px-2.5 py-1 text-[11px] uppercase tracking-[0.15em]">
              Sold out
            </span>
          )}
        </div>

        <div className="mt-4 flex items-baseline justify-between gap-4">
          <div className="min-w-0">
            <h3 className="font-serif text-[15px] leading-snug">{set.title}</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {set.components.reduce((n, c) => n + c.quantity, 0)} pieces
            </p>
          </div>
          <div className="text-right whitespace-nowrap">
            <span className="text-[13px] font-medium">
              {formatSetMoney(pricing.total, currency)}
            </span>
            {pricing.discount > 0 && (
              <span className="ml-2 text-[12px] text-muted-foreground line-through">
                {formatSetMoney(pricing.subtotal, currency)}
              </span>
            )}
          </div>
        </div>
      </Link>
    </motion.div>
  );
}
