-- Los contratos FIRMADOS con el monto mal leído ($75,00), de diciembre (7-dic-2026, Mercedes: «Los contratos de 75. Q los
-- anule ya está»). El 5-dic contratos-monto-mal.sql anuló los que no estaban firmados; los firmados quedaron hasta que
-- Mercedes decidiera. Al anularlos, la revisión automática les manda a esas personas el contrato nuevo con el monto bien
-- (el del turno; si no tiene, el del puesto; si no, el del evento).
-- La base no deja cambiar un contrato firmado (contratos_inmutable_trg): la parte 2 apaga ese candado sólo para este
-- cambio y lo vuelve a prender, todo junto (si algo falla, no queda nada a medias). El texto, la firma y el PDF firmado
-- quedan como estaban: sólo cambia el estado a anulado, con el motivo.

-- PARTE 1 (sólo mira, no cambia nada)
-- A) Los que se anulan.
select v.nombre as evento, k.fecha_show, k.nombre, k.puesto, k.monto_numero, k.fecha_firma
from public.contratos k join public.convocatorias v on v.id = k.conv_id
where k.estado = 'firmado' and k.fecha_show >= '2026-12-01'
  and coalesce(nullif(replace(replace(k.monto_numero, '.', ''), ',', '.'), ''), '0')::numeric < 1000
order by v.nombre, k.fecha_show, k.nombre;

-- B) Con qué monto les llega el nuevo: lo cargado hoy en los puestos y en los turnos de esos eventos.
with ev as (
  select distinct k.conv_id from public.contratos k
  where k.estado = 'firmado' and k.fecha_show >= '2026-12-01'
    and coalesce(nullif(replace(replace(k.monto_numero, '.', ''), ',', '.'), ''), '0')::numeric < 1000
)
select c.nombre as evento, 'puesto' as que, pu.nombre, pu.remuneracion as monto
from ev join public.convocatorias c on c.id = ev.conv_id join public.puestos pu on pu.conv_id = c.id
union all
select distinct c.nombre, 'turno', t->>'nombre', t->>'monto'
from ev join public.convocatorias c on c.id = ev.conv_id, jsonb_array_elements(coalesce(c.turnos, '[]'::jsonb)) t
where coalesce(t->>'nombre', '') <> ''
order by 1, 2, 3;

-- PARTE 2 (anula los firmados por menos de $1.000 de diciembre)
begin;
alter table public.contratos disable trigger contratos_inmutable_trg;
with an as (
  update public.contratos k
  set estado = 'anulado', anulado_at = now(), vence_el = now(),
      anulado_motivo = 'Firmado con el monto mal leído ($75,00): sale de nuevo con el monto correcto'
  where k.estado = 'firmado' and k.fecha_show >= '2026-12-01'
    and coalesce(nullif(replace(replace(k.monto_numero, '.', ''), ',', '.'), ''), '0')::numeric < 1000
  returning k.id
)
insert into public.contrato_eventos (contrato_id, tipo, meta)
select id, 'anulado', jsonb_build_object('motivo', 'Firmado con el monto mal leído ($75,00): sale de nuevo con el monto correcto', 'por', 'RR. HH.', 'estaba', 'firmado') from an;
alter table public.contratos enable trigger contratos_inmutable_trg;
commit;

select
  (select count(*) from public.contratos where anulado_motivo = 'Firmado con el monto mal leído ($75,00): sale de nuevo con el monto correcto') as anulados,
  (select tgenabled <> 'D' from pg_trigger where tgname = 'contratos_inmutable_trg') as candado_prendido;
