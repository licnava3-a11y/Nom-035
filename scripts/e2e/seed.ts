import mysql from 'mysql2/promise';
import bcrypt from 'bcryptjs';
import { assertDisposableDatabase } from './guard.mjs';
import { resetSyntheticScenarioData } from './seed-data';

assertDisposableDatabase();
const email = process.env.E2E_ADMIN_EMAIL;
const password = process.env.E2E_ADMIN_PASSWORD;
if (!email?.endsWith('@example.invalid') || !password) throw new Error('Synthetic E2E credentials required');
const connection = await mysql.createConnection(process.env.DATABASE_URL!);
try {
  const [existing] = await connection.query<mysql.RowDataPacket[]>('SELECT COUNT(*) AS count FROM users');
  if (Number(existing[0].count) !== 0) throw new Error('E2E seed requires an empty disposable database');
  const passwordHash = await bcrypt.hash(password, 12);
  await connection.beginTransaction();
  const permissions = JSON.stringify({ can_view: true, can_create: true, can_edit: true, can_delete: true, can_approve: true, can_export: true });
  for (const [openId, name, userEmail, role, gender, salary, level] of [
    ['e2e_synthetic_admin', 'Administrador E2E Sintético', email, 'admin', 'Masculino', '20000.00', 'Directivo'],
    ['e2e_pending_approver', 'E2E Aprobador Pendiente', 'pending-e2e@example.invalid', 'committee', 'Femenino', '18000.00', 'Operativo'],
    ['e2e_signed_approver', 'E2E Aprobador Firmado', 'signed-e2e@example.invalid', 'committee', 'Masculino', '19000.00', 'Operativo'],
  ]) {
    const [user] = await connection.execute<mysql.ResultSetHeader>(
      `INSERT INTO users (openId, name, email, loginMethod, role, departamento, passwordHash, customPermissions, sexo, salario, nivelJerarquico) VALUES (?, ?, ?, 'local', ?, 'E2E Departamento', ?, ?, ?, ?, ?)`,
      [openId, name, userEmail, role, passwordHash, permissions, gender, salary, level]);
    await connection.execute('INSERT INTO terms_acceptance (user_id, version, ip_address, user_agent) VALUES (?, ?, ?, ?)',
      [user.insertId, '1.0', '127.0.0.1', 'synthetic-e2e-seed; not a real person consent']);
  }
  await connection.commit();
} catch {
  await connection.rollback();
  console.error('Synthetic E2E identities seed failed; transaction rolled back (sensitive SQL omitted)');
  process.exitCode = 1;
} finally { await connection.end(); }
if (!process.exitCode) {
  try { console.log(JSON.stringify({ seeded: true, termsAcceptedForSyntheticUsersOnly: true, ...await resetSyntheticScenarioData() })); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
