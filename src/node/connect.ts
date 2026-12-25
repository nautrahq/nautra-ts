// SPDX-License-Identifier: Apache-2.0
import { lookup } from "node:dns/promises";
import { BlockList, connect as dial, isIP, type Socket } from "node:net";
import { AddressRefused, type Connect, type Connection } from "../box.js";

const OPEN_MS = 20_000;

// The addresses a granted name may not lead to. The same list as NOT_PUBLIC in Nautra's src/grants.almd.
const NOT_PUBLIC = [
  "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24",
  "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4",
  "::/3", "4000::/2", "8000::/1", "2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20",
];
const v4 = new BlockList(), v6 = new BlockList();
for (const range of NOT_PUBLIC) {
  const [net, bits] = range.split("/") as [string, string];
  if (isIP(net) === 6) v6.addSubnet(net, Number(bits), "ipv6");
  else v4.addSubnet(net, Number(bits), "ipv4");
}
export const isPublic = (address: string): boolean => {
  const kind = isIP(address);
  return kind === 4 ? !v4.check(address, "ipv4") : kind === 6 && !v6.check(address, "ipv6");
};

/** Connects to the address that was checked, never to the name again. */
export const connect: Connect = async ({ host, port, address }) => {
  let addresses: string[];
  if (address !== undefined) addresses = [address];
  else if (isIP(host)) addresses = [host]; // written out, so meant
  else {
    const found = (await lookup(host, { all: true })).map((a) => a.address);
    addresses = found.filter(isPublic);
    if (found.length && !addresses.length) throw new AddressRefused(`${host} leads to ${found.join(", ")}, which is not public`, found[0]);
  }
  let last: unknown = new Error(`${host} has no address`);
  for (const a of addresses) {
    try { return connection(await opened(a, port)); } catch (e) { last = e; }
  }
  throw last;
};

const opened = (host: string, port: number) =>
  new Promise<Socket>((resolve, reject) => {
    const socket = dial({ host, port });
    const timer = setTimeout(() => socket.destroy(new Error("no answer")), OPEN_MS);
    socket.once("error", (e) => { clearTimeout(timer); reject(e); });
    socket.once("connect", () => { clearTimeout(timer); resolve(socket); });
  });

function connection(socket: Socket): Connection {
  socket.on("error", () => {}); // seen by read and write
  socket.setKeepAlive(true, 15_000);
  const pieces = socket[Symbol.asyncIterator]();
  return {
    async read() {
      const { done, value } = await pieces.next();
      return done ? null : new Uint8Array(value);
    },
    write: (data) => new Promise((resolve, reject) => { socket.write(data, (e) => (e ? reject(e) : resolve())); }),
    close: () => { socket.destroy(); },
  };
}
