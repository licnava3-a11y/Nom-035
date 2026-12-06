import mysql from 'mysql2/promise';
import { assertDisposableDatabase } from './guard.mjs';

export async function resetSyntheticScenarioData() {
  assertDisposableDatabase();
  const connection = await mysql.createConnection(process.env.DATABASE_URL!);
  try {
    const [users] = await connection.query<mysql.RowDataPacket[]>('SELECT id, openId, email FROM users ORDER BY id');
    if (users.length < 3 || users.some(user => !user.openId.startsWith('e2e_') || !user.email?.endsWith('@example.invalid'))) {
      throw new Error('Reset requires exclusively synthetic E2E users');
    }
    const admin = users.find(user => user.email === process.env.E2E_ADMIN_EMAIL);
    const pending = users.find(user => user.openId === 'e2e_pending_approver');
    const signed = users.find(user => user.openId === 'e2e_signed_approver');
    if (!admin || !pending || !signed) throw new Error('Synthetic identities missing');
    // Discover real FK dependents and delete children first. Never disable FK
    // checks, truncate tables, or invent columns/statuses to satisfy the UI.
    const [relations] = await connection.query<mysql.RowDataPacket[]>(
      `SELECT TABLE_NAME AS child, REFERENCED_TABLE_NAME AS parent FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL`);
    const roots = new Set(['committee_operating_rules', 'committee_minutes', 'departments', 'assessments',
      'expense_requests', 'digital_certificates', 'cases', 'committeeMembers', 'notifications']);
    const walk = (table: string, visiting: Set<string>, done: Set<string>, order: string[]) => {
      if (done.has(table)) return;
      if (visiting.has(table)) throw new Error('Unexpected cyclic E2E cleanup relationship');
      visiting.add(table);
      for (const edge of relations) if (edge.parent === table && edge.child !== table) walk(edge.child, visiting, done, order);
      visiting.delete(table); done.add(table); order.push(table);
    };
    const order: string[] = []; const done = new Set<string>();
    for (const root of roots) walk(root, new Set(), done, order);
    await connection.beginTransaction();
    for (const table of order) {
      if (!/^[a-zA-Z0-9_]+$/.test(table)) throw new Error('Invalid E2E cleanup table');
      await connection.query(`DELETE FROM \`${table}\``);
    }
    const [department] = await connection.execute<mysql.ResultSetHeader>(
      'INSERT INTO departments (name, description, code) VALUES (?, ?, ?)',
      ['E2E Departamento Confirmación', 'Datos descartables sintéticos E2E', 'E2E-CONF']);
    const departmentId = department.insertId;
    for (let i = 0; i < 4; i++) await connection.execute(
      'INSERT INTO employees (firstName, lastName, email, employeeNumber, departmentId, gender, hireDate) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [`Persona E2E ${i + 1}`, 'Sintética', `employee-${i + 1}@example.invalid`, `E2E-${i + 1}`, departmentId, i % 2 ? 'female' : 'male', '2025-01-01']);
    for (const [i, type, status, days] of [[1, 'mobbing', 'open', 1], [2, 'stress', 'closed', 40]] as const) {
      await connection.execute(
        `INSERT INTO cases (caseNumber, reporterName, reporterEmail, caseType, description, status, priority, departmentId, assignedTo, createdAt, closedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, DATE_SUB(CURRENT_DATE, INTERVAL ? DAY), IF(?='closed', CURRENT_TIMESTAMP, NULL))`,
        [`E2E-CASO-${i}`, 'Persona sintética', `reporter-${i}@example.invalid`, type, 'Caso ficticio E2E sin persona real', status, i === 1 ? 'high' : 'medium', departmentId, admin.id, days, status]);
    }
    // Deliberately avoid equating committee row IDs to user IDs: real product
    // mapping bugs must remain observable in ApprovalWorkflow.
    await connection.execute('INSERT INTO committeeMembers (userId, position) VALUES (?, ?)', [admin.id, 'Presidente E2E']);
    const contents = ['E2E búsqueda base sintética', 'Comité sintético E2E', '[]', 'Mensual', 'Mayoría', 'Mayoría simple',
      'Canal interno sintético', 'Atención de casos sintéticos', 'Sin datos personales reales', '[]'];
    const ruleIds: number[] = [];
    for (const version of ['E2E-BUSQ', 'E2E-PEND', 'E2E-FIRM']) {
      const [rule] = await connection.execute<mysql.ResultSetHeader>(
        `INSERT INTO committee_operating_rules (version, effective_date, objectives, structure, roles, meeting_frequency, quorum, decision_making, communication, case_handling, confidentiality, signatures, created_by) VALUES (?, CURRENT_DATE, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [version, ...contents, admin.id]);
      ruleIds.push(rule.insertId);
      await connection.execute(
        `INSERT INTO committee_operating_rules_versions (operating_rule_id, version_number, version, effective_date, objectives, structure, roles, meeting_frequency, quorum, decision_making, communication, case_handling, confidentiality, signatures, created_by) VALUES (?, 1, ?, CURRENT_DATE, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [rule.insertId, version, ...contents, admin.id]);
    }
    const now = new Date(); const lastDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
    const pendingDay = now.getUTCDate() < 20 ? 20 : lastDay;
    const signedDay = now.getUTCDate() < 20 ? 21 : lastDay - 1;
    for (const [index, user, status, day] of [[1, pending, 'pending', pendingDay], [2, signed, 'signed', signedDay]] as const) {
      const deadline = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), day, 12));
      const [approval] = await connection.execute<mysql.ResultSetHeader>(
        `INSERT INTO operating_rules_approvals (operating_rule_id, approver_id, approver_role, approval_order, status, deadline, signed_at, signature_data) VALUES (?, ?, 'president', 1, ?, ?, ?, ?)`,
        [ruleIds[index], user.id, status, deadline, status === 'signed' ? now : null, status === 'signed' ? 'synthetic-local-signature-not-a-real-certificate' : null]);
      await connection.execute('INSERT INTO approval_calendar_events (approval_id, event_date, event_type) VALUES (?, ?, ?)', [approval.insertId, deadline, 'deadline']);
    }
    for (const [sessionNumber, place] of [[910001, 'E2E Sala Confirmación'], [910002, 'E2E Sala Eliminación']]) {
      await connection.execute(
        `INSERT INTO committee_minutes (folio, session_number, meeting_date, meeting_time, meeting_place, meeting_type, status, created_by) VALUES (?, ?, CURRENT_DATE, '09:00', ?, 'ordinaria', 'borrador', ?)`,
        [`MC-${sessionNumber}/${now.getUTCFullYear()}`, sessionNumber, place, admin.id]);
    }
    await connection.execute(
      `INSERT INTO assessments (title, description, passing_score, max_attempts, status, created_by) VALUES (?, ?, 70, 3, 'draft', ?)`,
      ['E2E Evaluación Confirmación', 'Evaluación ficticia E2E', admin.id]);
    await connection.execute(
      `INSERT INTO expense_requests (folio, solicitante_id, monto, moneda, concepto, categoria, fecha_solicitud, estado) VALUES (?, ?, '100.00', 'MXN', ?, 'otro', CURRENT_DATE, 'pendiente')`,
      ['E2E-GASTO-CONF', admin.id, 'E2E Solicitud Confirmación']);
    await connection.execute(
      `INSERT INTO digital_certificates (user_id, certificate_name, certificate_path, key_path, password_encrypted, valid_from, valid_until, issuer, serial_number) VALUES (?, ?, ?, ?, ?, DATE_SUB(CURRENT_DATE, INTERVAL 1 YEAR), DATE_ADD(CURRENT_DATE, INTERVAL 1 YEAR), 'E2E', 'E2E-CONF')`,
      [admin.id, 'E2E Certificado Confirmación', 'https://example.invalid/e2e.cer', 'https://example.invalid/e2e.key', 'synthetic-placeholder-not-a-private-key']);
    await connection.commit();
    return { syntheticAdminId: admin.id, users: users.length, departments: 1, employees: 4, cases: 2,
      operatingRules: 3, snapshots: 3, approvals: 2, calendarEvents: 2, minutes: 2,
      assessments: 1, expenseRequests: 1, digitalCertificates: 1, cleanupTables: order.length };
  } catch {
    await connection.rollback();
    throw new Error('Guarded synthetic E2E scenario reset failed (SQL parameters omitted)');
  } finally { await connection.end(); }
}
