# MatterWright electronics engine: KiCad 9, Freerouting and ngspice.
# Build context is workers/:  docker build -f workers/eda/Dockerfile workers
FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS router
ARG TARGETARCH
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends ca-certificates curl
# The CLI build is a native executable, so the image carries no Java runtime.
RUN set -eu; \
    case "$TARGETARCH" in \
      arm64) a=arm64; h=fdbe82a36a1ae1e937819670630cfb5d05e6844850afc0144792e5d6c4ca9ab5 ;; \
      amd64) a=x64;   h=dafccebde17577c6752e755eaba40504a6b37df03842b57be8b1bc9d17132445 ;; \
      *) echo "unsupported architecture $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    curl -fsSL -o /tmp/fr.tgz "https://github.com/freerouting/freerouting/releases/download/v2.6.0/freerouting-cli-2.6.0-linux-$a.tar.gz"; \
    echo "$h  /tmp/fr.tgz" | sha256sum -c -; \
    tar -xzf /tmp/fr.tgz -C /usr/local/bin freerouting-cli; \
    chmod 0755 /usr/local/bin/freerouting-cli

FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
RUN set -eu; \
    apt-get update -qq; \
    apt-get install -y -qq --no-install-recommends \
      kicad=9.0.2+dfsg-1 kicad-symbols=9.0.2-1 kicad-footprints=9.0.2-1 ngspice=44.2+ds-1 fonts-dejavu-core; \
    rm -rf /var/lib/apt/lists/* /var/cache/* /usr/share/doc /usr/share/man /usr/share/locale \
      /usr/share/icons /usr/share/kicad/demos /usr/share/kicad/internat /usr/share/kicad/resources/images.tar.gz; \
    useradd --uid 10001 --no-create-home --home-dir /tmp --shell /usr/sbin/nologin mw; \
    install -d -o 10001 -g 10001 /spool
COPY --from=router /usr/local/bin/freerouting-cli /usr/local/bin/freerouting-cli
COPY common/runner.py common/mw_engine.py /app/
COPY eda /app/eda
ENV PYTHONPATH=/app:/app/eda PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 MW_TOOLCHAIN="kicad 9.0.2, freerouting 2.6.0, ngspice 44.2"
USER 10001:10001
WORKDIR /tmp
VOLUME /spool
CMD ["python3", "/app/runner.py", "mw_eda.handler"]
