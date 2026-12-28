-- ============================================================
--  SERVICIOS FIJOS: CONFIRMO EN EL MAIL = CONFIRMÓ EN EL CALENDARIO (27-dic-2026)
--  Correr en Supabase → SQL Editor → Run. Se puede volver a correr.
-- ============================================================
--  Mercedes (27-dic, con la confirmación de «Colón Fábrica · Enero 2027»): el calendario del mes y el puesto tienen
--  que ver lo mismo. Desde el 27-dic, en un servicio fijo hay un solo mail para confirmar (el del puesto, con los botones
--  Confirmo / No confirmo), salga del puesto o del calendario, y al salir los días de la persona pasan a «Mail enviado»
--  (en postulaciones.asignaciones, de 'propuesto' a 'avisado'). Los botones de ese mail anotan la respuesta en
--  postulaciones.confirmacion (registrar_confirmacion), pero no tocaban sus días: el calendario seguía diciendo
--  «Mail enviado, falta confirmar».
--
--  · Cuando en una postulación de un servicio fijo se anota un Confirmo nuevo (por el botón del mail o «Confirmó» marcado
--    a mano en «Respuestas por mail»), los días que estaban en «Mail enviado» ('avisado') pasan a «Confirmó»
--    ('confirmado'). Los días sin mail ('propuesto', los que se le sumaron después del mail) y los que ya estaban
--    confirmados o en «No puede» quedan como estaban.
--  · Con No confirmo, sus días quedan como están: la persona queda «No viene» y sale del calendario. Si después se la marca
--    «Confirmó» (se equivocó de botón y avisó), sus días con mail pasan a «Confirmó» (revisión del 27-dic: antes pasaban a
--    «No puede» y no había vuelta).
--  · Servicios fijos: las áreas campo_polo, colon_fabrica y mafalda_inmersivo, y las que empiezan con «fijo_» (las que se
--    suman desde el panel), como en api/_lib/areas.js. El Arena y los demás eventos de Externos no cambian.
--  · Lo que ya está anotado no se toca: vale desde la próxima respuesta.
--  · Sin este SQL el panel anda igual: después del Confirmo, los días quedan en «Mail enviado» (como hasta hoy) y la
--    persona figura confirmada en el puesto.
--
--  Al final, una fila de chequeo: todo tiene que decir true.
-- ============================================================

create or replace function public.confirmacion_fijo_dias()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_area text;
begin
  -- Sólo un Confirmo nuevo: con No confirmo (o sin respuesta) los días quedan como están.
  if new.confirmacion is distinct from 'si' then return new; end if;
  if new.confirmacion_at is not distinct from old.confirmacion_at and old.confirmacion is not distinct from 'si' then return new; end if;
  if new.asignaciones is null or jsonb_typeof(new.asignaciones) <> 'object' or new.asignaciones = '{}'::jsonb then return new; end if;
  select lower(btrim(coalesce(c.area, ''))) into v_area from public.convocatorias c where c.id = new.conv_id;
  if v_area is null or not (v_area in ('campo_polo', 'colon_fabrica', 'mafalda_inmersivo') or v_area like 'fijo\_%') then return new; end if;
  select coalesce(jsonb_object_agg(e.k, case when e.v = to_jsonb('avisado'::text) then to_jsonb('confirmado'::text) else e.v end), '{}'::jsonb)
    into new.asignaciones
    from jsonb_each(new.asignaciones) as e(k, v);
  return new;
end;
$$;
revoke execute on function public.confirmacion_fijo_dias() from public, anon, authenticated;

drop trigger if exists postulaciones_confirmacion_fijo on public.postulaciones;
create trigger postulaciones_confirmacion_fijo
  before update of confirmacion, confirmacion_at on public.postulaciones
  for each row execute function public.confirmacion_fijo_dias();

-- Cómo quedó.
select
  (select count(*) from pg_trigger where tgname = 'postulaciones_confirmacion_fijo' and not tgisinternal) = 1 as aviso_puesto,
  exists (select 1 from pg_proc where proname = 'confirmacion_fijo_dias' and prosecdef) as funcion_lista,
  not exists (select 1 from pg_proc where proname = 'confirmacion_fijo_dias' and prosrc like '%rechazado%') as no_confirmo_no_toca_los_dias,
  not has_function_privilege('anon', 'public.confirmacion_fijo_dias()', 'execute') as anon_no_la_corre,
  not has_function_privilege('authenticated', 'public.confirmacion_fijo_dias()', 'execute') as panel_no_la_corre_a_mano;
