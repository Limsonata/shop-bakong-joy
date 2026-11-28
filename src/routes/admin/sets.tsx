import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  ExternalLink,
  Layers,
  Minus,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { AdminShell } from "@/components/admin/AdminShell";
import { MediaField } from "@/components/admin/MediaField";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { getProducts, type Product } from "@/lib/productStore";
import {
  createProductSet,
  deleteProductSet,
  getProductSets,
  priceResolvedSet,
  setCurrency,
  setImages,
  updateProductSet,
  type ResolvedProductSet,
  type SetComponentInput,
} from "@/lib/setStore";
import { discountLabel, formatSetMoney, type SetDiscountType } from "@/lib/setPricing";

export const Route = createFileRoute("/admin/sets")({
  head: () => ({ meta: [{ title: "Sets - Admin" }] }),
  component: SetsAdmin,
});

/** Select value meaning "the customer picks size/colour on the set page". */
const CUSTOMER_CHOOSES = "__customer__";

interface SetForm {
  title: string;
  description: string;
  image: string;
  items: SetComponentInput[];
  discountType: SetDiscountType;
  discountValue: string;
  active: boolean;
}

const EMPTY_FORM: SetForm = {
  title: "",
  description: "",
  image: "",
  items: [],
  discountType: "percent",
  discountValue: "10",
  active: true,
};

