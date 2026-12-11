-- ============================================================
--  CONTRATOS FIRMADOS: LOS PDF VIEJOS SALEN DE LA BASE
--  Correr en Supabase → SQL Editor → Run (todo junto). Una vez por mes.
--
--  QUÉ ES (11-dic, Thomas: «dejar los PDF en Drive, en todo caso anclar el
--  link, para evitar sobrecargar de espacio la plataforma»; sobre cuáles
--  sacar: «lo que vos recomiendes»)
--  Saca de la base el PDF de los contratos firmados hace MÁS DE 30 DÍAS que ya
--  tienen anotado su link del Drive. El contrato sigue entero (texto, firma,
--  huella del texto, historial): sólo sale el archivo, que queda en el Drive
--  y se abre desde la ficha con «Abrir el PDF firmado (Drive)».
--
--  Los de los últimos 30 días y los que no tienen link NO se tocan.
--  Antes de sacarlo, de cada PDF queda guardada su huella (pdf_hash) y su
--  tamaño (pdf_bytes): con eso se puede probar que el del Drive es el mismo.
--
--  OJO: ESTO NO SE DESHACE. Una vez corrido, la única copia de esos PDF es la
--  del Drive. Antes de correrlo, abrir dos o tres desde el Drive y ver que
--  estén bien.
--  El disco de Supabase no baja solo con esto (hace falta una limpieza aparte).
-- ============================================================

begin;

alter table public.contratos add column if not exists pdf_hash  text;
alter table public.contratos add column if not exists pdf_bytes integer;

-- La huella y el tamaño de cada PDF que todavía está en la base (de todos, no sólo de los que salen).
update public.contratos
   set pdf_hash  = encode(sha256(convert_to(pdf_firmado, 'UTF8')), 'hex'),
       pdf_bytes = length(pdf_firmado)
 where pdf_firmado is not null and pdf_hash is null;

-- El bloqueo que impide tocar el PDF de un contrato firmado se levanta sólo para este paso y se vuelve a poner.
alter table public.contratos disable trigger contratos_inmutable_trg;

update public.contratos
   set pdf_firmado = null
 where estado = 'firmado'
   and pdf_firmado is not null
   and pdf_drive like 'https://drive.google.com/%'
   and pdf_hash is not null
   and fecha_firma < now() - interval '30 days';

alter table public.contratos enable trigger contratos_inmutable_trg;

commit;

-- ── CÓMO QUEDÓ ──
select
  count(*) filter (where estado = 'firmado')                                                as firmados,
  count(*) filter (where estado = 'firmado' and pdf_drive is not null)                      as con_link_del_drive,
  count(*) filter (where estado = 'firmado' and pdf_firmado is not null)                    as con_pdf_en_la_base,
  count(*) filter (where estado = 'firmado' and pdf_firmado is null and pdf_hash is not null) as pdf_sacados_de_la_base,
  count(*) filter (where estado = 'firmado' and pdf_firmado is not null
                     and fecha_firma < now() - interval '30 days')                          as viejos_que_quedaron_por_no_tener_link,
  pg_size_pretty(coalesce(sum(length(pdf_firmado)), 0)::bigint)                             as lo_que_pesan_los_pdf_en_la_base,
  (select tgenabled = 'O' from pg_trigger where tgname = 'contratos_inmutable_trg' and not tgisinternal) as el_bloqueo_sigue_puesto
from public.contratos;
