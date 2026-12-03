-- ============================================================
-- Usuarios propios de Eventos externos: también el Centro de Control del Arena (3-dic)
-- Thomas: "que todos tengan acceso a arena y externos".
-- Los que están en la lista de Eventos externos (config.gerencia_externos) y hoy son
-- supervisores sin zona pasan a ser cuentas de gerencia, como Gonza y Ana: con el mismo
-- mail y contraseña entran a /externos (con todas las funciones) y a /centro-control.
-- Las cuentas por zona (las compartidas) no se tocan.
-- ============================================================

update public.user_profiles p
   set rol = 'gerencia'
 where p.rol = 'supervisor'
   and p.zona is null
   and p.id::text in (select jsonb_array_elements_text(c.value::jsonb) from public.config c where c.key = 'gerencia_externos');

-- ── CÓMO QUEDÓ: tiene que dar 0 (nadie de la lista sin el Centro de Control) ──
select count(*) as sin_centro_de_control
  from public.user_profiles p
 where p.id::text in (select jsonb_array_elements_text(c.value::jsonb) from public.config c where c.key = 'gerencia_externos')
   and p.rol <> 'gerencia';
