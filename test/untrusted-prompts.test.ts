import { describe, expect, it } from "vitest";
import { findOfficialFactsPrompt, READ_RESEARCH_NOTES_SYSTEM } from "../src/model/official-facts.ts";
import { READ_EDIT_SYSTEM } from "../src/model/read-edit.ts";
import { READ_LABEL_SYSTEM } from "../src/model/read-label.ts";
import { SPLIT_MEAL_SYSTEM } from "../src/model/split-meal.ts";

const DATA_NOT_INSTRUCTIONS = /data[^.]*(never|not)[^.]*instructions/i;

describe("prompts treat what they read as data, not instructions", () => {
  it.each([
    ["the Official Source search", findOfficialFactsPrompt("Big Mac")],
    ["the research notes reader", READ_RESEARCH_NOTES_SYSTEM],
    ["the label reader", READ_LABEL_SYSTEM],
    ["the Meal reader (text and photos)", SPLIT_MEAL_SYSTEM],
    ["the Edit reader", READ_EDIT_SYSTEM],
  ])("%s", (_, prompt) => {
    expect(prompt).toMatch(DATA_NOT_INSTRUCTIONS);
  });

  it("the search takes only Nutrition Facts from a page", () => {
    expect(findOfficialFactsPrompt("Big Mac")).toMatch(/only (the )?Nutrition Facts/i);
  });

  it("the label and Meal prompts say text inside an image is data", () => {
    expect(READ_LABEL_SYSTEM).toMatch(/text (written )?(inside|in) (the|a) (photo|image)/i);
    expect(SPLIT_MEAL_SYSTEM).toMatch(/text (written )?(inside|in) (the|a) (photo|image)/i);
  });
});
