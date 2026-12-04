-- Las dos partes de un evento de Externos (4-dic-2026): Acreditaciones y Servicios.
-- Cada puesto: su parte, sus días (los de Servicios son los del show; Acreditaciones dura más: armado y desarme)
-- y los datos de su mail de confirmación (lugar, forma de pago, vianda, vestimenta, link de WhatsApp).
-- Se puede correr más de una vez.

-- 1) Las columnas del puesto
alter table public.puestos add column if not exists parte text;
alter table public.puestos add column if not exists fechas text;
alter table public.puestos add column if not exists datos_mail jsonb;
alter table public.puestos drop constraint if exists puestos_parte_valida;
alter table public.puestos add constraint puestos_parte_valida check (parte is null or parte in ('acreditaciones', 'servicios'));

-- 2) Los puestos de Externos que ya están: los de operador o acreditación, los de la grilla de Turnos o los que tienen
--    gente asignada a turnos de la grilla, a Acreditaciones;
--    los demás (supervisores, hidratación, boletería…), a Servicios. Después se cambia en el lápiz de cada puesto.
update public.puestos pu
set parte = case
  when pu.nombre ~* '(acredit|operador)' then 'acreditaciones'
  when exists (select 1 from public.convocatorias c, jsonb_array_elements(coalesce(c.turnos::jsonb, '[]'::jsonb)) t
               where c.id = pu.conv_id and coalesce(t->>'nombre', '') <> '' and t->>'puestoId' = pu.id::text) then 'acreditaciones'
  when exists (select 1 from public.postulaciones po, public.convocatorias c, jsonb_array_elements(coalesce(c.turnos::jsonb, '[]'::jsonb)) t
               where po.puesto_id = pu.id and c.id = pu.conv_id and coalesce(t->>'nombre', '') <> ''
                 and coalesce(po.asignaciones, '{}'::jsonb) ? (t->>'id')) then 'acreditaciones'
  else 'servicios' end
where pu.parte is null
  and pu.conv_id in (select id from public.convocatorias where area ilike 'ext%');

-- 3) Pasar lista en la app: también la parte y los días del puesto de cada uno
create or replace function public.sup_lista(p_conv_id uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  select case
    when not exists (select 1 from public.supervisor_convocatorias
                     where supervisor_id = auth.uid() and conv_id = p_conv_id) then '[]'::jsonb
    else coalesce((
      select jsonb_agg(jsonb_build_object(
        'post_id', po.id,
        'persona_id', po.persona_id,
        'nombre', coalesce(pe.nombre, po.nombre),
        'puesto_id', po.puesto_id,
        'puesto', pu.nombre,
        'parte', pu.parte,
        'puesto_fechas', pu.fechas,
        'puesto_horario', pu.horario,
        'estado', po.estado,
        'presentes', coalesce(po.presentes, '{}'::jsonb),
        'asignaciones', coalesce(po.asignaciones, '{}'::jsonb)
      ) order by pu.nombre, coalesce(pe.nombre, po.nombre))
      from public.postulaciones po
      left join public.personas pe on pe.id = po.persona_id
      left join public.puestos  pu on pu.id = po.puesto_id
      where po.conv_id = p_conv_id and coalesce(po.estado, '') <> 'rechazado'
    ), '[]'::jsonb)
  end;
$$;
grant  execute on function public.sup_lista(uuid) to authenticated;
revoke execute on function public.sup_lista(uuid) from anon, public;

-- 4) Para revisar: los puestos de los eventos de Externos de ayer en adelante, con su parte
select c.nombre as evento, pu.nombre as puesto, pu.parte
from public.puestos pu
join public.convocatorias c on c.id = pu.conv_id
where c.area ilike 'ext%'
  and exists (select 1 from unnest(string_to_array(coalesce(c.fecha, ''), ',')) f
              where trim(f) >= to_char(now() - interval '1 day', 'YYYY-MM-DD'))
order by c.nombre, pu.parte, pu.nombre;
