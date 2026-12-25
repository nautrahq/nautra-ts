// SPDX-License-Identifier: Apache-2.0
import type { Ask, FromWorker, ToWorker } from "./protocol.js";

/** A layer of an image that is read where it is, in the parts that are needed. */
export interface LayerSource {
  open(): Promise<{ readonly size: number; read(from: number, count: number): Promise<Uint8Array>; close?(): void }>;
}

/** The file system a box starts from: uncompressed tar layers, the lowest first. */
export interface Image {
  readonly layers: readonly (Uint8Array | Blob | LayerSource)[];
}

/** One destination. */
export interface Endpoint {
  readonly host: string;
  readonly port: number;
  /** Where the name leads, if not to what the resolver says. The only way to reach an address that is not public. */
  readonly address?: string;
}

/** `"api.example.com:443"`, or the same as an object. The port is always written: a grant says exactly what it opens. */
export type NetworkGrant = `${string}:${number}` | Endpoint;

/** An open connection. `read` gives null at the end. */
export interface Connection {
  read(): Promise<Uint8Array | null>;
  write(data: Uint8Array): Promise<void>;
  close(): void;
}

/** Opens a connection to a granted endpoint. It is never asked for any other. */
export type Connect = (endpoint: Endpoint) => Promise<Connection>;

/** Where a storage's files are kept. Paths are relative, with `/` between their parts; null is a directory. */
export interface Store {
  load(): Promise<ReadonlyMap<string, Uint8Array | null>>;
  write(path: string, data: Uint8Array | null): Promise<void>;
  remove(path: string): Promise<void>;
}

/** The one directory of the box that outlives it. */
export interface Storage {
  readonly store: Store;
  readonly guestPath: string;
  /** Paths under `guestPath` that are neither loaded nor kept. */
  readonly excluding?: readonly string[];
  /** Files handed over as soon as they change, rather than a moment later. */
  readonly immediately?: readonly string[];
}

export interface BoxOptions {
  readonly image: Image;
  readonly environment?: Readonly<Record<string, string>>;
  /** Whom the programs may talk to. Nobody, if left out. */
  readonly network?: readonly NetworkGrant[];
  readonly storage?: Storage;
  /** The most memory the programs may use between them, in MiB. 256 if left out. */
  readonly memoryMiB?: number;
  /** How connections are made, in place of the platform's own way. */
  readonly connect?: Connect;
}

export interface Output {
  readonly stream: "stdout" | "stderr";
  readonly data: Uint8Array;
}

/** Something a program tried and was not allowed to do. */
export interface Refusal {
  /** `name`: no grant has it. `port`: the name is granted, at other ports. `address`: it leads to an address that is not public. `connection`, `datagram`: sent to an address no grant stands for. */
  readonly kind: "name" | "port" | "address" | "connection" | "datagram";
  readonly host: string;
  readonly port: number;
  /** Where the name led, if that is why. */
  readonly address?: string;
}

export interface RunResult {
  readonly exitCode: number;
  readonly stdout: Uint8Array;
  readonly stderr: Uint8Array;
  /** `stdout` as UTF-8. */
  readonly text: string;
}

export type NautraErrorCode =
  | "invalid"
  | "unreadable-layer"
  /** The JavaScript engine lacks JavaScript Promise Integration. */
  | "unsupported"
  /** The box is granted a network, and the platform has no way to make connections. */
  | "no-network"
  /** What a program wrote could not be kept. */
  | "storage"
  | "terminated"
  | "failed";

export class NautraError extends Error {
  override readonly name = "NautraError";
  constructor(readonly code: NautraErrorCode, message: string, options?: ErrorOptions) { super(message, options); }
}

/** Thrown by a {@link Connect} for a name that leads to an address it may not reach. */
export class AddressRefused extends Error {
  constructor(message: string, readonly address?: string) { super(message); }
}

export interface Host {
  post(m: ToWorker): void;
  terminate(): void;
}
export interface Platform {
  spawn(heard: (m: FromWorker) => void, failed: (why: string) => void): Host;
  readonly connect?: Connect;
}

const invalid = (message: string) => new NautraError("invalid", message);

