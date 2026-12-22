import { isSameFood } from "../core/food-names.ts";
import type { PackagedFoodFacts, PackagedFoodPort } from "../core/packaged-food-port.ts";

/**
 * Open Food Facts (https://world.openfoodfacts.org): a free, keyless, crowd-sourced database of packaged
 * foods. Its facts are Unofficial Sources (ADR-0002): anyone can edit an entry. Per 100 g in the database;
 * turned into per serving here when the entry states how much a serving weighs.
 */

const SEARCH_URL = "https://world.openfoodfacts.org/cgi/search.pl";
const PRODUCT_URL = "https://world.openfoodfacts.org/product";
/** Results looked at: the search ranks by popularity, so the product asked for is usually among the first few. */
const PAGE_SIZE = 10;
/** Open Food Facts asks apps to say what they are; nothing about the User or the owner goes here. */
const USER_AGENT = "macro-tracker-bot/1.0";

type Product = {
  code?: string;
  product_name?: string;
  brands?: string;
  serving_quantity?: number | string;
  serving_quantity_unit?: string;
  nutriments?: Record<string, number | string | undefined>;
};

export function createOpenFoodFacts(options: { fetch?: typeof globalThis.fetch } = {}): PackagedFoodPort {
  const fetchJson = options.fetch ?? globalThis.fetch;
  return {
    async lookUp({ name, signal }) {
      const url = new URL(SEARCH_URL);
      url.searchParams.set("search_terms", name);
      url.searchParams.set("search_simple", "1");
      url.searchParams.set("action", "process");
      url.searchParams.set("json", "1");
      url.searchParams.set("page_size", String(PAGE_SIZE));
      url.searchParams.set("fields", "code,product_name,brands,serving_quantity,serving_quantity_unit,nutriments");
      const response = await fetchJson(url, { headers: { "User-Agent": USER_AGENT }, signal });
      if (!response.ok) throw new Error(`Open Food Facts answered ${response.status}`);
      const { products } = (await response.json()) as { products?: Product[] };
      for (const product of products ?? []) {
        const facts = toFacts(product);
        // The same Food as asked for, not just a product the search found near it.
        if (facts && isSameFood(name, { fullName: `${facts.brand} ${facts.product}`.trim(), product: facts.product })) return facts;
      }
      return null;
    },
  };
}

function toFacts(product: Product): PackagedFoodFacts | null {
  const n = product.nutriments ?? {};
  const per100 = {
    protein: num(n.proteins_100g),
    carbohydrate: num(n.carbohydrates_100g),
    fat: num(n.fat_100g),
    calories: num(n["energy-kcal_100g"]),
  };
  const name = product.product_name?.trim();
  if (!product.code || !/^\d{1,20}$/.test(product.code) || !name) return null;
  // Without all three Macros the product can't be logged; Calories alone are not enough.
  if (per100.protein === null || per100.carbohydrate === null || per100.fat === null) return null;
  const brand = (product.brands ?? "").split(",")[0]!.trim();
  const link = `${PRODUCT_URL}/${product.code}`;
  const macros = { protein: per100.protein, carbohydrate: per100.carbohydrate, fat: per100.fat };
  const grams = num(product.serving_quantity);
  if (grams === null || grams <= 0) {
    return { brand, product: name, serving: "100 g", basis: "per_100", servingSize: null, ...macros, calories: per100.calories, url: link };
  }
  const unit = product.serving_quantity_unit === "ml" ? "ml" : "g";
  const scale = grams / 100;
  return {
    brand,
    product: name,
    serving: `1 serving (${Number(grams.toFixed(1))} ${unit})`,
    basis: "serving",
    servingSize: { amount: grams, unit },
    protein: round(macros.protein * scale),
    carbohydrate: round(macros.carbohydrate * scale),
    fat: round(macros.fat * scale),
    calories: per100.calories === null ? null : round(per100.calories * scale),
    url: link,
  };
}

function num(value: number | string | undefined): number | null {
  const parsed = typeof value === "string" ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}
