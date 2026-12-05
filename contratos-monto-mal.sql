-- Contratos que salieron con el monto mal leído (5-dic-2026, Pop Fest: «$75,000» se leía como 75 y el contrato decía
-- «setenta y cinco ($75,00)»). El servidor ya lo lee bien (commit bb01571).

-- PARTE 1 (sólo mira, no cambia nada)
-- A) Los montos cargados en Pop Fest: los de cada puesto y los de los turnos de la grilla.
select 'puesto' as que, pu.nombre, pu.remuneracion as monto
from public.puestos pu join public.convocatorias c on c.id = pu.conv_id
where c.area ilike 'ext%' and c.nombre ilike '%pop%fest%@%'
union all
select distinct 'turno', t->>'nombre', t->>'monto'
from public.convocatorias c, jsonb_array_elements(coalesce(c.turnos, '[]'::jsonb)) t
where c.area ilike 'ext%' and c.nombre ilike '%pop%fest%@%' and coalesce(t->>'nombre', '') <> ''
order by 1, 2;

-- B) Los contratos de diciembre que salieron por menos de $1.000.
select v.nombre as evento, k.fecha_show, k.nombre, k.puesto, k.monto_numero, k.estado
from public.contratos k join public.convocatorias v on v.id = k.conv_id
where k.estado <> 'anulado' and k.fecha_show >= '2026-12-01'
  and coalesce(nullif(replace(replace(k.monto_numero, '.', ''), ',', '.'), ''), '0')::numeric < 1000
order by v.nombre, k.fecha_show, k.nombre;

-- PARTE 2 (anula los que no firmaron; con el monto bien cargado, la revisión automática les manda el nuevo)
with an as (
  update public.contratos k
  set estado = 'anulado', anulado_at = now(), vence_el = now(),
      anulado_motivo = 'Monto mal leído ($75,00): sale de nuevo con el monto correcto'
  where k.estado in ('pendiente', 'enviado', 'visto') and k.fecha_show >= '2026-12-01'
    and coalesce(nullif(replace(replace(k.monto_numero, '.', ''), ',', '.'), ''), '0')::numeric < 1000
  returning k.id
)
insert into public.contrato_eventos (contrato_id, tipo, meta)
select id, 'anulado', jsonb_build_object('motivo', 'Monto mal leído ($75,00): sale de nuevo con el monto correcto', 'por', 'RR. HH.') from an;

select count(*) as anulados_hoy from public.contratos
where anulado_motivo = 'Monto mal leído ($75,00): sale de nuevo con el monto correcto';