function endpoint(grant: NetworkGrant): Endpoint {
  let e: Endpoint;
  if (typeof grant === "string") {
    const at = grant.lastIndexOf(":");
    e = { host: grant.slice(0, at), port: /^\d+$/.test(grant.slice(at + 1)) ? Number(grant.slice(at + 1)) : NaN };
  } else e = { ...grant };
  if (!/^[a-z0-9_]([a-z0-9_.-]*[a-z0-9_])?$/i.test(e.host)) throw invalid(`not a host name: ${JSON.stringify(e.host)}`);
  if (!Number.isInteger(e.port) || e.port < 1 || e.port > 65535) throw invalid(`not a host and a port: ${JSON.stringify(grant)}`);
  return Object.freeze({ ...e, host: e.host.toLowerCase() });
}

async function openLayer(layer: Uint8Array | Blob | LayerSource) {
  let open: Awaited<ReturnType<LayerSource["open"]>>;
  if (layer instanceof Uint8Array) open = { size: layer.length, read: async (from, count) => layer.slice(from, from + count) };
  else if (layer instanceof Blob) open = { size: layer.size, read: async (from, count) => new Uint8Array(await layer.slice(from, from + count).arrayBuffer()) };
  else open = await layer.open();
  const head = await open.read(0, Math.min(2, open.size));
  if (head[0] === 0x1f && head[1] === 0x8b) { open.close?.(); throw new Error("it is compressed; a layer is an uncompressed tar"); }
  return open;
}

/**
 * Runs Linux programs (arm64) inside the application, with exactly what it is given: an image, the endpoints
 * it may reach, one directory that outlives it, and an amount of memory. Each process runs in a worker of its own.
 */
export class Box {
  readonly #setup: Setup;
  constructor(options: BoxOptions, platform: Platform) {
    const { image, environment = { PATH: "/usr/bin:/bin" }, network = [], storage, memoryMiB = 256 } = options;
    if (!Number.isInteger(memoryMiB) || memoryMiB < 1) throw invalid(`not an amount of memory: ${memoryMiB}`);
    for (const [name, value] of Object.entries(environment)) if (!name || /[=\0]/.test(name) || value.includes("\0")) throw invalid(`not a variable: ${JSON.stringify(name)}`);
    if (storage && !/^\/[^:\0]+$/.test(storage.guestPath)) throw invalid(`not an absolute path: ${JSON.stringify(storage.guestPath)}`);
    const endpoints = network.map(endpoint), connect = options.connect ?? platform.connect;
    if (endpoints.length && !connect) throw new NautraError("no-network", "this platform cannot open connections; give the box a `connect`");
    this.#setup = {
      platform, endpoints, connect, storage, memoryMiB,
      layers: [...image.layers],
      environment: Object.entries(environment).map(([k, v]) => `${k}=${v}`).sort(),
    };
  }

  /** Starts a program and returns at once. Its input stays open until {@link Process.closeInput}. */
  start(command: readonly string[], options: { onRefusal?: (refusal: Refusal) => void } = {}): Process {
    if (!command.length) throw invalid("no program to run");
    if (command.some((a) => a.includes("\0"))) throw invalid("an argument holds a NUL");
    return new Process(this.#setup, [...command], options.onRefusal);
  }

  /** Runs a program to its end and collects what it wrote. An exit code other than 0 is not an error. */
  async run(command: readonly string[], options: { input?: Uint8Array | string; signal?: AbortSignal; onRefusal?: (refusal: Refusal) => void } = {}): Promise<RunResult> {
    const { input, signal } = options;
    signal?.throwIfAborted();
    const process = this.start(command, options);
    const abort = () => process.terminate();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      if (input !== undefined) process.write(input);
      process.closeInput();
      const pieces = { stdout: [] as Uint8Array[], stderr: [] as Uint8Array[] };
      for await (const { stream, data } of process.output) pieces[stream].push(data);
      const exitCode = await process.exitCode;
      const stdout = joined(pieces.stdout);
      return { exitCode, stdout, stderr: joined(pieces.stderr), text: new TextDecoder().decode(stdout) };
    } catch (e) {
      signal?.throwIfAborted();
      throw e;
    } finally { signal?.removeEventListener("abort", abort); }
  }
}

function joined(pieces: readonly Uint8Array[]): Uint8Array {
  const all = new Uint8Array(pieces.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of pieces) { all.set(p, at); at += p.length; }
  return all;
}

