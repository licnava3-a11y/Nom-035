// @vitest-environment happy-dom
import * as React from 'react';
import { act } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MySqlDialect } from 'drizzle-orm/mysql-core';
import type { SQL } from 'drizzle-orm';
import AssessmentsManagement from '../client/src/pages/AssessmentsManagement';
import { assessmentsRouter } from './routers/assessments';
import { assessments, examAttempts, examQuestions, examQuestionOptions } from '../drizzle/schema';
import type { TrpcContext } from './_core/context';

// Unit/runtime boundaries only: actual React, page, buttons, Radix confirmation,
// permissions middleware and router. No HTTP, E2E fixtures, real DB or services.
const boundary = vi.hoisted(() => ({
  user: { id: 7, role: 'admin', customPermissions: null } as {
    id: number; role: string; customPermissions: { can_delete?: boolean } | null;
  } | null,
  getDb: vi.fn(),
  mutate: vi.fn(),
  refetch: vi.fn(),
  pending: false,
  onSuccess: undefined as (() => void) | undefined,
  onError: undefined as ((error: Error) => void) | undefined,
  errorToast: vi.fn(),
  successToast: vi.fn(),
}));

vi.mock('./db', () => ({ getDb: boundary.getDb }));
vi.mock('@/_core/hooks/useAuth', () => ({ useAuth: () => ({ user: boundary.user }) }));
vi.mock('sonner', () => ({ toast: { error: boundary.errorToast, success: boundary.successToast } }));
vi.mock('@/lib/trpc', () => ({
  trpc: {
    assessments: {
      list: { useQuery: () => ({
        data: [{ id: 42, title: 'Evaluación de prueba local', description: 'Datos sintéticos',
          status: 'draft', passingScore: 70, maxAttempts: 3, creatorName: 'Usuario local' }],
        isLoading: false, refetch: boundary.refetch,
      }) },
      create: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
      update: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
      delete: { useMutation: (options: {
        onSuccess: () => void; onError?: (error: Error) => void;
      }) => {
        boundary.onSuccess = options.onSuccess;
        boundary.onError = options.onError;
        return { mutate: boundary.mutate, isPending: boundary.pending };
      } },
    },
    courses: { list: { useQuery: () => ({ data: [] }) } },
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  boundary.user = { id: 7, role: 'admin', customPermissions: null };
  boundary.pending = false;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function openDelete() {
  fireEvent.click(screen.getByRole('button', { name: 'Eliminar evaluación Evaluación de prueba local' }));
  return screen.getByRole('alertdialog', { name: '¿Eliminar evaluación?' });
}

describe('Assessment deletion UI runtime', () => {
  it('renders one accessible real deletion button inside the existing assessment card', () => {
    render(React.createElement(AssessmentsManagement));
    const title = screen.getByText('Evaluación de prueba local');
    const card = title.closest('[data-slot="card"]')!;
    const button = within(card as HTMLElement).getByRole('button', {
      name: 'Eliminar evaluación Evaluación de prueba local',
    });
    expect(button).toBeEnabled();
    expect(within(card as HTMLElement).getAllByRole('button', { name: /^Eliminar evaluación/ })).toHaveLength(1);
    expect(boundary.mutate).not.toHaveBeenCalled();
  });

  it('opens an accessible destructive impact confirmation and cancels without mutation or refetch', () => {
    render(React.createElement(AssessmentsManagement));
    const dialog = openDelete();
    expect(dialog).toHaveAttribute('aria-labelledby');
    expect(dialog).toHaveAttribute('aria-describedby');
    expect(within(dialog).getByText(/Se eliminarán todas las preguntas, respuestas y resultados/)).toBeVisible();
    expect(within(dialog).getByText(/sin intentos/)).toBeVisible();
    expect(within(dialog).getByRole('button', { name: 'Eliminar', exact: true })).toHaveClass('bg-destructive');
    expect(boundary.mutate).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar', exact: true }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByText('Evaluación de prueba local')).toBeVisible();
    expect(boundary.mutate).not.toHaveBeenCalled();
    expect(boundary.refetch).not.toHaveBeenCalled();
  });

  it('Escape cancels without a mutation, and reopening still requires explicit confirmation', () => {
    render(React.createElement(AssessmentsManagement));
    fireEvent.keyDown(openDelete(), { key: 'Escape', code: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(boundary.mutate).not.toHaveBeenCalled();
    openDelete();
    expect(boundary.mutate).not.toHaveBeenCalled();
  });

  it('only explicit confirmation calls the existing endpoint with the selected assessment ID', async () => {
    render(React.createElement(AssessmentsManagement));
    fireEvent.click(within(openDelete()).getByRole('button', { name: 'Eliminar', exact: true }));
    expect(boundary.mutate).toHaveBeenCalledTimes(1);
    expect(boundary.mutate).toHaveBeenCalledWith({ id: 42 });
    expect(boundary.refetch).not.toHaveBeenCalled();
    await act(async () => boundary.onSuccess!());
    expect(boundary.refetch).toHaveBeenCalledTimes(1);
  });

  it('does not show deletion for a role without can_delete', () => {
    boundary.user!.role = 'instructor';
    render(React.createElement(AssessmentsManagement));
    expect(screen.queryByRole('button', { name: /Eliminar evaluación/ })).toBeNull();
  });

  it('honors an explicit custom permission denial in the page', () => {
    boundary.user!.customPermissions = { can_delete: false };
    render(React.createElement(AssessmentsManagement));
    expect(screen.queryByRole('button', { name: /Eliminar evaluación/ })).toBeNull();
  });

  it('disables repeated requests while deletion is pending', () => {
    boundary.pending = true;
    render(React.createElement(AssessmentsManagement));
    expect(screen.getByRole('button', { name: /Eliminar evaluación/ })).toBeDisabled();
    expect(boundary.mutate).not.toHaveBeenCalled();
  });

  it('honors a custom can_delete grant without granting other role permissions', () => {
    boundary.user!.role = 'instructor';
    boundary.user!.customPermissions = { can_delete: true };
    render(React.createElement(AssessmentsManagement));
    expect(screen.getByRole('button', { name: /Eliminar evaluación/ })).toBeEnabled();
    expect(boundary.mutate).not.toHaveBeenCalled();
  });

  it('closes the confirmation without mutation when delete permission is revoked', () => {
    const view = render(React.createElement(AssessmentsManagement));
    openDelete();
    boundary.user!.customPermissions = { can_delete: false };
    view.rerender(React.createElement(AssessmentsManagement));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByRole('button', { name: /Eliminar evaluación/ })).toBeNull();
    expect(boundary.mutate).not.toHaveBeenCalled();
  });

  it('shows backend deletion failure without removing the card or refreshing as success', async () => {
    render(React.createElement(AssessmentsManagement));
    fireEvent.click(within(openDelete()).getByRole('button', { name: 'Eliminar', exact: true }));
    await act(async () => boundary.onError!(new Error('La evaluación tiene intentos; archívala.')));
    expect(boundary.errorToast).toHaveBeenCalledWith('La evaluación tiene intentos; archívala.');
    expect(screen.getByText('Evaluación de prueba local')).toBeVisible();
    expect(boundary.refetch).not.toHaveBeenCalled();
  });
});

function caller(role: string | null = 'admin', customPermissions: Record<string, boolean> | null = null) {
  return assessmentsRouter.createCaller({
    user: role === null ? null : { id: 7, role, customPermissions },
    req: {}, res: {},
  } as unknown as TrpcContext);
}

function localDb(options: { exists?: boolean; attempts?: boolean; questionIds?: number[]; failOnDelete?: number } = {}) {
  const deleted: Array<{ table: unknown; condition: SQL }> = [];
  const committed: Array<{ table: unknown; condition: SQL }> = [];
  const lock = vi.fn();
  const select = vi.fn(() => ({ from: (table: unknown) => ({ where: () => {
    const rows = table === assessments ? (options.exists === false ? [] : [{ id: 42 }])
      : table === examAttempts ? (options.attempts ? [{ id: 11 }] : [])
      : table === examQuestions ? (options.questionIds ?? [100, 101]).map(id => ({ id })) : [];
    const query = Promise.resolve(rows) as Promise<unknown[]> & {
      limit: () => unknown; for: () => unknown;
    };
    query.limit = () => query;
    query.for = (...args: unknown[]) => {
      lock(...args);
      return query;
    };
    return query;
  } }) }));
  const deleteRows = vi.fn((table: unknown) => ({ where: async (condition: SQL) => {
    deleted.push({ table, condition });
    if (deleted.length === options.failOnDelete) throw new Error('Synthetic write failure');
    return [{ affectedRows: 1 }];
  } }));
  const tx = { select, delete: deleteRows };
  const transaction = vi.fn(async (run: (db: typeof tx) => Promise<unknown>) => {
    const result = await run(tx);
    committed.push(...deleted);
    return result;
  });
  const db = { ...tx, transaction };
  boundary.getDb.mockResolvedValue(db);
  return { db, deleted, committed, lock };
}

describe('Assessment existing delete endpoint runtime (local DB boundary only)', () => {
  it.each([null, 'user', 'instructor'])('denies %s before opening any DB connection', async role => {
    await expect(caller(role).delete({ id: 42 })).rejects.toMatchObject({
      code: role === null ? 'UNAUTHORIZED' : 'FORBIDDEN',
    });
    expect(boundary.getDb).not.toHaveBeenCalled();
  });

  it('denies admin custom can_delete=false before DB access', async () => {
    await expect(caller('admin', { can_delete: false }).delete({ id: 42 }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(boundary.getDb).not.toHaveBeenCalled();
  });

  it('uses the existing custom can_delete grant on the backend', async () => {
    const { committed } = localDb({ questionIds: [] });
    await expect(caller('instructor', { can_delete: true }).delete({ id: 42 }))
      .resolves.toEqual({ success: true });
    expect(committed.map(write => write.table)).toEqual([examQuestions, assessments]);
  });

  it('does not delete questions or options when attempts/results exist', async () => {
    const { db, committed } = localDb({ attempts: true });
    await expect(caller().delete({ id: 42 })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(db.delete).not.toHaveBeenCalled();
    expect(committed).toEqual([]);
  });

  it('rejects missing assessments without deletion', async () => {
    const { db } = localDb({ exists: false });
    await expect(caller().delete({ id: 42 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(db.delete).not.toHaveBeenCalled();
  });

  it('uses a transaction and only deletes existing question options, questions and requested assessment', async () => {
    const { db, committed, lock } = localDb();
    await expect(caller().delete({ id: 42 })).resolves.toEqual({ success: true });
    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(lock).toHaveBeenCalledWith('update');
    expect(committed.map(write => write.table)).toEqual([examQuestionOptions, examQuestions, assessments]);
    const dialect = new MySqlDialect();
    const predicates = committed.map(write => dialect.sqlToQuery(write.condition));
    expect(predicates[0].params).toEqual([100, 101]);
    expect(predicates[1].params).toEqual([42]);
    expect(predicates[2].params).toEqual([42]);
  });

  it('supports the empty draft used by the cancellation contract without broadening deletion', async () => {
    const { committed } = localDb({ questionIds: [] });
    await expect(caller('gerente').delete({ id: 42 })).resolves.toEqual({ success: true });
    expect(committed.map(write => write.table)).toEqual([examQuestions, assessments]);
  });

  it('does not commit partial work if an existing child deletion fails', async () => {
    const { committed } = localDb({ failOnDelete: 2 });
    await expect(caller().delete({ id: 42 })).rejects.toThrow('Synthetic write failure');
    expect(committed).toEqual([]);
  });
});
