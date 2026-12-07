"""Generate the 2026-12-07 role-matrix migration SQL and edit install-baseline.json, both from target.py + the app's
own maps (maps.json: FEATURE_TO_PERMISSION_MAP, sidebar primary permissions, REAUTH_ACTIONS, ALWAYS_REAUTH_ACTIONS).

usage: python gen_role_matrix.py <install-baseline.json> <migration.sql> [--report]
Mirrors config.service updateRoleConfig: perms = (existing - ALL_MAPPED) + mapped(ON toggles) + sidebar primaries.
"""
import json, sys, os
sys.path.insert(0, os.path.dirname(__file__))
import target as T

HERE = os.path.dirname(__file__)
maps = json.load(open(os.path.join(HERE, 'maps.json'), encoding='utf-8'))
FMAP, SPRIM, REAUTH_KEYS, ALWAYS = maps['map'], maps['sidebarPrimary'], set(maps['reauth']), set(maps['always'])
ALL_MAPPED = sorted({p for v in FMAP.values() for p in v})

# ---- validate the target against the code
for r, ids in T.ON.items():
    bad = [i for i in ids if i not in FMAP]
    assert not bad, (r, 'unknown toggles', bad)
    assert len(ids) == len(set(ids)), (r, 'duplicate toggles')
for r, items in T.SIDEBAR.items():
    bad = [s for s in items if s not in SPRIM and s not in ('quality-notifications',)]
    assert not bad, (r, 'unknown sidebar items', bad)
for k, roles in T.REAUTH.items():
    assert k in REAUTH_KEYS, ('unknown re-auth action', k)
    assert k not in ALWAYS, ('always-on action in the policy list', k)
    assert set(roles) <= set(T.ROLES), (k, roles)
# every role that signs an action must hold a privilege that can perform it is checked by hand in the report

def toggles(role):
    return {k: (k in T.ON[role]) for k in sorted(FMAP)}

def target_mapped(role):
    s = set()
    for k in T.ON[role]: s.update(FMAP[k])
    for item in T.SIDEBAR[role]: s.update(SPRIM.get(item, []))
    return s

def new_perms(role, existing):
    return sorted((set(existing) - set(ALL_MAPPED) - set(T.EXTRA_REMOVE.get(role, []))) | target_mapped(role))

def reauth_value(old, roles):
    return (['SUPER_ADMIN'] if old and 'SUPER_ADMIN' in old else []) + list(roles)

def jl(x):
    return json.dumps(x, ensure_ascii=False).replace("'", "''")

