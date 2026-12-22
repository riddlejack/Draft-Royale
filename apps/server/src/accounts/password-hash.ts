import { scrypt } from "node:crypto";

export class PasswordHashBusyError extends Error {}

/**
 * Hashes off the main thread. Each scrypt run holds 16 MB and a thread-pool thread for tens of milliseconds, so only
 * a few run together and a flood of sign-ins is turned away instead of queueing without end.
 */
export const createPasswordHasher = (options: { concurrency?: number; maxQueued?: number } = {}) => {
  const concurrency = options.concurrency ?? 2;
  const maxQueued = options.maxQueued ?? 100;
  const waiting: Array<() => void> = [];
  let running = 0;
  return async (password: string, salt: string): Promise<Buffer> => {
    if (running >= concurrency) {
      if (waiting.length >= maxQueued) throw new PasswordHashBusyError("Password hashing is at capacity");
      // The finishing hash hands its slot over, so `running` never dips and lets a newcomer jump in.
      await new Promise<void>((resolve) => waiting.push(resolve));
    } else running += 1;
    try {
      return await new Promise<Buffer>((resolve, reject) => scrypt(password, salt, 32, (error, key) => error ? reject(error) : resolve(key)));
    } finally {
      const next = waiting.shift();
      if (next) next(); else running -= 1;
    }
  };
};
