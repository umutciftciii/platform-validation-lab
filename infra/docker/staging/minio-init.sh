#!/bin/sh
# STG-1 (DP-417): the staging media bucket (private, no anonymous access) and the API's own access
# key, limited to that bucket. Idempotent; runs on every deploy (compose service minio-init).
set -eu
mc alias set stg http://minio:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null
mc mb --ignore-existing "stg/$DP_S3_BUCKET" >/dev/null
mc anonymous set none "stg/$DP_S3_BUCKET" >/dev/null
cat > /tmp/dp-media.json <<JSON
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":["s3:GetBucketLocation","s3:ListBucket"],"Resource":["arn:aws:s3:::$DP_S3_BUCKET"]},
 {"Effect":"Allow","Action":["s3:GetObject","s3:PutObject","s3:DeleteObject"],"Resource":["arn:aws:s3:::$DP_S3_BUCKET/*"]}]}
JSON
mc admin policy create stg dp-media /tmp/dp-media.json >/dev/null 2>&1 || true
if ! mc admin user info stg "$DP_S3_ACCESS_KEY_ID" >/dev/null 2>&1; then
  mc admin user add stg "$DP_S3_ACCESS_KEY_ID" "$DP_S3_SECRET_ACCESS_KEY" >/dev/null
fi
mc admin policy attach stg dp-media --user "$DP_S3_ACCESS_KEY_ID" >/dev/null 2>&1 || true
echo "minio-init: bucket $DP_S3_BUCKET ready (private), API key limited to it"
