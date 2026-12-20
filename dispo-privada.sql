-- 20-dic-2026 · Disponibilidades privadas
-- Mercedes: «definir si la disponibilidad es abierta o privada. En caso de ser privada, que solamente puedan completarla
-- los CUIL habilitados para ese grupo, aunque les reenvíen el link a otras personas».
--
-- El panel (Link y mail de la disponibilidad → «Privada») guarda en config.dispo_privadas quiénes pueden completar cada
-- disponibilidad privada: {"<id de la disponibilidad>": {"ids": ["<ficha>", …], …}} (las fichas de la nómina, sin
-- documentos), y lo pone al día solo cuando cambian las posiciones, los OUT o lo elegido. Acá va el control en la base:
--   · dispo_habilitado(cuil, disponibilidad): true si la disponibilidad no es privada, o si el CUIL es el de alguna de
--     esas fichas (y no está OUT). La usa la página pública para avisar apenas se pone el CUIL.
--   · un control sobre la tabla disponibilidad: a una privada sólo se le guarda la respuesta de alguien de su lista,
--     entre por donde entre (aunque le reenvíen el link). Las cuentas de administración pueden cargar o corregir igual.
-- Sin correr esto, «Privada» se puede tildar pero el link sigue abierto para cualquiera (el panel lo avisa).
-- Volver atrás: drop trigger disponibilidad_privada on public.disponibilidad;

create or replace function public.dispo_habilitado(p_cuit text, p_conv_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when d.v is null or jsonb_typeof(d.v) <> 'object' then true
    else exists (
      select 1
        from jsonb_array_elements_text(case when jsonb_typeof(d.v -> 'ids') = 'array' then d.v -> 'ids' else '[]'::jsonb end) x(id)
        join public.personas p on p.id::text = x.id
       where coalesce(p.out_flag, false) = false
         and public.doc_nucleo(p.cuit) is not null
         and public.doc_nucleo(p.cuit) = public.doc_nucleo(p_cuit))
  end
  from (select (select c.value -> p_conv_id::text from public.config c where c.key = 'dispo_privadas') as v) d;
$$;

revoke all on function public.dispo_habilitado(text, uuid) from public;
grant execute on function public.dispo_habilitado(text, uuid) to anon, authenticated;

-- El control al guardar. Sólo frena lo que entra por la página (sin usuario) o con un usuario que no es de
-- administración; lo que hace el servidor o lo que se corre a mano desde Supabase pasa.
create or replace function public.disponibilidad_privada_control()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(auth.role(), '') in ('anon', 'authenticated')
     and not public.es_admin()
     and not public.dispo_habilitado(new.cuit, new.conv_id) then
    raise exception 'dispo_privada' using hint = 'Esta disponibilidad es sólo para el grupo al que se la mandaron.';
  end if;
  return new;
end;
$$;

drop trigger if exists disponibilidad_privada on public.disponibilidad;
create trigger disponibilidad_privada
  before insert or update on public.disponibilidad
  for each row execute function public.disponibilidad_privada_control();

-- Chequeo: tienen que dar true las tres.
select
  has_function_privilege('anon', 'public.dispo_habilitado(text, uuid)', 'EXECUTE')                    as la_pagina_la_puede_usar,
  public.dispo_habilitado('20000000001', '00000000-0000-0000-0000-000000000000')                      as una_abierta_deja_a_cualquiera,
  exists (select 1 from pg_trigger where tgname = 'disponibilidad_privada' and not tgisinternal)      as el_control_esta_puesto;
