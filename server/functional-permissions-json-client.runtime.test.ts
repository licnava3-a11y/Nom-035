// @vitest-environment happy-dom
import * as React from "react";
import { createElement } from "react";
import { cleanup, fireEvent, render, renderHook, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ErrorBoundary from "../client/src/components/ErrorBoundary";
import EfirmaSAT from "../client/src/pages/EfirmaSAT";
import AssessmentsManagement from "../client/src/pages/AssessmentsManagement";
import { usePermissions } from "../client/src/hooks/usePermissions";
import { PERMISSIONS } from "../shared/permissions";

// Only auth/query/mutation and routing boundaries are mocked. The hook, both
// pages, ErrorBoundary, buttons, dialogs and their permission gates are real.
// No browser, E2E, HTTP, database, credentials, uploads or external services.
const boundary = vi.hoisted(() => ({
  user: null as { id: number; role: string; customPermissions: unknown } | null,
  mutate: vi.fn(),
  refetch: vi.fn(),
  navigate: vi.fn(),
}));
const representative = '{"can_view":true,"can_create":true,"can_edit":true,"can_delete":true,"can_approve":true,"can_export":true}';

vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: boundary.user }) }));
vi.mock("wouter", () => ({ useLocation: () => ["/", boundary.navigate] }));
vi.mock("../client/src/lib/trpc", () => ({
  trpc: {
    digitalCertificates: {
      list: { useQuery: () => ({ data: [{
        id: 21, certificateName: "Certificado local", status: "active",
        validFrom: "2025-01-01", validUntil: "2099-01-01",
      }], isLoading: false, refetch: boundary.refetch }) },
      getActiveCertificate: { useQuery: () => ({ data: null, refetch: boundary.refetch }) },
      upload: { useMutation: () => ({ mutate: boundary.mutate, isPending: false }) },
      delete: { useMutation: () => ({ mutate: boundary.mutate, isPending: false }) },
      validateWithSAT: { useMutation: () => ({ mutate: boundary.mutate, isPending: false }) },
    },
    assessments: {
      list: { useQuery: () => ({ data: [{
        id: 31, title: "Evaluación local", status: "draft", passingScore: 70,
      }], isLoading: false, refetch: boundary.refetch }) },
      create: { useMutation: () => ({ mutate: boundary.mutate, isPending: false }) },
      delete: { useMutation: () => ({ mutate: boundary.mutate, isPending: false }) },
      update: { useMutation: () => ({ mutate: boundary.mutate, isPending: false }) },
    },
    courses: { list: { useQuery: () => ({ data: [] }) } },
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  boundary.user = { id: 7, role: "admin", customPermissions: null };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("usePermissions: JSON contract and precedence", () => {
  it.each([representative, JSON.parse(representative)])("accepts a custom grant over a limited role (%j)", payload => {
    boundary.user = { id: 7, role: "student", customPermissions: payload };
    const { result } = renderHook(() => usePermissions());
    for (const permission of PERMISSIONS) expect(result.current.hasPermission(permission)).toBe(true);
    expect(result.current.canDelete).toBe(true);
    expect(result.current.hasAllPermissions(["can_delete", "can_approve"])).toBe(true);
    expect(result.current.hasAnyPermission(["can_delete", "can_edit"])).toBe(true);
    expect(result.current.isAdmin()).toBe(false);
  });

  it.each(['{"can_delete":false}', { can_delete: false }])("custom false prevails over admin (%j)", payload => {
    boundary.user!.customPermissions = payload;
    const { result } = renderHook(() => usePermissions());
    expect(result.current.canDelete).toBe(false);
    expect(result.current.hasPermission("can_delete")).toBe(false);
    expect(result.current.hasAllPermissions(["can_delete", "can_view"])).toBe(false);
    expect(result.current.canView).toBe(true);
  });

  it.each(["{bad", "[]", [], "true", '{"can_delete":"false"}', '{"__proto__":{"can_delete":true}}']) (
    "malformed overrides deny all, not role fallback (%j)", payload => {
      boundary.user!.customPermissions = payload;
      const { result } = renderHook(() => usePermissions());
      for (const permission of PERMISSIONS) expect(result.current.hasPermission(permission)).toBe(false);
      expect(result.current.hasAnyPermission([...PERMISSIONS])).toBe(false);
    },
  );

  it("ignores inherited rights and fails closed for an unknown role", () => {
    boundary.user!.customPermissions = Object.create({ can_delete: true });
    const { result, rerender } = renderHook(() => usePermissions());
    expect(result.current.canDelete).toBe(false);
    boundary.user = { id: 7, role: "constructor", customPermissions: null };
    rerender();
    expect(result.current.hasAnyPermission([...PERMISSIONS])).toBe(false);
  });

  it("does not expand existing client role defaults", () => {
    boundary.user = { id: 7, role: "user", customPermissions: null };
    const { result } = renderHook(() => usePermissions());
    expect(PERMISSIONS.filter(p => result.current.hasPermission(p))).toEqual(["can_view", "can_export"]);
  });

  it("denies every permission for an anonymous user", () => {
    boundary.user = null;
    const { result } = renderHook(() => usePermissions());
    for (const permission of PERMISSIONS) expect(result.current.hasPermission(permission)).toBe(false);
    expect(result.current.isAdmin()).toBe(false);
  });
});

const cases = [
  { label: "representative serialized full grant", role: "admin", payload: representative, allowed: true },
  { label: "explicit serialized student grant", role: "student", payload: '{"can_delete":true}', allowed: true },
  { label: "serialized denial over admin", role: "admin", payload: '{"can_delete":false}', allowed: false },
  { label: "object denial over admin", role: "admin", payload: { can_delete: false }, allowed: false },
  { label: "malformed serialized JSON", role: "admin", payload: "{broken", allowed: false },
  { label: "truthy non-boolean denial", role: "admin", payload: '{"can_delete":"false"}', allowed: false },
  { label: "serialized array", role: "admin", payload: '[{"can_delete":true}]', allowed: false },
  { label: "array object", role: "admin", payload: [], allowed: false },
  { label: "prototype key", role: "admin", payload: '{"__proto__":{"can_delete":true}}', allowed: false },
  { label: "null admin fallback", role: "admin", payload: null, allowed: true },
  { label: "null student fallback", role: "student", payload: null, allowed: false },
  { label: "anonymous", role: null, payload: representative, allowed: false },
];

for (const page of [
  { Component: EfirmaSAT, title: "Certificados Digitales e.firma SAT", control: "Eliminar certificado Certificado local", count: 2 },
  { Component: AssessmentsManagement, title: "Gestión de Evaluaciones", control: "Eliminar evaluación Evaluación local", count: 1 },
]) {
  describe(`${page.title}: real render under ErrorBoundary`, () => {
    it.each(cases)("$label", ({ role, payload, allowed }) => {
      boundary.user = role ? { id: 7, role, customPermissions: payload } : null;
      const caught: unknown[] = [];
      const view = render(createElement(ErrorBoundary, null, createElement(page.Component)), {
        onCaughtError: error => caught.push(error),
      });
      expect(caught).toEqual([]);
      expect(view.getByRole("heading", { name: page.title })).toBeInTheDocument();
      expect(view.queryByText("Se ha producido un error inesperado.")).toBeNull();
      expect(view.queryAllByRole("button", { name: page.control })).toHaveLength(allowed ? page.count : 0);
      expect(boundary.mutate).not.toHaveBeenCalled();
    });

    it("confirms the selected ID once with serialized custom rights", () => {
      boundary.user = { id: 7, role: "student", customPermissions: representative };
      const view = render(createElement(ErrorBoundary, null, createElement(page.Component)));
      fireEvent.click(view.getAllByRole("button", { name: page.control })[0]);
      const dialog = within(document.body).getByRole("alertdialog");
      expect(boundary.mutate).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByRole("button", { name: "Eliminar", exact: true }));
      expect(boundary.mutate).toHaveBeenCalledTimes(1);
      expect(boundary.mutate).toHaveBeenCalledWith({ id: page.Component === EfirmaSAT ? 21 : 31 });
    });

    it("revoking the permission after opening hides confirmation and prevents mutation", () => {
      boundary.user!.customPermissions = representative;
      const tree = () => createElement(ErrorBoundary, null, createElement(page.Component));
      const view = render(tree());
      fireEvent.click(view.getAllByRole("button", { name: page.control })[0]);
      expect(within(document.body).getByRole("alertdialog")).toBeInTheDocument();
      boundary.user!.customPermissions = '{"can_delete":false}';
      view.rerender(tree());
      expect(within(document.body).queryByRole("alertdialog")).toBeNull();
      expect(view.queryAllByRole("button", { name: page.control })).toHaveLength(0);
      expect(boundary.mutate).not.toHaveBeenCalled();
    });
  });
}
