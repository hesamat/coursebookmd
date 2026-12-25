import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.js", "tools/**/*.test.js"],
    environment: "jsdom",
  },
});
