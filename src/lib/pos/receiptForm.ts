/**
 * New stock batch form model: one card per item name (cost and price typed once),
 * with a row per colour / size holding the quantity received. The cards are
 * flattened into one receipt line per variant for record_stock_receipt.
 */
import type { ReceiptLineInput } from "./stockReceipt";
import { stockLeft, type StockItem } from "./types";

/** "__new__" in the item picker = type a new item name. */
export const NEW_PRODUCT = "__new__";

export interface FormVariant {
  key: string;
  /** Existing stock row to restock, or null for a colour / size that does not exist yet. */
  stockItemId: string | null;
  size: string;
  color: string;
  quantity: string;
  /** Units on the shelf now (existing rows only). */
  left: number | null;
}

export interface FormProduct {
  key: string;
  /** Stock group picked from the list, or null for a brand-new item. */
  groupKey: string | null;
  name: string;
  category: string;
  /** Cost per unit, the same for every colour / size of this item. */
  cost: string;
  /** Selling price, used for new items and for new colours / sizes. */
  price: string;
  variants: FormVariant[];
}

/** Existing stock rows that share a name and category (the colours / sizes of one item). */
export interface StockGroup {
  key: string;
  name: string;
  category: string;
  cost: number;
  price: number;
  items: StockItem[];
}

const norm = (value: string) => value.trim().toLowerCase();

export const groupKeyOf = (name: string, category: string) =>
  `${norm(name)}||${norm(category || "Other")}`;

const newKey = (prefix: string) =>
  `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

export function groupStockItems(items: StockItem[]): StockGroup[] {
  const groups = new Map<string, StockGroup>();
  for (const item of items) {
    if (item.archived) continue;
    const key = groupKeyOf(item.name, item.category);
    const group = groups.get(key);
    if (group) {
      group.items.push(item);
    } else {
      groups.set(key, {
        key,
        name: item.name,
        category: item.category,
        cost: item.cost,
        price: item.price,
        items: [item],
      });
    }
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export const newVariant = (): FormVariant => ({
  key: newKey("v"),
  stockItemId: null,
  size: "",
  color: "",
  quantity: "",
  left: null,
});

export const newProduct = (): FormProduct => ({
  key: newKey("p"),
  groupKey: null,
  name: "",
  category: "Other",
  cost: "",
  price: "",
  variants: [newVariant()],
});

/** Fill a card from an existing item: its current cost and price, and one row per colour / size. */
export function productFromGroup(group: StockGroup, key: string): FormProduct {
  return {
    key,
    groupKey: group.key,
    name: group.name,
    category: group.category,
    cost: String(group.cost),
    price: String(group.price),
    variants: group.items.map((item) => ({
      key: newKey("v"),
      stockItemId: item.id,
      size: item.size,
      color: item.color,
      quantity: "",
      left: stockLeft(item),
    })),
  };
}

/** A row counts only when a quantity was typed; blank or 0 means "not in this shipment". */
const isActive = (variant: FormVariant) =>
  variant.quantity.trim() !== "" && Number(variant.quantity) !== 0;

const variantLabel = (variant: FormVariant) =>
  [variant.size.trim(), variant.color.trim()].filter(Boolean).join(" · ") || "no size / colour";

/**
 * Turn the cards into receipt lines, or say what is wrong (in the user's words).
 * `productIndex` tells which card each line came from.
 */
export function buildReceiptLines(
  products: FormProduct[],
  groups: StockGroup[],
): { lines: ReceiptLineInput[]; productIndex: number[]; error?: string } {
  const lines: ReceiptLineInput[] = [];
  const productIndex: number[] = [];
  const fail = (error: string) => ({ lines: [], productIndex: [], error });
  const usedGroups = new Set<string>();

  for (const [index, product] of products.entries()) {
    const active = product.variants.filter(isActive);
    const name = product.name.trim();
    const label = name ? `${name}` : `Item ${index + 1}`;

    if (active.length === 0) {
      if (product.groupKey === null && name) return fail(`${label}: type the quantity received`);
      continue;
    }

    if (product.groupKey === null) {
      if (!name) return fail(`Item ${index + 1}: type the item name`);
      if (groups.some((group) => group.key === groupKeyOf(name, product.category))) {
        return fail(`${label} is already in stock. Pick it from the item list instead.`);
      }
    } else {
      if (usedGroups.has(product.groupKey)) {
        return fail(`${label} is in this shipment twice. Use one card for it.`);
      }
      usedGroups.add(product.groupKey);
    }

    const cost = Number(product.cost);
    if (product.cost.trim() === "" || !Number.isFinite(cost) || cost < 0) {
      return fail(`${label}: enter the cost per unit`);
    }
    const price = Math.max(Number(product.price) || 0, 0);

    const group = groups.find((candidate) => candidate.key === product.groupKey);
    const seen = new Set<string>();
    for (const variant of active) {
      const quantity = Number(variant.quantity);
      if (!Number.isInteger(quantity) || quantity <= 0) {
        return fail(`${label} (${variantLabel(variant)}): quantity must be a whole number`);
      }
      if (variant.stockItemId === null) {
        const id = `${norm(variant.size)}||${norm(variant.color)}`;
        const exists = group?.items.some(
          (item) => `${norm(item.size)}||${norm(item.color)}` === id,
        );
        if (exists) {
          return fail(
            `${label} (${variantLabel(variant)}) already exists. Type its quantity in its own row.`,
          );
        }
        if (seen.has(id)) {
          return fail(`${label} has ${variantLabel(variant)} twice.`);
        }
        seen.add(id);
      }
      lines.push({
        stockItemId: variant.stockItemId,
        quantity,
        unitCost: cost,
        name,
        category: product.category.trim() || "Other",
        size: variant.size.trim(),
        color: variant.color.trim(),
        price,
      });
      productIndex.push(index);
    }
  }
  return { lines, productIndex };
}

/** Forgiving version for the live preview: ignores anything not typed correctly yet. */
export function previewLines(products: FormProduct[]) {
  const rows: { productIndex: number; quantity: number; unitCost: number }[] = [];
  products.forEach((product, productIndexValue) => {
    const unitCost = Math.max(Number(product.cost) || 0, 0);
    for (const variant of product.variants) {
      const quantity = Math.max(Math.floor(Number(variant.quantity)) || 0, 0);
      if (quantity > 0) rows.push({ productIndex: productIndexValue, quantity, unitCost });
    }
  });
  return rows;
}
