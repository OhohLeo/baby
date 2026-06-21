# Pytest runner for the contract-driven E2E stack.
#
# Python-only: the HTTP mock (Prism) runs as a separate compose service, so this image
# needs no Node. Bumble runs offline here (validates the GATT profile and builds the GATT
# table); BLE advertising and Maestro UI automation are the opt-in emulator profile.
#
# The repo is baked in (not bind-mounted) so the stack works under Docker-in-Docker.
# Build context: repository root (see root .dockerignore to keep it small).
FROM python:3.11-slim

WORKDIR /repo

# Install Python deps first for layer caching.
COPY ui/tests/e2e/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt

# Bake the repo (contracts + harness). .dockerignore excludes node_modules/.pio/etc.
COPY . .

CMD ["pytest", "ui/tests/e2e", "-q", "-rs"]
