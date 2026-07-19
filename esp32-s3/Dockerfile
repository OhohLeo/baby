FROM python:3.11-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    clang-format \
    cppcheck \
    curl \
    && rm -rf /var/lib/apt/lists/*

RUN pip install --no-cache-dir \
    platformio \
    pytest \
    pyyaml

WORKDIR /project

COPY . .

RUN chmod +x test.sh build.sh

CMD ["./test.sh", "all"]
