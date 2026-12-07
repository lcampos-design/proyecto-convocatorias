-- ============================================================
--  MEJORAS DEL ARENA (6-dic-2026): las de la reunión con Ceci y Sabri y el pedido de corta
--  Supabase → SQL Editor → pegar cada parte en una consulta nueva → Run. Se puede volver a correr.
--
--  Thomas, 6-dic: "Impactemos todas las mejoras del Arena pendientes" (el documento "Arena: cambios propuestos").
--  1) Lo de más de cada incidencia, en incidencias.extra:
--       { "opciones": ["Reventa", "Sorteo"], "sin_staff": true }
--     · opciones: las casillas de Tickets (Ya utilizada, Código inexistente, Menores);
--     · sin_staff: "No intervino nuestro staff" (para reportar también lo que resolvió otro).
--     Lo guarda la app al cargarla (sup_incidencia_extra, cualquier cuenta del show) y el panel.
--  2) Los tipos nuevos con su criticidad fija: los de Tickets, Visión obstruida y las ubicaciones accesibles (silla de
--     ruedas y movilidad reducida, aparte de vértigo), todos Leve; y Alarma u olor a quemado (Luca, 6-dic), Media, que
--     pasa a Grave si se llamó a los bomberos (como la ambulancia y la policía).
--  3) El parte del cierre y las novedades operativas: notas del show con su tipo (notas_show.tipo =
--     'parte' o 'novedad'; las de antes quedan como 'nota'). El parte puede ser "Sin novedades".
--  4) El personal del día para el informe: cuántos con presente y ausentes por sector, de la planilla
--     de presentes del Arena (informe_staff; sin nombres). Lo ven la gerencia, el panel y las cuentas del show.
-- ============================================================

-- ════════════════ PARTE 1 ════════════════

-- 1) Lo de más de cada incidencia.
alter table public.incidencias add column if not exists extra jsonb not null default '{}'::jsonb;

create or replace function public.sup_incidencia_extra(p_id uuid, p_extra jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v public.incidencias; e jsonb := '{}'::jsonb; v_op jsonb;
begin
  if auth.uid() is null then
    return jsonb_build_object('ok', false, 'error', 'Hay que iniciar sesión');
  end if;
  select * into v from public.incidencias where id = p_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'No encontré la incidencia');
  end if;
  if not (public.es_admin() or exists (select 1 from public.supervisor_convocatorias
                                       where supervisor_id = auth.uid() and conv_id = v.conv_id)) then
    return jsonb_build_object('ok', false, 'error', 'Ese show no está asignado a vos');
  end if;
  if p_extra is null or jsonb_typeof(p_extra) <> 'object' then
    return jsonb_build_object('ok', false, 'error', 'Los datos no son válidos');
  end if;
  v_op := p_extra -> 'opciones';
  if v_op is not null and jsonb_typeof(v_op) <> 'null' then
    if jsonb_typeof(v_op) <> 'array' or jsonb_array_length(v_op) > 10
       or exists (select 1 from jsonb_array_elements(v_op) a where jsonb_typeof(a) <> 'string' or length(a #>> '{}') > 60) then
      return jsonb_build_object('ok', false, 'error', 'Las opciones no son válidas');
    end if;
    if jsonb_array_length(v_op) > 0 then e := e || jsonb_build_object('opciones', v_op); end if;
  end if;
  if jsonb_typeof(p_extra -> 'sin_staff') = 'boolean' and (p_extra ->> 'sin_staff')::boolean then
    e := e || jsonb_build_object('sin_staff', true);
  end if;
  update public.incidencias set extra = e, updated_at = now() where id = p_id returning * into v;
  return jsonb_build_object('ok', true, 'incidencia', public.inc_json(v));
end $$;
grant  execute on function public.sup_incidencia_extra(uuid, jsonb) to authenticated;
revoke execute on function public.sup_incidencia_extra(uuid, jsonb) from anon, public;

-- 2) La criticidad fija, con los tipos nuevos (el resto, igual que incidencias-vertigo.sql).
create or replace function public.incidencia_nivel(p_tipo text, p_acciones jsonb, p_actual int)
returns smallint
language sql immutable set search_path = public as $$
  select greatest(
    coalesce(
      (select t.n from (values
        ('Desmayo / descompensación', 2), ('Vértigo', 2), ('Lesión o caída', 2), ('Persona alcoholizada o intoxicada', 2), ('Emergencia médica grave', 3),
        ('Pelea o agresión', 3), ('Persona agresiva o molesta', 2), ('Ingreso indebido / sin entrada', 2), ('Objeto prohibido', 1), ('Robo o hurto', 2),
        ('Fila larga en el ingreso', 1), ('Fila de ingreso desbordada', 2), ('Molinete o lector de entradas que no anda', 2),
        ('Demora en la apertura de puertas', 2), ('Amontonamiento o empujones en el ingreso', 3),
        ('Ya utilizada', 1), ('Código inexistente', 1), ('Menores', 1), ('Otro problema con la entrada', 1),
        ('Cambio de ubicación', 1), ('Ubicación ocupada', 1), ('Entrada duplicada', 2), ('Persona fuera de su sector', 1), ('Visión obstruida', 1),
        ('Derrame / piso resbaladizo', 1), ('Butaca o baranda rota', 1), ('Baño fuera de servicio', 1), ('Falla eléctrica o de iluminación', 2), ('Alarma u olor a quemado', 2),
        ('Salida obstruida', 3),
        ('Falta personal en el sector', 2), ('Personal descompuesto', 2), ('Problema de conducta o uniforme', 1),
        ('Ubicación accesible: silla de ruedas', 1), ('Ubicación accesible: movilidad reducida', 1),
        ('Acompañamiento a ubicación accesible', 1), ('Salida diferenciada', 1), ('Asistencia a persona con discapacidad', 1),
        ('Falla de la impresora', 2), ('Falla del lector', 2), ('Falla del sistema', 2), ('Problema con pulseras o credenciales', 1),
        ('Otra incidencia', 1)
      ) t(tipo, n) where t.tipo = btrim(coalesce(p_tipo, ''))),
      least(greatest(coalesce(p_actual, 1), 1), 3)),
    case when coalesce(p_acciones, '[]'::jsonb) ?| array['Se derivó en ambulancia (SAME)', 'Se dio aviso a la policía', 'Se llamó a los bomberos'] then 3 else 1 end
  )::smallint
$$;
revoke execute on function public.incidencia_nivel(text, jsonb, int) from public, anon;
grant  execute on function public.incidencia_nivel(text, jsonb, int) to authenticated, service_role;

-- ════════════════ PARTE 2 ════════════════

-- 3) El parte del cierre y las novedades operativas.
alter table public.notas_show add column if not exists tipo text not null default 'nota';
alter table public.notas_show add column if not exists sin_novedades boolean not null default false;
alter table public.notas_show drop constraint if exists notas_show_tipo;
alter table public.notas_show add constraint notas_show_tipo check (tipo in ('nota', 'parte', 'novedad'));

