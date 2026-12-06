/** The only permission keys accepted at the persistence/session boundary. */
export const PERMISSIONS = [
  "can_view",
  "can_create",
  "can_edit",
  "can_delete",
  "can_approve",
  "can_export",
] as const;

export type Permission = (typeof PERMISSIONS)[number];
export type CustomPermissions = Readonly<Partial<Record<Permission, boolean>>>;

const DENY_ALL: CustomPermissions = Object.freeze({
  can_view: false,
  can_create: false,
  can_edit: false,
  can_delete: false,
  can_approve: false,
  can_export: false,
});

/**
 * Accept a plain boolean map or its single JSON encoding. Null/undefined (and
 * JSON null) mean no overrides. An invalid payload MUST NOT become null or {},
 * since either would restore the role's privileges: explicitly deny instead.
 * Only own data properties are read; arrays, accessors, exotic prototypes and
 * unknown keys (including prototype-pollution keys) are rejected wholesale.
 */
export function normalizeCustomPermissions(value: unknown): CustomPermissions | null {
  if (value == null) return null;

  try {
    const decoded: unknown = typeof value === "string" ? JSON.parse(value) : value;
    if (decoded === null) return null;
    if (typeof decoded !== "object" || Array.isArray(decoded)) return DENY_ALL;

    const prototype: unknown = Object.getPrototypeOf(decoded);
    if (prototype !== Object.prototype && prototype !== null) return DENY_ALL;

    const result: Partial<Record<Permission, boolean>> = {};
    for (const key of Reflect.ownKeys(decoded)) {
      if (typeof key !== "string" || !PERMISSIONS.some(permission => permission === key)) {
        return DENY_ALL;
      }
      const descriptor = Object.getOwnPropertyDescriptor(decoded, key);
      if (!descriptor || !("value" in descriptor) || typeof descriptor.value !== "boolean") {
        return DENY_ALL;
      }
      result[key as Permission] = descriptor.value;
    }
    return Object.freeze(result);
  } catch {
    // Invalid JSON or an unreadable object never grants role fallback rights.
    return DENY_ALL;
  }
}

/** Resolve explicit custom false before consulting the existing role policy. */
export function hasNormalizedPermission(
  basePermissions: readonly Permission[],
  permission: Permission,
  customPermissions: CustomPermissions | null,
): boolean {
  if (!PERMISSIONS.includes(permission)) return false;
  if (customPermissions && Object.prototype.hasOwnProperty.call(customPermissions, permission)) {
    return customPermissions[permission] === true;
  }
  return basePermissions.includes(permission);
}
