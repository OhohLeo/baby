# Playwright E2E test runner for the Expo web app.
#
# Runs Playwright tests against the Expo web app (ui-e2e service) with Prism as the
# HTTP mock. Tests validate that the real Expo app correctly integrates with the API.
#
# Build context: repository root.
FROM mcr.microsoft.com/playwright:v1.61.1-jammy

RUN corepack enable

WORKDIR /app

COPY package.json yarn.lock .yarnrc.yml ./
COPY ui/package.json ui/
COPY contracts/package.json contracts/
COPY ui/tests/e2e/web/package.json ui/tests/e2e/web/
RUN yarn workspaces focus baby-e2e-tests

COPY ui/tests/e2e/web/playwright.config.ts ./
COPY ui/tests/e2e/web/tests ./tests

CMD ["npx", "playwright", "test", "--reporter=list"]
