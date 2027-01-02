-- ════════════════════════════════════════════════════════════════
--  GRIND — Migración v13
--  Ejecutar UNA vez en Supabase → SQL Editor → New query → Run.
--  Solo agrega. Se puede ejecutar más de una vez.
--
--  · profiles.gnet_id: ID del mandato en Gnet. Vacío = se usa la CI.
--  · app_settings: configuración compartida (Urufitness, Zeta, "controlado hasta").
--  · control_items: agujeros de la conciliación (créditos del banco sin
--    identificar y deudas) con la nota que escribe el admin.
-- ════════════════════════════════════════════════════════════════

-- 1) ID en Gnet
alter table public.profiles add column if not exists gnet_id text;
comment on column public.profiles.gnet_id is 'ID de servicio del mandato en Gnet. Vacío = la CI. Se carga solo si en Gnet el mandato quedó con otro ID.';

create or replace function public.admin_set_gnet_id(target_id uuid, new_gnet_id text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not (select public.is_admin()) then raise exception 'Unauthorized: solo un admin puede actualizar usuarios.'; end if;
  update public.profiles set gnet_id = nullif(trim(new_gnet_id), ''), updated_at = now() where id = target_id;
  if not found then raise exception 'Usuario no encontrado: %', target_id; end if;
end $$;
revoke all on function public.admin_set_gnet_id(uuid, text) from public, anon;
grant execute on function public.admin_set_gnet_id(uuid, text) to authenticated;

drop function if exists public.get_all_profiles();
create function public.get_all_profiles()
returns table(
  id uuid, name text, ci text, email text, role text, plan text, active boolean, priority boolean,
  one_on_one boolean, pase_libre boolean, plan_start date, created_at timestamptz, updated_at timestamptz,
  contract_start date, payment_method text, contract_end date, sex text, birth_date date,
  contract_finish date, mandate_active boolean, mandate_since date, inactive_at timestamptz, payers text, promo text,
  gnet_id text
)
language sql stable security definer set search_path = public as $$
  select p.id, p.name, p.ci, u.email::text, p.role, p.plan, p.active, p.priority,
         p.one_on_one, p.pase_libre, p.plan_start, p.created_at, p.updated_at,
         p.contract_start, p.payment_method, p.contract_end, p.sex, p.birth_date,
         p.contract_finish, p.mandate_active, p.mandate_since, p.inactive_at, p.payers, p.promo,
         p.gnet_id
  from public.profiles p join auth.users u on u.id = p.id
  where (select public.is_admin()) = true
  order by p.created_at;
$$;
revoke all on function public.get_all_profiles() from public, anon;
grant execute on function public.get_all_profiles() to authenticated;

-- 2) Configuración compartida
create table if not exists public.app_settings (
  key         text primary key,
  value       jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now(),
  updated_by  text
);
alter table public.app_settings enable row level security;
drop policy if exists app_settings_admin_all on public.app_settings;
create policy app_settings_admin_all on public.app_settings
  for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
grant select, insert, update, delete on public.app_settings to authenticated;

insert into public.app_settings (key, value) values
  ('urufitness', '{"price_per_visit": 257, "max_visits": 12, "zeta_client": "", "zeta_article": "PASELIBRE"}'::jsonb),
  ('zeta',       '{"comprobante": 703, "serie": "A", "moneda": 1, "cliente_final": "1"}'::jsonb),
  ('control',    '{"until": null, "note": ""}'::jsonb)
on conflict (key) do nothing;

-- 3) Agujeros de la conciliación
create table if not exists public.control_items (
  id            bigint generated always as identity primary key,
  kind          text not null check (kind in ('banco','deuda')),
  ref_date      date,                 -- banco: fecha del movimiento
  amount        numeric(12,2),
  description   text,                 -- banco: texto del extracto
  profile_id    uuid references public.profiles(id) on delete cascade,   -- deuda
  period        text,                 -- deuda: AAAA-MM
  note          text,                 -- lo que escribe el admin ("es de Pepe, giro dos meses")
  status        text not null default 'Abierto' check (status in ('Abierto','Resuelto')),
  resolved_note text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  updated_by    text
);
create unique index if not exists control_items_banco_uq on public.control_items (ref_date, amount, description) where kind = 'banco';
create unique index if not exists control_items_deuda_uq on public.control_items (profile_id, period) where kind = 'deuda';

alter table public.control_items enable row level security;
drop policy if exists control_items_admin_all on public.control_items;
create policy control_items_admin_all on public.control_items
  for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
grant select, insert, update, delete on public.control_items to authenticated;

select 'ok' as v13, (select count(*) from public.app_settings) as settings;
