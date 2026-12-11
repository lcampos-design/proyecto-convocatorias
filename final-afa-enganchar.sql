-- ============================================================
--  FINAL AFA: ENGANCHAR A SU FICHA LAS POSTULACIONES QUE QUEDARON SUELTAS (11-dic-2026)
--  Supabase → SQL Editor → pegar todo → Run. Se puede volver a correr (la segunda vez no cambia nada).
--
--  En «FINAL AFA @ESTADIO UNICO LA PLATA» hay postulaciones sin ficha (Hidratación y Host Vip) cuyo
--  CUIL sí está en la nómina: la persona se anotó sola y nunca quedó unida a su ficha, por eso en el
--  puesto figura sin mail ni perfil. Esto las une: sólo cuando el CUIL coincide entero con el de UNA
--  sola ficha. No crea ni borra nada, ni toca fichas, estados o confirmaciones.
--  La que tiene inscripción y no está en la nómina no se toca: se aprueba desde el panel.
-- ============================================================

-- 1) ANTES: las que va a unir (deberían ser 5).
select po.id as postulacion, po.nombre as se_anoto_como, pu.nombre as puesto, pe.nombre as ficha, coalesce(pe.email, '') <> '' as la_ficha_tiene_mail
from public.postulaciones po
join public.convocatorias c on c.id = po.conv_id
left join public.puestos pu on pu.id = po.puesto_id
join public.personas pe on regexp_replace(coalesce(pe.cuit, ''), '\D', '', 'g') = regexp_replace(coalesce(po.cuit, ''), '\D', '', 'g')
where c.nombre ilike 'FINAL AFA%'
  and po.persona_id is null
  and length(regexp_replace(coalesce(po.cuit, ''), '\D', '', 'g')) = 11
order by pu.nombre, po.nombre;

-- 2) Unirlas.
with pares as (
  select po.id as postulacion_id, min(pe.id::text)::uuid as persona_id, count(*) as fichas
  from public.postulaciones po
  join public.convocatorias c on c.id = po.conv_id
  join public.personas pe on regexp_replace(coalesce(pe.cuit, ''), '\D', '', 'g') = regexp_replace(coalesce(po.cuit, ''), '\D', '', 'g')
  where c.nombre ilike 'FINAL AFA%'
    and po.persona_id is null
    and length(regexp_replace(coalesce(po.cuit, ''), '\D', '', 'g')) = 11
  group by po.id
)
update public.postulaciones po
   set persona_id = pares.persona_id
  from pares
 where po.id = pares.postulacion_id
   and pares.fichas = 1;

-- 3) CÓMO QUEDÓ: las que siguen sin ficha en ese evento (debería quedar 1: la que sólo tiene inscripción).
select pu.nombre as puesto, count(*) as siguen_sin_ficha
from public.postulaciones po
join public.convocatorias c on c.id = po.conv_id
left join public.puestos pu on pu.id = po.puesto_id
where c.nombre ilike 'FINAL AFA%' and po.persona_id is null
group by pu.nombre
order by pu.nombre;
