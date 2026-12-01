-- ============================================================
--  HORARIO POR PUESTO (1-dic-2026)
--  Correr en Supabase → SQL Editor → Run. Se puede volver a correr.
--
--  Thomas: que el mail de confirmación tome del puesto el nombre, el monto y el horario.
--  El puesto ya tenía la remuneración; ahora también un horario propio. Si queda vacío,
--  el mail usa el de la convocatoria, como hasta ahora.
-- ============================================================
alter table public.puestos add column if not exists horario text;

-- ── CÓMO QUEDÓ ──
select count(*) as puestos,
       count(*) filter (where horario is not null and btrim(horario) <> '') as con_horario
  from public.puestos;
--  Tiene que mostrar cuántos puestos hay; con_horario arranca en 0 (se cargan desde el panel, en cada puesto).
