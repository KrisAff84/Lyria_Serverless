/*
The admin page's backend, for dev and prod:
1. Cognito - Signs in with Google. Only allowed emails get in (cognito.tf)
2. API Gateway - Only lets signed-in requests through to the admin Lambda (api.tf)
3. Admin Lambda - Reads and saves the song catalog, takes uploads, and reads the listener stats (this file)
4. Storage bucket settings - Lets the browser upload, and empties old files (storage.tf)

Everything here is new: applying it changes nothing the player uses.
*/

locals {
  environments = {
    dev = {
      bucket      = "lyria-storage-2024-dev"
      key_root    = "dev/" # Dev's files live under dev/, as it shares the media CloudFront
      origins     = [var.dev_origin]
      auth_domain = "meettheafflerbaughs-admin-dev"
      # Dev's player calls its API directly, so there's no cache to clear.
      distribution_id   = ""
      invalidation_path = ""
    }
    prod = {
      bucket            = "lyria-storage-2024-prod"
      key_root          = ""
      origins           = [for domain in var.site_domains : "https://${domain}"]
      auth_domain       = "meettheafflerbaughs-admin"
      distribution_id   = data.terraform_remote_state.application_tier.outputs.cloudfront_distribution_id
      invalidation_path = "/prod/index"
    }
  }
  # Where Cognito may send the browser back to after signing in or out.
  admin_page_urls = { for env, config in local.environments : env => [for origin in config.origins : "${origin}/lyria/"] }
}

data "terraform_remote_state" "application_tier" {
  backend = "s3"
  config = {
    bucket  = "lyria-terraform-state-2024"
    key     = "serverless/application_tier/terraform.tfstate"
    region  = "us-east-1"
    profile = "kris84"
  }
}

data "aws_dynamodb_table" "song_catalog" {
  for_each = local.environments
  name     = "${var.name_prefix}_song_catalog_${each.key}"
}

data "aws_dynamodb_table" "listener_stats" {
  for_each = local.environments
  name     = "${var.name_prefix}_listener_stats_${each.key}"
}

data "aws_s3_bucket" "storage" {
  for_each = local.environments
  bucket   = each.value.bucket
}

data "aws_cloudfront_distribution" "player_api" {
  id = local.environments.prod.distribution_id
}

##########################################################
# Admin Lambda - Reads and saves the song catalog
##########################################################

resource "aws_lambda_function" "admin" {
  for_each      = local.environments
  function_name = "${var.name_prefix}-admin-${each.key}"
  description   = "The admin page's API for the ${each.key} song catalog"
  handler       = "admin.handler"
  runtime       = "python3.12"
  filename      = data.archive_file.admin_zip.output_path
  role          = aws_iam_role.admin[each.key].arn

  memory_size = 256
  timeout     = 29 # API Gateway gives up at 30 seconds

  source_code_hash = data.archive_file.admin_zip.output_base64sha256

  environment {
    variables = {
      CATALOG_TABLE     = data.aws_dynamodb_table.song_catalog[each.key].name
      STATS_TABLE       = data.aws_dynamodb_table.listener_stats[each.key].name
      STATS_TIME_ZONE   = var.stats_time_zone
      BUCKET            = data.aws_s3_bucket.storage[each.key].bucket
      KEY_ROOT          = each.value.key_root
      MEDIA_DOMAIN      = var.media_domain
      ADMIN_EMAILS      = join(",", var.admin_emails)
      DISTRIBUTION_ID   = each.value.distribution_id
      INVALIDATION_PATH = each.value.invalidation_path
    }
  }

  depends_on = [aws_cloudwatch_log_group.admin]
}

data "archive_file" "admin_zip" {
  type             = "zip"
  source_file      = "${path.module}/../../../src/admin.py"
  output_path      = "${path.module}/../../../src/admin.zip"
  output_file_mode = "0644"
}

