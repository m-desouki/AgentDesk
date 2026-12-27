# The image of the remote gate (agentdesk-gate:node22): Node 22, Chrome for Testing, fonts, git, jq and the backlog CLI.
# Built by root with: docker build --network host -t agentdesk-gate:node22 <this folder>; setup-server.sh copies it to the runner's
# rootless Docker. Every record names the image digest it ran in.
# (the daemon has no bridge network and touches no firewall rules: --network host is for the build only;
#  the suite runs with --network none.)
FROM node:22-bookworm-slim

# Chrome for Testing's libraries, fonts (Latin + Arabic + emoji), and the tools the suite calls.
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl unzip git procps lsof python3 jq openssh-client \
      libasound2 libatk-bridge2.0-0 libatk1.0-0 libatspi2.0-0 libcairo2 libcups2 libdbus-1-3 libdrm2 \
      libexpat1 libgbm1 libglib2.0-0 libnspr4 libnss3 libpango-1.0-0 libx11-6 libxcb1 libxcomposite1 \
      libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2 libxshmfence1 libvulkan1 xdg-utils \
      fonts-dejavu-core fonts-liberation2 fonts-noto-core fonts-noto-ui-core fonts-noto-color-emoji \
      fonts-kacst fonts-hosny-amiri fontconfig \
 && rm -rf /var/lib/apt/lists/*

# Chrome for Testing at a fixed version, from Google's own storage, so that the image can be built again the same.
ARG CHROME_VERSION=159.0.8154.112
RUN set -eux; \
    curl -fsSL -o /tmp/chrome.zip "https://storage.googleapis.com/chrome-for-testing-public/${CHROME_VERSION}/linux64/chrome-linux64.zip"; \
    unzip -q /tmp/chrome.zip -d /opt; rm /tmp/chrome.zip; \
    /opt/chrome-linux64/chrome --version > /opt/chrome-version.txt; cat /opt/chrome-version.txt

# Chrome's own sandbox needs user namespaces, which Docker's seccomp profile forbids: the container is the sandbox.
RUN printf '#!/bin/sh\nexec /opt/chrome-linux64/chrome --no-sandbox "$@"\n' > /usr/local/bin/chrome && chmod 755 /usr/local/bin/chrome

# The backlog CLI, so that its 14 tests run instead of being skipped.
RUN npm install -g --ignore-scripts backlog.md@1.55.3 && npm cache clean --force && backlog --version

ENV CHROME_PATH=/usr/local/bin/chrome
# The suite runs as the node user (uid 1000), never root; the code is copied into /work by the run.
RUN mkdir /work && chown node:node /work
USER node
WORKDIR /work
RUN git config --global user.name "agentdesk-gate" && git config --global user.email "gate@localhost" && git config --global init.defaultBranch main
CMD ["node", "--version"]
