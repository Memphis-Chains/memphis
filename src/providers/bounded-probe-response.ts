/** Fixed byte budget used only by remote diagnostic generation probes. */
const PROBE_MAX_RESPONSE_BYTES = 65_536;
export class ProbeResponseLimitError extends Error {
  constructor() {
    super('invalid bounded probe response');
    this.name = 'ProbeResponseLimitError';
  }
}

/** Never let cleanup delay the bounded diagnostic or leak a stream error. */
export function cancelResponseBody(body: ReadableStream<Uint8Array> | null): void {
  if (!body) return;
  void body.cancel().catch(() => undefined);
}

export async function readBoundedProbeBody(
  response: Response,
  signal: AbortSignal,
): Promise<string> {
  const advertised = Number(response.headers.get('content-length') ?? '');
  const body = response.body;
  if (signal.aborted || (Number.isFinite(advertised) && advertised > PROBE_MAX_RESPONSE_BYTES)) {
    cancelResponseBody(body);
    signal.throwIfAborted();
    throw new ProbeResponseLimitError();
  }
  if (!body) throw new ProbeResponseLimitError();

  // Allocate only a fixed-size buffer. Fetch yields decoded bytes, so this
  // also bounds decompressed/chunked bodies regardless of Content-Length.
  const buffer = new Uint8Array(PROBE_MAX_RESPONSE_BYTES);
  const reader = body.getReader();
  let length = 0;
  let completed = false;
  const cancel = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) {
        completed = true;
        return new TextDecoder().decode(buffer.subarray(0, length));
      }
      // Empty chunks could otherwise let a hostile stream keep the promise
      // loop spinning without advancing the byte budget or yielding a timer.
      if (value.byteLength === 0 || value.byteLength > buffer.byteLength - length) {
        throw new ProbeResponseLimitError();
      }
      buffer.set(value, length);
      length += value.byteLength;
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    if (!completed) cancel();
    reader.releaseLock();
  }
}
