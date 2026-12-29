#!/bin/sh
set -u
cd /workspace/pharmacy-SaaS || exit 1
export DATABASE_URL='postgresql://pharmacy@127.0.0.1:55432/pharmacy?schema=public'
export APP_DATABASE_URL='postgresql://pharmacy_app@127.0.0.1:55432/pharmacy?schema=public'
export NODE_ENV=development
export PORT=3210

node dist/main.js > /tmp/api.log 2>&1 &
PID=$!
echo "pid=$PID"

i=0
while [ "$i" -lt 20 ]; do
  sleep 1
  code=$(curl -s -o /tmp/h.txt -w '%{http_code}' -m 2 http://127.0.0.1:3210/health || true)
  if [ "$code" = "200" ]; then break; fi
  i=$((i + 1))
done

echo "== after ${i}s"
echo "== startup log"
head -20 /tmp/api.log
echo "== health"
echo "status=$code"
cat /tmp/h.txt 2>/dev/null
echo

TENANT=$(python3 -c "import json;print(json.load(open('/tmp/fx.json'))['tenantId'])")
USER=$(python3 -c "import json;print(json.load(open('/tmp/fx.json'))['userId'])")
BRANCH=$(python3 -c "import json;print(json.load(open('/tmp/fx.json'))['branchId'])")

echo "== branches"
curl -s -o /tmp/b.txt -w 'status=%{http_code}\n' -m 5 http://127.0.0.1:3210/branches \
  -H "x-dev-user-id: $USER" -H "x-tenant-id: $TENANT"
head -c 300 /tmp/b.txt 2>/dev/null
echo

echo "== payables"
curl -s -o /tmp/p.txt -w 'status=%{http_code}\n' -m 5 http://127.0.0.1:3210/reports/payables \
  -H "x-dev-user-id: $USER" -H "x-tenant-id: $TENANT"
head -c 120 /tmp/p.txt 2>/dev/null
echo

echo "== day close"
curl -s -o /tmp/d.txt -w 'status=%{http_code}\n' -m 5 "http://127.0.0.1:3210/reports/branches/$BRANCH/day-close" \
  -H "x-dev-user-id: $USER" -H "x-tenant-id: $TENANT"
head -c 300 /tmp/d.txt 2>/dev/null
echo

kill "$PID" 2>/dev/null
wait "$PID" 2>/dev/null
echo "stopped"
