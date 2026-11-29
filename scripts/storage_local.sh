#!/usr/bin/env bash
# Throwaway local file storage for scans, speaking the same S3 interface as Amazon S3.
# Uses SeaweedFS (brew install seaweedfs). Local machine only, dummy files only.
# Usage: scripts/storage_local.sh start | stop | status
#
# On first start it makes random access keys and keeps them in $DIR (outside the project, never in
# Git). Requests without those keys are refused, like a private S3 bucket. The API and the tests
# read the settings from $DIR/env.
set -euo pipefail

DIR="${PRACTICE_S3_DIR:-/tmp/practice-s3}"
BUCKET="practice-scans-local"
S3_PORT=18333
MASTER_PORT=19333
VOLUME_PORT=18080
FILER_PORT=18888
WEED="$(command -v weed || ls /opt/homebrew/opt/seaweedfs/bin/weed /usr/local/opt/seaweedfs/bin/weed 2>/dev/null | head -1 || true)"
[ -n "$WEED" ] || { echo "SeaweedFS not found (on macOS: brew install seaweedfs)"; exit 1; }

running() { [ -f "$DIR/pid" ] && kill -0 "$(cat "$DIR/pid")" 2>/dev/null; }
s3_up() { curl -s -o /dev/null "http://127.0.0.1:$S3_PORT/" 2>/dev/null; }

case "${1:-}" in
  start)
    if running; then
      echo "OK: local scan storage is already running. Nothing to do."
      exit 0
    fi
    mkdir -p "$DIR/data"
    chmod 700 "$DIR"
    if [ ! -f "$DIR/env" ]; then
      key="local$(openssl rand -hex 8)"
      secret="$(openssl rand -hex 24)"
      umask 077
      cat > "$DIR/s3.json" <<JSON
{ "identities": [ { "name": "practice-api", "credentials": [ { "accessKey": "$key", "secretKey": "$secret" } ],
    "actions": ["Read", "Write", "List", "Tagging", "Admin"] } ] }
JSON
      cat > "$DIR/env" <<ENV
# Local scan storage (SeaweedFS). Made by scripts/storage_local.sh. Local only; never commit.
S3_ENDPOINT=http://127.0.0.1:$S3_PORT
S3_REGION=ap-south-1
S3_BUCKET=$BUCKET
AWS_ACCESS_KEY_ID=$key
AWS_SECRET_ACCESS_KEY=$secret
ENV
    fi
    nohup "$WEED" server -dir="$DIR/data" -ip=127.0.0.1 -ip.bind=127.0.0.1 \
      -master.port=$MASTER_PORT -volume.port=$VOLUME_PORT -filer.port=$FILER_PORT \
      -master.volumeSizeLimitMB=64 -volume.max=20 \
      -s3 -s3.port=$S3_PORT -s3.config="$DIR/s3.json" > "$DIR/log" 2>&1 &
    echo $! > "$DIR/pid"
    for _ in $(seq 1 60); do s3_up && break; sleep 0.5; done
    s3_up || { echo "Scan storage did not start. See $DIR/log"; exit 1; }
    # Create the bucket once (the S3 interface needs keys for this; the admin shell does not).
    for _ in $(seq 1 20); do
      if echo "s3.bucket.create -name $BUCKET" | "$WEED" shell -master=127.0.0.1:$MASTER_PORT -filer=127.0.0.1:$FILER_PORT >> "$DIR/log" 2>&1; then break; fi
      sleep 0.5
    done
    echo "OK: local scan storage is running (settings in $DIR/env)."
    echo "Next: make api (it reads those settings), and make test."
    ;;
  stop)
    if running; then kill "$(cat "$DIR/pid")" && rm -f "$DIR/pid"; fi
    echo "stopped"
    ;;
  status)
    if running; then echo "running (pid $(cat "$DIR/pid"))"; else echo "not running"; fi
    ;;
  *)
    echo "usage: $0 start|stop|status"; exit 2 ;;
esac
