-- La gente de los turnos de Acreditaciones, en su puesto de Acreditaciones (4-dic-2026, reclamo de Martu: «tengo 11
-- supervisores y necesito 2: los de los turnos de acreditaciones se suman como convocados en la pestaña de supervisor»).
-- La grilla de Turnos tomaba el primer puesto del evento (Supervisor) y ahí caían los que se asignaban a un turno. El panel
-- ya no lo hace; esto arregla lo que quedó cargado en los eventos de Externos de ayer en adelante.
-- Se puede correr más de una vez. Va después de partes-externos.sql.

-- PARTE 1
-- 1) Los puestos que dicen operador o acreditación son de Acreditaciones.
update public.puestos pu
set parte = 'acreditaciones'
from public.convocatorias c
where c.id = pu.conv_id and c.area ilike 'ext%'
  and pu.nombre ~* '(acredit|operador)'
  and coalesce(pu.parte, '') <> 'acreditaciones'
  and exists (select 1 from unnest(string_to_array(coalesce(c.fecha, ''), ',')) f
              where trim(f) >= to_char(now() - interval '1 day', 'YYYY-MM-DD'));

-- 2) Los turnos de la grilla que apuntaban a un puesto de Servicios pasan al de Acreditaciones del evento
--    (si hay más de uno, el que dice operador).
with acr as (
  select distinct on (pu.conv_id) pu.conv_id, pu.id
  from public.puestos pu
  where pu.parte = 'acreditaciones'
  order by pu.conv_id, (pu.nombre ~* 'operador') desc, pu.nombre
)
update public.convocatorias c
set turnos = (select jsonb_agg(case when coalesce(x.t->>'nombre', '') <> ''
                                     and coalesce(x.t->>'puestoId', '') not in (select p.id::text from public.puestos p where p.conv_id = c.id and p.parte = 'acreditaciones')
                                    then jsonb_set(x.t, '{puestoId}', to_jsonb(acr.id::text)) else x.t end order by x.o)
              from jsonb_array_elements(c.turnos) with ordinality as x(t, o))
from acr
where acr.conv_id = c.id and c.area ilike 'ext%'
  and exists (select 1 from unnest(string_to_array(coalesce(c.fecha, ''), ',')) f
              where trim(f) >= to_char(now() - interval '1 day', 'YYYY-MM-DD'))
  and exists (select 1 from jsonb_array_elements(coalesce(c.turnos, '[]'::jsonb)) t
              where coalesce(t->>'nombre', '') <> ''
                and coalesce(t->>'puestoId', '') not in (select p.id::text from public.puestos p where p.conv_id = c.id and p.parte = 'acreditaciones'));

-- 3) Los que están en un puesto de Servicios (Supervisor) por tener un turno de la grilla (aunque hayan dicho que no a
--    ese turno: entraron por la grilla), al puesto de Acreditaciones.
with acr as (
  select distinct on (pu.conv_id) pu.conv_id, pu.id
  from public.puestos pu
  where pu.parte = 'acreditaciones'
  order by pu.conv_id, (pu.nombre ~* 'operador') desc, pu.nombre
)
update public.postulaciones po
set puesto_id = acr.id
from public.puestos ps, public.convocatorias c, acr
where ps.id = po.puesto_id and c.id = po.conv_id and acr.conv_id = po.conv_id
  and c.area ilike 'ext%' and ps.parte = 'servicios'
  and exists (select 1 from unnest(string_to_array(coalesce(c.fecha, ''), ',')) f
              where trim(f) >= to_char(now() - interval '1 day', 'YYYY-MM-DD'))
  and exists (select 1 from jsonb_each_text(coalesce(po.asignaciones, '{}'::jsonb)) a
              join jsonb_array_elements(coalesce(c.turnos, '[]'::jsonb)) t on t->>'id' = a.key
              where coalesce(t->>'nombre', '') <> '');

-- PARTE 2
-- 4) Para revisar: cada puesto de los eventos de Externos de ayer en adelante, su parte, sus días y cuántas personas tiene.
select c.nombre as evento, pu.nombre as puesto, pu.parte, coalesce(pu.fechas, 'todos los días') as dias,
       count(po.id) filter (where coalesce(po.estado, '') <> 'rechazado') as personas
from public.puestos pu
join public.convocatorias c on c.id = pu.conv_id
left join public.postulaciones po on po.puesto_id = pu.id
where c.area ilike 'ext%'
  and exists (select 1 from unnest(string_to_array(coalesce(c.fecha, ''), ',')) f
              where trim(f) >= to_char(now() - interval '1 day', 'YYYY-MM-DD'))
group by c.nombre, pu.nombre, pu.parte, pu.fechas
order by c.nombre, pu.parte, pu.nombre;
