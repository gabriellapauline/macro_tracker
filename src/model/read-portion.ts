import { z } from "zod";
import type { PortionReading } from "../core/model-port.ts";

/** Prompt and output shape for reading a reply to an Edit as a new portion, shared by every model provider. */

export const PortionOutput = z.object({
  kind: z
    .enum(["portion", "nutrition", "unclear"])
    .describe("portion: a new amount eaten. nutrition: a change to the food's nutrition facts. unclear: neither"),
  quantity: z.string().nullable().describe("For a portion: the new quantity as eaten, e.g. '300 g'. Otherwise null"),
  scale: z
    .number()
    .nullable()
    .describe("For a portion: new amount divided by the old amount, e.g. 1.5. Otherwise null"),
});

export const READ_PORTION_SYSTEM = `A person logged a food with a quantity, then replied to correct it.
Decide whether the reply gives a new amount eaten (a portion), changes the food's nutrition facts (e.g. "it has 30g protein", "it's 200 kcal"), or neither.
For a portion, give the new quantity as eaten and the scale: the new amount divided by the old one. Convert between units using a typical Singapore serving, e.g. one standard hawker plate of chicken rice is about 350 g.`;

export function portionPrompt(input: { foodEntry: { name: string; quantity: string }; reply: string }): string {
  return `Food: ${input.foodEntry.name}\nLogged quantity: ${input.foodEntry.quantity}\nReply: ${input.reply}`;
}

/** The model's output as a PortionReading; a portion without a quantity and scale is unclear. */
export function toPortionReading(output: z.infer<typeof PortionOutput>): PortionReading {
  if (output.kind === "nutrition") return { kind: "nutrition" };
  if (output.kind === "portion" && output.quantity !== null && output.scale !== null) {
    return { kind: "portion", quantity: output.quantity, scale: output.scale };
  }
  return { kind: "unclear" };
}
