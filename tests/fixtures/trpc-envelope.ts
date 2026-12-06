type TrpcEnvelope = {
  error?: unknown;
  result?: { data?: { json?: unknown } | unknown };
};

/** A single UI mutation still uses a one-element array through httpBatchLink. */
export function singleTrpcEnvelope(payload: unknown): TrpcEnvelope {
  let envelope = payload;
  if (Array.isArray(payload)) {
    if (payload.length !== 1) throw new Error("Se esperaba exactamente una respuesta tRPC");
    envelope = payload[0];
  }
  if (envelope === null || typeof envelope !== "object" || Array.isArray(envelope)) {
    throw new Error("Sobre tRPC inválido");
  }
  if (!("result" in envelope) && !("error" in envelope)) {
    throw new Error("Sobre tRPC sin resultado ni error");
  }
  return envelope as TrpcEnvelope;
}
