# ghcr.io/cxsmtp/buh-proxy: Caddy with the shop's HTTPS site, for one shop container on a
# Podman server (no Compose, no code on the server):
#
#   podman run -d --name beautifuluaehome-proxy --network host --restart=always \
#     --read-only --tmpfs /tmp --cap-drop ALL --cap-add NET_BIND_SERVICE \
#     --security-opt no-new-privileges:true -v beautifuluaehome-proxy-data:/data \
#     -v beautifuluaehome-proxy-config:/config -e DOMAIN=shop.example.com ghcr.io/cxsmtp/buh-proxy
#
# Settings: see deploy/proxy/Caddyfile (DOMAIN, ACME_EMAIL, UPSTREAM, WWW_REDIRECT).
#
# (`buh-updater setup … --proxy DOMAIN` starts it exactly so and keeps it up to date.)
# Built from the repository root: docker build -f deploy/proxy/Dockerfile .
# caddy:2.11.9-alpine, pinned by digest (a moved tag cannot change what is built; Dependabot proposes updates).
FROM caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0

# Not root: the caddy binary carries the one capability it needs (binding 80 and 443),
# which the container must grant (--cap-add NET_BIND_SERVICE).
# The user is written out rather than made with adduser, which stamps today's date into
# /etc/shadow: the image must come out byte for byte the same when nothing in it changed,
# so that a release does not restart the proxy (see container.yml).
# curl (and the libraries only it uses) is not needed by Caddy: removed, so there is less to patch.
# apk logs the time it ran in /var/log/apk.log: removed too, so the image stays the same.
# Since 2.11.8 caddy's image no longer marks the binary with that capability, so it is set here
# (setcap is added for this one step and removed again). Every Alpine package is upgraded to the
# release's fixed build (openssl, busybox and zlib were flagged in the base image by the security
# scan), so the image changes, and the proxy restarts once, only when Alpine ships a fix.
RUN apk upgrade --no-cache \
 && apk add --no-cache libcap-setcap~2 \
 && setcap cap_net_bind_service=+ep /usr/bin/caddy \
 && apk del --no-cache --no-network libcap-setcap curl \
 && rm -f /var/log/apk.log \
 && printf 'buhproxy:x:1000:1000::/nonexistent:/sbin/nologin\n' >> /etc/passwd \
 && printf 'buhproxy:x:1000:\n' >> /etc/group \
 && mkdir -p /data/caddy /config/caddy \
 && chown -R 1000:1000 /data /config

COPY deploy/shop-snippets.caddy /etc/caddy/shop-snippets.caddy
COPY deploy/proxy/*.caddy deploy/proxy/Caddyfile /etc/caddy/
RUN chmod 0444 /etc/caddy/*

USER buhproxy
LABEL buh.role=proxy
VOLUME ["/data", "/config"]
EXPOSE 80 443 443/udp
# Healthy while Caddy listens for HTTPS (no admin endpoint to ask: it is off, see the Caddyfile).
HEALTHCHECK --interval=1m --timeout=5s --start-period=30s --retries=3 \
  CMD ["nc", "-z", "127.0.0.1", "443"]
# Caddy itself, not a shell: with no-new-privileges, the capability to bind 80 and 443
# reaches the binary only when the container starts it directly.
ENTRYPOINT ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
