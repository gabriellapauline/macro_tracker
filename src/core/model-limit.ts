import type { Db } from "../db/db.ts";
import type { Reply } from "./bot.ts";
import { dayOf } from "./days.ts";
import type { ModelPort } from "./model-port.ts";
import { claimModelCall } from "./model-usage-store.ts";
import { modelLimitReached } from "./replies.ts";
import { ensureUser, type User } from "./users.ts";

/** Model-port calls each User may make per Day, unless configured otherwise. */
export const DEFAULT_MODEL_CALLS_PER_DAY = 50;

/** Thrown instead of calling the model once the User has used today's calls. */
export class ModelLimitReached extends Error {
  readonly limit: number;
  readonly timeZone: string;

  constructor(limit: number, timeZone: string) {
    super(`Daily limit of ${limit} model calls reached`);
    this.limit = limit;
    this.timeZone = timeZone;
  }
}

export interface ModelLimit {
  /**
   * Runs one message's flow with a model port that counts every call against
   * the sender's daily limit. If the flow hits the limit, its replies are
   * replaced by the limit message. Flows that never call the model never touch
   * the count.
   *
   * Nothing is rolled back when the limit is hit, so a flow that makes several
   * model calls must make them all before it saves anything; otherwise the User
   * is told their message wasn't handled while part of it was saved. The limit
   * is signalled by an exception, so a flow that catches model errors must let
   * it through.
   */
  run(
    sender: { userId: number; now: Date },
    flow: (deps: { db: Db; model: ModelPort }) => Promise<Reply[]>,
  ): Promise<Reply[]>;
}

/** Checks the configured limit up front, so bad config fails when the bot is created. */
export function createModelLimit(deps: { db: Db; model: ModelPort; modelCallsPerDay?: number }): ModelLimit {
  const limit = deps.modelCallsPerDay ?? DEFAULT_MODEL_CALLS_PER_DAY;
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > 2_147_483_647) {
    throw new Error(`modelCallsPerDay must be a whole number of 0 or more, got: ${limit}`);
  }
  return {
    async run(sender, flow) {
      const model = countingModel(deps.db, deps.model, { ...sender, limit });
      try {
        return await flow({ db: deps.db, model });
      } catch (error) {
        if (error instanceof ModelLimitReached) return [{ text: modelLimitReached(error.limit, error.timeZone) }];
        throw error;
      }
    },
  };
}

/**
 * Wraps every method of the port, whatever methods it has, so new model
 * operations are counted without touching this file. A Proxy (rather than
 * copying own properties) also covers methods a provider defines on a class
 * prototype. Calls the provider makes internally through `this` hit the real
 * provider and are not counted twice. This relies on the ModelPort contract
 * that every method is an async model operation: a helper method added to the
 * port would also be counted.
 *
 * The proxy's target is an empty object, not the port itself, because a Proxy
 * must return a read-only property's own value: proxying a frozen port
 * directly would throw on every call. Only `get` and `in` reach the real port,
 * so flows should call the port's methods, not copy or spread it.
 *
 * The call is counted before it is made, so a failed call still counts: the
 * provider may have charged for it, and a User can't retry for free in a loop.
 */
function countingModel(
  db: Db,
  model: ModelPort,
  sender: { userId: number; now: Date; limit: number },
): ModelPort {
  // Loaded on the first model call only, and once per message however many calls it makes.
  let user: Promise<User> | undefined;
  return new Proxy({} as ModelPort, {
    // So a flow can check `"someOperation" in model` against the real port.
    has: (_, property) => property in model,
    get(_, property) {
      const value: unknown = Reflect.get(model, property, model);
      // Plain-object methods (toString, valueOf, ...) aren't model operations.
      if (typeof value !== "function" || property in Object.prototype) return value;
      return async (...args: unknown[]) => {
        user ??= ensureUser(db, sender.userId);
        const { id, timeZone } = await user;
        const day = dayOf(sender.now, timeZone);
        if (!(await claimModelCall(db, { userId: id, day, limit: sender.limit }))) {
          throw new ModelLimitReached(sender.limit, timeZone);
        }
        return value.apply(model, args);
      };
    },
  });
}
