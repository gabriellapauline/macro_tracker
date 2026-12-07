import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  // Agent worktrees under .claude/ hold whole copies of the repo, tests included.
  test: { exclude: [...configDefaults.exclude, ".claude/**"] },
});
