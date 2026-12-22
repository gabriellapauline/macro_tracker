import type { Db } from "../db/db.ts";
import type { Reply } from "./bot.ts";
import { dayOf } from "./days.ts";
import type { ModelPort } from "./model-port.ts";
import { costMicros, fallbackWorstCaseMicros, type ModelUsage, type Prices, searchWorstCaseMicros, toMicros } from "./model-pricing.ts";
import {
  type FallbackRequest,
  type ModelCallContext,
  modelCallContext,
  ModelBusyError,
  type PaidSearchPermit,
  type PaidSearchRequest,
} from "./model-usage-report.ts";
import {
  claimModelCall,
  claimOwnerNotice,
  claimTotalModelCall,
  claimUserNotice,
  recordModelCall,
  refundModelCall,
  releaseOwnerNotice,
  totalSpendMicros,
  userLimitOverrides,
  type UserLimitOverrides,
  userSpendMicros,
} from "./model-usage-store.ts";
import {
  anthropicBudgetReachedNotice,
  globalCapReachedNotice,
  globalModelLimitReached,
  MODEL_BUSY,
  modelLimitReached,
  searchBudgetUsedUp,
} from "./replies.ts";
import { ensureUser, type User } from "./users.ts";

/** Model-port calls each User may make per Day, unless configured otherwise. */
export const DEFAULT_MODEL_CALLS_PER_DAY = 50;

/** Model-port calls all Users together may make per (UTC) Day, unless configured otherwise. */
export const DEFAULT_MODEL_CALLS_PER_DAY_TOTAL = 500;

/** What one User's Anthropic calls may cost per Day, in US dollars, unless configured otherwise. */
export const DEFAULT_ANTHROPIC_USD_PER_USER_PER_DAY = 0.1;

/** What all Users' Anthropic calls together may cost per (UTC) Day, in US dollars, unless configured otherwise. */
export const DEFAULT_ANTHROPIC_USD_PER_DAY_TOTAL = 0.5;

/** The daily limits every User gets unless the owner overrides them. Money is in millionths of a US dollar. */
export type UsageLimits = {
  callsPerDay: number;
  callsPerDayTotal: number;
  usdPerUserMicros: number;
  usdPerDayTotalMicros: number;
};

/** Checks the configured limits up front, so bad config fails when the bot is created. */
export function usageLimitsFrom(config: {
  modelCallsPerDay?: number;
  modelCallsPerDayTotal?: number;
  anthropicUsdPerUserPerDay?: number;
  anthropicUsdPerDayTotal?: number;
}): UsageLimits {
  const callsPerDay = config.modelCallsPerDay ?? DEFAULT_MODEL_CALLS_PER_DAY;
  const callsPerDayTotal = config.modelCallsPerDayTotal ?? DEFAULT_MODEL_CALLS_PER_DAY_TOTAL;
  for (const [name, value] of [["modelCallsPerDay", callsPerDay], ["modelCallsPerDayTotal", callsPerDayTotal]] as const) {
    if (!Number.isSafeInteger(value) || value < 0 || value > 2_147_483_647) {
      throw new Error(`${name} must be a whole number of 0 or more, got: ${value}`);
    }
  }
  const usdPerUser = config.anthropicUsdPerUserPerDay ?? DEFAULT_ANTHROPIC_USD_PER_USER_PER_DAY;
  const usdPerDayTotal = config.anthropicUsdPerDayTotal ?? DEFAULT_ANTHROPIC_USD_PER_DAY_TOTAL;
  for (const [name, value] of [["anthropicUsdPerUserPerDay", usdPerUser], ["anthropicUsdPerDayTotal", usdPerDayTotal]] as const) {
    if (!Number.isFinite(value) || value < 0 || value > 1_000_000) {
      throw new Error(`${name} must be an amount in US dollars of 0 or more, got: ${value}`);
    }
  }
  return { callsPerDay, callsPerDayTotal, usdPerUserMicros: toMicros(usdPerUser), usdPerDayTotalMicros: toMicros(usdPerDayTotal) };
}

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
   *
   * Every call's usage is recorded with its cost. Paid searches are different
   * from calls: a search the Anthropic budget can't cover isn't refused, it is
   * skipped (the provider gets no permission and returns nothing), so the
   * Food Entry stays an Estimate and the Meal is logged. The User is told once
   * a Day, in an extra reply after the flow's own.
   */
  run(
    sender: { userId: number; now: Date },
    flow: (deps: { db: Db; model: ModelPort }) => Promise<Reply[]>,
  ): Promise<Reply[]>;
}

