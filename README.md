# @nautra/sdk

Run Linux programs (arm64) inside a JavaScript application with [Nautra](https://github.com/nautrahq/nautra), with exactly what you grant them. In Node.js, Deno, Bun and the browser. The same box as [NautraKit](https://github.com/nautrahq/nautra-swift) for iPhone apps.

`npm install @nautra/sdk`

**Pre-release.** What it offers may still change from one version to the next.

```ts
import { NautraBox, directory, file } from "@nautra/sdk";

const box = new NautraBox({
  image: { layers: [file("image.tar")] },                          // uncompressed tars, read where they are
  network: ["api.example.com:443"],                                // nothing else can be reached
  storage: { store: directory("./kept"), guestPath: "/data" },     // the one directory that outlives it
  memoryMiB: 256,
});

const { text, exitCode } = await box.run(["/bin/hello"]);          // to the end

const process = box.start(["/bin/shell"], { onRefusal: console.warn });   // or talk to it
process.write("ls\n");
for await (const { stream, data } of process.output) { /* … */ }
```

Each process runs in a worker of its own, so a program that never waits does not hold up the application, and `terminate()` ends it. `run` takes an `AbortSignal`.

## What a grant opens

- **`network`**: a host and a port, both always written. A name that leads to this machine, a private network or cloud metadata is refused, as in `nautra run`. To reach such an address, write it out: `{ host: "db.internal", port: 5432, address: "10.0.0.7" }`. Connections are passed on as they are: what is encrypted in the box stays so.
- **`storage`**: one directory. `directory(path)` keeps it on disk and neither shows nor follows symbolic links; `memory()` keeps it as long as the object lives; any object with `load`, `write` and `remove` will do. If something cannot be kept, the run fails with the code `storage`.
- **`environment`**: only what is given. The application's own variables are not passed on.

`onRefusal` is told what a program tried and was not allowed to do.

## Where it runs

It needs JavaScript Promise Integration. Without it a run fails with the code `unsupported`.

| | Tested with | Network | Files |
|---|---|---|---|
| Node.js | 24.24, 26.15 | yes | `file`, `directory` |
| Deno | 2.9.10 | yes | `file`, `directory` |
| Bun | 1.5.0 | yes | `file`, `directory` |
| Chrome | current | through a `connect` you give | `Blob`, `memory` |

A page cannot open TCP connections. A box with a `network` in the browser therefore needs a `connect`, for example over a WebSocket to a relay of yours; it is asked only for what is granted. The relay has to check addresses itself. Vite finds the worker and the kernel without configuration.

## Development

`npm test` builds and tests in Node.js and in the installed Chrome.

To release, set the version in `package.json` and push the tag `vX.Y.Z`. `.github/workflows/release.yml` tests, packs and, once a person has approved it, publishes to npm.

`src/host` holds Nautra's kernel and its JavaScript host, built from the commit in `src/host/COMMIT` and otherwise unchanged. `scripts/update-host.sh [COMMIT]` makes them again.

Licensed under Apache-2.0, see `LICENSE` and `NOTICE`.
