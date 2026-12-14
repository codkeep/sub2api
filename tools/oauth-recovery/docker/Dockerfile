FROM node:24-bookworm-slim

# Runtime dependencies only. The build deliberately copies no application,
# configuration, environment, account export, browser profile, or credential.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       chromium curl ca-certificates tini \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o 1000 -g 1000 -m 0700 /work

# Debian splits the setuid fallback sandbox into a recommended package; install
# it explicitly because --no-install-recommends must not silently remove it.
RUN apt-get update \
    && apt-get install -y --no-install-recommends chromium-sandbox \
    && rm -rf /var/lib/apt/lists/*

# Local Chinese diagnostics and failure screenshots must render readable text.
RUN apt-get update \
    && apt-get install -y --no-install-recommends fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    HOME=/home/node \
    CHROME_PATH=/usr/bin/chromium \
    CHROMIUM_PATH=/usr/bin/chromium

WORKDIR /work
USER 1000:1000

# The caller supplies its own read-only mounted application and explicitly
# selected headless browser flags. Browser sandboxing is not disabled here.
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node"]
