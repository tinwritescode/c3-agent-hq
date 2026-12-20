# Uploads go straight to S3-compatible storage via presigned URLs

The API issues a short-lived presigned URL and the browser uploads the file directly to S3-compatible storage (MinIO locally, R2 or S3 in production). File bytes never pass through the API, which keeps it within serverless body and time limits.