function SetsAdmin() {
  const [sets, setSets] = useState<ResolvedProductSet[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<SetForm>(EMPTY_FORM);
  const [productSearch, setProductSearch] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<ResolvedProductSet | null>(null);

  const load = async () => {
    setIsLoading(true);
    try {
      const [setRows, productEdges] = await Promise.all([
        getProductSets({ includeInactive: true }),
        getProducts(),
      ]);
      setSets(setRows);
      setProducts(productEdges.map((e) => e.node));
    } catch (error) {
      console.error(error);
      toast.error(error instanceof Error ? error.message : "Failed to load sets");
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  // Live price preview for the form.
  const preview = useMemo(() => {
    const components = form.items.map((item, index) => ({
      ...item,
      index,
      product: productById.get(item.productId) ?? null,
    }));
    const draft = {
      components,
      discountType: form.discountType,
      discountValue: Number.parseFloat(form.discountValue) || 0,
    };
    const currency = components.find((c) => c.product)?.product?.price.currencyCode ?? "USD";
    // Customer-chosen sizes can have different prices — warn the admin.
    const priceVaries = components.some(
      (c) => !c.variantId && new Set(c.product?.variants.map((v) => v.price.amount) ?? []).size > 1,
    );
    return { pricing: priceResolvedSet(draft), currency, priceVaries };
  }, [form.items, form.discountType, form.discountValue, productById]);

  const searchResults = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    const list = q
      ? products.filter(
          (p) => p.title.toLowerCase().includes(q) || p.productType.toLowerCase().includes(q),
        )
      : products;
    return list.slice(0, 8);
  }, [products, productSearch]);

  const openCreate = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setProductSearch("");
    setDialogOpen(true);
  };

  const openEdit = (set: ResolvedProductSet) => {
    setEditingId(set.id);
    setForm({
      title: set.title,
      description: set.description,
      image: set.images[0] ?? "",
      items: set.items.map((i) => ({ ...i })),
      discountType: set.discountType,
      discountValue: String(set.discountValue),
      active: set.active,
    });
    setProductSearch("");
    setDialogOpen(true);
  };

  const addProduct = (product: Product) => {
    setForm((prev) => ({
      ...prev,
      items: [
        ...prev.items,
        {
          productId: product.id,
          // Single-variant products are fixed; others let the customer choose.
          variantId: product.variants.length === 1 ? product.variants[0].id : null,
          quantity: 1,
        },
      ],
    }));
  };

  const updateItem = (index: number, patch: Partial<SetComponentInput>) =>
    setForm((prev) => ({
      ...prev,
      items: prev.items.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    }));

  const removeItem = (index: number) =>
    setForm((prev) => ({ ...prev, items: prev.items.filter((_, i) => i !== index) }));

  const handleSave = async () => {
    const discountValue = Number.parseFloat(form.discountValue) || 0;
    if (!form.title.trim()) return toast.error("Give the set a name");
    if (form.items.length < 2) return toast.error("Add at least 2 products to the set");
    if (discountValue < 0) return toast.error("Discount cannot be negative");
    if (form.discountType === "percent" && discountValue > 100) {
      return toast.error("Percent discount cannot be more than 100");
    }
    if (form.discountType === "amount" && discountValue > preview.pricing.subtotal) {
      return toast.error("Discount is bigger than the set's normal price");
    }

    setIsSaving(true);
    try {
      const input = {
        title: form.title.trim(),
        description: form.description.trim(),
        images: form.image ? [form.image] : [],
        items: form.items,
        discountType: form.discountType,
        discountValue,
        active: form.active,
      };
      if (editingId) {
        await updateProductSet(editingId, input);
        toast.success("Set updated");
      } else {
        await createProductSet(input);
        toast.success("Set created");
      }
      setDialogOpen(false);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to save set");
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!pendingDelete) return;
    try {
      await deleteProductSet(pendingDelete.id);
      toast.success(`Deleted "${pendingDelete.title}"`);
      setSets((prev) => prev.filter((s) => s.id !== pendingDelete.id));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to delete set");
    } finally {
      setPendingDelete(null);
    }
  };

  return (
    <AdminShell
      title="Sets"
      description="Bundle products together and sell them at a discount."
      actions={
        <>
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={isLoading}>
            <RefreshCw className={`mr-2 h-4 w-4 ${isLoading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <Button size="sm" onClick={openCreate}>
            <Plus className="mr-2 h-4 w-4" />
            New set
          </Button>
        </>
      }
    >
      {isLoading ? (
        <p className="py-16 text-center text-muted-foreground">Loading sets...</p>
      ) : sets.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center py-16 text-center">
            <Layers className="mb-4 h-12 w-12 text-muted-foreground" />
            <p className="text-lg font-medium">No sets yet</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Pick 2 or more products, set a discount, and they show up on the Sets page.
            </p>
            <Button onClick={openCreate} className="mt-6">
              <Plus className="mr-2 h-4 w-4" />
              Create set
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {sets.map((set) => {
            const pricing = priceResolvedSet(set);
            const currency = setCurrency(set);
            const cover = setImages(set)[0];
            const missing = set.components.filter((c) => !c.product).length;
            return (
              <Card key={set.id} className="overflow-hidden">
                <div className="relative aspect-[16/10] bg-muted">
                  {cover ? (
                    <img src={cover.url} alt={set.title} className="h-full w-full object-cover" />
                  ) : (
                    <div className="flex h-full items-center justify-center">
                      <Layers className="h-10 w-10 text-muted-foreground/40" />
                    </div>
                  )}
                  <span
                    className={`absolute top-2 left-2 rounded-full px-2 py-0.5 text-xs ${
                      set.active ? "bg-green-100 text-green-800" : "bg-gray-100 text-gray-700"
                    }`}
                  >
                    {set.active ? "Live" : "Hidden"}
                  </span>
                </div>
                <CardContent className="space-y-3 p-4">
                  <div>
                    <p className="font-semibold">{set.title}</p>
                    <p className="text-xs text-muted-foreground">
                      {set.components
                        .map(
                          (c) =>
                            `${c.quantity > 1 ? `${c.quantity}× ` : ""}${c.product?.title ?? "(removed product)"}`,
                        )
                        .join(" + ")}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-baseline gap-2 text-sm">
                    <span className="font-semibold">{formatSetMoney(pricing.total, currency)}</span>
                    {pricing.discount > 0 && (
                      <>
                        <span className="text-muted-foreground line-through">
                          {formatSetMoney(pricing.subtotal, currency)}
                        </span>
                        <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-900">
                          {discountLabel(set.discountType, set.discountValue, currency)}
                        </span>
                      </>
                    )}
                  </div>
                  {missing > 0 && (
                    <p className="rounded-md bg-red-50 px-2 py-1 text-xs text-red-700">
                      {missing} product(s) in this set were deleted or unpublished. Customers can't
                      buy it until you fix it.
                    </p>
                  )}
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" onClick={() => openEdit(set)}>
                      <Pencil className="mr-1.5 h-3.5 w-3.5" />
                      Edit
                    </Button>
                    {set.active && (
                      <Button variant="ghost" size="sm" asChild>
                        <Link to="/set/$handle" params={{ handle: set.handle }} target="_blank">
                          <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                          View
                        </Link>
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      className="ml-auto text-destructive"
                      onClick={() => setPendingDelete(set)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Create / edit */}
      <Dialog open={dialogOpen} onOpenChange={(open) => !isSaving && setDialogOpen(open)}>
        <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{editingId ? "Edit set" : "New set"}</DialogTitle>
            <DialogDescription>
              Choose the products in this set and how much discount customers get for buying them
              together.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-6 py-2">
            {/* Details */}
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="set-title">
                  Set name <span className="text-red-500">*</span>
                </Label>
                <Input
                  id="set-title"
                  value={form.title}
                  onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))}
                  placeholder="e.g. Summer Linen Set"
                />
              </div>
              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="set-description">Description</Label>
                <Textarea
                  id="set-description"
                  rows={3}
                  value={form.description}
                  onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))}
                  placeholder="What makes this set great..."
                />
              </div>
              <div className="sm:col-span-2">
                <MediaField
                  label="Set photo"
                  value={form.image}
                  onChange={(url) => setForm((p) => ({ ...p, image: url }))}
                  hint="Optional. Without a photo, the shop shows the product photos side by side."
                />
              </div>
            </div>

            {/* Products in the set */}
            <div className="space-y-3">
              <Label>
                Products in this set <span className="text-red-500">*</span>
              </Label>
              {form.items.length === 0 ? (
                <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
                  No products yet. Search below and press + to add.
                </p>
              ) : (
                <ul className="divide-y rounded-lg border">
                  {form.items.map((item, index) => {
                    const product = productById.get(item.productId);
                    const variants = product?.variants ?? [];
                    return (
                      <li
                        key={`${item.productId}-${index}`}
                        className="flex flex-wrap items-center gap-3 p-3"
                      >
                        <div className="h-12 w-12 shrink-0 overflow-hidden rounded-md bg-muted">
                          {product?.images[0] && (
                            <img
                              src={product.images[0].url}
                              alt=""
                              className="h-full w-full object-cover"
                            />
                          )}
                        </div>
                        <div className="min-w-[140px] flex-1">
                          <p className="truncate text-sm font-medium">
                            {product?.title ?? "Removed product"}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {product
                              ? formatSetMoney(
                                  Number.parseFloat(
                                    variants.find((v) => v.id === item.variantId)?.price.amount ??
                                      product.price.amount,
                                  ),
                                  product.price.currencyCode,
                                )
                              : "—"}
                          </p>
                        </div>
                        {variants.length > 1 && (
                          <Select
                            value={item.variantId ?? CUSTOMER_CHOOSES}
                            onValueChange={(value) =>
                              updateItem(index, {
                                variantId: value === CUSTOMER_CHOOSES ? null : value,
                              })
                            }
                          >
                            <SelectTrigger className="h-8 w-[170px] text-xs">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value={CUSTOMER_CHOOSES}>
                                Customer chooses size
                              </SelectItem>
                              {variants.map((v) => (
                                <SelectItem key={v.id} value={v.id}>
                                  {v.title}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        )}
                        <div className="flex items-center gap-1">
                          <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            className="h-8 w-8"
                            onClick={() =>
                              updateItem(index, { quantity: Math.max(item.quantity - 1, 1) })
                            }
                            disabled={item.quantity <= 1}
                            aria-label="Less"
                          >
                            <Minus className="h-3 w-3" />
                          </Button>
                          <span className="w-6 text-center text-sm">{item.quantity}</span>
                          <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            className="h-8 w-8"
                            onClick={() =>
                              updateItem(index, { quantity: Math.min(item.quantity + 1, 99) })
                            }
                            aria-label="More"
                          >
                            <Plus className="h-3 w-3" />
                          </Button>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          onClick={() => removeItem(index)}
                          aria-label="Remove from set"
                        >
                          <X className="h-4 w-4" />
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}

              {/* Product picker */}
              <div className="rounded-lg border bg-muted/30 p-3">
                <div className="relative">
                  <Search className="absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={productSearch}
                    onChange={(e) => setProductSearch(e.target.value)}
                    placeholder="Search your products to add..."
                    className="pl-9"
                  />
                </div>
                <ul className="mt-2 max-h-60 space-y-1 overflow-y-auto">
                  {searchResults.map((product) => {
                    const count = form.items.filter((i) => i.productId === product.id).length;
                    return (
                      <li
                        key={product.id}
                        className="flex items-center gap-3 rounded-md p-1.5 hover:bg-background"
                      >
                        <div className="h-9 w-9 shrink-0 overflow-hidden rounded bg-muted">
                          {product.images[0] && (
                            <img
                              src={product.images[0].url}
                              alt=""
                              className="h-full w-full object-cover"
                            />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm">{product.title}</p>
                          <p className="text-xs text-muted-foreground">
                            {formatSetMoney(
                              Number.parseFloat(product.price.amount),
                              product.price.currencyCode,
                            )}
                            {count > 0 ? ` · in set ×${count}` : ""}
                          </p>
                        </div>
                        <Button
                          type="button"
                          size="icon"
                          variant="outline"
                          className="h-8 w-8"
                          onClick={() => addProduct(product)}
                          aria-label={`Add ${product.title}`}
                        >
                          <Plus className="h-4 w-4" />
                        </Button>
                      </li>
                    );
                  })}
                  {searchResults.length === 0 && (
                    <li className="p-2 text-sm text-muted-foreground">No matching products.</li>
                  )}
                </ul>
              </div>
            </div>

            {/* Discount */}
            <div className="space-y-3">
              <Label>Set discount</Label>
              <div className="flex flex-wrap gap-2">
                <Select
                  value={form.discountType}
                  onValueChange={(value) =>
                    setForm((p) => ({ ...p, discountType: value as SetDiscountType }))
                  }
                >
                  <SelectTrigger className="w-[180px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="percent">Percent off (%)</SelectItem>
                    <SelectItem value="amount">Amount off ({preview.currency})</SelectItem>
                  </SelectContent>
                </Select>
                <Input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  max={form.discountType === "percent" ? 100 : undefined}
                  step={form.discountType === "percent" ? 1 : 0.01}
                  value={form.discountValue}
                  onChange={(e) => setForm((p) => ({ ...p, discountValue: e.target.value }))}
                  className="w-[140px]"
                />
              </div>

              <div className="rounded-lg border p-4 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Normal price (bought separately)</span>
                  <span>{formatSetMoney(preview.pricing.subtotal, preview.currency)}</span>
                </div>
                <div className="flex justify-between text-green-700">
                  <span>Discount</span>
                  <span>− {formatSetMoney(preview.pricing.discount, preview.currency)}</span>
                </div>
                <div className="mt-2 flex justify-between border-t pt-2 text-base font-semibold">
                  <span>Set price</span>
                  <span>{formatSetMoney(preview.pricing.total, preview.currency)}</span>
                </div>
                {preview.priceVaries && (
                  <p className="mt-2 text-xs text-muted-foreground">
                    Some sizes have different prices, so the final set price depends on the
                    customer's pick. The discount is applied the same way.
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center justify-between rounded-lg border p-3">
              <div>
                <p className="text-sm font-medium">Show on website</p>
                <p className="text-xs text-muted-foreground">
                  Turn off to hide the set without deleting it.
                </p>
              </div>
              <Switch
                checked={form.active}
                onCheckedChange={(checked) => setForm((p) => ({ ...p, active: checked }))}
              />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)} disabled={isSaving}>
              Cancel
            </Button>
            <Button onClick={() => void handleSave()} disabled={isSaving}>
              {isSaving ? "Saving..." : editingId ? "Save changes" : "Create set"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={Boolean(pendingDelete)}
        onOpenChange={(open) => !open && setPendingDelete(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete "{pendingDelete?.title}"?</AlertDialogTitle>
            <AlertDialogDescription>
              The set disappears from the website. The products in it and past orders are not
              affected.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handleDelete()}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AdminShell>
  );
}
