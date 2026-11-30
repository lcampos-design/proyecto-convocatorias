-- La dispo de acreditaciones (30-nov), tal cual el video de RR. HH.: la pantalla del celular saluda "Hola, Abril".
-- Con el CUIL devuelve sólo el nombre de pila (la primera palabra del nombre), nada más: ni apellido ni otros datos.
-- Se puede correr más de una vez.

create or replace function public.dispo_hola(p_cuit text)
returns text
language plpgsql stable security definer set search_path = public as $$
declare
  v_cuit   text := regexp_replace(coalesce(p_cuit, ''), '\D', '', 'g');
  v_nombre text;
begin
  if length(v_cuit) <> 11 then return null; end if;
  select nombre into v_nombre from public.personas
   where regexp_replace(coalesce(cuit, ''), '\D', '', 'g') = v_cuit and btrim(coalesce(nombre, '')) <> '' limit 1;
  if v_nombre is null then
    select nombre into v_nombre from public.solicitudes
     where regexp_replace(coalesce(cuit, ''), '\D', '', 'g') = v_cuit and btrim(coalesce(nombre, '')) <> ''
     order by created_at limit 1;
  end if;
  if v_nombre is null then return null; end if;
  return initcap(lower(split_part(btrim(v_nombre), ' ', 1)));
end $$;

revoke execute on function public.dispo_hola(text) from public;
grant  execute on function public.dispo_hola(text) to anon, authenticated;

-- Control: con un CUIL que no existe no devuelve nada (true).
select public.dispo_hola('00000000000') is null as sin_nombre_si_no_existe;
