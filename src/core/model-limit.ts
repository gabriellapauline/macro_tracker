import type { Db } from "../db/db.ts";
import type { Reply } from "./bot.ts";
import { dayOf } from "./days.ts";
import type { ModelPort } from "./model-port.ts";
import { claimModelCall, claimOwnerNotice, claimTotalModelCall, releaseOwnerNotice } from "./model-usage-store.ts";
import { globalCapReachedNotice, globalModelLimitReached, modelLimitReached } from "./replies.ts";
import { ensureUser, type User } from "./users.ts";

/** Model-port calls each User may make per Day, unless configured otherwise. */
export const DEFAULT_MODEL_CALLS_PER_DAY = 50;

/** Model-port calls all Users together may make per (UTC) Day, unless configured otherwise. */
export const DEFAULT_MODEL_CALLS_PER_DAY_TOTAL = 500;

/** Thrown instead of calling the model once the User, or everyone together, has used today's calls. */
export class ModelLimitReached extends Error {
  readonly limit: number;
  readonly timeZone: string;
  /** Whose limit: the User's own, or the total across all Users. */
  readonly scope: "user" | "total";

  constructor(limit: number, timeZone: string, scope: "user" | "total" = "user") {
    super(`Daily limit of ${limit} model calls reached${scope === "total" ? " across all Users" : ""}`);
    this.limit = limit;
    this.timeZone = timeZone;
    this.scope = scope;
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
export function createModelLimit(deps: {
  db: Db;
  model: ModelPort;
  modelCallsPerDay?: number;
  /** All Users' calls together per UTC Day; defaults to DEFAULT_MODEL_CALLS_PER_DAY_TOTAL. */
  modelCallsPerDayTotal?: number;
  /** Tells the owner something on the bot's own initiative. A failure never changes a User's reply. */
  notifyOwner?: (text: string) => Promise<void>;
}): ModelLimit {
  const limit = deps.modelCallsPerDay ?? DEFAULT_MODEL_CALLS_PER_DAY;
  const totalLimit = deps.modelCallsPerDayTotal ?? DEFAULT_MODEL_CALLS_PER_DAY_TOTAL;
  for (const [name, value] of [["modelCallsPerDay", limit], ["modelCallsPerDayTotal", totalLimit]] as const) {
    if (!Number.isSafeInteger(value) || value < 0 || value > 2_147_483_647) {
      throw new Error(`${name} must be a whole number of 0 or more, got: ${value}`);
    }
  }
  const totals = { limit: totalLimit, notifyOwner: deps.notifyOwner };
  return {
    async run(sender, flow) {
      const model = countingModel(deps.db, deps.model, { ...sender, limit }, totals);
      try {
        return await flow({ db: deps.db, model });
      } catch (error) {
        if (error instanceof ModelLimitReached) {
          const text =
            error.scope === "total" ? globalModelLimitReached(error.limit) : modelLimitReached(error.limit, error.timeZone);
          return [{ text }];
        }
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
  total: TotalCap,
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
        await claimCall(db, { userId: id, day, timeZone, now: sender.now, limit: sender.limit }, total);
        return value.apply(model, args);
      };
    },
  });
}

type TotalCap = { limit: number; notifyOwner?: (text: string) => Promise<void> };

/** Rolls back the User's own count when the global cap refuses the call. */
class TotalCapReached extends Error {}

/**
 * Counts the call against the User's limit and the global one, in one
 * transaction so a call the cap refuses doesn't use up the User's own calls.
 * The total is per UTC Day, since it isn't any one User's. The first time it
 * is reached that Day, the owner is told.
 */
async function claimCall(
  db: Db,
  call: { userId: number; day: string; timeZone: string; now: Date; limit: number },
  total: TotalCap,
): Promise<void> {
  const totalDay = dayOf(call.now, "UTC");
  try {
    await db.transaction(async (tx) => {
      if (!(await claimModelCall(tx, call))) throw new ModelLimitReached(call.limit, call.timeZone);
      if (!(await claimTotalModelCall(tx, { day: totalDay, limit: total.limit }))) throw new TotalCapReached();
    });
  } catch (error) {
    if (!(error instanceof TotalCapReached)) throw error;
    await tellOwnerOnce(db, totalDay, total);
    throw new ModelLimitReached(total.limit, "UTC", "total");
  }
}

async function tellOwnerOnce(db: Db, day: string, total: TotalCap): Promise<void> {
  const notice = { day, kind: "model_calls_total" };
  // A cap of 0 is the owner turning the model off, which they know.
  if (!total.notifyOwner || total.limit === 0) return;
  try {
    if (!(await claimOwnerNotice(db, notice))) return;
  } catch (error) {
    console.error("Couldn't record the global cap notice", error);
    return;
  }
  try {
    await total.notifyOwner(globalCapReachedNotice(total.limit));
  } catch (error) {
    console.error("Couldn't tell the owner the global cap was reached", error);
    // Not told, so the next refused call that Day tries again.
    await releaseOwnerNotice(db, notice).catch(() => {});
  }
}