export function createModelLimit(deps: {
  db: Db;
  model: ModelPort;
  modelCallsPerDay?: number;
  /** All Users' calls together per UTC Day; defaults to DEFAULT_MODEL_CALLS_PER_DAY_TOTAL. */
  modelCallsPerDayTotal?: number;
  /** What one User's Anthropic calls may cost per Day, in US dollars; defaults to DEFAULT_ANTHROPIC_USD_PER_USER_PER_DAY. */
  anthropicUsdPerUserPerDay?: number;
  /** What all Users' Anthropic calls may cost per UTC Day; defaults to DEFAULT_ANTHROPIC_USD_PER_DAY_TOTAL. */
  anthropicUsdPerDayTotal?: number;
  /** Overrides of the default Anthropic prices. */
  prices?: Partial<Prices>;
  /** Tells the owner something on the bot's own initiative. A failure never changes a User's reply. */
  notifyOwner?: (text: string) => Promise<void>;
}): ModelLimit {
  const limits = usageLimitsFrom(deps);
  const shared: Shared = {
    db: deps.db,
    model: deps.model,
    limits,
    prices: deps.prices ?? {},
    notifyOwner: deps.notifyOwner,
    reserved: { users: new Map(), total: 0 },
    givenBack: { count: 0, waiters: [] },
  };
  return {
    async run(sender, flow) {
      const message: Message = { ...sender };
      const model = countingModel(shared, message);
      let replies: Reply[];
      try {
        replies = await flow({ db: deps.db, model });
      } catch (error) {
        if (error instanceof ModelBusyError) return [{ text: MODEL_BUSY }];
        if (error instanceof ModelLimitReached) {
          const text =
            error.scope === "total" ? globalModelLimitReached(error.limit) : modelLimitReached(error.limit, error.timeZone);
          return [{ text }];
        }
        throw error;
      }
      const skipped = message.skipped;
      if (!skipped) return replies;
      // Told once a Day. If recording that fails, saying nothing beats failing a Meal that was logged.
      const first = await claimUserNotice(deps.db, { userId: skipped.userId, day: skipped.day, kind: `search_budget_${skipped.scope}` }).catch(
        (error: unknown) => {
          console.error("Couldn't record the search budget notice", error);
          return false;
        },
      );
      return first ? [...replies, { text: searchBudgetUsedUp(skipped.scope) }] : replies;
    },
  };
}

type Shared = {
  db: Db;
  model: ModelPort;
  limits: UsageLimits;
  prices: Partial<Prices>;
  notifyOwner?: (text: string) => Promise<void>;
  /**
   * Worst-case spend of searches in flight, so searches running together (a Meal's, or two
   * Users') can't each see the whole budget left. Per process: the bound on overshoot is the
   * searches in flight on other instances.
   */
  reserved: { users: Map<number, number>; total: number };
  /** Reservations given back by searches that ran, and the searches waiting for the next one. */
  givenBack: { count: number; waiters: (() => void)[] };
};

/** One message: who sent it, and the first search the budget made the bot skip. */
type Message = {
  userId: number;
  now: Date;
  skipped?: { scope: "user" | "total"; userId: number; day: string };
};

