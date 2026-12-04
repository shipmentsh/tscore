# The Linux that test/native.ts linux runs in when this machine isn't Linux.
FROM node:24-trixie-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git xz-utils unzip clang libgtk-4-dev libadwaita-1-dev libsoup-3.0-dev libsqlite3-dev libssl-dev pkg-config dbus-daemon xauth xvfb \
  && rm -rf /var/lib/apt/lists/*
# The newest Rust: Debian's cargo is older than the crates the host uses need.
RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal
ENV PATH="/root/.cargo/bin:$PATH"
RUN npm install -g bun pnpm@11.1.3
