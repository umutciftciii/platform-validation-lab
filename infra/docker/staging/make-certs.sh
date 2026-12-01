#!/usr/bin/env bash
# STG-1 (DP-417): the staging CA and service certificates, written into the `certs` volume.
# Runs inside the app image (it ships openssl) via `staging.sh certs`; never on the host.
#
#   ca.crt / ca.key          staging root CA (10 years). Kept when it exists, so a browser or
#                            Mac that trusts it keeps trusting it after a re-run.
#   api.crt / api.key        the API's HTTPS certificate (DNS:api, localhost, 127.0.0.1)
#   mailpit.crt / .key       Mailpit's STARTTLS certificate (DNS:mailpit)
#   edge.crt / edge.key      the edge, for browsers (STAGING_HOST, localhost, the tailnet IP)
# Leaf certificates (397 days) are re-issued when missing, older than 300 days or when their names
# changed. Keys are readable only by the user of the service that needs them.
set -euo pipefail
umask 077
cd /certs
: "${STAGING_HOST:?set STAGING_HOST}"

if [[ ! -s ca.crt || ! -s ca.key ]]; then
  openssl req -x509 -new -newkey rsa:3072 -nodes -sha256 -days 3650 \
    -subj "/O=Dream Petroleum/CN=Dream Petroleum Staging CA" \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" \
    -keyout ca.key -out ca.crt 2>/dev/null
  echo "certs: new staging CA"
fi

leaf() { # name owner_uid san...
  local name="$1" uid="$2"; shift 2
  local san; san="$(IFS=,; echo "$*")"
  if [[ -s "$name.crt" && -s "$name.key" && -s "$name.san" && "$(cat "$name.san")" == "$san" ]] \
    && openssl x509 -in "$name.crt" -noout -checkend $((97 * 86400)) >/dev/null 2>&1; then
    chown "$uid" "$name.key"; return 0
  fi
  printf '%s\n' "basicConstraints=critical,CA:FALSE" "keyUsage=critical,digitalSignature,keyEncipherment" \
    "extendedKeyUsage=serverAuth" "subjectAltName=$san" > "$name.ext"
  openssl req -new -newkey rsa:2048 -nodes -subj "/O=Dream Petroleum Staging/CN=$name" \
    -keyout "$name.key" -out "$name.csr" 2>/dev/null
  openssl x509 -req -in "$name.csr" -CA ca.crt -CAkey ca.key -CAcreateserial -sha256 -days 397 \
    -extfile "$name.ext" -out "$name.crt" 2>/dev/null
  rm -f "$name.csr" "$name.ext"
  printf '%s' "$san" > "$name.san"
  chown "$uid" "$name.key"
  echo "certs: issued $name ($san)"
}

# The API runs as the image's `node` user (uid 1000); Mailpit and Caddy run as root.
leaf api 1000 DNS:api DNS:localhost IP:127.0.0.1
leaf mailpit 0 DNS:mailpit
EDGE=("DNS:$STAGING_HOST" DNS:localhost IP:127.0.0.1)
[[ -n "${STAGING_TAILNET_IP:-}" ]] && EDGE+=("IP:$STAGING_TAILNET_IP")
leaf edge 0 "${EDGE[@]}"

chmod 644 ca.crt api.crt mailpit.crt edge.crt
chmod 600 ca.key mailpit.key edge.key
chmod 400 api.key
chmod 755 /certs
openssl x509 -in ca.crt -noout -fingerprint -sha256 | sed 's/^/certs: CA /'
