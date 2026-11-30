import type pg from "pg";

/**
 * Ends a pool and waits until each of its connections has closed. pg's
 * Pool.end() resolves once the pool has let go of its clients, before their
 * sessions are over; a `drop database … with (force)` right after it
 * terminates a session that is still closing, and the FATAL 57P01 that sends
 * reaches an idle client whose pool has no error listener: an unhandled error
 * in a run whose tests all passed. `end` is how the pool's owner ends it
 * (DatabaseService.close() also stops its timers).
 */
export async function endPool(pool: pg.Pool, end: () => Promise<void> = () => pool.end()): Promise<void> {
  let open = pool.totalCount;
  const closed = new Promise<void>((resolve) => {
    if (open === 0) {
      resolve();
      return;
    }
    pool.on("remove", () => {
      open -= 1;
      if (open === 0) resolve();
    });
  });
  await end();
  await closed;
}
