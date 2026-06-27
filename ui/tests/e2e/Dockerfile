# Playwright E2E test runner for the Expo web app.
#
# Runs Playwright tests against the Expo web app (ui-e2e service) with Prism as the
# HTTP mock. Tests validate that the real Expo app correctly integrates with the API.
#
# Build context: repository root.
FROM mcr.microsoft.com/playwright:v1.61.1-jammy

WORKDIR /app

# Install dependencies first for layer caching
COPY ui/tests/e2e/package.json ui/tests/e2e/package-lock.json* ./
RUN npm ci

# Copy test files
COPY ui/tests/e2e/playwright.config.ts ./
COPY ui/tests/e2e/tests ./tests

CMD ["npx", "playwright", "test", "--reporter=list"]
