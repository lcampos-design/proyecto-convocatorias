-- ============================================================
--  LAS INCIDENCIAS DEL 16/12 QUE QUEDARON EN EL SHOW DEL 17 (17-dic-2026)
--  Correr en Supabase → SQL Editor → Run. Se puede volver a correr.
--
--  La noche del 16 (K4OS) se cargaron incidencias entrando a "BOM - Lali y
--  Miranda" (17, 18 y 19). Esto pasa a K4OS lo cargado en BOM entre las 6 de
--  la mañana del 16 y las 6 del 17. No cambia nada más de cada incidencia.
--  Las que tienen fotos no se mueven (la carpeta de las fotos es la del show).
--  Al final muestra las que movió.
-- ============================================================
update public.incidencias i
   set conv_id = k.id, updated_at = now()
  from public.convocatorias b, public.convocatorias k
 where i.conv_id = b.id
   and b.area = 'movistar_arena' and b.nombre ilike 'BOM%'  and b.fecha like '%2026-12-17%'
   and k.area = 'movistar_arena' and k.nombre ilike 'K4OS%' and k.fecha like '%2026-12-16%'
   and i.created_at >= timestamptz '2026-12-16 06:00:00-03'
   and i.created_at <  timestamptz '2026-12-17 06:00:00-03'
   and coalesce(i.archivos, '[]'::jsonb) = '[]'::jsonb
returning i.sector, i.tipo, i.estado,
          to_char(i.created_at at time zone 'America/Argentina/Buenos_Aires', 'DD/MM HH24:MI') as cargada,
          i.creada_por_nombre as la_cargo, k.nombre as ahora_en;
