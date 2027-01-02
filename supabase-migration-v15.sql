-- ════════════════════════════════════════════════════════════════
--  GRIND — Migración v15: Plan Verano en cuotas por débito automático
--  Ejecutar UNA vez en Supabase → SQL Editor → New query → Run.
--  Se puede ejecutar más de una vez.
--
--  · plan_promos.debit_installments: 0 = se paga junto; N = Gnet lo cobra
--    en N cuotas, una en el lote de cada mes.
--  · "Plan Verano" pasa a llamarse "Plan Verano 1 cuota" (mismo código, los
--    socios que ya lo tienen no cambian).
--  · Nuevo "Plan Verano Débito 3 cuotas" (código VeranoDeb): $ 6.400 en
--    3 débitos de $ 2.133,33 / 2.133,33 / 2.133,34.
-- ════════════════════════════════════════════════════════════════

alter table public.plan_promos add column if not exists debit_installments int not null default 0
  check (debit_installments between 0 and 24);

update public.plan_promos set name = 'Plan Verano 1 cuota', updated_at = now()
 where code = 'Verano' and name = 'Plan Verano';

insert into public.plan_promos (code, name, months, price, sale_from, sale_to, new_members_only, max_installments, debit_installments, zeta_article, note)
values ('VeranoDeb', 'Plan Verano Débito 3 cuotas', 3, 6400, '2026-12-01', '2026-12-31', true, 1, 3, 'CUOTA-VERANO',
        '3 meses al precio de 2, cobrado por débito automático en 3 cuotas (una por mes).')
on conflict (code) do nothing;

select code, name, months, price, max_installments, debit_installments from public.plan_promos order by id;
