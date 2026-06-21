# HTTP mock service for the E2E stack.
#
# Bakes the OpenAPI contract into the image so the stack works under Docker-in-Docker
# (no bind mounts — the dind daemon can't see the runner's checkout).
#
# Built on Node 20 deliberately: the official `stoplight/prism:5` image ships Node 24,
# where Prism's CLI crashes (`Cannot read properties of undefined (reading 'isPrimary')`,
# a cluster-import regression on Node >= 22). Prism is pinned to match
# contracts/package.json (@stoplight/prism-cli ^5.8.0) for deterministic mocks.
#
# Build context: repository root.
FROM node:20-slim
RUN npm install -g @stoplight/prism-cli@5.14.2
COPY contracts/http/openapi.yaml /tmp/openapi.yaml
EXPOSE 4010
CMD ["prism", "mock", "-h", "0.0.0.0", "-p", "4010", "/tmp/openapi.yaml"]
