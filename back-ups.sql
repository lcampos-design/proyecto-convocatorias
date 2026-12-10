-- ============================================================
--  BACK-UPS: EL «DOBLE CUPO» DEL PUESTO
--  Correr en Supabase → SQL Editor → Run. Se puede volver a correr.
--
--  QUÉ ES (10-dic, Thomas: «tenemos que extender el cupo original del pedido
--  porque la gente tarda en contestar; propongo un "doble cupo": dejar el
--  original y que esté la sección Back-ups, para poder enviarle a más gente»)
--  Cada puesto guarda, además del cupo, cuántos back-ups admite; y cada persona
--  del puesto, si entró como back-up. El cupo del pedido no se toca: los
--  back-ups se cuentan aparte, reciben los mismos mails y, si se libera un
--  lugar, se los pasa a titulares desde la lista del puesto.
--
--  Sin correr esto el panel sigue como antes (no deja cargar back-ups).
-- ============================================================

alter table public.puestos       add column if not exists backups integer not null default 0;
alter table public.postulaciones add column if not exists backup  boolean not null default false;

-- ── CÓMO QUEDÓ ── (los dos, true)
select
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'puestos'       and column_name = 'backups') as el_puesto_guarda_sus_backups,
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'postulaciones' and column_name = 'backup')  as la_persona_guarda_si_es_backup;

-- ── PARA VOLVER ATRÁS ──
-- alter table public.puestos       drop column if exists backups;
-- alter table public.postulaciones drop column if exists backup;
