/** src/disk.ts: whether a path of ours is on the database's file system, judged from both sides' mounts. */
import { describe, expect, it } from "vitest";
import type pg from "pg";
import { assertDatabaseDisk, deviceOf, freeAt, otherDisk, type Side } from "../src/disk.js";

const mount = (device: string, at: string): string => `36 35 ${device} /some/root ${at} rw,relatime shared:1 - ext4 /dev/x rw`;
const SERVER: Side = { boot: "aaaa\n", mounts: [mount("0:297", "/"), mount("9:2", "/var/lib/postgresql/data"), ""].join("\n"), path: "/var/lib/postgresql/data/pgdata" };
const own = (o: Partial<Side> = {}): Side => ({ boot: "aaaa", mounts: [mount("0:300", "/"), mount("9:2", "/disk")].join("\n"), path: "/disk", ...o });

describe("the device a path is on", () => {
  it("is that of the deepest mount above it, the last one mounted there, whatever the order", () => {
    expect(deviceOf(SERVER.mounts, SERVER.path)).toBe("9:2");
    expect(deviceOf(SERVER.mounts, "/var/lib/postgresql/database")).toBe("0:297");
    expect(deviceOf([mount("9:2", "/disk"), mount("0:1", "/")].join("\n"), "/disk")).toBe("9:2");
    expect(deviceOf([mount("9:2", "/disk"), mount("9:3", "/disk")].join("\n"), "/disk/a")).toBe("9:3");
    expect(deviceOf(mount("9:4", "/my\\040disk"), "/my disk/a")).toBe("9:4");
    expect(deviceOf("", "/disk")).toBeNull();
  });
});

describe("whether our path shows the database's disk", () => {
  it("the same kernel and the same device; anything else is said", () => {
    expect(otherDisk(SERVER, own())).toBeNull();
    expect(otherDisk(SERVER, own({ boot: "bbbb" }))).toBe("this process and the database run on different machines");
    expect(otherDisk(SERVER, own({ path: "/tmp" }))).toBe("/tmp is on another file system (device 0:300) than the database (device 9:2)");
    expect(otherDisk(SERVER, own({ mounts: "" }))).toBe("the device of a path could not be read");
    expect(otherDisk({ ...SERVER, mounts: "" }, own())).toBe("the device of a path could not be read");
  });

  it("our side is read from /proc, the path with its links resolved, and a difference is an error", async () => {
    const c = { query: () => Promise.resolve({ rows: [SERVER] }) } as unknown as pg.ClientBase;
    const files = (real: string): Parameters<typeof assertDatabaseDisk>[2] => ({ read: (p) => Promise.resolve(p === "/proc/self/mountinfo" ? own().mounts : p === "/proc/sys/kernel/random/boot_id" ? "aaaa\n" : ""), real: () => Promise.resolve(real) });
    await expect(assertDatabaseDisk(c, "/link", files("/disk/a"))).resolves.toBeUndefined();
    await expect(assertDatabaseDisk(c, "/link", files("/tmp"))).rejects.toThrow(/^\/tmp is on another file system/);
    // The real files: a path that does not exist, or a system without /proc, is an error and no answer.
    await expect(assertDatabaseDisk(c, "/no/such/path")).rejects.toThrow();
  });

  it("the free disk is read from the file system of the path", async () => {
    expect(await freeAt("/")).toBeGreaterThan(0);
    await expect(freeAt("/no/such/path")).rejects.toThrow(/ENOENT/);
  });
});
