FROM rust:1.100.1-bookworm AS native
RUN cargo install --locked \
    --git https://github.com/gutsofpratik/horizon.git \
    --rev 5f63a619a336c9af13559f12a26595c3458d2c04 \
    --root /opt/horizon horizon-harness

FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o node -g node /app /state /workspace
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY --from=native /opt/horizon/bin/horizon-harness /usr/local/bin/
USER node
ENV HORIZON_MCP_WORKSPACE=/workspace HORIZON_MCP_STATE_DIR=/state HORIZON_MCP_HOST=0.0.0.0
EXPOSE 8787
ENTRYPOINT ["node", "src/cli.mjs", "http"]
