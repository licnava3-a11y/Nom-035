import { test, expect } from '../fixtures/authenticated';
import type { Locator, Page } from '@playwright/test';
import { singleTrpcEnvelope } from '../fixtures/trpc-envelope';

// Semillas legítimas obligatorias: ver spec-requirements.md. La fixture valida
// DB descartable y servidor loopback antes de permitir cualquier click mutante.
const seeds = {
  searchVersion: 'E2E-BUSQ',
  searchQuery: 'E2E búsqueda base sintética',
  minutePlace: 'E2E Sala Confirmación',
  deleteMinutePlace: 'E2E Sala Eliminación',
  department: 'E2E Departamento Confirmación',
  assessment: 'E2E Evaluación Confirmación',
  expense: 'E2E-GASTO-CONF',
  certificate: 'E2E Certificado Confirmación',
};

async function query<T>(page: Page, procedure: string, input?: unknown): Promise<T> {
  const suffix = input === undefined ? '' : `?input=${encodeURIComponent(JSON.stringify({ json: input }))}`;
  const response = await page.context().request.get(`/api/trpc/${procedure}${suffix}`);
  expect(response.ok(), `${procedure}: respuesta HTTP real`).toBe(true);
  const envelope = singleTrpcEnvelope(await response.json());
  expect(envelope.error, `${procedure}: sin error tRPC`).toBeUndefined();
  expect(envelope.result).toBeDefined();
  const data = envelope.result!.data;
  return (data && typeof data === 'object' && 'json' in data ? data.json : data) as T;
}

async function openSearch(page: Page) {
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: /^Bienvenido,/ })).toBeVisible();
  // La implementación acepta Ctrl+k (minúscula), incluso en WebKit/móviles.
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Búsqueda Global' });
  await expect(dialog).toBeVisible();
  return { dialog, input: dialog.getByPlaceholder('Buscar bases de funcionamiento...') };
}

async function openMinute(page: Page, place = seeds.minutePlace) {
  const data = await query<{ minutes: Array<{ id: number; meetingPlace: string; status: string }> }>(
    page, 'committeeMinutes.list', { status: 'all' },
  );
  const minute = data.minutes.find(item => item.meetingPlace === place);
  expect(minute, `Semilla de minuta real obligatoria: ${place}`).toBeDefined();
  expect(minute!.status, 'Estado admitido por el esquema real').toBe('borrador');
  await page.goto('/committee-minutes');
  const card = page.locator('[data-slot="card"]').filter({ hasText: place }).last();
  // UI actual consume lugar/status draft en vez de meetingPlace/borrador.
  // No falsear la semilla: estos asserts exponen ese bloqueo de producto.
  await expect(card).toBeVisible();
  return { item: card, id: minute!.id, procedure: 'committeeMinutes.delete' };
}

async function openDepartment(page: Page) {
  const data = await query<{ data: Array<{ name: string; employeeCount: number | string }> }>(
    page, 'departments.list', { search: seeds.department, page: 1, pageSize: 10 },
  );
  const department = data.data.find(item => item.name === seeds.department);
  expect(department, 'Departamento sintético con empleados obligatorio').toBeDefined();
  expect(Number(department!.employeeCount)).toBeGreaterThan(0);
  await page.goto('/departments');
  await page.getByPlaceholder('Buscar departamentos...').fill(seeds.department);
  const item = page.getByRole('row').filter({ has: page.getByRole('cell', { name: seeds.department, exact: true }) });
  await expect(item).toBeVisible();
  await expect(item.getByRole('cell').nth(3)).toHaveText(String(department!.employeeCount));
  return { item };
}

async function openAssessment(page: Page) {
  await page.goto('/assessments');
  const item = page.locator('[data-slot="card"]').filter({
    has: page.locator('[data-slot="card-title"]').getByText(seeds.assessment, { exact: true }),
  });
  await expect(item).toBeVisible();
  return { item };
}

