-- SET collection: bundles of existing products sold together at a discount.
--
-- items: [{ "productId": uuid, "variantId": text | null, "quantity": int }]
--   variantId = null means the customer picks the size/colour on the set page.
-- The set price = sum(component prices) minus the discount
--   discount_type 'percent' → discount_value % off
--   discount_type 'amount'  → discount_value (shop currency) off
--
-- Orders never store a "set" line: the server expands a set into its products
-- at the discounted unit prices, so stock, POS sync and reports keep working.

create table if not exists public.product_sets (
  id uuid primary key default gen_random_uuid(),
  handle text not null unique,
  title text not null,
  description text not null default '',
  images text[] not null default '{}',
  items jsonb not null default '[]'::jsonb,
  discount_type text not null default 'percent'
    check (discount_type in ('percent', 'amount')),
  discount_value numeric(12, 2) not null default 0
    check (discount_value >= 0),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint product_sets_percent_max
    check (discount_type <> 'percent' or discount_value <= 100)
);

alter table public.product_sets enable row level security;

-- Everyone can read sets; writes go through admin-checked server functions
-- that use the service role, so browsers get no write access at all.
grant select on table public.product_sets to anon, authenticated;
revoke insert, update, delete on table public.product_sets from anon, authenticated;

drop policy if exists product_sets_public_read on public.product_sets;
create policy product_sets_public_read
  on public.product_sets for select
  to anon, authenticated
  using (active or public.is_admin());
