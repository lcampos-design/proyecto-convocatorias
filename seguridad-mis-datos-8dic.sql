-- ============================================================
--  SEGURIDAD: EL LINK DE /mis-datos, SÓLO A UN MAIL DE LA PERSONA (8-dic-2026)
--  Correr en Supabase → SQL Editor → Run. Se puede volver a correr.
--  No toca ningún dato: sólo cambia una función.
--
--  Lo que quedaba abierto: desde el 30-oct la base no deja una segunda
--  inscripción con el mismo documento, y el link de /mis-datos sale al mail de
--  la nómina o, si no tiene, al de su inscripción más vieja. Pero si la persona
--  está en la nómina SIN mail y nunca se inscribió (la cargaron de una planilla),
--  o sólo tiene contratos, alguien podía mandar la primera inscripción con su
--  CUIL y su propio mail, pedir el link y cambiarle el CBU.
--
--  El arreglo: el mail de una inscripción vale sólo si la inscripción es de antes
--  de que la persona estuviera en la nómina o tuviera un contrato (fue ella la
--  que se anotó primero). Si es posterior, el link va al mail de su contrato (el
--  firmado primero: ese mail ya recibió el código de la firma). Si tampoco hay
--  contrato, no sale y se le pide que escriba a RR. HH., que le carga el mail en
--  la ficha; desde ahí, el link sale a ese mail.
-- ============================================================

create or replace function public.mis_datos_link(p_cuit text, p_pedido_por text default 'persona')
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_nuc    text := public.doc_nucleo(p_cuit);
  v_email  text;
  v_nombre text;
  v_area   text;
  v_token  text;
  v_antes  timestamptz;   -- desde cuándo la conocemos sin inscripción: la nómina o el primer contrato
  v_i_email text; v_i_nombre text; v_i_area text; v_i_creado timestamptz;   -- su inscripción más vieja
  v_dudosa boolean := false;
begin
  if v_nuc is null or length(regexp_replace(coalesce(p_cuit, ''), '\D', '', 'g')) <> 11 then
    return jsonb_build_object('ok', false, 'motivo', 'cuil');
  end if;
  -- 1) El mail de la nómina.
  select email, nombre, area into v_email, v_nombre, v_area from public.personas
   where public.doc_nucleo(cuit) = v_nuc and area <> 'espana' and coalesce(btrim(email), '') <> ''
   order by created_at desc nulls last limit 1;
  -- 2) Si no, el de su inscripción más vieja, si es de antes de la nómina y de los contratos. Una fila de la
  --    nómina sin fecha cuenta como de antes de todo.
  if v_email is null then
    select least(
             (select min(coalesce(p.created_at, '-infinity'::timestamptz)) from public.personas p
               where public.doc_nucleo(p.cuit) = v_nuc and p.area <> 'espana'),
             (select min(coalesce(k.fecha_creacion, '-infinity'::timestamptz)) from public.contratos k
                left join public.convocatorias c on c.id = k.conv_id
               where public.doc_nucleo(coalesce(nullif(btrim(k.cuil), ''), k.doc_nucleo)) = v_nuc
                 and coalesce(c.area, '') <> 'espana'))
      into v_antes;
    select email, nombre, area, created_at into v_i_email, v_i_nombre, v_i_area, v_i_creado from public.solicitudes
     where public.doc_nucleo(cuit) = v_nuc and area <> 'espana' and coalesce(btrim(email), '') <> ''
     order by created_at asc limit 1;
    if v_i_email is not null then
      if v_antes is null or v_i_creado <= v_antes then
        v_email := v_i_email; v_nombre := v_i_nombre; v_area := v_i_area;
      else
        v_dudosa := true;   -- se inscribió después de estar en la nómina o de tener contrato: puede no ser ella
      end if;
    end if;
  end if;
  -- 3) Si no, el de su contrato: primero el firmado más viejo (ese mail recibió el código de la firma); si no
  --    firmó ninguno, el más nuevo que no esté anulado. Los del Arena que firman con el mail de la
  --    disponibilidad y no están en la nómina ni se inscribieron pueden así pedir el link y registrarse.
  if v_email is null then
    select k.email, k.nombre, coalesce(c.area, 'movistar_arena') into v_email, v_nombre, v_area
      from public.contratos k left join public.convocatorias c on c.id = k.conv_id
     where public.doc_nucleo(coalesce(nullif(btrim(k.cuil), ''), k.doc_nucleo)) = v_nuc and coalesce(btrim(k.email), '') <> ''
       and coalesce(c.area, '') <> 'espana'
     order by (k.estado = 'firmado') desc,
              case when k.estado = 'firmado' then k.fecha_firma end asc nulls last,
              (k.estado = 'anulado'), k.fecha_creacion desc nulls last
     limit 1;
  end if;
  if v_email is null and v_dudosa then return jsonb_build_object('ok', false, 'motivo', 'confirmar_mail'); end if;
  if v_email is null then return jsonb_build_object('ok', false, 'motivo', 'no_encontrado'); end if;
  if (select count(*) from public.datos_links where nucleo = v_nuc and creado > now() - interval '1 hour') >= 3 then
    return jsonb_build_object('ok', false, 'motivo', 'muchos', 'email', v_email);
  end if;
  if (select count(*) from public.datos_links where creado > now() - interval '1 hour') >= 300 then
    return jsonb_build_object('ok', false, 'motivo', 'ocupado');
  end if;
  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into public.datos_links (token_hash, nucleo, pedido_por)
  values (encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), v_nuc, coalesce(nullif(btrim(p_pedido_por), ''), 'persona'));
  return jsonb_build_object('ok', true, 'token', v_token, 'email', v_email, 'nombre', v_nombre, 'area', v_area);
end;
$$;

revoke execute on function public.mis_datos_link(text, text) from public, anon, authenticated;
grant  execute on function public.mis_datos_link(text, text) to service_role;

-- Control (tres true) y, aparte, cuántas personas tendrían que pedirle el mail a RR. HH. (sólo el número).
with pn as (select public.doc_nucleo(cuit) as n, min(coalesce(created_at, '-infinity'::timestamptz)) as desde,
                   bool_or(coalesce(btrim(email), '') <> '') as con_mail
              from public.personas where area <> 'espana' group by 1),
     sn as (select public.doc_nucleo(cuit) as n, min(created_at) as primera
              from public.solicitudes where area <> 'espana' and coalesce(btrim(email), '') <> '' group by 1),
     kn as (select public.doc_nucleo(coalesce(nullif(btrim(cuil), ''), doc_nucleo)) as n,
                   min(coalesce(fecha_creacion, '-infinity'::timestamptz)) as desde,
                   bool_or(coalesce(btrim(email), '') <> '') as con_mail
              from public.contratos group by 1)
select
  not has_function_privilege('anon', 'public.mis_datos_link(text, text)', 'execute')          as sin_usuario_no_se_usa,
  not has_function_privilege('authenticated', 'public.mis_datos_link(text, text)', 'execute') as con_usuario_tampoco,
  (public.mis_datos_link('20999999990', 'prueba') ->> 'motivo') = 'no_encontrado'             as cuil_inexistente_no_sale,
  (select count(*) from pn join sn using (n) left join kn using (n)
    where pn.n is not null and not pn.con_mail and not coalesce(kn.con_mail, false)
      and sn.primera > least(pn.desde, coalesce(kn.desde, 'infinity'::timestamptz)))           as piden_el_mail_a_rrhh;