interface Setup {
  readonly platform: Platform;
  readonly layers: Image["layers"];
  readonly environment: readonly string[];
  readonly endpoints: readonly Endpoint[];
  readonly connect: Connect | undefined;
  readonly storage: Storage | undefined;
  readonly memoryMiB: number;
}

/** A running program. */
export class Process {
  /** What the program writes, in order. Ends when it does. For one reader. */
  readonly output: AsyncIterable<Output>;
  /** The program's exit status, once it has ended. Rejects with a {@link NautraError} if it did not end by itself. */
  readonly exitCode: Promise<number>;

  readonly #setup: Setup;
  readonly #onRefusal: ((refusal: Refusal) => void) | undefined;
  readonly #host: Host;
  readonly #feed = new Feed<Output>();
  readonly #settle: { resolve(code: number): void; reject(error: NautraError): void };
  readonly #connections = new Map<number, Connection>();
  #layers: Awaited<ReturnType<typeof openLayer>>[] = [];
  #nextConnection = 1;
  #saving: Promise<void> = Promise.resolve();
  #kernelSaid: string[] = [];
  /** Input given before the program is up. */
  #early: ToWorker[] | undefined = [];
  #closed = false;
  #ended = false;

  /** @internal */
  constructor(setup: Setup, command: readonly string[], onRefusal?: (refusal: Refusal) => void) {
    this.#setup = setup;
    this.#onRefusal = onRefusal;
    this.output = this.#feed;
    let settle!: typeof this.#settle;
    this.exitCode = new Promise<number>((resolve, reject) => { settle = { resolve, reject }; });
    this.exitCode.catch(() => {}); // nobody has to ask
    this.#settle = settle;
    this.#host = setup.platform.spawn((m) => this.#heard(m), (why) => this.#end(new NautraError("failed", why)));
    this.#begin(command).catch((e) => this.#end(e instanceof NautraError ? e : new NautraError("failed", String(e), { cause: e })));
  }