/** The kinds of call as stored; a method this doesn't know is stored under its own name. */
const CALL_KINDS: Record<string, string> = {
  splitMeal: "meal",
  readEdit: "edit",
  readLabel: "label",
  findOfficialFacts: "search",
};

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
function countingModel(shared: Shared, message: Message): ModelPort {
  const { model } = shared;
  // Loaded on the first model call only, and once per message however many calls it makes.
  let user: Promise<User & { overrides: UserLimitOverrides }> | undefined;
  const load = async () => {
    const loaded = await ensureUser(shared.db, message.userId);
    return { ...loaded, overrides: await userLimitOverrides(shared.db, message.userId) };
  };
  return new Proxy({} as ModelPort, {
    // So a flow can check `"someOperation" in model` against the real port.
    has: (_, property) => property in model,
    get(_, property) {
      const value: unknown = Reflect.get(model, property, model);
      // Plain-object methods (toString, valueOf, ...) aren't model operations.
      if (typeof value !== "function" || property in Object.prototype) return value;
      return async (...args: unknown[]) => {
        user ??= load();
        const { id, timeZone, overrides } = await user;
        const day = dayOf(message.now, timeZone);
        const callsLimit = overrides.callsLimit ?? shared.limits.callsPerDay;
        await claimCall(shared, { userId: id, day, timeZone, now: message.now, limit: callsLimit });
        const call = new CallRecorder(shared, message, {
          userId: id,
          day,
          utcDay: dayOf(message.now, "UTC"),
          kind: CALL_KINDS[String(property)] ?? String(property),
          usdLimitMicros: overrides.usdLimitMicros ?? shared.limits.usdPerUserMicros,
          timeZone,
          callsLimit,
        });
        try {
          return await modelCallContext.run(call.context, () => value.apply(model, args));
        } finally {
          await call.finish();
        }
      };
    },
  });
}

/** The longest a search waits for others' reservations to be given back before asking again. */
const MAX_WAIT_FOR_RESERVATION_MS = 5000;

type CallInfo = {
  userId: number;
  day: string;
  utcDay: string;
  kind: string;
  usdLimitMicros: number;
  timeZone: string;
  callsLimit: number;
};

/** What one paid request reserves of the Anthropic budget, and what a refusal does. */
type Reservation = {
  /** The most it can cost, in millionths of a dollar. */
  worst: number;
  /** A continuation of a lookup already under way: refused quietly, and never held up for others' reservations. */
  continuation?: boolean;
  /** A refusal isn't a skipped search: the User isn't told the search budget is used up. */
  fallback?: boolean;
};

/**
 * Records what each response of one model call used and cost, and decides
 * whether a paid search may start. Recording failures are logged, never thrown:
 * a Meal isn't lost because its cost couldn't be written.
 */
class CallRecorder {
  readonly context: ModelCallContext = {
    record: (usage) => this.record(usage),
    beginPaidSearch: (request) => this.beginPaidSearch(request),
    beginFallback: (request) => this.beginFallback(request),
  };
  private readonly writes: Promise<void>[] = [];
  private responses = 0;
  /** Set when the budget refused the call's paid search; with no response, the call did nothing. */
  private skippedSearch = false;

  private readonly shared: Shared;
  private readonly message: Message;
  private readonly call: CallInfo;

  constructor(shared: Shared, message: Message, call: CallInfo) {
    this.shared = shared;
    this.message = message;
    this.call = call;
  }

  /** What the fallback's responses cost so far, for the log; null while no fallback is running. */
  private fallbackCostMicros: number | null = null;

  private record(usage: ModelUsage): void {
    this.responses++;
    const cost = costMicros(usage, this.shared.prices);
    if (this.fallbackCostMicros !== null) this.fallbackCostMicros += cost;
    this.write({
      provider: usage.provider,
      model: usage.model,
      inputTokens: usage.inputTokens ?? 0,
      outputTokens: usage.outputTokens ?? 0,
      cacheCreationTokens: usage.cacheCreationTokens ?? 0,
      cacheReadTokens: usage.cacheReadTokens ?? 0,
      webSearches: usage.webSearches ?? 0,
      costMicros: cost,
    });
  }

  private write(usage: Omit<Parameters<typeof recordModelCall>[1], "userId" | "day" | "utcDay" | "kind">): void {
    const { userId, day, utcDay, kind } = this.call;
    this.writes.push(
      recordModelCall(this.shared.db, { userId, day, utcDay, kind, ...usage }).catch((error: unknown) => {
        console.error("Couldn't record a model call's usage", error);
      }),
    );
  }

  /** A call whose provider reported nothing (it failed first, or doesn't report) still leaves a row. */
  async finish(): Promise<void> {
    if (this.responses === 0 && this.skippedSearch) {
      // A search the budget skipped wasn't a model call: it costs the User none of their calls.
      const { userId, day, utcDay } = this.call;
      await this.shared.db.transaction((tx) => refundModelCall(tx, { userId, day, utcDay })).catch((error: unknown) => {
        console.error("Couldn't give back a skipped search's call", error);
      });
      return;
    }
    if (this.responses === 0) {
      this.write({
        provider: "unknown",
        model: null,
        inputTokens: 0,
        outputTokens: 0,
        cacheCreationTokens: 0,
        cacheReadTokens: 0,
        webSearches: 0,
        costMicros: 0,
      });
    }
    await Promise.all(this.writes);
  }

