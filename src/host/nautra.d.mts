// SPDX-License-Identifier: Apache-2.0
export interface Linux {
  readonly done: Promise<number>;
  input(bytes: Uint8Array): void;
  end(): void;
}
export function createLinux(options: {
  kernel: string;
  layers: { name: string; size: number; read(from: number, count: number): Promise<Uint8Array> }[];
  args: readonly string[];
  env: readonly string[];
  names: readonly string[];
  memoryMiB: number;
  shelf?: { guest: string; files: Map<string, Uint8Array | null>; saved(path: string, data: Uint8Array | null | undefined): void } | undefined;
  output(fd: number, bytes: Uint8Array): void;
  write(text: string): void;
  refused(what: { kind: string; text: string; port: number }): void;
  connect(c: { name: string; port: number; read(): Promise<Uint8Array | null>; write(bytes: Uint8Array): Promise<void> }): Promise<void>;
}): Promise<Linux>;
