import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

/**
 * 앱 공통 Vitest 설정. 앱은 `mergeConfig`로 include·exclude 같은 앱별 값을 더한다.
 * setupFiles는 앱 루트 기준 경로라서 각 앱의 `vitest.setup.ts`를 가리킨다.
 */
export const baseVitestConfig = defineConfig({
  plugins: [react()],
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./vitest.setup.ts"],
  },
});
