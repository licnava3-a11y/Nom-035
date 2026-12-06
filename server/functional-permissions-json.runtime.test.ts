// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { initTRPC } from "@trpc/server";
import superjson from "superjson";
import type { TrpcContext } from "./_core/context";
import {
  getUserPermissions,
  hasAllPermissions,
  hasAnyPermission,
  hasPermission,
  isValidRole,
  requireAllPermissions,
  requireAnyPermission,
  requireApprove,
  requireDelete,
  requireExport,
  requirePermission,
} from "./permissions";
import { normalizeCustomPermissions, PERMISSIONS } from "../shared/permissions";

// Exact representative payload from the reported error. No appRouter, DB,
// HTTP, storage, authentication SDK, environment credentials or external API.
const representative = '{"can_view":true,"can_create":true,"can_edit":true,"can_delete":true,"can_approve":true,"can_export":true}';
const denyAll = Object.fromEntries(PERMISSIONS.map(permission => [permission, false]));

const invalid: unknown[] = [
  "{broken", "", "[]", [], [{ can_delete: true }],
  true, false, 0, 1, "true", "42", '"{\\"can_delete\\":true}"',
  { can_delete: "false" }, { can_delete: "true" }, { can_delete: 1 },
  { can_delete: null }, { can_delete: undefined },
  '{"can_view":true,"can_delete":"false"}',
  '{"__proto__":{"can_delete":true}}',
  '{"constructor":{"prototype":{"can_delete":true}}}',
  '{"can_delete":true,"unknown":true}',
  Object.create({ can_delete: true }),
  Object.create({ can_delete: false }, { can_view: { value: true, enumerable: true } }),
  new Date(), new Map([["can_delete", true]]),
];

describe("shared permissions JSON contract", () => {
  it("decodes the representative JSON string once into a typed boolean map", () => {
    expect(normalizeCustomPermissions(representative)).toEqual(JSON.parse(representative));
    expect(getUserPermissions("student", representative)).toEqual([...PERMISSIONS]);
    expect(hasPermission("student", "can_delete", representative)).toBe(true);
  });

  it.each([null, undefined, "null", " null ", {}, "{}"]) (
    "preserves base role rights only for an absent or valid empty override (%j)", value => {
      expect(getUserPermissions("admin", value)).toEqual([...PERMISSIONS]);
      expect(hasPermission("student", "can_delete", value)).toBe(false);
    },
  );

  it.each(invalid.map((value, index) => ({ value, index }))) (
    "fails closed for malformed payload $index, even for admin", ({ value }) => {
      expect(normalizeCustomPermissions(value)).toEqual(denyAll);
      expect(getUserPermissions("admin", value)).toEqual([]);
      expect(hasPermission("admin", "can_delete", value)).toBe(false);
      expect(hasAnyPermission("admin", [...PERMISSIONS], value)).toBe(false);
      expect(hasAllPermissions("admin", [...PERMISSIONS], value)).toBe(false);
    },
  );

  it.each([{ can_delete: false }, '{"can_delete":false}']) (
    "preserves explicit custom false above admin rights (%j)", value => {
      expect(hasPermission("admin", "can_delete", value)).toBe(false);
      expect(getUserPermissions("admin", value)).toEqual(PERMISSIONS.filter(p => p !== "can_delete"));
      expect(hasPermission("admin", "can_view", value)).toBe(true);
    },
  );

  it("permits explicit grants, but never boolean coercion", () => {
    expect(hasPermission("student", "can_delete", { can_delete: true })).toBe(true);
    expect(hasPermission("student", "can_delete", { can_delete: "true" })).toBe(false);
    expect(hasAllPermissions("admin", ["can_view", "can_delete"], '{"can_delete":false}')).toBe(false);
    expect(hasAnyPermission("student", ["can_edit", "can_delete"], '{"can_delete":true}')).toBe(true);
  });

  it("copies and freezes only own boolean fields without invoking accessors", () => {
    const getter = vi.fn(() => true);
    const accessor = Object.defineProperty({}, "can_delete", { get: getter, enumerable: true });
    expect(normalizeCustomPermissions(accessor)).toEqual(denyAll);
    expect(getter).not.toHaveBeenCalled();
    const source = { can_delete: false };
    const normalized = normalizeCustomPermissions(source);
    source.can_delete = true;
    expect(normalized?.can_delete).toBe(false);
    expect(Object.isFrozen(normalized)).toBe(true);
    const ownMap = Object.assign(Object.create(null), { can_delete: false });
    expect(normalizeCustomPermissions(ownMap)).toEqual({ can_delete: false });
    expect(({} as Record<string, unknown>).can_delete).toBeUndefined();
  });

  it("returns deny-all for an unreadable object without throwing", () => {
    const unreadable = new Proxy({}, { ownKeys: () => { throw new Error("unreadable"); } });
    expect(normalizeCustomPermissions(unreadable)).toEqual(denyAll);
  });

  it.each(["__proto__", "constructor", "toString", "", "unknown"]) (
    "does not interpret inherited role keys as a policy (%s)", role => {
      expect(isValidRole(role)).toBe(false);
      expect(getUserPermissions(role)).toEqual([]);
      expect(hasPermission(role, "can_delete")).toBe(false);
    },
  );
});

const t = initTRPC.context<TrpcContext>().create({ transformer: superjson });
const writeBoundary = vi.fn(() => ({ success: true }));
const guarded = t.router({
  single: t.procedure.use(requirePermission("can_delete")).mutation(writeBoundary),
  any: t.procedure.use(requireAnyPermission(["can_delete", "can_approve"])).mutation(writeBoundary),
  all: t.procedure.use(requireAllPermissions(["can_delete", "can_approve"])).mutation(writeBoundary),
  delete: t.procedure.use(requireDelete()).mutation(writeBoundary),
  approve: t.procedure.use(requireApprove()).mutation(writeBoundary),
  export: t.procedure.use(requireExport()).mutation(writeBoundary),
});

function caller(customPermissions: unknown, role = "admin", anonymous = false) {
  // Deliberately model driver/session wire data whose runtime type is wider
  // than the schema's compile-time object annotation. No production type cast.
  return guarded.createCaller({
    user: anonymous ? null : { id: 7, role, customPermissions }, req: {}, res: {},
  } as unknown as TrpcContext);
}

for (const name of ["single", "any", "all", "delete", "approve", "export"] as const) {
  describe(`server permission boundary: ${name}`, () => {
    it("decodes serialized grants before entering the mutation", async () => {
      writeBoundary.mockClear();
      await expect(caller(representative, "student")[name]()).resolves.toEqual({ success: true });
      expect(writeBoundary).toHaveBeenCalledTimes(1);
    });
    it.each(["{malformed", '[]', '{"can_delete":"false"}', JSON.stringify(denyAll)]) (
      "denies invalid/custom-deny before any mutation (%s)", async payload => {
        writeBoundary.mockClear();
        await expect(caller(payload)[name]()).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(writeBoundary).not.toHaveBeenCalled();
      },
    );
    it("rejects anonymous callers even with a complete custom grant", async () => {
      writeBoundary.mockClear();
      await expect(caller(representative, "admin", true)[name]()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(writeBoundary).not.toHaveBeenCalled();
    });
  });
}
