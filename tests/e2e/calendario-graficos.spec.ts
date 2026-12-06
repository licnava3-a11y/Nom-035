import { test, expect } from '../fixtures/authenticated';
import type { Locator, Page } from '@playwright/test';

type CalendarEvent = { operatingRuleId: number; approverName: string; ruleVersion: string; deadline: string; status: string };
type CalendarData = { events: Record<string, CalendarEvent[]>; totalEvents: number };
type CaseMetrics = { casesByMonth: Array<{ month: string; count: number | string }>; casesByType: Array<{ type: string; count: number | string }> };

async function query<T>(page: Page, procedure: string, input?: unknown): Promise<T> {
  const suffix = input === undefined ? '' : `?input=${encodeURIComponent(JSON.stringify({ json: input }))}`;
  const response = await page.context().request.get(`/api/trpc/${procedure}${suffix}`);
  expect(response.ok(), `${procedure}: HTTP real`).toBe(true);
  const envelope = await response.json();
  expect(envelope.error, `${procedure}: sin error tRPC`).toBeUndefined();
  expect(envelope.result).toBeDefined();
  return (envelope.result.data?.json ?? envelope.result.data) as T;
}

function card(page: Page, title: string) {
  return page.locator('[data-slot="card"]').filter({
    has: page.locator('[data-slot="card-title"]').getByText(title, { exact: true }),
  }).last();
}

async function openCalendar(page: Page) {
  await page.goto('/approval-calendar');
  await expect(page.locator('[data-slot="card-title"]').getByText('Calendario de Aprobaciones', { exact: true })).toBeVisible();
  const now = await page.evaluate(() => ({ year: new Date().getFullYear(), month: new Date().getMonth() + 1 }));
  const data = await query<CalendarData>(page, 'committeeOperatingRules.getApprovalCalendar', { ...now, status: 'all' });
  const events = Object.values(data.events).flat();
  expect(events.some(event => event.ruleVersion === 'E2E-PEND'), 'Deadline pendiente sintético obligatorio').toBe(true);
  expect(events.some(event => event.ruleVersion === 'E2E-FIRM'), 'Deadline firmado sintético obligatorio').toBe(true);
  const calendar = page.getByRole('region', { name: 'Calendario de aprobaciones', exact: true });
  await expect(calendar).toBeVisible();
  await expect(calendar).toContainText(`${data.totalEvents} aprobaciones programadas este mes`);
  return { calendar, data, now };
}

// Observación solamente de la instancia Chart.js ya montada por React:
// no añadir globals, parches, datos falsos ni cambios en aplicación.
type ChartState = {
  type: string;
  labels: string[];
  datasets: Array<{ label: string; data: number[] }>;
  points: Array<{ x: number; y: number }>;
  active: number;
  tooltipOpacity: number | undefined;
  tooltipTitle: string[] | undefined;
};

async function chartState(canvas: Locator): Promise<ChartState> {
  return canvas.evaluate(element => {
    const key = Object.keys(element).find(name => name.startsWith('__reactFiber$'));
    let fiber = key ? (element as any)[key] : undefined;
    let chart: any;
    for (let level = 0; fiber && level < 25 && !chart; level += 1, fiber = fiber.return) {
      let hook = fiber.memoizedState;
      for (let index = 0; hook && index < 30; index += 1, hook = hook.next) {
        const candidate = hook.memoizedState?.current;
        if (candidate?.canvas === element && typeof candidate.getDatasetMeta === 'function') {
          chart = candidate;
          break;
        }
      }
    }
    if (!chart) throw new Error('La instancia real de Chart.js aún no está montada');
    const points = chart.getDatasetMeta(0).data.map((point: any) => ({ x: point.x, y: point.y }));
    return {
      type: chart.config.type as string,
      labels: chart.data.labels as string[],
      datasets: chart.data.datasets.map((dataset: any) => ({ label: dataset.label as string, data: dataset.data as number[] })),
      points: points as Array<{ x: number; y: number }>,
      active: chart.getActiveElements().length as number,
      tooltipOpacity: chart.tooltip?.opacity as number | undefined,
      tooltipTitle: chart.tooltip?.title as string[] | undefined,
    };
  });
}