  get isRunning(): boolean { return !this.#ended; }

  write(data: Uint8Array | string): void {
    // A copy: the caller may use its buffer again.
    if (!this.#closed) this.#give({ t: "input", data: typeof data === "string" ? new TextEncoder().encode(data) : data.slice() });
  }

  /** Tells the program that no more input comes. */
  closeInput(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#give({ t: "end" });
  }

  /** Ends the program now. What it had not yet written to its storage is lost. */
  terminate(): void { this.#end(new NautraError("terminated", "the program was terminated")); }

  #give(m: ToWorker): void {
    if (this.#ended) return;
    if (this.#early) this.#early.push(m);
    else this.#host.post(m);
  }

  async #begin(command: readonly string[]): Promise<void> {
    const { layers, storage, endpoints, environment, memoryMiB } = this.#setup;
    for (const [k, layer] of layers.entries()) {
      try { this.#layers.push(await openLayer(layer)); }
      catch (e) { throw new NautraError("unreadable-layer", `layer ${k} cannot be read: ${e instanceof Error ? e.message : e}`, { cause: e }); }
      if (this.#ended) return this.#closeLayers();
    }
    let files: Map<string, Uint8Array | null> | undefined;
    if (storage) {
      try { files = new Map([...(await storage.store.load())].filter(([path]) => this.#keeps(path))); }
      catch (e) { throw new NautraError("storage", `the storage cannot be read: ${e instanceof Error ? e.message : e}`, { cause: e }); }
    }
    if (this.#ended) return;
    this.#host.post({
      t: "start", arguments: command, environment, memoryMiB,
      names: [...new Set(endpoints.map((e) => e.host))],
      layers: this.#layers.map((l) => l.size),
      ...(storage && files ? { storage: { guest: storage.guestPath, files, immediately: storage.immediately ?? [] } } : {}),
    });
    const early = this.#early ?? [];
    this.#early = undefined;
    for (const m of early) this.#host.post(m);
  }

  #keeps(path: string): boolean {
    const parts = path.split("/");
    return !parts.some((p) => p === "" || p === "." || p === "..") && !this.#setup.storage?.excluding?.some((x) => path === x || path.startsWith(`${x}/`));
  }

  #closeLayers(): void {
    for (const l of this.#layers) l.close?.();
    this.#layers = [];
  }

  #end(result: number | NautraError): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#host.terminate();
    for (const c of this.#connections.values()) c.close();
    this.#connections.clear();
    this.#closeLayers();
    if (typeof result === "number") this.#settle.resolve(result);
    else this.#settle.reject(result);
    this.#feed.end();
  }

  #heard(m: FromWorker): void {
    if (this.#ended) return;
    switch (m.t) {
      case "output": this.#feed.push({ stream: m.fd === 2 ? "stderr" : "stdout", data: m.data }); break;
      case "saved": {
        const store = this.#setup.storage?.store;
        if (!store || !this.#keeps(m.path)) break;
        this.#saving = this.#saving.then(() => (m.data === undefined ? store.remove(m.path) : store.write(m.path, m.data)));
        this.#saving.catch((e) => this.#end(new NautraError("storage", `${m.path} cannot be kept: ${e instanceof Error ? e.message : e}`, { cause: e })));
        break;
      }
      case "refused": this.#onRefusal?.({ kind: m.kind as Refusal["kind"], host: m.text, port: m.port }); break;
      case "kernel": if (m.text) this.#kernelSaid.push(m.text); break;
      case "unsupported": this.#end(new NautraError("unsupported", "this JavaScript engine lacks JavaScript Promise Integration (WebAssembly.Suspending)")); break;
      case "fail": this.#end(new NautraError("failed", m.why)); break;
      case "exit": {
        const said = this.#kernelSaid.join("\n");
        this.#saving.then(() => this.#end(said ? new NautraError("failed", said) : m.code), () => {});
        break;
      }
      case "ask":
        this.#answer(m.ask).then(
          (value) => { if (!this.#ended) this.#host.post({ t: "answer", id: m.id, value }); },
          (e) => { if (!this.#ended) this.#host.post({ t: "answer", id: m.id, error: String(e) }); },
        );
    }
  }

  async #answer(a: Ask): Promise<unknown> {
    switch (a.op) {
      case "layer": {
        const layer = this.#layers[a.index];
        if (!layer) throw new Error("no such layer");
        try { return await layer.read(a.from, a.count); }
        catch (e) {
          this.#end(new NautraError("unreadable-layer", `layer ${a.index} cannot be read: ${e instanceof Error ? e.message : e}`, { cause: e }));
          throw e;
        }
      }
      case "open": {
        const host = a.name.toLowerCase();
        const to = this.#setup.endpoints.find((e) => e.host === host && e.port === a.port);
        if (!to || !this.#setup.connect) {
          this.#onRefusal?.({ kind: "port", host, port: a.port });
          throw new Error("not granted");
        }
        let c: Connection;
        try { c = await this.#setup.connect(to); }
        catch (e) {
          if (e instanceof AddressRefused && !this.#ended) this.#onRefusal?.({ kind: "address", host, port: a.port, ...(e.address === undefined ? {} : { address: e.address }) });
          throw e;
        }
        if (this.#ended) { c.close(); throw new Error("ended"); }
        const id = this.#nextConnection++;
        this.#connections.set(id, c);
        return id;
      }
      case "send": {
        const c = this.#connections.get(a.id);
        if (!c) throw new Error("closed");
        return c.write(a.data);
      }
      case "receive": return (await this.#connections.get(a.id)?.read()) ?? null;
      case "close":
        this.#connections.get(a.id)?.close();
        this.#connections.delete(a.id);
        return;
    }
  }
}

/** Pieces kept until they are read. */
class Feed<T> implements AsyncIterable<T> {
  #pieces: T[] = [];
  #ended = false;
  #wake: (() => void) | undefined;
  push(piece: T): void { this.#pieces.push(piece); this.#wake?.(); }
  end(): void { this.#ended = true; this.#wake?.(); }
  async *[Symbol.asyncIterator](): AsyncGenerator<T, void, void> {
    for (;;) {
      const pieces = this.#pieces;
      this.#pieces = [];
      yield* pieces;
      if (this.#pieces.length) continue;
      if (this.#ended) return;
      await new Promise<void>((r) => { this.#wake = r; });
    }
  }
}

/** A store that lasts as long as the object does. */
export function memory(files: Iterable<readonly [string, Uint8Array | null]> = []): Store {
  const all = new Map(files);
  return {
    load: async () => new Map(all),
    write: async (path, data) => { all.set(path, data); },
    remove: async (path) => { for (const k of [...all.keys()]) if (k === path || k.startsWith(`${path}/`)) all.delete(k); },
  };
}
