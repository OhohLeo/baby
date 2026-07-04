FROM node:22-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    git \
    wget \
    && rm -rf /var/lib/apt/lists/*

RUN corepack enable

WORKDIR /project

COPY package.json yarn.lock .yarnrc.yml ./
COPY ui/package.json ui/
COPY contracts/package.json contracts/
COPY ui/tests/e2e/web/package.json ui/tests/e2e/web/
RUN yarn workspaces focus ui

COPY ui/ ui/
COPY contracts/ contracts/

WORKDIR /project/ui

EXPOSE 8081

CMD ["yarn", "expo", "start", "--web", "--port", "8081", "--host", "lan"]
