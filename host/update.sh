#!/bin/bash
# Publishes this repo's Batterline (index.html, src, img) to /var/www/batterline,
# where nginx serves it on http://localhost:8080, then reloads nginx with the
# repo's site config. Run after changing Batterline or host/nginx.
#   --no-nginx   only copy the web files (no sudo needed once install.sh ran)
set -e
REPO="$(cd "$(dirname "$0")/.." && pwd)"
WEB=/var/www/batterline

if [ ! -w "$WEB" ]; then
    sudo mkdir -p "$WEB" && sudo chown -R "$USER": "$WEB"
fi
rm -rf "${WEB:?}"/*
cp -r "$REPO/index.html" "$REPO/src" "$REPO/img" "$WEB/"
rm -f "$WEB/img/make_logo.py"
echo "Copied Batterline to $WEB"

if [ "$1" != "--no-nginx" ]; then
    sudo cp "$REPO/host/nginx/batterline.conf" /etc/nginx/sites-available/batterline
    sudo ln -sf /etc/nginx/sites-available/batterline /etc/nginx/sites-enabled/batterline
    sudo nginx -t
    sudo systemctl reload nginx
    echo "nginx reloaded"
fi
echo "Open http://localhost:8080"
