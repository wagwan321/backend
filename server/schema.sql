-- Every table that belongs to a shop carries shop_id and is locked to that shop by row-level security.
-- The app works as the role "app", which can only see the shop set for the current transaction.
create table if not exists shops (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  type text not null,
  features jsonb not null,
  rate numeric(14,2) not null default 89500,        -- lira for one dollar
  lbp_step int not null default 5000,               -- lira totals are rounded to this
  vat_bps int not null default 0,                   -- 1100 = 11%; 0 = not registered
  discount_alert_bps int not null default 2000,     -- tell the owner about discounts above this
  tz text not null default 'Asia/Beirut',
  next_device int not null default 1,
  created_at timestamptz not null default now()
);
alter table shops add column if not exists version bigint not null default 0; -- goes up with every change, so screens know when to reload
do $$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'shops' and column_name = 'sample') then
    alter table shops add column sample boolean not null default false;  -- an invented shop for showing the app
    if to_regclass('public.users') is not null then
      update shops set sample = true where id in (select shop_id from users where login like 'sample-%@demo%');
    end if;
  end if;
end $$;
create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references shops,
  name text not null,
  login text not null unique,
  pass_hash text not null,
  role text not null check (role in ('owner','manager','cashier')),
  active boolean not null default true
);
create table if not exists sessions (
  token_hash text primary key,
  shop_id uuid not null references shops,
  user_id uuid not null references users on delete cascade,
  expires_at timestamptz not null
);
create table if not exists login_misses (          -- slows down password guessing
  login text primary key,
  n int not null,
  until timestamptz not null
);
-- Envision's own side. Shops cannot see any of this: the role "app" gets no rights on these tables.
create table if not exists admins (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  login text not null unique,
  pass_hash text not null,
  active boolean not null default true
);
create table if not exists admin_sessions (
  token_hash text primary key,
  admin_id uuid not null references admins on delete cascade,
  expires_at timestamptz not null
);
create table if not exists password_links (        -- lets one person choose a password, once
  token_hash text primary key,
  user_id uuid references users on delete cascade,
  admin_id uuid references admins on delete cascade,
  expires_at timestamptz not null,
  check (num_nonnulls(user_id, admin_id) = 1)
);
create table if not exists clients (               -- what Envision agreed with each shop
  shop_id uuid primary key references shops,
  phone text not null default '',
  price int not null default 3900,                 -- US cents a month
  paid_until date,
  paused boolean not null default false,
  note text not null default ''
);
create table if not exists client_payments (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references shops,
  amount int not null check (amount > 0),
  paid_on date not null,
  covers_until date not null,
  admin text not null,
  at timestamptz not null default now()
);
create table if not exists admin_log (
  id bigint generated always as identity primary key,
  admin text not null,
  shop_id uuid references shops,
  what text not null,
  at timestamptz not null default now()
);
create table if not exists branches (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references shops,
  name text not null,
  created_at timestamptz not null default now()
);
create table if not exists devices (
  id uuid primary key,
  shop_id uuid not null references shops,
  branch_id uuid not null references branches,
  code text not null,
  last_seen timestamptz not null default now(),
  unique (shop_id, code)
);
create table if not exists products (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references shops,
  name text not null,
  category text not null default '',
  unit text not null default 'piece',
  serials boolean not null default false,
  options jsonb not null default '[]',              -- ["Size","Colour"]
  vat_exempt boolean not null default false,
  archived boolean not null default false,
  created_at timestamptz not null default now()
);
create table if not exists variants (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references shops,
  product_id uuid not null references products,
  label text not null default '',                   -- "M / Black"; empty for simple products
  sku text not null default '',
  barcode text,
  price int not null check (price >= 0),
  avg_cost numeric(16,4) not null default 0,        -- cents for one unit
  reorder_level numeric(14,3),
  archived boolean not null default false,
  position int not null default 0
);
create unique index if not exists variants_barcode on variants (shop_id, barcode) where barcode is not null and not archived;
create index if not exists variants_product on variants (product_id);
create table if not exists packs (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references shops,
  variant_id uuid not null references variants,
  name text not null,
  qty numeric(14,3) not null check (qty > 0),
  barcode text,
  price int not null check (price >= 0)
);
create unique index if not exists packs_barcode on packs (shop_id, barcode) where barcode is not null;
create table if not exists stock_levels (
  shop_id uuid not null references shops,
  branch_id uuid not null references branches,
  variant_id uuid not null references variants,
  qty numeric(14,3) not null default 0,
  primary key (branch_id, variant_id)
);
-- The history behind every quantity. Rows are only ever added.
create table if not exists stock_moves (
  id bigint generated always as identity primary key,
  shop_id uuid not null references shops,
  branch_id uuid not null references branches,
  variant_id uuid not null references variants,
  qty numeric(14,3) not null,
  kind text not null check (kind in ('opening','delivery','sale','return','transfer_out','transfer_in','count','adjust')),
  ref uuid,
  unit_cost numeric(16,4) not null default 0,
  user_id uuid references users,
  note text not null default '',
  at timestamptz not null default now()
);
create index if not exists moves_variant on stock_moves (variant_id, id desc);
create table if not exists serials (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references shops,
  variant_id uuid not null references variants,
  branch_id uuid not null references branches,
  serial text not null,
  status text not null default 'in_stock' check (status in ('in_stock','sold','removed')),
  sale_id uuid,
  unique (shop_id, variant_id, serial)
);
create table if not exists suppliers (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references shops,
  name text not null,
  phone text not null default '',
  unique (shop_id, name)
);
create table if not exists deliveries (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references shops,
  branch_id uuid not null references branches,
  supplier_id uuid references suppliers,
  reference text not null default '',
  total int not null,
  user_id uuid references users,
  at timestamptz not null default now()
);
create table if not exists customers (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references shops,
  name text not null,
  phone text not null default '',
  created_at timestamptz not null default now()
);
create table if not exists shifts (
  id uuid primary key,
  shop_id uuid not null references shops,
  branch_id uuid not null references branches,
  device_id uuid not null references devices,
  user_id uuid not null references users,
  opened_at timestamptz not null,
  open_usd int not null,
  open_lbp bigint not null,
  closed_at timestamptz,
  count_usd int, count_lbp bigint,
  expected_usd int, expected_lbp bigint
);
create table if not exists sales (
  id uuid primary key,
  shop_id uuid not null references shops,
  branch_id uuid not null references branches,
  device_id uuid references devices,
  shift_id uuid references shifts,
  user_id uuid not null references users,
  customer_id uuid references customers,
  original_id uuid references sales,                -- set on returns; their amounts are negative
  receipt_no text not null,
  gross int not null, discount int not null, total int not null, vat int not null, cogs int not null,
  rate numeric(14,2) not null,
  sold_at timestamptz not null,
  synced_at timestamptz not null default now(),
  unique (shop_id, receipt_no)
);
create index if not exists sales_day on sales (shop_id, sold_at desc);
create table if not exists sale_lines (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references shops,
  sale_id uuid not null references sales,
  original_line_id uuid references sale_lines,
  variant_id uuid not null references variants,
  name text not null, pack text not null default '',
  count numeric(14,3) not null,                     -- how many the customer bought (boxes or pieces)
  qty numeric(14,3) not null,                       -- what left the stock, in base units
  unit_price int not null,
  discount int not null, total int not null, vat int not null, cogs int not null,
  serials text[] not null default '{}',
  position int not null default 0
);
create index if not exists lines_sale on sale_lines (sale_id);
-- All money in and out: sale payments, change, returns, customers paying their balance, cash taken from the drawer.
create table if not exists payments (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references shops,
  sale_id uuid references sales,
  shift_id uuid references shifts,
  customer_id uuid references customers,
  kind text not null check (kind in ('sale','refund','account','drawer')),
  method text not null check (method in ('cash','card','credit')),
  currency text not null check (currency in ('USD','LBP')),
  amount bigint not null,
  cents int not null,                               -- the same amount in dollars at the rate of the moment
  note text not null default '',
  user_id uuid references users,
  at timestamptz not null default now()
);
create index if not exists payments_shift on payments (shift_id);
create index if not exists payments_customer on payments (customer_id);
create table if not exists counts (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references shops,
  branch_id uuid not null references branches,
  user_id uuid references users,
  lines jsonb not null,
  diff_value int not null,
  at timestamptz not null default now()
);
create table if not exists alerts (
  id bigint generated always as identity primary key,
  shop_id uuid not null references shops,
  branch_id uuid references branches,
  kind text not null,
  data jsonb not null default '{}',
  ref uuid,
  at timestamptz not null default now(),
  seen boolean not null default false
);
create table if not exists till_events (            -- what each till has sent, so a retry never counts twice
  id uuid primary key,
  shop_id uuid not null references shops,
  device_id uuid not null,
  type text not null,
  payload jsonb not null,
  error text,
  at timestamptz not null default now()
);

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'app') then create role app nologin; end if;
  execute format('grant app to %I', current_user);  -- hosted databases do not run as a superuser
