// SPDX-License-Identifier: Apache-2.0
// What the application's side and the worker that holds the kernel say to each other.

export interface Start {
  t: "start";
  arguments: readonly string[];
  environment: readonly string[];
  names: readonly string[];
  memoryMiB: number;
  layers: readonly number[];
  storage?: { guest: string; files: ReadonlyMap<string, Uint8Array | null>; immediately: readonly string[] };
}

export type ToWorker = Start | { t: "input"; data: Uint8Array } | { t: "end" } | { t: "answer"; id: number; value?: unknown; error?: string };

/** What the worker needs the application's side to do for it, and is answered. */
export type Ask =
  | { op: "layer"; index: number; from: number; count: number }
  | { op: "open"; name: string; port: number }
  | { op: "send"; id: number; data: Uint8Array }
  | { op: "receive"; id: number }
  | { op: "close"; id: number };

export type FromWorker =
  | { t: "output"; fd: number; data: Uint8Array }
  | { t: "saved"; path: string; data: Uint8Array | null | undefined }
  | { t: "refused"; kind: string; text: string; port: number }
  | { t: "kernel"; text: string }
  | { t: "unsupported" }
  | { t: "exit"; code: number }
  | { t: "fail"; why: string }
  | { t: "ask"; id: number; ask: Ask };
