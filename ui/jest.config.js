/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/__tests__/**/*.test.ts', '**/__tests__/**/*.test.tsx'],
  setupFilesAfterEnv: ['<rootDir>/jest.setup.ts'],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
  },
  transform: {
    '^.+\\.[jt]sx?$': 'babel-jest',
  },
  transformIgnorePatterns: [
    // `expo` itself is in the list because importing `@/services/http` pulls in
    // `expo/virtual/env`, which ships untransformed ESM (`export const env`).
    // The bracket-access trick in http.ts stops Babel *rewriting* env reads,
    // but the module is still reachable through the Expo preset once a test
    // imports the service directly.
    'node_modules/(?!react-native-ble-plx|react-native-paper|react-native-safe-area-context|@react-native-community|react-native-vector-icons|expo|expo-router|expo-constants|expo-linking|expo-modules-core|@expo/vector-icons|react-native)',
  ],
};
