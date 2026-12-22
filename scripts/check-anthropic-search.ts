// Manual live check of the Anthropic Official Source search (web search + web fetch).
// It spends real money (about a cent or more per name), so run it sparingly.
// It sends no budget limits (every request is permitted).
// Prints what each search found and what it cost, with the prices the bot uses.
// Run: node --env-file-if-exists=.env --experimental-strip-types scripts/check-anthropic-search.ts ["Ya Kun Kopi" "Guzman y Gomez Burrito Mild Grilled Chicken" ...]
import Anthropic from "@anthropic-ai/sdk";
import { createAnthropicModel } from "../src/model/anthropic-model.ts";
import { costMicros, type ModelUsage } from "../src/core/model-pricing.ts";
import { modelCallContext } from "../src/core/model-usage-report.ts";

if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set");
const names = process.argv.slice(2);
if (names.length === 0) names.push("Ya Kun Kopi", "Guzman y Gomez Burrito Mild Grilled Chicken");

// Count the requests the model makes, to show what was fetched.
const client = new Anthropic();
const create = client.messages.create.bind(client.messages);
let fetchedPages: string[] = [];
(client.messages as { create: unknown }).create = async (...args: Parameters<typeof create>) => {
  const response = (await (create as (...a: unknown[]) => Promise<Anthropic.Message>)(...args)) as Anthropic.Message;
  for (const block of response.content) {
    if (block.type === "text") console.log(`model said: ${block.text.replace(/\s+/g, " ").slice(0, 400)}`);
    if (block.type === "web_fetch_tool_result") {
      fetchedPages.push(block.content.type === "web_fetch_result" ? block.content.url : `error: ${block.content.error_code}`);
    }
  }
  return response;
};
const model = createAnthropicModel(client);

let totalMicros = 0;
for (const name of names) {
  const usages: ModelUsage[] = [];
  fetchedPages = [];
  const started = Date.now();
  try {
    const facts = await modelCallContext.run(
      { record: (u) => usages.push(u), beginPaidSearch: async () => ({ release: async () => {} }), beginFallback: async () => null },
      () => model.findOfficialFacts({ name, signal: AbortSignal.timeout(120_000) }),
    );
    const micros = usages.reduce((sum, u) => sum + costMicros(u), 0);
    totalMicros += micros;
    console.log(`\n== ${name} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
    console.log(facts ? `FOUND ${JSON.stringify(facts)}` : "NOT FOUND (would stay an Estimate)");
    console.log(`fetched: ${fetchedPages.length ? fetchedPages.join(", ") : "nothing"}`);
    for (const u of usages) {
      console.log(
        `usage: in ${u.inputTokens} out ${u.outputTokens} cacheW ${u.cacheCreationTokens} cacheR ${u.cacheReadTokens} searches ${u.webSearches ?? 0} -> $${(costMicros(u) / 1e6).toFixed(5)}`,
      );
    }
    console.log(`cost: $${(micros / 1e6).toFixed(5)}`);
  } catch (error) {
    console.log(`\n== ${name}\nFAILED: ${(error as Error).message?.slice(0, 300)}`);
    process.exitCode = 1;
  }
}
console.log(`\ntotal: $${(totalMicros / 1e6).toFixed(5)} for ${names.length} search(es)`);
