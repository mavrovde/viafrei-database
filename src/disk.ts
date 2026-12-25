/**
 * The free disk of the DATABASE's file system, read by a process beside it. SQL
 * cannot read the free space, but a superuser can read /proc of the server: its
 * kernel's boot id and the device each of its mounts is on. When the kernel and
 * the device are those of our own path, our path's free space is the database's.
 */
import { readFile, realpath, statfs } from "node:fs/promises";
import type pg from "pg";

export type Side = { readonly boot: string; readonly mounts: string; readonly path: string };

/** The device (major:minor) of the deepest mount that holds the path; the last one mounted there wins. */
export function deviceOf(mounts: string, path: string): string | null {
  let best: { at: string; device: string } | null = null;
  for (const line of mounts.split("\n")) {
    const f = line.split(" ");
    const [device, at] = [f[2], f[4]?.replace(/\\([0-7]{3})/g, (_, o: string) => String.fromCharCode(parseInt(o, 8)))];
    if (device === undefined || at === undefined) continue;
    if (at !== "/" && path !== at && !path.startsWith(`${at}/`)) continue;
    if (best === null || at.length >= best.at.length) best = { at, device };
  }
  return best?.device ?? null;
}

/** Why our path is not on the database's file system; null when it is. */
export function otherDisk(server: Side, own: Side): string | null {
  if (server.boot.trim() !== own.boot.trim()) return "this process and the database run on different machines";
  const [theirs, ours] = [deviceOf(server.mounts, server.path), deviceOf(own.mounts, own.path)];
  if (theirs === null || ours === null) return "the device of a path could not be read";
  return theirs === ours ? null : `${own.path} is on another file system (device ${ours}) than the database (device ${theirs})`;
}

const BOOT = "/proc/sys/kernel/random/boot_id";
const MOUNTS = "/proc/self/mountinfo";
export const SERVER_SIDE_SQL = `select pg_read_file('${BOOT}') as boot, pg_read_file('${MOUNTS}') as mounts, current_setting('data_directory') as path`;

export type Files = { readonly read: (path: string) => Promise<string>; readonly real: (path: string) => Promise<string> };
const FILES: Files = { read: (p) => readFile(p, "utf8"), real: (p) => realpath(p) };

/** Refuses a path that is not, or cannot be shown to be, on the database's file system. */
export async function assertDatabaseDisk(c: pg.ClientBase, path: string, files: Files = FILES): Promise<void> {
  const server = (await c.query<Side>(SERVER_SIDE_SQL)).rows[0] as Side;
  const why = otherDisk(server, { boot: await files.read(BOOT), mounts: await files.read(MOUNTS), path: await files.real(path) });
  if (why !== null) throw new Error(why);
}

/** The free bytes of the file system `path` is on. */
export async function freeAt(path: string): Promise<number> {
  const s = await statfs(path);
  return s.bavail * s.bsize;
}