async function openConfirmation(page: Page, item: Locator, title: string) {
  // El contrato es el control accesible, no la clase interna de una librería SVG.
  const button = item.getByRole('button', { name: /^Eliminar\b/ });
  await expect(button).toHaveCount(1);
  await expect(button).toBeVisible();
  await expect(button).toBeEnabled();
  await button.click();
  const dialog = page.getByRole('alertdialog', { name: title });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function cancelConfirmation(dialog: Locator, item: Locator) {
  await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(item).toBeVisible();
}

test.describe('Búsqueda Global (Ctrl+K)', () => {
  test('Abrir búsqueda con Ctrl+K', async ({ authenticatedPage: page }) => {
    const { input } = await openSearch(page);
    await expect(input).toBeFocused();
  });

  test('Búsqueda funciona correctamente', async ({ authenticatedPage: page }) => {
    const { dialog, input } = await openSearch(page);
    await input.fill(seeds.searchQuery);
    const data = await query<{ results: Array<{ id: number; version: string; objectives: string }> }>(
      page, 'committeeOperatingRules.searchOperatingRules', { query: seeds.searchQuery },
    );
    const rule = data.results.find(result => result.version === seeds.searchVersion);
    expect(rule, 'La búsqueda HTTP real debe devolver la base sintética').toBeDefined();
    expect(rule!.objectives).toContain(seeds.searchQuery);
    // GlobalSearch muestra la versión, no role=option ni search-result.
    await expect(dialog.locator('[data-slot="card"]').filter({ hasText: `v${seeds.searchVersion}` })).toHaveCount(1);
    await expect(dialog.getByText(`v${seeds.searchVersion}`, { exact: true })).toBeVisible();
  });

  test('Navegación a resultados funciona', async ({ authenticatedPage: page }) => {
    const { dialog, input } = await openSearch(page);
    await input.fill(seeds.searchQuery);
    const data = await query<{ results: Array<{ id: number; version: string }> }>(
      page, 'committeeOperatingRules.searchOperatingRules', { query: seeds.searchQuery },
    );
    const rule = data.results.find(result => result.version === seeds.searchVersion);
    expect(rule, 'Resultado sintético navegable obligatorio').toBeDefined();
    await dialog.locator('[data-slot="card"]').filter({ hasText: `v${seeds.searchVersion}` }).click();
    await expect(page).toHaveURL(new RegExp(`/committee-operating-rules\\?edit=${rule!.id}$`));
    await expect(dialog).toBeHidden();
    // El destino debería abrir el documento seleccionado, no solamente su lista.
    await expect(page.locator('[data-slot="card-title"]').getByText(`Bases de Funcionamiento - ${seeds.searchVersion}`, { exact: true })).toBeVisible();
  });

  test('Cerrar búsqueda con Escape', async ({ authenticatedPage: page }) => {
    const { dialog } = await openSearch(page);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  test('Búsqueda vacía muestra mensaje apropiado', async ({ authenticatedPage: page }) => {
    const { dialog, input } = await openSearch(page);
    const term = 'xyzabc123notfound';
    await input.fill(term);
    await expect(dialog.getByText(`No se encontraron resultados para "${term}"`, { exact: true })).toBeVisible();
    await expect(dialog.locator('[data-slot="card"]')).toHaveCount(0);
  });
});

test.describe('Confirmaciones en Acciones Destructivas', () => {
  test('Confirmación antes de eliminar minuta del comité', async ({ authenticatedPage: page }) => {
    const { item } = await openMinute(page);
    const dialog = await openConfirmation(page, item, '¿Eliminar minuta?');
    await expect(dialog.getByText('Esta acción no se puede deshacer. La minuta será eliminada permanentemente.', { exact: true })).toBeVisible();
    await expect(dialog.getByText(/Se eliminarán todos los acuerdos, asistentes y firmas asociadas/)).toBeVisible();
    await cancelConfirmation(dialog, item);
  });

  test('Confirmación antes de eliminar departamento', async ({ authenticatedPage: page }) => {
    const { item } = await openDepartment(page);
    // Radix oculta el fondo del árbol accesible mientras el modal está abierto.
    // Capturar el conteo real ya contrastado con API antes de abrirlo.
    const employees = await item.getByRole('cell').nth(3).textContent();
    const dialog = await openConfirmation(page, item, '¿Estás seguro?');
    await expect(dialog).toContainText(`Se eliminará el departamento "${seeds.department}" permanentemente.`);
    await expect(dialog.getByText(`Advertencia: Este departamento tiene ${employees!.trim()} empleado(s) asignado(s).`, { exact: true })).toBeVisible();
    await cancelConfirmation(dialog, item);
  });

  test('Confirmación antes de eliminar evaluación', async ({ authenticatedPage: page }) => {
    const { item } = await openAssessment(page);
    const dialog = await openConfirmation(page, item, '¿Eliminar evaluación?');
    await expect(dialog.getByRole('button', { name: 'Eliminar', exact: true })).toHaveClass(/bg-destructive/);
    await expect(dialog.getByText(/Se eliminarán todas las preguntas, respuestas y resultados/)).toBeVisible();
    await cancelConfirmation(dialog, item);
  });

  test('Confirmación antes de eliminar solicitud de gasto', async ({ authenticatedPage: page }) => {
    await page.goto('/administrative/expense-requests');
    const item = page.getByRole('row').filter({ has: page.getByRole('cell', { name: seeds.expense, exact: true }) });
    await expect(item).toBeVisible();
    const dialog = await openConfirmation(page, item, '¿Eliminar solicitud de gasto?');
    await expect(dialog.getByText(/Se eliminará la solicitud y todos sus documentos adjuntos/)).toBeVisible();
    await cancelConfirmation(dialog, item);
  });

  test('Confirmación antes de eliminar certificado digital', async ({ authenticatedPage: page }) => {
    await page.goto('/efirma-sat');
    const item = page.getByRole('row').filter({ has: page.getByRole('cell', { name: seeds.certificate, exact: true }) });
    await expect(item).toBeVisible();
    const dialog = await openConfirmation(page, item, '¿Eliminar certificado digital?');
    await expect(dialog.getByText(/Se eliminará el certificado, la llave privada y todos los registros de validación/)).toBeVisible();
    await cancelConfirmation(dialog, item);
  });

  test('Confirmar eliminación ejecuta la acción', async ({ authenticatedPage: page }) => {
    const { item, id, procedure } = await openMinute(page, seeds.deleteMinutePlace);
    const dialog = await openConfirmation(page, item, '¿Eliminar minuta?');
    let alertMessage: string | undefined;
    page.once('dialog', async notification => {
      expect(notification.type()).toBe('alert');
      alertMessage = notification.message();
      await notification.accept();
    });
    const responsePromise = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/trpc/${procedure}`);
    await dialog.getByRole('button', { name: 'Eliminar', exact: true }).click();
    const response = await responsePromise;
    expect(response.ok(), 'El backend real confirmó la eliminación').toBe(true);
    // Firefox puede fallar en Network.getResponseBody después de la alerta nativa
    // aunque el cliente ya procesó el éxito. No repetir DELETE ni interceptar red:
    // exigir su onSuccess observable y confirmar el ID con lecturas independientes.
    await expect.poll(() => alertMessage).toBe('Minuta eliminada exitosamente');
    await expect(item).toHaveCount(0);
    const after = await query<{ minutes: Array<{ id: number; meetingPlace: string | null }> }>(page, 'committeeMinutes.list', { status: 'all' });
    expect(after.minutes.some(minute => minute.id === id), 'La minuta concreta ya no existe en API real').toBe(false);
    expect(after.minutes.some(minute => minute.meetingPlace === seeds.minutePlace), 'La otra minuta se conserva; no aceptar una lista vacía engañosa').toBe(true);
    await page.reload();
    await expect(page.getByText(seeds.deleteMinutePlace, { exact: false })).toHaveCount(0);
    await expect(page.getByText(seeds.minutePlace, { exact: false })).toBeVisible();
  });

  test('Componente ConfirmDialog es reutilizable', async ({ authenticatedPage: page }) => {
    // Verifica el contrato de diálogo compartido; no atribuye una implementación
    // React interna (Departments usa directamente AlertDialog).
    for (const target of [
      { open: openMinute, title: '¿Eliminar minuta?' },
      { open: openDepartment, title: '¿Estás seguro?' },
      { open: openAssessment, title: '¿Eliminar evaluación?' },
    ]) {
      await test.step(target.title, async () => {
        const { item } = await target.open(page);
        const dialog = await openConfirmation(page, item, target.title);
        await expect(dialog.getByRole('button', { name: 'Cancelar', exact: true })).toBeVisible();
        await expect(dialog.getByRole('button', { name: 'Eliminar', exact: true })).toBeVisible();
        await expect(dialog).toHaveAttribute('aria-labelledby', /\S+/);
        await expect(dialog).toHaveAttribute('aria-describedby', /\S+/);
        await cancelConfirmation(dialog, item);
      });
    }
  });
});

test.describe('Accesibilidad de Confirmaciones', () => {
  test('Dialog de confirmación tiene roles ARIA correctos', async ({ authenticatedPage: page }) => {
    const { item } = await openMinute(page);
    const dialog = await openConfirmation(page, item, '¿Eliminar minuta?');
    await expect(dialog).toHaveAttribute('aria-labelledby', /\S+/);
    await expect(dialog).toHaveAttribute('aria-describedby', /\S+/);
    const label = await dialog.getAttribute('aria-labelledby');
    const description = await dialog.getAttribute('aria-describedby');
    await expect(page.locator(`[id="${label}"]`)).toHaveText('¿Eliminar minuta?');
    await expect(page.locator(`[id="${description}"]`)).toContainText('Esta acción no se puede deshacer.');
    await cancelConfirmation(dialog, item);
  });

  test('Focus trap funciona en dialog de confirmación', async ({ authenticatedPage: page }) => {
    const { item } = await openMinute(page);
    const dialog = await openConfirmation(page, item, '¿Eliminar minuta?');
    await expect(dialog.getByRole('button', { name: 'Cancelar', exact: true })).toBeFocused();
    for (let index = 0; index < 4; index += 1) {
      await page.keyboard.press('Tab');
      await expect.poll(() => dialog.evaluate(element => element.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press('Shift+Tab');
    await expect.poll(() => dialog.evaluate(element => element.contains(document.activeElement))).toBe(true);
    await cancelConfirmation(dialog, item);
  });

  test('Escape cierra el dialog de confirmación', async ({ authenticatedPage: page }) => {
    const { item } = await openMinute(page);
    const dialog = await openConfirmation(page, item, '¿Eliminar minuta?');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(item).toBeVisible();
  });
});
