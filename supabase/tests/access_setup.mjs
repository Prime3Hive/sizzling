// Shared set-up for the access tests: the harness plus the real shape of the
// role tables, with 20261226600000 applied.
import fs from 'fs';
import { boot, MIG } from './harness.mjs';
export { MIG };
export async function bootAccess() {
  const db = await boot();
  await db.exec(`
    DROP FUNCTION public.is_admin(uuid) CASCADE; DROP FUNCTION public.has_department_permission(uuid, text, text) CASCADE;
    DROP FUNCTION public.has_role(uuid, text) CASCADE;
    CREATE TYPE public.app_role AS ENUM ('admin', 'manager', 'employee', 'hr');
    CREATE FUNCTION public.is_admin(_user_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = 'admin' AND role_status = 'approved') $$;
    CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role::text AND role_status = 'approved') $$;
    CREATE FUNCTION public.has_department_permission(_user_id uuid, _module text, _action text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
    CREATE FUNCTION public.fn_has_module_permission(_user_id uuid, _module text, _action text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
    ALTER TABLE user_roles ADD COLUMN id uuid DEFAULT gen_random_uuid(), ADD COLUMN department_id uuid, ADD COLUMN assigned_by uuid, ADD COLUMN assigned_at timestamptz;
    ALTER TABLE user_roles ADD CONSTRAINT user_roles_user_key UNIQUE (user_id);
    CREATE TABLE departments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text);
    CREATE TABLE department_permissions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), department_id uuid, module_name text,
      can_view boolean DEFAULT false, can_create boolean DEFAULT false, can_update boolean DEFAULT false, can_delete boolean DEFAULT false);
    CREATE TABLE user_permissions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, module_name text,
      can_view boolean DEFAULT false, can_create boolean DEFAULT false, can_update boolean DEFAULT false, can_delete boolean DEFAULT false, UNIQUE (user_id, module_name));
    ALTER TABLE user_permissions ENABLE ROW LEVEL SECURITY;
    ALTER TABLE user_roles ENABLE ROW LEVEL SECURITY;
    CREATE FUNCTION public.fn_is_approved_user(_user_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT _user_id IS NOT NULL AND EXISTS (SELECT 1 FROM user_roles WHERE user_id = _user_id AND role_status = 'approved') $$;
    CREATE TABLE staff_profiles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), full_name text, linked_user_id uuid, employment_status text DEFAULT 'active', exit_date date);
    CREATE TABLE notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, title text NOT NULL, message text NOT NULL, type text NOT NULL DEFAULT 'info', read boolean NOT NULL DEFAULT false, related_id uuid, created_at timestamptz DEFAULT now());
    CREATE TABLE payroll_records (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, staff_profile_id uuid, net_pay numeric, status varchar DEFAULT 'pending', paid_at timestamptz);
    ALTER TABLE payroll_records ENABLE ROW LEVEL SECURITY;
    ALTER TABLE auth.users ADD COLUMN banned_until timestamptz, ADD COLUMN last_sign_in_at timestamptz;
    CREATE TABLE auth.sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid);
  `);
  await db.exec(fs.readFileSync(MIG + '20261226600000_access_controls.sql', 'utf8'));
  const one = async (sql) => (await db.query(sql)).rows[0];
  const as = (id, aal = 'aal1') => db.exec(`SELECT set_config('test.uid', '${id ?? ''}', false); SELECT set_config('request.jwt.claims', '${id ? JSON.stringify({ sub: id, aal }) : ''}', false)`);
  const mkUser = async (role, name, status = 'approved', dept = null, email = null) => {
    const id = (await one(`INSERT INTO auth.users (email, email_confirmed_at) VALUES (${email ? `'${email}'` : 'NULL'}, now()) RETURNING id`)).id;
    await db.exec(`INSERT INTO profiles VALUES ('${id}', '${name}');
      INSERT INTO user_roles (user_id, role, role_status, department_id) VALUES ('${id}', '${role}', '${status}', ${dept ? `'${dept}'` : 'NULL'})`);
    return id;
  };
  let pass = 0, fail = 0;
  const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(cond ? 'PASS' : 'FAIL', name, cond ? '' : extra); };
  const throws = async (name, sql, re) => { try { await db.exec(sql); ok(name, false, 'no error'); } catch (e) { ok(name, re.test(e.message), e.message.slice(0, 200)); } };
  const done = () => { console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0); };
  return { db, one, as, mkUser, ok, throws, done };
}
