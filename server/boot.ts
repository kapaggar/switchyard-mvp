import { db } from './core.ts'
import { requireIt } from './util.ts'

const scoped = [
  'endpoints',
  'events',
  'feed',
  'drafts',
  'versions',
  'runs',
  'effects',
  'audit',
  'commands',
  'purges',
  'lookup',
  'app_sessions',
  'app_totp_steps',
]
export async function verifyRuntime() {
  const identity = (
    await db.query(`SELECT current_user='switchyard' AND current_user=session_user
 AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)
 AND NOT pg_has_role(current_user,d.datdba,'MEMBER')
 AND NOT has_schema_privilege(current_user,'public','CREATE')
 AND current_setting('row_security')='on' AS permitted
 FROM pg_roles CROSS JOIN pg_database d WHERE rolname=current_user AND d.datname=current_database()`)
  ).rows[0]
  requireIt(identity?.permitted, 503, 'unsafe_database_role')
  const tables = (
    await db.query(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='public' AND c.relkind='r' AND c.relname=ANY($1) AND c.relrowsecurity AND c.relforcerowsecurity
 AND NOT pg_has_role(current_user,c.relowner,'MEMBER')
 AND has_table_privilege(current_user,c.oid,'SELECT')
 AND EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid=c.oid AND p.polname='workspace')
 AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid=c.oid AND p.polname<>'workspace' AND p.polpermissive)`,
      [scoped],
    )
  ).rows
  requireIt(tables.length === scoped.length, 503, 'incomplete_database_schema')
  const routines = (
    await db.query(
      `SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace ns ON ns.oid=p.pronamespace
 WHERE ns.nspname='public' AND proname=ANY($1) AND NOT p.prosecdef AND has_function_privilege(current_user,p.oid,'EXECUTE')`,
      [['identify_route', 'record_hook', 'prepare_notice', 'finish_step', 'claim_run']],
    )
  ).rows[0]
  requireIt(routines.n === 5, 503, 'missing_database_routines')
}
