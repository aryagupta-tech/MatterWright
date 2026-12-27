# MatterWright mechanical engine: CadQuery on Open CASCADE.
# Build context is workers/:  docker build -f workers/cad/Dockerfile workers
FROM python:3.13-slim@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f AS deps
COPY cad/requirements.txt cad/requirements-test.txt /tmp/
RUN set -eu; \
    pip install --no-cache-dir --no-deps --no-compile --only-binary :all: --require-hashes --target /deps -r /tmp/requirements.txt; \
    pip install --no-cache-dir --no-deps --no-compile --only-binary :all: --require-hashes --target /test-deps -r /tmp/requirements-test.txt; \
    rm -rf /deps/bin /deps/numpy/tests /deps/numpy/*/tests /deps/trimesh/resources/templates; \
    python -m compileall -q -j 2 /deps /test-deps
# The OCCT binding links OpenGL and X11 although nothing here opens a window.
# Copy just the loader libraries it names, not the Mesa and LLVM stack behind them.
RUN set -eu; \
    apt-get update -qq; apt-get install -y -qq --no-install-recommends libgl1 libxext6 libxrender1 libfontconfig1 libexpat1 >/dev/null; \
    mkdir -p /syslibs; \
    find /deps -name '*.so*' -type f -exec env LD_LIBRARY_PATH="$(find /deps -maxdepth 1 -name '*.libs' | paste -sd: -)" ldd {} + 2>/dev/null \
      | awk '/not found/ {print > "/tmp/missing"} $3 ~ "^/(usr/)?lib/" {print $3}' | sort -u > /tmp/libs; \
    if [ -s /tmp/missing ]; then cat /tmp/missing >&2; exit 1; fi; \
    for f in $(cat /tmp/libs); do b=$(basename "$f"); dpkg -S "*/$b" 2>/dev/null | grep -qE '^(libc6|libgcc-s1|libstdc\+\+6|zlib1g)' || cp -L "$f" "/syslibs/$b"; done; \
    ls -la /syslibs

FROM python:3.13-slim@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f AS runtime
RUN set -eu; \
    pip uninstall -y -q pip --root-user-action ignore; \
    useradd --uid 10001 --no-create-home --home-dir /tmp --shell /usr/sbin/nologin mw; \
    install -d -o 10001 -g 10001 /spool
COPY --from=deps /syslibs /usr/local/lib/mw
RUN echo /usr/local/lib/mw > /etc/ld.so.conf.d/mw.conf && ldconfig
COPY --from=deps /deps /deps
COPY common/runner.py common/mw_engine.py /app/
COPY cad/mw_cad /app/cad/mw_cad
ENV PYTHONPATH=/app:/app/cad:/deps PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
USER 10001:10001
WORKDIR /tmp
VOLUME /spool
CMD ["python", "/app/runner.py", "mw_cad.handler"]

FROM runtime AS test
COPY --from=deps /test-deps /test-deps
COPY cad/tests /app/cad/tests
COPY common/fixtures /app/common/fixtures
ENV PYTHONPATH=/app:/app/cad:/deps:/test-deps MW_FIXTURES=/app/common/fixtures
WORKDIR /app/cad
CMD ["python", "-m", "pytest", "-q", "-p", "no:cacheprovider", "-o", "tmp_path_retention_policy=failed", "tests"]

# The default target is the runtime image, without test dependencies.
FROM runtime