  /**
   * A search the budget could cover once the searches in flight are done (a Meal's lookups start together, and
   * each reserves its worst case) waits for one to finish and asks again, instead of being skipped for nothing.
   */
  private beginPaidSearch(request: PaidSearchRequest): Promise<PaidSearchPermit | null> {
    return this.reserve({ worst: searchWorstCaseMicros(request, this.shared.prices), continuation: request.continuation });
  }

  /**
   * A failed call retried on Anthropic is a model call of its own (counted for the User and for everyone, so the
   * failed attempt that came first counts too), and its real cost is recorded like any other. Skipped, with
   * nothing counted, when the Anthropic budget can't cover its worst case; refused with ModelLimitReached
   * when the User or everyone has no calls left.
   */
  private async beginFallback(request: FallbackRequest): Promise<PaidSearchPermit | null> {
    const { shared, call } = this;
    const reserved = await this.reserve({ worst: fallbackWorstCaseMicros(request.model, shared.prices), fallback: true });
    if (!reserved) return null;
    try {
      await claimCall(shared, { ...call, now: this.message.now, limit: call.callsLimit });
    } catch (error) {
      await reserved.release();
      throw error;
    }
    this.fallbackCostMicros = 0;
    return {
      release: async () => {
        const cost = (this.fallbackCostMicros ?? 0) / 1_000_000;
        this.fallbackCostMicros = null;
        console.warn(
          `Model fallback: ${request.reason}, so ${call.kind} was retried on ${request.model} for $${cost.toFixed(6)}`,
        );
        await reserved.release();
      },
    };
  }

  private async reserve(reservation: Reservation): Promise<PaidSearchPermit | null> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const seen = this.shared.givenBack.count;
      const result = await this.tryReserve(reservation);
      if (result !== "busy") return result;
      // Unless one was given back while asking, wait for the next.
      if (this.shared.givenBack.count === seen) await this.waitForGivenBack();
    }
    if (!reservation.fallback) this.skippedSearch = true;
    return null;
  }

  /** Until a reservation is given back, or a few seconds pass, so a wake-up that never comes can't hold a Meal for long. */
  private async waitForGivenBack(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wake: (() => void) | undefined;
    await Promise.race([
      new Promise<void>((resolve) => {
        wake = resolve;
        this.shared.givenBack.waiters.push(resolve);
      }),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, MAX_WAIT_FOR_RESERVATION_MS);
      }),
    ]);
    clearTimeout(timer);
    // Not left behind when the wait ended by timeout.
    const { waiters } = this.shared.givenBack;
    const at = waiters.indexOf(wake!);
    if (at >= 0) waiters.splice(at, 1);
  }

  private async tryReserve(request: Reservation): Promise<PaidSearchPermit | null | "busy"> {
    const { shared, call } = this;
    const { worst } = request;
    // Reserved before the spend is read, with no await between reading the others' reservations and adding ours, so
    // searches starting together see each other. A search that finishes meanwhile is then in the spend or still reserved
    // when the reservations were read, so it is counted at least once (at worst twice, which only errs on the safe side).
    const others = { user: shared.reserved.users.get(call.userId) ?? 0, total: shared.reserved.total };
    shared.reserved.users.set(call.userId, others.user + worst);
    shared.reserved.total += worst;
    let released = false;
    /** Takes the reservation back, and tells the searches waiting for budget, unless it is one of them giving up its own. */
    const giveBack = async (tellWaiting: boolean) => {
      if (released) return;
      released = true;
      // The request's cost must be in the database before its reservation goes, or the budget would look bigger for a moment.
      await Promise.all(this.writes);
      const left = (shared.reserved.users.get(call.userId) ?? 0) - worst;
      if (left > 0) shared.reserved.users.set(call.userId, left);
      else shared.reserved.users.delete(call.userId);
      shared.reserved.total -= worst;
      if (!tellWaiting) return;
      shared.givenBack.count++;
      for (const wake of shared.givenBack.waiters.splice(0)) wake();
    };
    const release = () => giveBack(true);
    try {
      const [userSpent, totalSpent] = await Promise.all([
        userSpendMicros(shared.db, { userId: call.userId, day: call.day }),
        totalSpendMicros(shared.db, call.utcDay),
      ]);
      // `real` is a refusal on money already spent. One caused only by searches in flight (a Meal's lookups run
      // together) is temporary, so it skips the search but isn't announced: the budget isn't used up.
      const refuse = (scope: "user" | "total", real: boolean) => {
        if (request.continuation) return; // a lookup already under way goes on with what it has
        if (request.fallback) return; // not a search: nothing was skipped but the retry
        this.skippedSearch = true;
        if (real) this.message.skipped ??= { scope, userId: call.userId, day: call.day };
      };
      if (userSpent + others.user + worst > call.usdLimitMicros) {
        const real = userSpent + worst > call.usdLimitMicros;
        if (!real && others.user > 0 && !request.continuation && !request.fallback) {
          await giveBack(false);
          return "busy";
        }
        refuse("user", real);
        await giveBack(true);
        return null;
      }
      if (totalSpent + others.total + worst > shared.limits.usdPerDayTotalMicros) {
        const real = totalSpent + worst > shared.limits.usdPerDayTotalMicros;
        if (!real && others.total > 0 && !request.continuation && !request.fallback) {
          await giveBack(false);
          return "busy";
        }
        refuse("total", real);
        await giveBack(true);
        // A refused fallback isn't a skipped search: the owner's notice is about searches.
        if (!real || request.fallback) return null;
        await tellOwnerOnce(shared, call.utcDay, {
          kind: "anthropic_usd_total",
          text: anthropicBudgetReachedNotice(shared.limits.usdPerDayTotalMicros),
          // A budget of 0 is the owner turning paid searches off, which they know.
          off: shared.limits.usdPerDayTotalMicros === 0,
        });
        return null;
      }
    } catch (error) {
      await giveBack(true);
      throw error;
    }
    return { release };
  }
}

