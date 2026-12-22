# Macro Tracker

A Telegram chatbot that turns what people eat (described in text or photos) into macros, and compares each day's intake with their target.

## Language

### People

**User**:
A Telegram user who talks to the bot in a private chat. Each User has their own log, Targets and Corrections.
_Avoid_: Account, chat, member

The bot also keeps the Telegram first name and @username of a User it admitted, so the Owner can tell Users apart. They are untrusted text, refreshed when they change (docs/security.md).

**Owner**:
The one Telegram user who runs the bot, set by `OWNER_TELEGRAM_ID`. The Owner can always use it, and is the only one who can invite others and manage them. Also a User of the bot like any other.
_Avoid_: Admin, operator

**Invite code**:
A one-time code, valid for 7 days, that the Owner gives a friend. Sending it to the bot admits that person as a User, and uses the code up. Anyone not admitted this way (and not the Owner) cannot use the bot.
_Avoid_: Token, invitation link, referral

### Nutrition

**Macro**:
One of the three macronutrients: protein, carbohydrate or fat.
_Avoid_: Macronutrient (in prose), nutrient

**Calories**:
The energy in a food, recorded alongside its Macros rather than as one of them.
_Avoid_: Energy, kcal (as a noun)

**Food**:
Something eaten whose Nutrition Facts are known, such as a branded product, a restaurant dish or a generic food like "apple".
_Avoid_: Product, item

**Nutrition Facts**:
The Macros and Calories in a stated serving of a Food.
_Avoid_: Nutrition info, label data

**Official Source**:
Nutrition Facts from the brand's or restaurant's own publication, a photo of the Food's packaging label, or a government food database (Singapore's or the US's).
A web search result is **shared** with other Users only once it is credible against the Estimate, or a second User's agrees (a label photo is shared at once); until then, or once reported, only the User who added it uses it (docs/security.md).
_Avoid_: Reference, citation

**Unofficial Source**:
Nutrition Facts from a third-party site (a calorie counter or nutrition database) or from a crowd-sourced database (Open Food Facts), used when no Official Source covers a Food. It always ranks below every Official Source and Nutrition Correction, and is used only when its Calories are credible against the Estimate; otherwise it is shared like a web search result (docs/security.md). The reply names its site and links it.
_Avoid_: Third-party source, fallback source

**Known Source**:
A brand whose own page the owner has registered, with a parser written for that page (no model reads the numbers): The Daily Cut, Guzman y Gomez and Ya Kun. A refresh script reads the pages into a checked-in snapshot, and the bot seeds it at startup as shared Official Sources of the brand's own publication, found before any web search. A Food a Known Source doesn't publish (Ya Kun's food) stays an Estimate.
_Avoid_: Scraper, catalogue

**Estimate**:
Macros and Calories that no source of any kind (Official or Unofficial) backs. The last resort, and flagged as such in every reply.
_Avoid_: Guess, approximation

**Imported**:
Macros and Calories brought in from another tracking app. They count as neither an Official Source nor an Estimate.
_Avoid_: Migrated, legacy

### Logging

**Meal**:
Food Entries a User reports as eaten together, first reported in one message. It belongs to one Day.
_Avoid_: Log, message, entry

**Food Entry**:
One item within a Meal, with its quantity, Macros and Calories.
_Avoid_: Item, line, log entry

### Corrections

**Edit**:
A User's reply to a Food Entry's Edit button, making one or more changes to that Food Entry or its Meal.
_Avoid_: Amendment, update

**Portion Correction**:
A User's fix to the quantity of a Food Entry. The Food's Nutrition Facts are not touched.

**Nutrition Correction**:
A User's typed fix to a Food's Nutrition Facts. It applies only to that User's future Food Entries, until an Official Source newer than it appears. A fix given as a label photo is an Official Source instead.

**Food Correction**:
A User's fix to which Food a Food Entry is ("it was tofu, not paneer"). It changes that Food Entry only, and nothing the User logs later.
_Avoid_: Re-identify, swap

**Preparation Correction**:
A User's fix to how a Food was made or served ("fried in a lot of oil", "no rice"), which changes that Food Entry's Macros and Calories by what the correction adds or removes (e.g. +15 g fat), on top of whatever numbers the Food Entry has, including a Food Correction's in the same Edit. The result is an Estimate, even when the Food Entry had an Official Source.

**Note**:
A User's remark on a Food Entry that changes none of its numbers ("it was for lunch").
_Avoid_: Comment, memo

### Days and targets

**Day**:
A calendar day in the User's local time zone, ending at midnight.

**Target**:
The amount of each Macro, and of Calories, that a User aims for on one Day. Every Day keeps the Target that was in force on it.
_Avoid_: Goal, limit

**Target Preset**:
A named, reusable Target, such as "training" or "rest".
_Avoid_: Profile, template

**Weekly Schedule**:
Which Target Preset applies on each day of the week.

**Day Override**:
Using a different Target Preset for a single Day, without changing the Weekly Schedule.

**Budget**:
What is left of a Day's Target: the Target minus everything eaten so far that Day. It can go negative.
_Avoid_: Remaining, allowance
