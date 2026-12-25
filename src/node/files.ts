// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { LayerSource, Store } from "../box.js";

/** A layer that stays in its file. */
export function file(path: string | URL): LayerSource {
  return {
    async open() {
      const f = await open(path);
      const { size } = await f.stat();
      return {
        size,
        async read(from, count) {
          const data = new Uint8Array(count);
          let n = 0;
          while (n < count) {
            const { bytesRead } = await f.read(data, n, count - n, from + n);
            if (!bytesRead) break;
            n += bytesRead;
          }
          return data.subarray(0, n);
        },
        close: () => { f.close().catch(() => {}); },
      };
    },
  };
}

const PASSING = /^\.nautra-[0-9a-f-]{36}$/; // a file until it is whole

/** A directory of this machine. Symbolic links in it are neither shown to the box nor followed. */
export function directory(root: string): Store {
  // Where a path goes, once nothing on the way to it is a link.
  const place = async (path: string) => {
    const parts = path.split("/");
    if (parts.some((p) => p === "" || p === "." || p === ".." || /[\\\0]/.test(p) || (process.platform === "win32" && p.includes(":")))) throw new Error("not a path in the directory");
    let at = root;
    for (const p of parts) {
      at = join(at, p);
      const s = await lstat(at).catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return null; throw e; });
      if (!s) break;
      if (s.isSymbolicLink()) throw new Error("a symbolic link is in the way");
    }
    return join(root, ...parts);
  };
  return {
    async load() {
      const all = new Map<string, Uint8Array | null>();
      const walk = async (under: string) => {
        for (const e of await readdir(join(root, under), { withFileTypes: true })) {
          if (!under && PASSING.test(e.name)) { await rm(join(root, e.name), { force: true }); continue; } // left by an application that was ended as it wrote
          const path = under ? `${under}/${e.name}` : e.name;
          if (e.isDirectory()) { all.set(path, null); await walk(path); }
          else if (e.isFile()) all.set(path, new Uint8Array(await readFile(join(root, path))));
        }
      };
      await mkdir(root, { recursive: true });
      await walk("");
      return all;
    },
    async write(path, data) {
      const to = await place(path);
      if (data === null) return void (await mkdir(to, { recursive: true }));
      await mkdir(join(to, ".."), { recursive: true });
      // Whole or not at all.
      const passing = join(root, `.nautra-${randomUUID()}`);
      try { await writeFile(passing, data, { flag: "wx", mode: 0o600 }); await rename(passing, to); }
      catch (e) { await rm(passing, { force: true }); throw e; }
    },
    async remove(path) { await rm(await place(path), { recursive: true, force: true }); },
  };
}