end $$;
grant usage on schema public to app;

do $$ declare t text; begin
  foreach t in array array['branches','devices','products','variants','packs','stock_levels','stock_moves','serials','suppliers',
    'deliveries','customers','shifts','sales','sale_lines','payments','counts','alerts','till_events','users'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists own_shop on %I', t);
    execute format('create policy own_shop on %I to app using (shop_id = current_setting(''app.shop'')::uuid) with check (shop_id = current_setting(''app.shop'')::uuid)', t);
    execute format('alter table %I alter column shop_id set default nullif(current_setting(''app.shop'', true), '''')::uuid', t);
    execute format('grant select, insert on %I to app', t);
  end loop;
  -- History tables (sales, lines, payments, stock moves) get no update or delete at all.
  foreach t in array array['branches','devices','products','variants','packs','stock_levels','serials','suppliers','customers','shifts','alerts','till_events','users'] loop
    execute format('grant update on %I to app', t);
  end loop;
  grant delete on packs to app;
end $$;
alter table shops enable row level security;
-- Some hosts (Supabase) put a public web API in front of every table. With no policy, these stay closed to it.
alter table sessions enable row level security;
alter table login_misses enable row level security;
alter table admins enable row level security;
alter table admin_sessions enable row level security;
alter table password_links enable row level security;
alter table clients enable row level security;
alter table client_payments enable row level security;
alter table admin_log enable row level security;
drop policy if exists own_shop on shops;
create policy own_shop on shops to app using (id = current_setting('app.shop')::uuid);
grant select, update on shops to app;
