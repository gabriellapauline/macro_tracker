import type { Handlers } from "../edit-changes.ts";
import { addHandler } from "./add.ts";
import { deleteHandler } from "./delete.ts";
import { nutritionHandler } from "./nutrition.ts";
import { portionHandler } from "./portion.ts";

/**
 * The kinds of change an Edit can apply. A later ticket makes its kind work by
 * writing one handler (see edit-changes.ts) and adding it here:
 *   food (#42), preparation and note (#43), move (#46).
 * Kinds without a handler get a "coming soon" reply, with nothing applied.
 */
export const HANDLERS: Handlers = {
  portion: portionHandler,
  nutrition: nutritionHandler,
  add: addHandler,
  delete: deleteHandler,
};
