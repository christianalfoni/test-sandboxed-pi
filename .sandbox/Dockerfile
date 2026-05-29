FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      ripgrep fd-find git ca-certificates curl gnupg \
  && ln -sf "$(command -v fdfind)" /usr/local/bin/fd \
  && ( mkdir -p -m 755 /etc/apt/keyrings \
       && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /etc/apt/keyrings/githubcli-archive-keyring.gpg \
       && chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg \
       && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
       && apt-get update && apt-get install -y --no-install-recommends gh ) \
     || echo "gh install skipped" \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /workspace
COPY . /workspace
