// SPDX-License-Identifier: Apache-2.0
// Runs one process. Everything it reaches outside the kernel goes through the application's side.
import { createLinux, type Linux } from "./host/nautra.mjs";
import type { Ask, FromWorker, Start, ToWorker } from "./protocol.js";

const BLOCK = 1 << 20, KEPT = 48, GATHER_MS = 200;

/** `kernel` gives the kernel's Wasm as a URL that fetch takes. */
export function serve(post: (m: FromWorker) => void, kernel: () => Promise<string>): (m: ToWorker) => void {
  const asked = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  let nextAsk = 1;
  const ask = <T>(what: Ask) =>
    new Promise<T>((resolve, reject) => {
      const id = nextAsk++;
      asked.set(id, { resolve: resolve as (value: unknown) => void, reject });
      post({ t: "ask", id, ask: what });
    });

  // A layer stays where it is: a block is asked for when first needed, and the most recent are kept.
  const layerReader = (index: number, size: number) => {
    const kept = new Map<number, Uint8Array>();
    const block = async (k: number) => {
      let b = kept.get(k);
      if (b) kept.delete(k);
      else b = await ask<Uint8Array>({ op: "layer", index, from: k * BLOCK, count: Math.min(BLOCK, size - k * BLOCK) });
      kept.set(k, b);
      if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
      return b;
    };
    return async (from: number, count: number) => {
      const out = new Uint8Array(Math.max(0, Math.min(count, size - from)));
      let n = 0;
      while (n < out.length) {
        const at = from + n, b = await block(Math.floor(at / BLOCK));
        const part = b.subarray(at % BLOCK, (at % BLOCK) + out.length - n);
        if (!part.length) break;
        out.set(part, n);
        n += part.length;
      }
      return out.subarray(0, n);
    };
  };

  type Joined = Parameters<Parameters<typeof createLinux>[0]["connect"]>[0];
  const connect = async ({ name, port, read, write }: Joined) => {
    let id: number;
    try { id = await ask<number>({ op: "open", name, port }); } catch { return; }
    (async () => { for (let b; (b = await read()); ) await ask({ op: "send", id, data: b }); })().catch(() => {});
    try {
      for (let b; (b = await ask<Uint8Array | null>({ op: "receive", id })); ) await write(b);
    } catch { /* the connection is gone, which the guest sees as its end */ } finally { ask({ op: "close", id }).catch(() => {}); }
  };

  // Changes to the storage are gathered for a moment, so a file written in pieces is handed over once.
  const dirty = new Map<string, Uint8Array | null | undefined>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    for (const [path, data] of dirty) post({ t: "saved", path, data });
    dirty.clear();
  };

  const run = async (s: Start): Promise<Linux> => {
    const now = new Set(s.storage?.immediately);
    return createLinux({
      kernel: await kernel(),
      layers: s.layers.map((size, k) => ({ name: `layer${k}.tar`, size, read: layerReader(k, size) })),
      args: s.arguments, env: s.environment, names: s.names, memoryMiB: s.memoryMiB, connect,
      shelf: s.storage && {
        guest: s.storage.guest,
        files: new Map(s.storage.files),
        saved(path, data) {
          dirty.delete(path); // so that it goes last
          dirty.set(path, data);
          if (now.has(path)) flush();
          else timer ??= setTimeout(flush, GATHER_MS);
        },
      },
      output: (fd, data) => post({ t: "output", fd, data }),
      write: (text) => post({ t: "kernel", text: text.trim() }),
      refused: ({ kind, text, port }) => post({ t: "refused", kind, text, port }),
    });
  };

  const fail = (e: unknown) => post({ t: "fail", why: String((e instanceof Error && e.stack) || e) });
  let linux: Promise<Linux> | undefined;
  return (m) => {
    switch (m.t) {
      case "start":
        if (!("Suspending" in WebAssembly && "promising" in WebAssembly)) return post({ t: "unsupported" });
        linux = run(m);
        linux.then(async (l) => {
          const code = await l.done;
          flush();
          post({ t: "exit", code: Number(code) });
        }).catch(fail);
        break;
      case "input": linux?.then((l) => l.input(m.data), () => {}); break;
      case "end": linux?.then((l) => l.end(), () => {}); break;
      case "answer": {
        const a = asked.get(m.id);
        asked.delete(m.id);
        if (m.error === undefined) a?.resolve(m.value);
        else a?.reject(new Error(m.error));
      }
    }
  };
}
