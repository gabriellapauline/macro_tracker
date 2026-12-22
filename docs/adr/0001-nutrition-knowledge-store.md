# What the nutrition knowledge store may hold

_Amended by [ADR-0002](0002-unofficial-sources.md): Unofficial Sources are stored too, ranked last. Estimates are still never stored._

The store the bot searches when estimating macros (its RAG store) holds only two kinds of Nutrition Facts. **Official Sources** are shared by all Users. **Nutrition Corrections** are private to the User who made them. Estimates and Imported data are never stored, so a past guess or another app's unchecked numbers can never come back looking like fact. The bot deliberately does not learn from its own output.

When several facts cover the same Food, the newest wins: a newer Official Source replaces an older Nutrition Correction, and the User is told once. Between facts of the same age, precedence is: the User's Nutrition Correction, then a label photo, then the brand's or restaurant's own published facts, then Singapore's HPB database, then USDA FoodData Central.

## Considered Options

- **Store every logged item, Estimates included**: rejected. Errors would compound, because a wrong guess would be reused as if it had been checked.
- **Share Nutrition Corrections across Users**: rejected. A correction may describe one person's portion habits or simply be wrong, and one User's mistake would spread to everyone.

## Consequences

- Generic foods with no Official Source never improve on their own. Only a User's Nutrition Correction, or a new Official Source, changes them.
- When a User deletes their data, their Nutrition Corrections go with it, but Official Sources they contributed (label photos) stay, because those are facts about a product, not about the User.