resource "aws_cloudwatch_log_group" "admin" {
  for_each          = local.environments
  name              = "/aws/lambda/${var.name_prefix}-admin-${each.key}"
  retention_in_days = 90
}

resource "aws_iam_role" "admin" {
  for_each           = local.environments
  name               = "${var.name_prefix}-admin-${each.key}"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume_role.json
}

data "aws_iam_policy_document" "lambda_assume_role" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy" "admin" {
  for_each = local.environments
  name     = "manage-songs"
  role     = aws_iam_role.admin[each.key].id
  policy   = data.aws_iam_policy_document.admin[each.key].json
}

data "aws_iam_policy_document" "admin" {
  for_each = local.environments

  statement {
    sid       = "Catalog"
    actions   = ["dynamodb:GetItem", "dynamodb:PutItem"]
    resources = [data.aws_dynamodb_table.song_catalog[each.key].arn]
  }

  statement {
    sid       = "ListenerStats"
    actions   = ["dynamodb:Query"]
    resources = [data.aws_dynamodb_table.listener_stats[each.key].arn]
  }

  # Upload URLs are signed with this role, so it needs to be able to put uploads.
  statement {
    sid     = "UploadsAndSongs"
    actions = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = [
      "${data.aws_s3_bucket.storage[each.key].arn}/${each.value.key_root}uploads/*",
      "${data.aws_s3_bucket.storage[each.key].arn}/${each.value.key_root}songs/*",
    ]
  }

  statement {
    sid       = "Trash"
    actions   = ["s3:PutObject"]
    resources = ["${data.aws_s3_bucket.storage[each.key].arn}/${each.value.key_root}trash/*"]
  }

  statement {
    sid       = "Logs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.admin[each.key].arn}:*"]
  }

  dynamic "statement" {
    for_each = each.value.distribution_id == "" ? [] : [1]
    content {
      sid       = "ClearPlayerCache"
      actions   = ["cloudfront:CreateInvalidation"]
      resources = [data.aws_cloudfront_distribution.player_api.arn]
    }
  }
}

##########################################################
# Sign-up check - Cognito's pre sign-up trigger, for both user pools
##########################################################

resource "aws_lambda_function" "signup_check" {
  function_name = "${var.name_prefix}-admin-signup-check"
  description   = "Only lets allowed Google accounts sign up to the admin page"
  handler       = "signup_check.handler"
  runtime       = "python3.12"
  filename      = data.archive_file.signup_check_zip.output_path
  role          = aws_iam_role.signup_check.arn
  timeout       = 5 # Cognito waits at most 5 seconds

  source_code_hash = data.archive_file.signup_check_zip.output_base64sha256

  environment {
    variables = {
      ADMIN_EMAILS = join(",", var.admin_emails)
    }
  }

  depends_on = [aws_cloudwatch_log_group.signup_check]
}

data "archive_file" "signup_check_zip" {
  type             = "zip"
  source_file      = "${path.module}/../../../src/signup_check.py"
  output_path      = "${path.module}/../../../src/signup_check.zip"
  output_file_mode = "0644"
}

resource "aws_cloudwatch_log_group" "signup_check" {
  name              = "/aws/lambda/${var.name_prefix}-admin-signup-check"
  retention_in_days = 90
}

resource "aws_iam_role" "signup_check" {
  name               = "${var.name_prefix}-admin-signup-check"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume_role.json
}

resource "aws_iam_role_policy" "signup_check_logs" {
  name = "logs"
  role = aws_iam_role.signup_check.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
      Resource = "${aws_cloudwatch_log_group.signup_check.arn}:*"
    }]
  })
}

resource "aws_lambda_permission" "signup_check" {
  for_each      = local.environments
  statement_id  = "AllowCognito-${each.key}"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.signup_check.function_name
  principal     = "cognito-idp.amazonaws.com"
  source_arn    = aws_cognito_user_pool.admin[each.key].arn
}
