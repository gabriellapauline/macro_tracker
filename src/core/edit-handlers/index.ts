import type { Handlers } from "../edit-changes.ts";
import { deleteHandler } from "./delete.ts";
import { foodHandler } from "./food.ts";
import { nutritionHandler } from "./nutrition.ts";
import { portionHandler } from "./portion.ts";

/**
 * The kinds of change an Edit can apply. A later ticket makes its kind work by
 * writing one handler (see edit-changes.ts) and adding it here:
 *   preparation and note (#43), add (#45), move (#46).
 * Kinds without a handler get a "coming soon" reply, with nothing applied.
 */
export const HANDLERS: Handlers = {
  portion: portionHandler,
  food: foodHandler,
  nutrition: nutritionHandler,
  delete: deleteHandler,
};
