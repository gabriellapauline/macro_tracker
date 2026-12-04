import { z } from "zod";
import type { OfficialFacts } from "../core/model-port.ts";

/** Prompt, output shape and URL check for finding a brand's own Nutrition Facts, shared by every model provider. */

export const OfficialFactsAnswer = z.object({
  facts: z
    .object({
      foodName: z.string().describe("The Food's name as the source gives it, brand first, e.g. \"McDonald's Big Mac\""),
      serving: z.string().describe("The serving the facts are for: one item as sold, e.g. '1 burger (219 g)', '1 can (320 ml)'"),
      protein: z.number().describe("Grams of protein per serving"),
      carbohydrate: z.number().describe("Grams of carbohydrate per serving"),
      fat: z.number().describe("Grams of fat per serving"),
      calories: z.number().nullable().describe("Calories in kcal per serving, or null if the source doesn't give them"),
      url: z.string().describe("The URL of the page the facts come from, exactly as it appeared in the search results"),
    })
    .nullable()
    .describe("Null if the brand's or restaurant's own published Nutrition Facts weren't found"),
});

export function findOfficialFactsPrompt(name: string): string {
  return `Find the official published Nutrition Facts for this Food: ${name}

Search the web for the brand's or restaurant's own website, nutrition page, menu or product page (prefer the Singapore site when there is one). Only the brand's or restaurant's own publication counts; ignore third-party sites such as calorie counters, blogs, news, retailers and nutrition databases.
Give protein, carbohydrate and fat in grams, and calories in kcal, for one item as sold (one burger, one can, one bar, one pack, one bowl). If the source only gives values per 100 g or 100 ml, convert them to one item using the item size the source states; if it doesn't state the size, report nothing.
Report the URL of the page the facts come from, copied exactly from the search results.
If you can't find the brand's or restaurant's own published Nutrition Facts for this exact Food, report nothing rather than guessing.`;
}

/**
 * Turns the model's answer into Official Facts, but only if its URL is one
 * the search actually returned: a URL the model wrote itself is never trusted.
 * Returns the URL as the search gave it.
 */
export function toOfficialFacts(
  answer: z.infer<typeof OfficialFactsAnswer>,
  searchedUrls: Iterable<string>,
): OfficialFacts | null {
  if (!answer.facts) return null;
  const url = matchSearchedUrl(answer.facts.url, searchedUrls);
  return url ? { ...answer.facts, url } : null;
}

/** The searched URL that `claimed` names, ignoring only trivial differences (case of the host, a trailing slash, a #fragment). */
export function matchSearchedUrl(claimed: string, searchedUrls: Iterable<string>): string | null {
  const key = urlKey(claimed);
  if (!key) return null;
  for (const searched of searchedUrls) if (urlKey(searched) === key) return searched;
  return null;
}

function urlKey(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  url.hash = "";
  return `${url.host}${url.pathname.replace(/\/+$/, "")}${url.search}`;
}
