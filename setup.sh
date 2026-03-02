#!/bin/bash
# Auth Gateway Setup — generates master token and its hash
# Run this ONCE locally, then set AUTH_TOKEN_HASH as Fly secret

set -e

TOKEN=$(openssl rand -hex 16)
HASH=$(echo -n "$TOKEN" | shasum -a 256 | cut -d' ' -f1)

echo "=== Auth Gateway Token Setup ==="
echo ""
echo "Master Token (save as bookmark):"
echo "  $TOKEN"
echo ""
echo "Token Hash (set as Fly secret):"
echo "  $HASH"
echo ""
echo "Commands to run:"
echo "  fly secrets set AUTH_TOKEN_HASH=$HASH -a warren-auth-gateway"
echo ""
echo "Bookmark URL (after deploy):"
echo "  https://briefings.wupeng.tech/?token=$TOKEN"
echo "  https://demo.wupeng.tech/?token=$TOKEN"
echo "  https://slides.wupeng.tech/?token=$TOKEN"
echo ""
echo "IMPORTANT: Save the master token somewhere safe!"
echo "The hash is one-way — you cannot recover the token from it."
