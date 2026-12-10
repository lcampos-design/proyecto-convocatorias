-- ============================================================
--  CONTRATOS FIRMADOS: EL LINK DEL DRIVE
--  Correr en Supabase → SQL Editor → Run. Se puede volver a correr.
--
--  QUÉ ES (10-dic, Thomas: «dejar los PDF en Drive, en todo caso anclar el
--  link, para evitar sobrecargar de espacio la plataforma»)
--  Cada contrato firmado guarda el link del PDF que el script de Google dejó
--  en el Drive de RR. HH. El script lo anota solo al guardar cada uno; los que
--  ya estaban guardados se anotan ejecutando «enlazar_firmados» en el script.
--
--  Esto NO borra nada: el PDF sigue también en la base. Sacarlo de la base es
--  un paso aparte, para después de ver que los links quedaron bien.
--  Sin correr esto todo sigue como antes (el script avisa que falta).
-- ============================================================

alter table public.contratos add column if not exists pdf_drive text;

-- ── CÓMO QUEDÓ ──
select
  exists (select 1 from information_schema.columns
           where table_schema = 'public' and table_name = 'contratos' and column_name = 'pdf_drive') as el_contrato_guarda_el_link,
  count(*) filter (where estado = 'firmado')                                   as firmados,
  count(*) filter (where estado = 'firmado' and pdf_drive is not null)         as con_link_del_drive,
  count(*) filter (where estado = 'firmado' and pdf_firmado is not null)       as con_pdf_en_la_base,
  pg_size_pretty(coalesce(sum(length(pdf_firmado)), 0)::bigint)                as lo_que_pesan_los_pdf_en_la_base
from public.contratos;

-- ── PARA VOLVER ATRÁS ──
-- alter table public.contratos drop column if exists pdf_drive;