def edit_baseline(path, report):
    raw = open(path, encoding='utf-8', newline='').read()
    data = json.loads(raw)
    dump = lambda d: json.dumps(d, indent=2, ensure_ascii=False) + '\n'
    assert dump(data) == raw, 'baseline does not round-trip byte-identical'
    S = {s['configKey']: s for s in data['settings']}
    for r in data['roles']:
        if r['name'] in T.ROLES:
            old = r['permissions']; new = new_perms(r['name'], old)
            if report:
                print(f"== {r['name']}: +{sorted(set(new) - set(old))}  -{sorted(set(old) - set(new))}")
                left = sorted(set(old) - set(ALL_MAPPED) - set(T.EXTRA_REMOVE.get(r['name'], [])) - target_mapped(r['name']))
                if left: print(f"   unmapped kept: {left}")
            r['permissions'] = new
    for rc in data['roleConfigs']:
        if rc['role'] in T.ROLES:
            old_on = sorted(k for k, v in rc['permissions'].items() if v)
            rc['permissions'] = {**rc['permissions'], **toggles(rc['role'])}
            new_on = sorted(k for k, v in rc['permissions'].items() if v)
            if report:
                print(f"   {rc['role']} toggles +{sorted(set(new_on) - set(old_on))} -{sorted(set(old_on) - set(new_on))}")
                print(f"   {rc['role']} sidebar +{sorted(set(T.SIDEBAR[rc['role']]) - set(rc['sidebarItems']))} -{sorted(set(rc['sidebarItems']) - set(T.SIDEBAR[rc['role']]))}")
            rc['sidebarItems'] = list(T.SIDEBAR[rc['role']])
    ar = S['action-reauth']['configValue']
    for k, roles in T.REAUTH.items():
        nv = reauth_value(ar.get(k), roles)
        if report and sorted(ar.get(k) or []) != sorted(nv): print(f"   reauth {k}: {ar.get(k)} -> {nv}")
        ar[k] = nv
    S['dashboard-cards']['configValue']['roles']['ADMIN'] = list(T.DASHBOARD_CARDS_ADMIN)
    if report: print(f"   qnn visibleRoles {S['qnn-notifications']['configValue'].get('visibleRoles')} -> {T.QNN_VISIBLE}")
    S['qnn-notifications']['configValue']['visibleRoles'] = list(T.QNN_VISIBLE)
    eo = S['export-options']['configValue']
    surfaces = sorted({s for v in eo.values() for s in v})
    for role in T.ROLES:
        eo[role] = {s: 'PDF' for s in (list(eo.get(role, {}).keys()) or surfaces)}
        for s in surfaces: eo[role].setdefault(s, 'PDF')
    open(path, 'w', encoding='utf-8', newline='').write(dump(data))
    return surfaces

