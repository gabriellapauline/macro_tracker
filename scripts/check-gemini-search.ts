// Checks whether this Gemini API key can run a Google Search on the model used for Official Source searches.
// Checks GEMINI_SEARCH_MODEL if set, else the default.
// Run: node --env-file-if-exists=.env --experimental-strip-types scripts/check-gemini-search.ts [model]
import { GoogleGenAI } from "@google/genai";
import { DEFAULT_SEARCH_MODEL } from "../src/model/gemini-model.ts";

const model = process.argv[2] ?? (process.env.GEMINI_SEARCH_MODEL || DEFAULT_SEARCH_MODEL);
const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) throw new Error("GEMINI_API_KEY is not set");

try {
  const response = await new GoogleGenAI({ apiKey }).models.generateContent({
    model,
    contents: "What is the official McDonald's Singapore nutrition page for the Big Mac?",
    config: { tools: [{ googleSearch: {} }] },
  });
  const sources = response.candidates?.[0]?.groundingMetadata?.groundingChunks?.length ?? 0;
  if (sources === 0) {
    console.log(`FAILED: ${model} answered without searching, so it can't find Official Sources.`);
    process.exitCode = 1;
  } else {
    console.log(`OK: ${model} answered with ${sources} search source(s).`);
  }
} catch (error) {
  const { status, message } = error as { status?: number; message?: string };
  console.log(`FAILED: ${model} → ${status ?? "?"} ${message?.slice(0, 200)}`);
  process.exitCode = 1;
}
