// Which tables, views and sequences the API roles may touch, checked by the install and upgrade smokes.
// Supabase's default privileges grant everything on a new public table to anon and authenticated, and
// row level security does not apply to TRUNCATE, so the grants themselves have to be right.
//
// contract = { role: { "<privileges the role keeps, sorted, comma-separated>": ["schema.relation", ...] } }
// Returns one SELECT whose single text value lists every difference, one per line; '' means none.
// Grants made to PUBLIC count, because every role has them. MAINTAIN (Postgres 17) is only compared
// where the role should hold nothing: Supabase grants it by default and Postgres 16 does not know it.
export function clientGrantSql(contract) {
  const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const rows = Object.entries(contract).flatMap(([role, byPrivs]) =>
    Object.entries(byPrivs).flatMap(([allowed, rels]) => rels.map((rel) => `(${[role, rel, allowed].map(lit).join(",")})`)));
  if (!rows.length) throw new Error("client grant contract is empty");
  return `select coalesce(string_agg(problem, E'\\n' order by problem), '') from (
  select case
    when c.oid is null then w.role || ' ' || w.rel || ' is missing'
    when coalesce(h.actual, '') <> w.allowed then w.role || ' ' || w.rel || ' holds [' || coalesce(h.actual, '') || '], expected [' || w.allowed || ']'
  end as problem
  from (values ${rows.join(",")}) as w(role, rel, allowed)
  left join pg_class c on c.oid = to_regclass(w.rel)
  left join lateral (
    select string_agg(distinct a.privilege_type, ',' order by a.privilege_type) as actual
    from aclexplode(c.relacl) a
    where a.grantee in (0, (select r.oid from pg_roles r where r.rolname = w.role))
      and (a.privilege_type <> 'MAINTAIN' or w.allowed = '')
  ) h on true
) d where problem is not null`;
}
