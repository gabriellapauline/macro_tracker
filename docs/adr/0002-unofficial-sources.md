# Back every Food with a source: Unofficial Sources are stored, Estimates still never are

Amends [ADR-0001](0001-nutrition-knowledge-store.md). The user does not trust numbers the model made up, so a Food is now backed by a source of some kind wherever one can be found, and an **Estimate** is the last resort. The knowledge store gains a third kind of content: **Unofficial Sources**, Nutrition Facts from a third-party site (FatSecret, MyNetDiary, Nutritionix, eatsbible and the like) or from the crowd-sourced Open Food Facts. They are stored and shared under the rules of #56. Estimates are still never stored, so a past guess can never come back looking like fact.

Order of precedence, for the same age or not: Nutrition Correction, label photo, brand's own facts, HPB, USDA, then Unofficial Sources. Unofficial Sources rank last **whatever their date**: a newer Unofficial Source never replaces an older Official Source or Nutrition Correction (ADR-0001's "newest wins" applies among equals, and only the kinds above the line are equals of each other).

Resolution order for a Food: a stored source of any kind; then a brand search for a branded or restaurant Food (one search that answers with the brand's own facts, else a third-party site's) or USDA for a generic one; then Open Food Facts for packaged Foods; then a snippet-only web search that may use third-party sites; then an Estimate. A Known Source brand never searches.

An Unofficial Source is used only when credible against the Estimate (`isCredible`). One that fails is stored unshared and used by no one until a second User's unofficial source for the same Food agrees; it then becomes shared. Sharing does not skip the check: every Food Entry still judges a stored Unofficial Source against its own Estimate and amount, so an agreed source helps only the Users whose Estimate finds it credible. It can be reported and reviewed like any other contributed source.

## Considered Options

- **A new table for Unofficial Sources**: rejected. Everything that matters is shared with the existing `official_sources`: name matching, contributor, `shared`, `review`, the report button and `/sources`. A second table would duplicate that machinery and every lookup would have to union two tables. The kind CHECK is extended and a `site` column added instead.
- **Treat third-party sites as Official Sources when the brand has no page**: rejected. The label would claim more than is true, and `THIRD_PARTY_NUTRITION_SITES` exists because those numbers are crowd-sourced or scraped.
- **Two separate searches (official, then unofficial) for branded Foods**: rejected as too costly. One search returns the brand's own facts when it finds them and a third-party site's otherwise.
- **Keep Estimates for everything without an Official Source**: rejected by the user, who wants a real source behind each number even if it is a weaker one.

## Consequences

- Third-party pages and Open Food Facts entries are untrusted input and anyone can edit them; the snippet-only search reads no page, and the guards in docs/security.md apply.
- More Foods cost a search than before (generic Foods the databases miss), bounded by the same per-Meal cap of 3 and the Anthropic Day budgets. A Food the budget can't cover stays an Estimate.
- A stored Unofficial Source stops later searches for that Food, so a brand's own facts that appear later are only found for a Food with no Unofficial Source stored yet. A User's Nutrition Correction or a label photo still beats it.