--  Lo guarda como una nota (sup_nota_crear: la misma fecha, quién y los permisos) con su tipo.
create or replace function public.sup_reporte_crear(p_id uuid, p_conv_id uuid, p_fecha date, p_tipo text, p_texto text, p_sin_novedades boolean, p_archivos jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v      jsonb;
  v_tipo text    := lower(btrim(coalesce(p_tipo, '')));
  v_sin  boolean := coalesce(p_sin_novedades, false) and lower(btrim(coalesce(p_tipo, ''))) = 'parte';
  v_txt  text    := btrim(coalesce(p_texto, ''));
begin
  if v_tipo not in ('parte', 'novedad') then
    return jsonb_build_object('ok', false, 'error', 'Falta si es el parte del cierre o una novedad');
  end if;
  if v_sin and v_txt = '' then v_txt := 'Sin novedades'; end if;
  v := public.sup_nota_crear(p_id, p_conv_id, p_fecha, v_txt, p_archivos);
  if coalesce((v ->> 'ok')::boolean, false) then
    update public.notas_show set tipo = v_tipo, sin_novedades = v_sin where id = p_id;
    v := jsonb_set(v, '{nota}', (v -> 'nota') || jsonb_build_object('tipo', v_tipo, 'sin_novedades', v_sin));
  end if;
  return v;
end $$;
grant  execute on function public.sup_reporte_crear(uuid, uuid, date, text, text, boolean, jsonb) to authenticated;
revoke execute on function public.sup_reporte_crear(uuid, uuid, date, text, text, boolean, jsonb) from anon, public;

-- 4) El personal del día: por fecha del show y sector, cuántos con presente (P) y ausentes (A). Sin nombres.
create or replace function public.informe_staff(p_conv_id uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  select case
    when auth.uid() is null then null
    when not (public.es_admin() or public.es_gerencia()
              or exists (select 1 from public.supervisor_convocatorias sc where sc.supervisor_id = auth.uid() and sc.conv_id = p_conv_id)) then '[]'::jsonb
    else coalesce((
      select jsonb_agg(jsonb_build_object('fecha', x.fecha, 'sector', x.sector, 'presentes', x.p, 'ausentes', x.a) order by x.fecha, x.sector)
      from (
        select pp.fecha, coalesce(nullif(btrim(pp.sector), ''), 'Sin sector') as sector,
               count(*) filter (where upper(btrim(coalesce(pp.marca, ''))) = 'P') as p,
               count(*) filter (where upper(btrim(coalesce(pp.marca, ''))) = 'A') as a
          from public.planilla_presentes pp
          join public.convocatorias c on c.id = p_conv_id
         where coalesce(pp.area, 'arena') = 'arena'
           and pp.fecha::text = any (string_to_array(regexp_replace(coalesce(c.fecha, ''), '\s', '', 'g'), ','))
         group by 1, 2
      ) x
      where x.p + x.a > 0
    ), '[]'::jsonb)
  end;
$$;
grant  execute on function public.informe_staff(uuid) to authenticated;
revoke execute on function public.informe_staff(uuid) from anon, public;

-- ── CÓMO QUEDÓ ── tiene que dar true en las cinco.
select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'incidencias' and column_name = 'extra') as incidencias_con_extra,
       has_function_privilege('authenticated', 'public.sup_incidencia_extra(uuid, jsonb)', 'execute') as guardar_extra,
       public.incidencia_nivel('Visión obstruida', '[]'::jsonb, 3) = 1 and public.incidencia_nivel('Ya utilizada', '[]'::jsonb, 2) = 1
          and public.incidencia_nivel('Alarma u olor a quemado', '["Se llamó a los bomberos"]'::jsonb, 1) = 3 as tipos_nuevos,
       exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'notas_show' and column_name = 'tipo') as partes_y_novedades,
       not has_function_privilege('anon', 'public.informe_staff(uuid)', 'execute') and has_function_privilege('authenticated', 'public.informe_staff(uuid)', 'execute') as personal_del_dia;
