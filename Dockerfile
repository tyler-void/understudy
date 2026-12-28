# understudy's server mode. Needs sdk/ beside this file: discordpp.h, cdiscord.h and
# libdiscord_partner_sdk.so from the C++ SDK zip in the Discord Developer Portal.
FROM debian:bookworm-slim AS connector
RUN apt-get update && apt-get install -y --no-install-recommends g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY sdk ./sdk
COPY native ./native
RUN sh native/build.sh /src/sdk

FROM oven/bun:1.4.5-slim
# The SDK also does voice chat, so its library wants these to load, though nothing here makes a sound.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libatomic1 libasound2 libpulse0 libx11-6 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=connector /src/dist ./dist
COPY src ./src
RUN mkdir -p /app/data /app/config && chown bun:bun /app/data
USER bun
ENV DATA_DIR=/app/data
CMD ["bun", "src/server.ts", "/app/config/status.json"]
