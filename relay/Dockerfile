# build-relay (docs/dev/remote-machines.md): meets build servers and their machines on a public host. No dependencies: the relay,
# and the shared mesh code it imports, at the same paths as in the repository.
FROM node:24-bookworm-slim
RUN useradd --system --create-home --home-dir /var/lib/build-relay relay
WORKDIR /opt/build-relay
COPY relay/build-relay.mjs relay/
COPY app/lib/wsbridge.mjs app/lib/
COPY app/lib/mesh/ app/lib/mesh/
USER relay
ENV RELAY_DATA=/var/lib/build-relay
VOLUME /var/lib/build-relay
EXPOSE 8101
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:8101/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
ENTRYPOINT ["node", "relay/build-relay.mjs"]
CMD ["serve", "--bind", "0.0.0.0", "--port", "8101", "--trust-proxy"]
