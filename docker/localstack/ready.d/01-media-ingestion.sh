#!/bin/bash
# Creates the S3 buckets and SQS queues for media ingestion, once per
# environment (dev and e2e). LocalStack runs this when it is ready.
# Idempotent: every step is safe to repeat on a restart.
# See openspec/changes/add-media-upload-ingestion/design.md (D2).
set -euo pipefail

REGION="${AWS_DEFAULT_REGION:-us-east-1}"

# The plain aws CLI against LocalStack (awslocal is deprecated and noisy).
# LocalStack accepts any credentials.
export AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test AWS_DEFAULT_REGION="$REGION"
aws_local() { aws --endpoint-url=http://localhost:4566 "$@"; }
ACCOUNT_ID="000000000000"
WEB_ORIGINS='["http://localhost:3000","http://localhost:3100"]'

create_bucket() {
  local bucket="$1"
  if ! aws_local s3api head-bucket --bucket "$bucket" >/dev/null 2>&1; then
    aws_local s3api create-bucket --bucket "$bucket" >/dev/null
  fi
}

setup_environment() {
  local ingest_bucket="$1" media_bucket="$2" queue="$3"
  local dlq="${queue}-dlq"
  local queue_arn="arn:aws:sqs:${REGION}:${ACCOUNT_ID}:${queue}"
  local dlq_arn="arn:aws:sqs:${REGION}:${ACCOUNT_ID}:${dlq}"

  create_bucket "$ingest_bucket"
  create_bucket "$media_bucket"

  # Landing bucket: leftover uploads expire after a day.
  aws_local s3api put-bucket-lifecycle-configuration --bucket "$ingest_bucket" \
    --lifecycle-configuration '{"Rules":[{"ID":"expire-leftover-uploads","Status":"Enabled","Filter":{"Prefix":""},"Expiration":{"Days":1}}]}' >/dev/null

  # Browsers post uploads straight to the landing bucket.
  aws_local s3api put-bucket-cors --bucket "$ingest_bucket" \
    --cors-configuration "{\"CORSRules\":[{\"AllowedOrigins\":${WEB_ORIGINS},\"AllowedMethods\":[\"POST\"],\"AllowedHeaders\":[\"*\"],\"MaxAgeSeconds\":3000}]}"

  aws_local sqs create-queue --queue-name "$dlq" \
    --attributes MessageRetentionPeriod=1209600 >/dev/null

  # Written as on AWS (LocalStack does not enforce it): only S3 events from
  # the landing bucket may be sent to the queue.
  local policy
  policy=$(cat <<POLICY
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"s3.amazonaws.com"},"Action":"sqs:SendMessage","Resource":"${queue_arn}","Condition":{"ArnLike":{"aws:SourceArn":"arn:aws:s3:::${ingest_bucket}"}}}]}
POLICY
)
  local attributes
  # SQS attribute values are strings, so the JSON documents are embedded as
  # escaped strings. LocalStack's image is Python-based, so python3 is there.
  attributes=$(POLICY="$policy" DLQ_ARN="$dlq_arn" python3 -c '
import json, os
print(json.dumps({
    "VisibilityTimeout": "30",
    "Policy": os.environ["POLICY"],
    "RedrivePolicy": json.dumps({"deadLetterTargetArn": os.environ["DLQ_ARN"], "maxReceiveCount": "10"}),
}))')
  local queue_url
  queue_url=$(aws_local sqs create-queue --queue-name "$queue" --query QueueUrl --output text)
  aws_local sqs set-queue-attributes --queue-url "$queue_url" --attributes "$attributes"

  aws_local s3api put-bucket-notification-configuration --bucket "$ingest_bucket" \
    --notification-configuration "{\"QueueConfigurations\":[{\"Id\":\"upload-finished\",\"QueueArn\":\"${queue_arn}\",\"Events\":[\"s3:ObjectCreated:*\"],\"Filter\":{\"Key\":{\"FilterRules\":[{\"Name\":\"prefix\",\"Value\":\"uploads/\"}]}}}]}"

  echo "media ingestion ready: ${ingest_bucket} -> ${queue}, ${media_bucket}"
}

setup_environment ingest media ingest-events
setup_environment ingest-e2e media-e2e ingest-events-e2e
