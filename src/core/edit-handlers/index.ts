import type { Handlers } from "../edit-changes.ts";
import { addHandler } from "./add.ts";
import { deleteHandler } from "./delete.ts";
import { foodHandler } from "./food.ts";
import { moveHandler } from "./move.ts";
import { nutritionHandler } from "./nutrition.ts";
import { portionHandler } from "./portion.ts";
import { noteHandler, preparationHandler } from "./preparation.ts";

/**
 * The kinds of change an Edit can apply. A later ticket makes its kind work by
 * writing one handler (see edit-changes.ts) and adding it here:
 *   (every kind now has one).
 * Kinds without a handler get a "coming soon" reply, with nothing applied.
 */
export const HANDLERS: Handlers = {
  portion: portionHandler,
  food: foodHandler,
  add: addHandler,
  nutrition: nutritionHandler,
  delete: deleteHandler,
  preparation: preparationHandler,
  note: noteHandler,
  move: moveHandler,
};
