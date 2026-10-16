# Leikhus: dashboard + Game Context, Game Harness, Game Intelligence in one image.
FROM oven/bun:1.3-debian
ENV DEBIAN_FRONTEND=noninteractive PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1 PYTHONDONTWRITEBYTECODE=1
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-pip python3-venv ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN python3 -m venv /opt/venv
COPY docker/wheels /tmp/wheels
RUN /opt/venv/bin/pip install /tmp/wheels/*.whl && rm -rf /tmp/wheels \
    && ln -s /opt/venv/bin/game-context /opt/venv/bin/game-harness /opt/venv/bin/gisbrain /usr/local/bin/
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY server ./server
COPY web ./web
COPY registry ./registry
RUN useradd --create-home --uid 10001 leikhus && mkdir -p /data && chown leikhus /data
USER leikhus
ENV HOME=/home/leikhus PORT=8080 LEIKHUS_HOST=0.0.0.0 LEIKHUS_ROOTS=/data LEIKHUS_WORKSPACES=/data/workspaces \
    LEIKHUS_HOME=/data/state GIS_DATA_DIR=/data/gis GIS_DB_PATH=/data/gis/gisbrain.db PYTHON_DOTENV_DISABLED=1
VOLUME /data
EXPOSE 8080
CMD ["bun", "server/index.ts"]
