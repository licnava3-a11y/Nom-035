// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createTRPCClient, httpBatchLink } from "@trpc/client";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import superjson from "superjson";
import { router, publicProcedure } from "./_core/trpc";
import { singleTrpcEnvelope } from "../tests/fixtures/trpc-envelope";
import type { TrpcContext } from "./_core/context";

// Transport contract only. No application mutation, DB, network or browser.
const api = router({
  remove: publicProcedure.mutation(() => ({ success: true })),
  fail: publicProcedure.mutation(() => { throw new Error("Synthetic transport failure"); }),
});
const context = { user: null, req: {}, res: {} } as TrpcContext;
function transport() {
  const bodies: unknown[] = [];
  const client = createTRPCClient<typeof api>({ links: [httpBatchLink({
    url: "http://unit.invalid/api/trpc", transformer: superjson,
    fetch: async (url, init) => {
      const response = await fetchRequestHandler({
        endpoint: "/api/trpc", router: api, createContext: () => context,
        req: new Request(url, init as RequestInit),
      });
      bodies.push(await response.clone().json());
      return response;
    },
  })] });
  return { client, bodies };
}

describe("E2E single-procedure batch response parsing", () => {
  it("reads the real httpBatchLink success envelope instead of success undefined", async () => {
    const { client, bodies } = transport();
    await expect(client.remove.mutate()).resolves.toEqual({ success: true });
    expect(Array.isArray(bodies[0])).toBe(true);
    const envelope = singleTrpcEnvelope(bodies[0]);
    expect(envelope.error).toBeUndefined();
    expect(envelope.result?.data).toEqual({ json: { success: true } });
  });

  it("retains a real error envelope rather than manufacturing success", async () => {
    const { client, bodies } = transport();
    await expect(client.fail.mutate()).rejects.toThrow("Synthetic transport failure");
    const envelope = singleTrpcEnvelope(bodies[0]);
    expect(envelope.error).toBeDefined();
    expect(envelope.result).toBeUndefined();
  });

  it("preserves non-batch query envelopes without mutation or truthy coercion", () => {
    const payload = { result: { data: { json: { success: false } } } };
    expect(singleTrpcEnvelope(payload)).toBe(payload);
    expect(singleTrpcEnvelope(payload).result?.data).toEqual({ json: { success: false } });
  });

  it.each([[], [{ result: {} }, { result: {} }], [null], [[{ result: {} }]], null, undefined, true, "{}", {}])(
    "rejects ambiguous, missing or malformed envelopes (%j)", value => {
      expect(() => singleTrpcEnvelope(value)).toThrow();
    },
  );
});
