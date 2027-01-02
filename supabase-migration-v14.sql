-- ════════════════════════════════════════════════════════════════
--  GRIND — Migración v14: visitas de Pase Libre (reporte de Urufitness)
--  Ejecutar UNA vez en Supabase → SQL Editor → New query → Run.
--  Solo agrega. Se puede ejecutar más de una vez.
--
--  · pase_libre_visits: cada check-in del reporte de visitas que manda
--    Urufitness (fecha, nombre, cédula). Reimportar el mismo reporte no
--    duplica: la misma cédula y la misma hora es la misma visita.
--  · app_settings 'prevision': parámetros de la Previsión de ingresos.
-- ════════════════════════════════════════════════════════════════

create table if not exists public.pase_libre_visits (
  id           bigint generated always as identity primary key,
  visited_at   timestamptz not null,
  visit_date   date not null,                 -- día en Montevideo
  ci           text not null,
  name         text,
  center       text,
  origin       text,
  source_file  text,
  imported_at  timestamptz not null default now(),
  unique (ci, visited_at)
);
create index if not exists pase_libre_visits_date_idx on public.pase_libre_visits (visit_date);

alter table public.pase_libre_visits enable row level security;
drop policy if exists pase_libre_visits_admin_all on public.pase_libre_visits;
create policy pase_libre_visits_admin_all on public.pase_libre_visits
  for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
grant select, insert, update, delete on public.pase_libre_visits to authenticated;

insert into public.app_settings (key, value) values
  ('prevision', '{"debit_day": 12, "lag_days": 20, "commission_pct": 6.1, "approval_pct": 90, "uruf_pay_day": 5}'::jsonb)
on conflict (key) do nothing;

select 'ok' as v14;
