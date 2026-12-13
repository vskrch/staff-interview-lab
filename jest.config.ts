import nextJest from "next/jest.js";

const createJestConfig = nextJest({
  dir: "./",
});

const config = {
  setupFilesAfterEnv: ["<rootDir>/jest.setup.ts"],
  testEnvironment: "jsdom",
  testPathIgnorePatterns: ["/node_modules/", "/e2e/", "/.next/"],
  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/$1",
  },
  coverageProvider: "v8",
  collectCoverageFrom: [
    "lib/interview/**/*.ts",
    "lib/providers/**/*.ts",
    "app/api/**/*.ts",
    "!**/*.d.ts",
  ],
  coverageThreshold: {
    global: {},
    "./lib/interview/": { lines: 95, branches: 90 },
  },
};

export default createJestConfig(config);
