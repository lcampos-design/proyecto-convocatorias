-- ============================================================
--  DIAGNÓSTICO DEL DISCO (7-dic-2026) — SÓLO LEE, no cambia nada.
--  Supabase avisó que el proyecto se quedó sin presupuesto de E/S de disco y la base dejó de responder.
--  Cuando vuelva: Supabase → SQL Editor → pegar → Run, y mandar la captura del resultado.
--  Muestra, en una sola tabla:
--   · consulta: las 12 que más leyeron o escribieron en disco (sin datos de personas: los valores van como $1, $2…);
--   · tabla: las 8 más pesadas y cuántas veces se leyeron;
--   · etiquetas: las combinaciones de etiquetas más repetidas en la nómina (Mercedes: "a todos les aparecen todas").
-- ============================================================
with consultas as (
  select 'consulta'::text as que,
         left(regexp_replace(s.query, '\s+', ' ', 'g'), 160) as detalle,
         s.calls::bigint as veces,
         round((s.shared_blks_read + s.shared_blks_written + s.temp_blks_read + s.temp_blks_written) * 8 / 1024.0) as mb_de_disco
    from extensions.pg_stat_statements s
   order by s.shared_blks_read + s.shared_blks_written + s.temp_blks_read + s.temp_blks_written desc
   limit 12
), tablas as (
  select 'tabla'::text as que, t.relname::text as detalle,
         (coalesce(t.seq_scan, 0) + coalesce(t.idx_scan, 0))::bigint as veces,
         round(pg_total_relation_size(t.relid) / 1048576.0) as mb_de_disco
    from pg_stat_user_tables t
   order by pg_total_relation_size(t.relid) desc
   limit 8
), etiq as (
  select 'etiquetas'::text as que, coalesce(p.etiquetas::text, '(ninguna)') as detalle, count(*)::bigint as veces, null::numeric as mb_de_disco
    from public.personas p
   group by p.etiquetas::text
   order by count(*) desc
   limit 6
)
select * from consultas
union all select * from tablas
union all select * from etiq;
