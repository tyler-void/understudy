#!/bin/sh
# Builds the connector. $1: a folder with discordpp.h, cdiscord.h and libdiscord_partner_sdk.so, from the
# C++ SDK zip in the Discord Developer Portal (this repo doesn't include Discord's files).
set -eu
cd "$(dirname "$0")"
mkdir -p ../dist
cp "$1/libdiscord_partner_sdk.so" ../dist/
g++ -std=c++20 -O2 -Wall -I"$1" presence.cpp -static-libstdc++ -static-libgcc -o ../dist/presence -L../dist -ldiscord_partner_sdk -Wl,-rpath,'$ORIGIN' -Wl,--allow-shlib-undefined