def write_sql(path, surfaces):
    L = []
    w = L.append
    w("""-- 2026-12-07 -- Role privileges and e-signatures set feature by feature from the SOP privilege table
-- (operator decision 2026-12-07, DECISIONS #57). The operator answered, for every row of the SOP table (web and
-- tablet) and every privilege the table does not list, which roles have it and whether a password (electronic
-- signature) is asked; "password = every role that has the feature". Generated from one target file together with
-- prisma/install-baseline.json, so the two cannot disagree (scratch cfg1207/gen_role_matrix.py).
--
-- DATA migration only: no table, column, index or enum changes. NOT add-only: for the six roles ADMIN,
-- SUPERVISOR, MANAGER, QA, SHIFTOFFICER and OPERATOR it SETS the feature toggles, the menu items, the policy-driven
-- e-signature rows listed below, the Admin dashboard cards and the export formats (PDF only; Excel stays a Super
-- Admin's) on every database it runs on, installed servers included at their next upgrade, whatever a Super Admin
-- had chosen there. roles.permissions is rebuilt the way a Roles & Access save rebuilds it: the permissions no
-- toggle grants are kept, every toggle-granted permission follows the toggles and the menu items. SUPER_ADMIN is
-- never touched (a SUPER_ADMIN entry already on an e-signature row stays). Always-on e-signatures are not listed:
-- they are enforced whatever is stored. Like 20261206090000 it writes no audit-trail row. Idempotent: every
-- statement skips a row that already holds the value. A signed-in user gets the change at the next sign-in.
""")
    allm = jl(ALL_MAPPED)
    w("-- 1. roles.permissions -------------------------------------------------------------------------------------")
    for role in T.ROLES:
        tgt = jl(sorted(target_mapped(role)))
        rem = jl(sorted(set(ALL_MAPPED) | set(T.EXTRA_REMOVE.get(role, []))))
        w(f"""WITH n AS (
  SELECT r.id, (
    SELECT COALESCE(jsonb_agg(p ORDER BY p), '[]'::jsonb) FROM (
      SELECT DISTINCT p FROM (
        SELECT e.p FROM jsonb_array_elements_text(r."permissions") AS e(p)
        WHERE e.p NOT IN (SELECT jsonb_array_elements_text('{rem}'::jsonb))
        UNION ALL SELECT jsonb_array_elements_text('{tgt}'::jsonb)
      ) s
    ) d
  ) AS perms
  FROM "roles" r WHERE r."name" = '{role}' AND jsonb_typeof(r."permissions") = 'array'
)
UPDATE "roles" r SET "permissions" = n.perms FROM n WHERE r.id = n.id AND r."permissions" IS DISTINCT FROM n.perms;
""")
    w("-- 2. role_configs: every feature toggle (true / false) and the menu items -----------------------------------")
    for role in T.ROLES:
        tg = jl(toggles(role)); sb = jl(T.SIDEBAR[role])
        w(f"""UPDATE "role_configs" rc SET "permissions" = rc."permissions" || '{tg}'::jsonb
WHERE rc."role" = '{role}' AND jsonb_typeof(rc."permissions") = 'object' AND NOT rc."permissions" @> '{tg}'::jsonb;
UPDATE "role_configs" rc SET "sidebar_items" = '{sb}'::jsonb
WHERE rc."role" = '{role}' AND rc."sidebar_items" IS DISTINCT FROM '{sb}'::jsonb;
""")
    w("-- 3. action-reauth: the policy-driven e-signature rows the operator answered (SUPER_ADMIN kept where stored) --")
    w("--    Only roles that exist on this server are written (the policy save refuses an unknown role: a site that")
    w("--    deleted a role, or a dev / test database seeded with fewer roles, must not be left unable to save it).")
    for k, roles in T.REAUTH.items():
        r = jl(list(roles))
        val = (f"""(CASE WHEN COALESCE("config_value"->'{k}', '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)\n"""
               f"""    || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('{r}'::jsonb) WITH ORDINALITY AS t(x, o)\n"""
               f"""                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb)""")
        w(f"""UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{{{k}}}',
  {val}, true)
WHERE "config_key" = 'action-reauth' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'{k}' IS DISTINCT FROM
  {val};""")
    w("")
    w("-- 4. Admin dashboard: Total Users only (no audit-trail / notifications counts, no Filter Cleaning Analytics) --")
    dc = jl(T.DASHBOARD_CARDS_ADMIN)
    w(f"""UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{{roles,ADMIN}}', '{dc}'::jsonb, true)
WHERE "config_key" = 'dashboard-cards' AND jsonb_typeof("config_value"->'roles') = 'object'
  AND "config_value"->'roles'->'ADMIN' IS DISTINCT FROM '{dc}'::jsonb;
""")
    w("-- 5. Export formats: PDF only on every export surface for the six roles (Excel is a Super Admin's only) ------")
    pdf = jl({s: 'PDF' for s in surfaces})
    for role in T.ROLES:
        w(f"""UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{{{role}}}', COALESCE("config_value"->'{role}', '{{}}'::jsonb) || '{pdf}'::jsonb, true)
WHERE "config_key" = 'export-options' AND jsonb_typeof("config_value") = 'object'
  AND NOT COALESCE("config_value"->'{role}', '{{}}'::jsonb) @> '{pdf}'::jsonb;""")
    w("")
    w("-- 6. Quality Notifications: seen by Supervisor, Manager, QA and Shift Officer (ADMIN removed) ------------------")
    qv = jl(T.QNN_VISIBLE)
    qval = (f"""COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('{qv}'::jsonb) WITH ORDINALITY AS t(x, o)\n"""
            f"""                 WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb)""")
    w(f"""UPDATE "system_config" SET "config_value" = jsonb_set("config_value", '{{visibleRoles}}', {qval}, true)
WHERE "config_key" = 'qnn-notifications' AND jsonb_typeof("config_value") = 'object'
  AND "config_value"->'visibleRoles' IS DISTINCT FROM {qval};""")
    open(path, 'w', encoding='utf-8', newline='\n').write('\n'.join(L) + '\n')

if __name__ == '__main__':
    base, sql = sys.argv[1], sys.argv[2]
    surfaces = edit_baseline(base, '--report' in sys.argv)
    write_sql(sql, surfaces)
    print('surfaces', surfaces)
