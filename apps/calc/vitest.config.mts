import { baseVitestConfig } from "@gopepe/config/vitest";
import { defineConfig, mergeConfig } from "vitest/config";

export default mergeConfig(
  baseVitestConfig,
  defineConfig({
    test: {
      include: ["__tests__/**/*.test.{ts,tsx}"],
      passWithNoTests: false,
      testTimeout: 15000,
    },
  }),
);
