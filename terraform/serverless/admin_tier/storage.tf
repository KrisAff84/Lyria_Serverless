##########################################################
# Storage bucket settings for the admin page
#
# These replace any CORS or lifecycle rules the buckets already have, so check
# for those before the first apply (README.md).
##########################################################

# Lets the admin page upload straight to the bucket with the Lambda's signed URLs.
resource "aws_s3_bucket_cors_configuration" "storage" {
  for_each = local.environments
  bucket   = data.aws_s3_bucket.storage[each.key].id

  cors_rule {
    allowed_methods = ["PUT"]
    allowed_origins = each.value.origins
    allowed_headers = ["content-type"]
    max_age_seconds = 3600
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "storage" {
  for_each = local.environments
  bucket   = data.aws_s3_bucket.storage[each.key].id

  # Uploads that were never saved, such as from a cancelled dialog.
  rule {
    id     = "expire-unsaved-uploads"
    status = "Enabled"
    filter {
      prefix = "${each.value.key_root}uploads/"
    }
    expiration {
      days = 1
    }
    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }

  # Files that a save replaced or deleted, kept in case of a mistake.
  rule {
    id     = "empty-trash"
    status = "Enabled"
    filter {
      prefix = "${each.value.key_root}trash/"
    }
    expiration {
      days = 30
    }
  }
}
