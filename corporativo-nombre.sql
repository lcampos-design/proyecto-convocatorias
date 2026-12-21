-- ── CORPORATIVO: PARA MARCAR UN PRESENTE DICE QUIÉN ES (21-dic-2026) ──
-- Supabase → SQL Editor → pegar todo → Run. Se puede correr más de una vez. No cambia nada de lo ya cargado.
--
-- El 20-dic, en Boca, se sacaron presentes con la cuenta Corporativo y el historial sólo pudo decir «Corporativo»:
-- esa cuenta entra a la app sin nombre (13-nov: «lo usaríamos todos para chusmear») y no tenía dónde ponerlo.
-- Desde ahora la app le pide nombre y apellido la primera vez que marca o saca un presente en un evento (una vez
-- por celular, por evento y por día); entrar y mirar sigue sin nombre.
--
-- Qué hace este SQL:
-- 1) Con la cuenta Corporativo (la del Arena y la de Externos), lo que se carga se firma con el nombre que puso ESE
--    celular en ese evento en las últimas 24 horas (lo mismo que dura en la app); si ese celular no puso nombre,
--    queda «Corporativo», como hasta hoy. Nunca con el nombre de otra persona que use la misma cuenta: la regla
--    de las demás cuentas («si este celular no tiene nombre, el último que entró») acá firmaría lo de uno con el
--    nombre de otro, porque en Corporativo lo normal es no tener nombre.
--    Las demás cuentas (zonas, Coordinador, encargados y supervisores de Externos) quedan exactamente igual.
-- 2) Le avisa a la app que ya puede pedir el nombre (sup_nombre_al_marcar). Sin este SQL la app no lo pide y todo
--    sigue como antes. El aviso mira que la regla del punto 1 siga puesta: si algún día se vuelve a correr un SQL
--    anterior que redefine quién firma (quien-por-sesion.sql, cuentas-externos.sql, cuentas-coordinador-corporativo.sql
--    o cuentas-zona.sql), la app deja sola de pedir el nombre hasta que se corra éste otra vez.

-- ── 1) EL NOMBRE QUE FIRMA ──
create or replace function public.supervisor_del_dia(p_cuenta uuid, p_conv uuid)
returns text language sql stable security definer set search_path = public as $$
  select coalesce(
    (select t.nombre || ' ' || t.apellido || ' (' || public.zona_nombre(up.zona) || ')'
       from public.supervisor_turnos t where t.cuenta = p_cuenta and t.conv_id = p_conv
        and (up.zona not in ('corporativo', 'corporativo_externos')
             or (t.sesion is not null and t.sesion = (auth.jwt() ->> 'session_id') and t.created_at > now() - interval '24 hours'))
      order by (t.sesion is not null and t.sesion = (auth.jwt() ->> 'session_id')) desc, t.created_at desc limit 1),
    case when up.zona in ('coordinador', 'corporativo') or public.zona_externos(up.zona) then public.zona_nombre(up.zona)
         else 'Supervisor ' || public.zona_nombre(up.zona) end)
  from public.user_profiles up where up.id = p_cuenta and up.zona is not null;
$$;
revoke execute on function public.supervisor_del_dia(uuid, uuid) from public, anon, authenticated;

-- ── 2) EL AVISO PARA LA APP: true sólo mientras la regla de arriba esté puesta ──
create or replace function public.sup_nombre_al_marcar()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(pg_get_functiondef('public.supervisor_del_dia(uuid, uuid)'::regprocedure) like '%24 hours%', false)
$$;
revoke execute on function public.sup_nombre_al_marcar() from public, anon;
grant  execute on function public.sup_nombre_al_marcar() to authenticated;

notify pgrst, 'reload schema';

-- ── CÓMO QUEDÓ ── tiene que dar: true · true · un número mayor que 0
-- (el número: los nombres que guardaron su celular en los últimos 14 días; si da 0, avisar antes de usarlo).
select pg_get_functiondef('public.supervisor_del_dia(uuid, uuid)'::regprocedure) like '%24 hours%' as corporativo_firma_por_celular,
       public.sup_nombre_al_marcar() as la_app_pide_el_nombre,
       (select count(*) from public.supervisor_turnos where sesion is not null and created_at > now() - interval '14 days') as nombres_con_celular_14_dias;
