#!/usr/bin/env bash
# Builds the Windows agent: ./build.sh 0.1.0  ->  dist/MVCAuditAgent_Setup_0.1.0.exe (+ its SHA-256)
# Publish the file as a release asset of the agent repo (GITHUB_AUDIT_AGENT_REPO); Control Centre > Updates offers it.
set -euo pipefail
cd "$(dirname "$0")"
v="${1:?version, e.g. 0.1.0}"
go test ./...
mkdir -p dist
out="dist/MVCAuditAgent_Setup_${v}.exe"
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version=${v}" -o "$out" .
sha256sum "$out" | tee "$out.sha256"
