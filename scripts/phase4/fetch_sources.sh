#!/bin/bash
# Fetch the three public-domain / openly-licensed Phase 4 data sources.
# Run from scripts/phase4/. Files land in sources/ (git-ignored).
set -e
mkdir -p sources && cd sources
# Treasury of Scripture Knowledge via OpenBible.info (CC BY 4.0)
curl -sL -o cross-references.zip https://a.openbible.info/data/cross-references.zip
unzip -o -q cross-references.zip cross_references.txt
# Spurgeon, Morning and Evening (CCEL, public domain)
curl -sL -o spurgeon-morneve.txt https://ccel.org/ccel/s/spurgeon/morneve/cache/morneve.txt
# Nave's Topical Bible (SWORD rawld text, Bible Foundation, public domain)
curl -sL -o naves.dat "https://git.launchpad.net/ubuntu/+source/sword-dict-naves/plain/modules/lexdict/rawld/naves/naves.dat?h=ubuntu/warty-devel"
ls -la
