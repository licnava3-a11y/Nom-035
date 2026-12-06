import { test, expect } from '../fixtures/authenticated';
import type { Page } from '@playwright/test';
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '../../server/routers';
import { randomBytes } from 'node:crypto';

type ApiOutputs = inferRouterOutputs<AppRouter>;
type RulesOutputs = ApiOutputs['committeeOperatingRules'];

// La fixture hace login HTTP real y exige DB test/servidor loopback antes de
// ceder la página. Ninguna escritura o recuperación se simula desde el spec.
async function query<T>(page: Page, procedure: string, input?: unknown): Promise<T> {
  const suffix = input === undefined ? '' : `?input=${encodeURIComponent(JSON.stringify({ json: input }))}`;
  const response = await page.context().request.get(`/api/trpc/${procedure}${suffix}`);
  expect(response.ok(), `${procedure}: HTTP real`).toBe(true);
  const envelope = await response.json();
  expect(envelope.error, `${procedure}: sin error tRPC`).toBeUndefined();
  expect(envelope.result).toBeDefined();
  return (envelope.result.data?.json ?? envelope.result.data) as T;
}

async function openNewRule(page: Page) {
  await page.goto('/committee-operating-rules');
  await expect(page.getByRole('heading', { name: 'Bases de Funcionamiento del Comité', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Nueva Base de Funcionamiento', exact: true }).click();
  await expect(page.locator('[data-slot="card-title"]').getByText('Crear Bases de Funcionamiento', { exact: true })).toBeVisible();
  await expect(page.locator('textarea#objectives')).toBeVisible();
}

const objectivesError = /debe tener al menos 50 caracteres/;
const autosaveStatus = /^(Guardando\.\.\.|Guardado)$/;
const validObjectives = 'Establecer los lineamientos y procedimientos para el funcionamiento efectivo del comité de prevención de riesgos psicosociales, garantizando el cumplimiento de la NOM-035-STPS-2018 y promoviendo un entorno laboral saludable.';

test.describe('Workflow de Aprobación de Bases de Funcionamiento', () => {
  test('Crear y aprobar base de funcionamiento completa', async ({ authenticatedPage: page }) => {
    // El autoguardado esperado tiene intervalo de 30s; no dejar que el timeout
    // global de 30s impida observar el requisito. Asserts soft no ocultan fallos
    // y permiten probar también los pasos de creación/aprobación implementados.
    test.setTimeout(120_000);
    await openNewRule(page);
    const objectives = page.locator('textarea#objectives');
    await objectives.fill('Objetivo de prueba corto');
    await expect.soft(page.getByText(objectivesError), 'Requisito original: validación mínima en tiempo real').toBeVisible();
    await objectives.fill(validObjectives);
    await expect(page.getByText(objectivesError)).toHaveCount(0);

    // Todos los campos obligatorios del contrato real, no solo los seis del spec antiguo.
    const version = `W${randomBytes(4).toString('hex')}`;
    await page.getByLabel('Versión', { exact: true }).fill(version);
    const fields: Record<string, string> = {
      structure: 'El comité estará conformado por representantes de la empresa y de los trabajadores, con tres integrantes sintéticos para esta prueba aislada.',
      roles: 'Coordinador: dirigir sesiones. Secretario: elaborar minutas. Vocales: participar en investigaciones y proponer medidas preventivas para el comité.',
      meetingFrequency: 'Reuniones ordinarias mensuales y extraordinarias ante situaciones urgentes de riesgo psicosocial.',
      quorum: 'Se requiere la presencia de al menos el cincuenta por ciento más uno de los integrantes para sesionar y tomar decisiones válidas.',
      decisionMaking: 'Las decisiones se adoptarán por mayoría simple de los integrantes presentes y quedarán asentadas en la minuta.',
      communication: 'Se utilizarán comunicaciones internas documentadas, con seguimiento de acuerdos por el secretario del comité.',
      caseHandling: 'Los casos se recibirán confidencialmente, se investigarán en treinta días hábiles y se emitirán recomendaciones de atención y seguimiento.',
      confidentiality: 'Todos los integrantes firmarán un compromiso de confidencialidad y compartirán la información únicamente con personas autorizadas.',
      amendments: 'Las modificaciones serán aprobadas por el comité y quedarán registradas en una nueva versión de estas bases.',
      signatures: '[]',
    };
    for (const [id, value] of Object.entries(fields)) await page.locator(`textarea#${id}`).fill(value);
    await expect.soft(page.getByText(autosaveStatus).first(), 'Requisito original: indicador de guardado automático').toBeVisible({ timeout: 35_000 });

    const createResponsePromise = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/trpc/committeeOperatingRules.create');
    await page.getByRole('button', { name: 'Crear', exact: true }).click();
    const createResponse = await createResponsePromise;
    expect(createResponse.ok()).toBe(true);
    await expect(page.getByText('Bases de funcionamiento creadas', { exact: true })).toBeVisible();
    const row = page.getByRole('row').filter({ has: page.getByRole('cell', { name: version, exact: true }) });
    await expect(row).toBeVisible();
    await expect(row.getByText('Borrador', { exact: true })).toBeVisible();
    // httpBatchLink entrega un arreglo aun para una sola mutación, no un objeto
    // { result }. Confirmar éxito con lectura HTTP independiente del ID persistido
    // también evita depender de Network.getResponseBody del navegador (Firefox).
    const matches = (await query<RulesOutputs['list']>(page, 'committeeOperatingRules.list'))
      .filter(rule => rule.version === version);
    expect(matches, 'La versión única creada por UI debe existir una sola vez en el backend').toHaveLength(1);
    const created = matches[0];
    expect(Number.isSafeInteger(created.id) && created.id > 0).toBe(true);
    const saved = await query<RulesOutputs['getById']>(page, 'committeeOperatingRules.getById', { id: created.id });
    expect(saved).toMatchObject({ id: created.id, version, objectives: validObjectives, status: 'draft', ...fields });
    // Primer control del row real es Ver Detalle; no hay aria-label Enviar a revisión.
    await row.getByRole('button').first().click();
    await expect(page.locator('[data-slot="card-title"]').getByText(`Bases de Funcionamiento - ${version}`, { exact: true })).toBeVisible();
    await expect(page.getByText(validObjectives, { exact: true })).toBeVisible();

    // Revisión real: solicitud de aprobación dirigida al mismo usuario de test.
    const user = await query<NonNullable<ApiOutputs['auth']['me']>>(page, 'auth.me');
    expect(saved.createdBy).toBe(user.id);
    const members = await query<ApiOutputs['committee']['list']>(page, 'committee.list');
    expect(members.some(member => member.userId === user.id), 'Usuario autenticado en el comité sintético').toBe(true);
    await page.getByRole('button', { name: 'Solicitar Aprobaciones', exact: true }).click();
    const requestDialog = page.getByRole('dialog', { name: 'Solicitar Aprobaciones', exact: true });
    await expect(requestDialog).toBeVisible();
    await requestDialog.getByRole('combobox').first().click();
    // No seleccionar una opción vacía ni forzar IDs coincidentes: member.name/id
    // vs API userName/userId es un bloqueo de producto si el nombre no aparece.
    expect(user.name, 'El usuario autenticado debe tener un nombre de aprobador visible').toBeTruthy();
    await page.getByRole('option', { name: user.name!, exact: true }).click();
    await requestDialog.getByRole('button', { name: 'Enviar Solicitudes', exact: true }).click();
    await expect(requestDialog).toBeHidden();
    await expect(page.getByText('Solicitudes enviadas', { exact: true })).toBeVisible();
    const workflow = page.locator('[data-slot="card"]').filter({
      has: page.locator('[data-slot="card-title"]').getByText('Estado de Aprobaciones', { exact: true }),
    });
    await expect(workflow.getByText('Pendiente', { exact: true })).toBeVisible();
    const pending = await query<RulesOutputs['getApprovalStatus']>(
      page, 'committeeOperatingRules.getApprovalStatus', { operatingRuleId: created.id },
    );
    expect(pending.summary.total).toBe(1);
    expect(pending.approvals[0].approverId).toBe(user.id);
    expect(pending.approvals[0].status).toBe('pending');

    await workflow.getByRole('button', { name: 'Firmar', exact: true }).click();
    const signDialog = page.getByRole('dialog', { name: 'Firmar Aprobación', exact: true });
    await expect(signDialog).toBeVisible();
    const canvas = signDialog.locator('canvas');
    await canvas.scrollIntoViewIfNeeded();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + 20, box!.y + 60);
    await page.mouse.down();
    await page.mouse.move(box!.x + 70, box!.y + 25, { steps: 8 });
    await page.mouse.move(box!.x + 120, box!.y + 80, { steps: 8 });
    await page.mouse.up();
    await signDialog.getByRole('button', { name: 'Confirmar Firma', exact: true }).click();
    await expect(signDialog).toBeHidden();
    await expect(workflow.getByText('Firmado', { exact: true })).toBeVisible();
    await expect(workflow.getByText('Aprobado', { exact: true })).toBeVisible();
    await expect(page.getByText('¡Todas las aprobaciones completadas!', { exact: true })).toBeVisible();
    const approved = await query<RulesOutputs['getById']>(page, 'committeeOperatingRules.getById', { id: created.id });
    expect(approved.status).toBe('active');
    expect(approved.approvedBy).toBe(user.id);
    await page.reload();
    await expect(row.getByText('Activo', { exact: true })).toBeVisible();
    const persisted = await query<RulesOutputs['getApprovalStatus']>(
      page, 'committeeOperatingRules.getApprovalStatus', { operatingRuleId: created.id },
    );
    expect(persisted.summary).toMatchObject({ total: 1, signed: 1, allApproved: true });
    expect(persisted.approvals[0].signatureData).toMatch(/^data:image\/png;base64,/);
  });

  test('Validación en tiempo real funciona correctamente', async ({ authenticatedPage: page }) => {
    await openNewRule(page);
    const objectives = page.locator('textarea#objectives');
    await objectives.fill('Texto corto');
    await expect(page.getByText(objectivesError)).toBeVisible();
    await expect(objectives).toHaveClass(/border-red/);
    await objectives.fill(validObjectives);
    await expect(page.getByText(objectivesError)).toHaveCount(0);
    await expect(objectives).not.toHaveClass(/border-red/);
  });

  test('Confirmación de salida con cambios sin guardar', async ({ authenticatedPage: page }) => {
    await openNewRule(page);
    const text = 'Este es un cambio sin guardar que debería activar la confirmación de salida del formulario.';
    await page.locator('textarea#objectives').fill(text);
    await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
    const discard = page.getByRole('alertdialog', { name: '¿Descartar cambios?', exact: true });
    await expect(discard).toBeVisible();
    await discard.getByRole('button', { name: 'Continuar editando', exact: true }).click();
    await expect(discard).toBeHidden();
    await expect(page.locator('textarea#objectives')).toHaveValue(text);
  });

  test('Recuperación de borradores al volver', async ({ authenticatedPage: page }) => {
    test.setTimeout(75_000);
    await openNewRule(page);
    const text = 'Este es un borrador que debería recuperarse automáticamente cuando vuelva a abrir el formulario de creación.';
    await page.locator('textarea#objectives').fill(text);
    await expect(page.getByText(/^Guardado$/), 'El borrador debe guardarse realmente antes de salir').toBeVisible({ timeout: 35_000 });
    // Recarga de navegador real: no desactivar beforeunload ni escribir localStorage.
    page.once('dialog', async dialog => { await dialog.accept(); });
    await page.reload();
    await expect(page.getByRole('button', { name: 'Nueva Base de Funcionamiento', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Nueva Base de Funcionamiento', exact: true }).click();
    await expect(page.locator('textarea#objectives')).toHaveValue(text);
    await expect(page.getByText('Borrador recuperado', { exact: true })).toBeVisible();
  });
});