/** Rolls back the User's own count when the global cap refuses the call. */
class TotalCapReached extends Error {}

/**
 * Counts the call against the User's limit and the global one, in one
 * transaction so a call the cap refuses doesn't use up the User's own calls.
 * The total is per UTC Day, since it isn't any one User's. The first time it
 * is reached that Day, the owner is told.
 */
async function claimCall(
  shared: Shared,
  call: { userId: number; day: string; timeZone: string; now: Date; limit: number },
): Promise<void> {
  const totalDay = dayOf(call.now, "UTC");
  const totalLimit = shared.limits.callsPerDayTotal;
  try {
    await shared.db.transaction(async (tx) => {
      if (!(await claimModelCall(tx, call))) throw new ModelLimitReached(call.limit, call.timeZone);
      if (!(await claimTotalModelCall(tx, { day: totalDay, limit: totalLimit }))) throw new TotalCapReached();
    });
  } catch (error) {
    if (!(error instanceof TotalCapReached)) throw error;
    await tellOwnerOnce(shared, totalDay, {
      kind: "model_calls_total",
      text: globalCapReachedNotice(totalLimit),
      // A cap of 0 is the owner turning the model off, which they know.
      off: totalLimit === 0,
    });
    throw new ModelLimitReached(totalLimit, "UTC", "total");
  }
}

/** Tells the owner `notice.text` the first time `notice.kind` happens on `day`. */
async function tellOwnerOnce(shared: Shared, day: string, notice: { kind: string; text: string; off: boolean }): Promise<void> {
  const { db, notifyOwner } = shared;
  if (!notifyOwner || notice.off) return;
  const claim = { day, kind: notice.kind };
  try {
    if (!(await claimOwnerNotice(db, claim))) return;
  } catch (error) {
    console.error("Couldn't record the owner notice", error);
    return;
  }
  try {
    await notifyOwner(notice.text);
  } catch (error) {
    console.error(`Couldn't tell the owner: ${notice.kind}`, error);
    // Not told, so the next refusal that Day tries again.
    await releaseOwnerNotice(db, claim).catch(() => {});
  }
}
