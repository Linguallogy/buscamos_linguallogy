-- Linguallogy · solicitudes de colaboradores comerciales (buscamos.linguallogy.com/comercial)
-- Ejecutar una vez en Supabase > SQL Editor. Es seguro ejecutarlo de nuevo.
create table if not exists public.comerciales (
  id              bigint generated always as identity primary key,
  created_at      timestamptz not null default now(),
  estado          text not null default 'nueva',   -- nueva / llamar / descartada / colabora ...
  vias            text[] not null,
  nombre          text not null,
  email           text not null,
  lang_form       text,
  region          text,
  sector          text,
  zonas           text[],
  a_quien         text[],
  a_relacion      text[],
  pregunta_a      text,
  b_vendido       text[],
  b_anos          text[],
  b_habla         text[],
  pregunta_b      text,
  perfil          text,
  origen          text,
  consentimiento  boolean not null default false,
  notas           text,                             -- notas internas
  dedupe_key      text unique                       -- evita duplicados por doble envío (lo rellena el servidor)
);
-- Si la tabla ya existía con la versión anterior de este archivo:
alter table public.comerciales add column if not exists dedupe_key text unique;
alter table public.comerciales enable row level security;
grant usage on schema public to service_role;
grant select, insert, update, delete on table public.comerciales to service_role;
grant usage, select on all sequences in schema public to service_role;
