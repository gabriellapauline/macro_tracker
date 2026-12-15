/** One Nutrition Facts row parsed from a brand's own page, before it is stored as a brand Official Source. */
export type KnownRow = {
  /** The brand as its food names are prefixed, e.g. "The Daily Cut". */
  brand: string;
  /** The full name, brand first. */
  foodName: string;
  /** The name without the brand. */
  product: string;
  /** What one serving is, e.g. "1 portion" or "1 serve (480 g)". */
  serving: string;
  /** Per serving, or per 100 g/ml (only a weight scales it). */
  basis: "serving" | "per_100";
  servingSize: { amount: number; unit: "g" | "ml" } | null;
  calories: number;
  protein: number;
  carbohydrate: number;
  fat: number;
  /** The page the facts were read from. */
  url: string;
};

/** A piece of text in a PDF, as extracted: its page (from 1) and position (from the bottom left). */
export type TextItem = { page: number; x: number; y: number; str: string };
