# Macro Tracker

A Telegram chatbot that turns what people eat (described in text or photos) into macros, and compares each day's intake with their target.

## Language

### People

**User**:
A Telegram user who talks to the bot in a private chat. Each User has their own log, Targets and Corrections.
_Avoid_: Account, chat, member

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
_Avoid_: Reference, citation

**Estimate**:
Macros and Calories that no Official Source backs.
_Avoid_: Guess, approximation

**Imported**:
Macros and Calories brought in from another tracking app. They count as neither an Official Source nor an Estimate.
_Avoid_: Migrated, legacy

### Logging

**Meal**:
Everything a User reports eating in one message.
_Avoid_: Log, message, entry

**Food Entry**:
One item within a Meal, with its quantity, Macros and Calories.
_Avoid_: Item, line, log entry

### Corrections

**Portion Correction**:
A User's fix to the quantity of a Food Entry. The Food's Nutrition Facts are not touched.

**Nutrition Correction**:
A User's typed fix to a Food's Nutrition Facts. It applies only to that User's future Food Entries, until an Official Source newer than it appears. A fix given as a label photo is an Official Source instead.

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