async function expectNonemptyChart(canvas: Locator) {
  await expect(canvas).toBeVisible();
  await expect.poll(async () => {
    const state = await chartState(canvas);
    return state.labels.length > 0 && state.datasets.some(dataset => dataset.data.some(value => Number(value) > 0));
  }, { message: 'Chart.js debe tener etiquetas y datos reales no vacíos' }).toBe(true);
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThan(100);
  expect(box!.height).toBeGreaterThan(100);
}

async function openDashboard(page: Page) {
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: /^Bienvenido,/ })).toBeVisible();
  await expectNonemptyChart(card(page, 'Distribución por Departamento').locator('canvas'));
}

async function openCaseMetrics(page: Page) {
  await page.goto('/cases/metrics');
  await expect(page.getByRole('heading', { name: 'Métricas de Casos', exact: true })).toBeVisible();
}

test.describe('Calendario de Deadlines', () => {
  test('Navegación entre meses funciona correctamente', async ({ authenticatedPage: page }) => {
    const { calendar, now } = await openCalendar(page);
    const title = calendar.getByRole('heading', { level: 2 });
    const currentMonth = await title.textContent();
    expect(currentMonth).toMatch(/\d{4}/);
    expect(currentMonth).toBe(new Date(now.year, now.month - 1, 1).toLocaleDateString('es-ES', { month: 'long', year: 'numeric' }));
    await calendar.getByRole('button', { name: 'Mes siguiente', exact: true }).click();
    await expect(title).not.toHaveText(currentMonth!);
    const nextMonth = await title.textContent();
    expect(nextMonth).not.toBe(currentMonth);
    expect(nextMonth).toBe(new Date(now.year, now.month, 1).toLocaleDateString('es-ES', { month: 'long', year: 'numeric' }));
    await calendar.getByRole('button', { name: 'Mes anterior', exact: true }).click();
    await expect(title).toHaveText(currentMonth!);
  });

  test('Filtros por tipo de evento funcionan', async ({ authenticatedPage: page }) => {
    // El calendario real clasifica aprobaciones por estado, no cursos/eventType.
    const { calendar, data, now } = await openCalendar(page);
    const pending = calendar.locator('[title="E2E Aprobador Pendiente - E2E-PEND"]');
    const signed = calendar.locator('[title="E2E Aprobador Firmado - E2E-FIRM"]');
    await expect(pending).toBeVisible();
    await expect(signed).toBeVisible();
    const filter = calendar.getByRole('combobox', { name: 'Filtrar aprobaciones por estado', exact: true });
    const statuses = page.getByRole('listbox', { name: 'Estados de aprobación', exact: true });
    await filter.click();
    await statuses.getByRole('option', { name: 'Completados', exact: true }).click();
    const completed = await query<CalendarData>(page, 'committeeOperatingRules.getApprovalCalendar', { ...now, status: 'completed' });
    expect(completed.totalEvents).toBeGreaterThan(0);
    expect(completed.totalEvents).toBeLessThan(data.totalEvents);
    expect(Object.values(completed.events).flat().every(event => event.status === 'signed')).toBe(true);
    await expect(calendar).toContainText(`${completed.totalEvents} aprobaciones programadas este mes`);
    await expect(pending).toHaveCount(0);
    await expect(signed).toBeVisible();
    await filter.click();
    await statuses.getByRole('option', { name: 'Todos', exact: true }).click();
    await expect(calendar).toContainText(`${data.totalEvents} aprobaciones programadas este mes`);
    await expect(pending).toBeVisible();
    await expect(signed).toBeVisible();
  });

  test('Click en evento muestra detalles', async ({ authenticatedPage: page }) => {
    const { calendar, data } = await openCalendar(page);
    const event = Object.values(data.events).flat().find(item => item.ruleVersion === 'E2E-PEND');
    expect(event).toBeDefined();
    await calendar.locator('[title="E2E Aprobador Pendiente - E2E-PEND"]').click();
    await expect(page).toHaveURL(new RegExp(`/committee-operating-rules\\?id=${event!.operatingRuleId}$`));
    // UI real navega al documento, no modal. Debe mostrar el detalle seleccionado.
    const detail = card(page, 'Bases de Funcionamiento - E2E-PEND');
    await expect(detail).toBeVisible();
    await expect(detail.getByRole('heading', { name: 'Objetivos del Comité', exact: true })).toBeVisible();
    await expect(detail).toContainText('Vigente desde');
  });

  test('Eventos se renderizan en las fechas correctas', async ({ authenticatedPage: page }) => {
    const { calendar, data } = await openCalendar(page);
    const matching = Object.entries(data.events).flatMap(([date, events]) => events.map(event => ({ date, event })))
      .filter(({ event }) => ['E2E-PEND', 'E2E-FIRM'].includes(event.ruleVersion));
    expect(matching).toHaveLength(2);
    for (const { date, event } of matching) {
      const rendered = calendar.locator(`[title="${event.approverName} - ${event.ruleVersion}"]`);
      await expect(rendered).toBeVisible();
      expect(new Date(event.deadline).toISOString().split('T')[0]).toBe(date);
      // Día real visible en la celda, no data-date ficticio de FullCalendar.
      const cell = rendered.locator('..').locator('..');
      await expect(cell.locator(':scope > div').first()).toHaveText(String(Number(date.split('-')[2])));
    }
  });
});

