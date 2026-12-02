# The edge: TLS, rate limits and security headers in front of the backend and the SPA.
#
# Its own image rather than stock nginx with a mounted config because it has to decide, at
# start and then every minute, which certificate to serve — see docker-entrypoint.d — and that
# needs openssl for the temporary self-signed one.
FROM nginx:1.30.6-alpine
RUN apk add --no-cache openssl && rm -f /etc/nginx/conf.d/default.conf
COPY nginx.conf /etc/nginx/nginx.conf
COPY security-headers.conf /etc/nginx/security-headers.conf
COPY templates/ /etc/nginx/templates/
COPY docker-entrypoint.d/ /docker-entrypoint.d/
COPY cpintel-cert.sh /usr/local/bin/cpintel-cert
# Scripts checked out on Windows arrive with CRLF endings, which sh cannot run: strip them, and make
# each executable (30-cpintel-real-ip.sh, 40-cpintel-tls.sh, cpintel-cert).
RUN for f in /docker-entrypoint.d/*.sh /usr/local/bin/cpintel-cert; do \
      tr -d '\r' < "$f" > "$f.tmp" && mv "$f.tmp" "$f" && chmod +x "$f"; \
    done \
 && mkdir -p /var/www/certbot /etc/nginx/tls /etc/nginx/certs
EXPOSE 80 443
