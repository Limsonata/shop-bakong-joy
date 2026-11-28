// SET collection data layer: bundles of existing products sold at a discount.
import { supabase } from "./supabase";
import { getSupabaseAccessToken } from "./authToken";
import { getProducts, type Product, type ProductEdge } from "./productStore";
import { priceSet, type SetDiscountType, type SetPricing } from "./setPricing";
import { createAdminSet, deleteAdminSet, updateAdminSet } from "./api/security.functions";

export interface SetComponentInput {
  productId: string;
  /** Fixed variant, or null = the customer picks size/colour on the set page. */
  variantId: string | null;
  quantity: number;
}

export interface ProductSetInput {
  title: string;
  description: string;
  images: string[];
  items: SetComponentInput[];
  discountType: SetDiscountType;
  discountValue: number;
  active: boolean;
}

export interface ProductSet extends ProductSetInput {
  id: string;
  handle: string;
  createdAt: string;
}

export interface ResolvedSetComponent extends SetComponentInput {
  /** Position in the set — used to match the customer's variant choice. */
  index: number;
  /** null when the product was deleted or unpublished. */
  product: Product | null;
}

export interface ResolvedProductSet extends ProductSet {
  components: ResolvedSetComponent[];
}

interface DbProductSet {
  id: string;
  handle: string;
  title: string;
  description: string | null;
  images: string[] | null;
  items: SetComponentInput[] | null;
  discount_type: SetDiscountType;
  discount_value: number | string;
  active: boolean;
  created_at: string;
}

function db() {
  if (!supabase) throw new Error("Supabase is not configured");
  return supabase;
}

export function dbSetToSet(row: DbProductSet): ProductSet {
  return {
    id: row.id,
    handle: row.handle,
    title: row.title,
    description: row.description ?? "",
    images: (row.images ?? []).filter(Boolean),
    items: (row.items ?? []).map((item) => ({
      productId: item.productId,
      variantId: item.variantId ?? null,
      quantity: Math.max(Number(item.quantity) || 1, 1),
    })),
    discountType: row.discount_type === "amount" ? "amount" : "percent",
    discountValue: Number(row.discount_value) || 0,
    active: row.active,
    createdAt: row.created_at,
  };
}

async function resolveSets(
  sets: ProductSet[],
  onlyPublished: boolean,
): Promise<ResolvedProductSet[]> {
  const ids = [...new Set(sets.flatMap((s) => s.items.map((i) => i.productId)))];
  const products = new Map<string, Product>();
  if (ids.length > 0) {
    const edges = await getProducts({ onlyPublished });
    for (const { node } of edges) if (ids.includes(node.id)) products.set(node.id, node);
  }
  return sets.map((set) => ({
    ...set,
    components: set.items.map((item, index) => ({
      ...item,
      index,
      product: products.get(item.productId) ?? null,
    })),
  }));
}

/** Storefront: active sets only. Admin: pass `includeInactive`. */
export async function getProductSets(options?: {
  includeInactive?: boolean;
}): Promise<ResolvedProductSet[]> {
  let q = db().from("product_sets").select("*").order("created_at", { ascending: false });
  if (!options?.includeInactive) q = q.eq("active", true);
  const { data, error } = await q;
  if (error) throw new Error(`Failed to load sets: ${error.message}`);
  const sets = (data ?? []).map((row) => dbSetToSet(row as DbProductSet));
  return resolveSets(sets, !options?.includeInactive);
}

export async function getProductSetByHandle(handle: string): Promise<ResolvedProductSet | null> {
  const { data, error } = await db()
    .from("product_sets")
    .select("*")
    .eq("handle", handle)
    .eq("active", true)
    .maybeSingle();
  if (error || !data) return null;
  const [set] = await resolveSets([dbSetToSet(data as DbProductSet)], true);
  return set ?? null;
}

// ---------- Pricing helpers ----------

type Variant = Product["variants"][number];

/** The variant a component uses: the fixed one, the customer's pick, or the first available. */
export function componentVariant(
  component: ResolvedSetComponent,
  chosenVariantId?: string | null,
): Variant | null {
  const variants = component.product?.variants ?? [];
  const wanted = component.variantId ?? chosenVariantId;
  if (wanted) return variants.find((v) => v.id === wanted) ?? null;
  return variants.find((v) => v.availableForSale) ?? variants[0] ?? null;
}

/** True when the customer has to pick a size/colour for this component. */
export function componentNeedsChoice(component: ResolvedSetComponent): boolean {
  return !component.variantId && (component.product?.variants.length ?? 0) > 1;
}

export function isSetAvailable(set: ResolvedProductSet, choices: Record<number, string> = {}) {
  return (
    set.components.length > 0 &&
    set.components.every((c) => {
      if (!c.product) return false;
      const variant = componentVariant(c, choices[c.index]);
      return Boolean(variant?.availableForSale);
    })
  );
}

export function priceResolvedSet(
  set: Pick<ResolvedProductSet, "components" | "discountType" | "discountValue">,
  choices: Record<number, string> = {},
): SetPricing {
  return priceSet(
    set.components.map((c) => {
      const variant = componentVariant(c, choices[c.index]);
      return {
        unitPrice: Number.parseFloat(variant?.price.amount ?? c.product?.price.amount ?? "0") || 0,
        quantity: c.quantity,
      };
    }),
    set.discountType,
    set.discountValue,
  );
}

export function setCurrency(set: ResolvedProductSet): string {
  return set.components.find((c) => c.product)?.product?.price.currencyCode ?? "USD";
}

/** Set photos, falling back to the first photo of each product inside it. */
export function setImages(set: ResolvedProductSet): Array<{ url: string; altText: string | null }> {
  if (set.images.length > 0) return set.images.map((url) => ({ url, altText: set.title }));
  return set.components
    .map((c) => c.product?.images[0])
    .filter((img): img is { url: string; altText: string | null } => Boolean(img));
}

/** Shape a set like a product so the cart drawer and checkout can show it. */
export function setToProductEdge(set: ResolvedProductSet, total: number): ProductEdge {
  const price = { amount: total.toFixed(2), currencyCode: setCurrency(set) };
  return {
    node: {
      id: set.id,
      title: set.title,
      description: set.description,
      handle: set.handle,
      productType: "Set",
      price,
      images: setImages(set),
      variants: [],
      collections: [],
    },
  };
}

// ---------- Admin mutations ----------

export async function createProductSet(input: ProductSetInput): Promise<ProductSet> {
  const accessToken = await getSupabaseAccessToken();
  const data = await createAdminSet({ data: { accessToken, input } });
  return dbSetToSet(data as unknown as DbProductSet);
}

export async function updateProductSet(id: string, input: ProductSetInput): Promise<ProductSet> {
  const accessToken = await getSupabaseAccessToken();
  const data = await updateAdminSet({ data: { accessToken, id, input } });
  return dbSetToSet(data as unknown as DbProductSet);
}

export async function deleteProductSet(id: string): Promise<void> {
  const accessToken = await getSupabaseAccessToken();
  await deleteAdminSet({ data: { accessToken, id } });
}