test.describe('Gráficos del Dashboard', () => {
  test('Gráficos de Chart.js se renderizan correctamente', async ({ authenticatedPage: page }) => {
    await openDashboard(page);
    for (const title of ['Distribución por Departamento', 'Distribución de Género']) {
      await expectNonemptyChart(card(page, title).locator('canvas'));
    }
  });

  test('Interacción con gráficos (hover) funciona', async ({ authenticatedPage: page }) => {
    await openDashboard(page);
    const canvas = card(page, 'Distribución por Departamento').locator('canvas');
    await canvas.scrollIntoViewIfNeeded();
    // Esperar animación por posición observada, no un sleep fijo.
    await expect.poll(async () => (await chartState(canvas)).points[0]?.y).toBeGreaterThan(0);
    const initial = await chartState(canvas);
    expect(initial.points.length).toBeGreaterThan(0);
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    await expect.poll(async () => {
      const state = await chartState(canvas);
      await canvas.hover({ position: { x: state.points[0].x, y: state.points[0].y + 2 } });
      return (await chartState(canvas)).active;
    }, { message: 'Hover activa un elemento real del gráfico' }).toBeGreaterThan(0);
    await expect.poll(async () => (await chartState(canvas)).tooltipOpacity, { message: 'Tooltip Chart.js visible dentro del canvas' }).toBeGreaterThan(0);
    await expect.poll(async () => (await chartState(canvas)).tooltipTitle).toContain(initial.labels[0]);
  });

  test('Gráfico de casos por mes muestra datos correctos', async ({ authenticatedPage: page }) => {
    await openCaseMetrics(page);
    const metrics = await query<CaseMetrics>(page, 'cases.getMetrics', {});
    expect(metrics.casesByMonth.length, 'La API debe devolver los casos sembrados, no arrays vacíos').toBeGreaterThan(0);
    const canvas = card(page, 'Tendencia de Casos').locator('canvas');
    await expectNonemptyChart(canvas);
    const state = await chartState(canvas);
    expect(state.type).toBe('line');
    expect(state.labels).toEqual(metrics.casesByMonth.map(item => item.month).reverse());
    expect(state.datasets[0].data).toEqual(metrics.casesByMonth.map(item => Number(item.count)).reverse());
    expect(state.datasets[0].label).toBe('Casos Registrados');
  });

  test('Gráfico de distribución por tipo funciona', async ({ authenticatedPage: page }) => {
    await openCaseMetrics(page);
    const metrics = await query<CaseMetrics>(page, 'cases.getMetrics', {});
    expect(metrics.casesByType.some(item => item.type === 'mobbing')).toBe(true);
    expect(metrics.casesByType.some(item => item.type === 'stress')).toBe(true);
    const canvas = card(page, 'Distribución por Tipo').locator('canvas');
    await expectNonemptyChart(canvas);
    const state = await chartState(canvas);
    const labels: Record<string, string> = { mobbing: 'Mobbing', burnout: 'Burnout', violence: 'Violencia', stress: 'Estrés', other: 'Otro' };
    expect(state.type).toBe('pie');
    expect(state.labels).toEqual(metrics.casesByType.map(item => labels[item.type] ?? item.type));
    expect(state.datasets[0].data).toEqual(metrics.casesByType.map(item => Number(item.count)));
  });

  test('Gráficos de NMX-025 se renderizan correctamente', async ({ authenticatedPage: page }) => {
    await openDashboard(page);
    const metrics = await query<{ nmx025Equality: { salaryGapByGender: Array<{ sexo: string; avgSalary: number }>; genderDistribution: Array<{ sexo: string; count: number }>; hierarchyDistribution: Array<{ nivelJerarquico: string; sexo: string; count: number }> } }>(page, 'executiveDashboard.getMetrics');
    const expected = [
      { title: 'Brecha Salarial por Género', data: metrics.nmx025Equality.salaryGapByGender.map(item => item.avgSalary) },
      { title: 'Distribución por Nivel Jerárquico', data: metrics.nmx025Equality.hierarchyDistribution.map(item => item.count) },
      { title: 'Distribución de Género', data: metrics.nmx025Equality.genderDistribution.map(item => item.count) },
    ];
    for (const target of expected) {
      expect(target.data.length, `Semilla obligatoria para ${target.title}`).toBeGreaterThan(0);
      const canvas = card(page, target.title).locator('canvas');
      await canvas.scrollIntoViewIfNeeded();
      await expectNonemptyChart(canvas);
      const rendered = (await chartState(canvas)).datasets.flatMap(dataset => dataset.data).reduce((sum, value) => sum + Number(value), 0);
      expect(rendered, `Datos reales de ${target.title}`).toBe(target.data.reduce((sum, value) => sum + value, 0));
    }
  });

  test('Gráficos responden a cambios de datos', async ({ authenticatedPage: page }) => {
    await openCaseMetrics(page);
    const canvas = card(page, 'Tendencia de Casos').locator('canvas');
    await expectNonemptyChart(canvas);
    const before = await chartState(canvas);
    const filter = card(page, 'Filtros');
    await filter.getByRole('combobox').click();
    await page.getByRole('option', { name: 'Ayer', exact: true }).click();
    const range = await page.evaluate(() => {
      const from = new Date(); from.setDate(from.getDate() - 1); from.setHours(0, 0, 0, 0);
      const to = new Date(from); to.setHours(23, 59, 59, 999);
      return { startDate: from.toISOString(), endDate: to.toISOString() };
    });
    const filtered = await query<CaseMetrics>(page, 'cases.getMetrics', range);
    expect(filtered.casesByMonth.length, 'Debe existir al menos un caso sembrado ayer').toBeGreaterThan(0);
    const values = filtered.casesByMonth.map(item => Number(item.count)).reverse();
    expect(values.reduce((sum, value) => sum + value, 0)).toBeLessThan(before.datasets[0].data.reduce((sum, value) => sum + value, 0));
    await expect.poll(async () => (await chartState(canvas)).datasets[0].data).toEqual(values);
    await expect.poll(async () => (await chartState(canvas)).labels).toEqual(filtered.casesByMonth.map(item => item.month).reverse());
    await filter.getByRole('button', { name: 'Limpiar', exact: true }).click();
    await expect.poll(async () => (await chartState(canvas)).datasets[0].data).toEqual(before.datasets[0].data);
  });
});

test.describe('Compatibilidad Multi-Navegador', () => {
  test('Dashboard funciona en diferentes viewports', async ({ authenticatedPage: page }) => {
    for (const viewport of [{ width: 1920, height: 1080 }, { width: 768, height: 1024 }, { width: 375, height: 667 }]) {
      await test.step(`${viewport.width}x${viewport.height}`, async () => {
        await page.setViewportSize(viewport);
        await openDashboard(page);
        const canvas = card(page, 'Distribución por Departamento').locator('canvas');
        // Leer datos y dimensiones no requiere desplazar ni esperar la estabilidad
        // de una animación. La visibilidad, datos y límites se exigen igualmente.
        await expectNonemptyChart(canvas);
        const sizes = await canvas.evaluate(element => {
          const canvas = element as HTMLCanvasElement;
          return { cssWidth: canvas.getBoundingClientRect().width, bufferWidth: canvas.width, bufferHeight: canvas.height };
        });
        expect(sizes.cssWidth).toBeLessThanOrEqual(viewport.width);
        expect(sizes.bufferWidth).toBeGreaterThan(0);
        expect(sizes.bufferHeight).toBeGreaterThan(0);
      });
    }
  });
});
