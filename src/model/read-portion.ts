import { z } from "zod";
import type { NutritionFix, PortionReading } from "../core/model-port.ts";

/** Prompt and output shape for reading a reply to an Edit as a new portion, shared by every model provider. */

export const PortionOutput = z.object({
  kind: z
    .enum(["portion", "nutrition", "ambiguous", "unclear"])
    .describe(
      "portion: a new amount eaten. nutrition: a change to the food's nutrition facts. ambiguous: it could be either (e.g. '30g' for a protein bar). unclear: neither",
    ),
  quantity: z.string().nullable().describe("For a portion: the new quantity as eaten, e.g. '300 g'. Otherwise null"),
  scale: z
    .number()
    .nullable()
    .describe("For a portion: new amount divided by the old amount, e.g. 1.5. Otherwise null"),
  protein: z.number().nullable().describe("For nutrition: grams of protein the reply states for the food as logged. Otherwise null"),
  carbohydrate: z.number().nullable().describe("For nutrition: grams of carbohydrate the reply states. Otherwise null"),
  fat: z.number().nullable().describe("For nutrition: grams of fat the reply states. Otherwise null"),
  calories: z.number().nullable().describe("For nutrition: Calories (kcal) the reply states. Otherwise null"),
});

export const READ_PORTION_SYSTEM = `A person logged a food with a quantity, then replied to correct it.
Decide whether the reply gives a new amount eaten (a portion), changes the food's nutrition facts (e.g. "it has 30g protein", "it's 200 kcal"), or neither.
For nutrition, give only the values the reply states, for the food as logged (not per 100 g); leave the rest null.
If the reply could be either, e.g. "30g" after "1 bar", say ambiguous and give both the portion and the nutrition readings.
For a portion, give the new quantity as eaten and the scale: the new amount divided by the old one. Convert between units using a typical Singapore serving, e.g. one standard hawker plate of chicken rice is about 350 g.`;

export function portionPrompt(input: { foodEntry: { name: string; quantity: string }; reply: string }): string {
  return `Food: ${input.foodEntry.name}\nLogged quantity: ${input.foodEntry.quantity}\nReply: ${input.reply}`;
}

/** The model's output as a PortionReading; a portion without a quantity and scale is unclear. */
export function toPortionReading(output: z.infer<typeof PortionOutput>): PortionReading {
  const portion =
    output.quantity !== null && output.scale !== null ? { quantity: output.quantity, scale: output.scale } : null;
  const facts: NutritionFix = {};
  for (const key of ["protein", "carbohydrate", "fat", "calories"] as const) {
    if (output[key] !== null) facts[key] = output[key];
  }
  const hasFacts = Object.keys(facts).length > 0;
  if (output.kind === "portion" && portion) return { kind: "portion", ...portion };
  if (output.kind === "nutrition" && hasFacts) return { kind: "nutrition", facts };
  if (output.kind === "ambiguous" && portion && hasFacts) return { kind: "ambiguous", portion, facts };
  return { kind: "unclear" };
}
