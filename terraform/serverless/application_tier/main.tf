/*
This configuration file provisions the application tier of the Lyria application.
It provisions the following resources:
1. Lambda function - To get the song order from DynamoDB and return the song list, audio, and image files from S3
2. API Gateway - To expose the Lambda function as an API
3. CloudFront - To cache the API Gateway responses
4. Activity Lambda - To count visits and listening, for the admin page's stats (activity.tf)

TODO: Add a Lambda Authorizer to the API Gateway to authenticate requests
Add Custom header to CloudFront origin (x-custom-header with random 16 digit value)
*/

provider "aws" {
  region  = "us-east-1"
  profile = "kris84"
}

locals {
  environments = toset(["dev", "prod"])

  # The Lambda that each API calls. Both read the song catalog, which only the admin
  # page changes. To go back to the original Lambda, set prod to aws_lambda_function.lyria.arn.
  player_arns = {
    dev  = aws_lambda_function.player["dev"].arn
    prod = aws_lambda_function.player["prod"].arn
  }
}

##########################################################
# API Gateway - To expose Lambda function
##########################################################

resource "aws_apigatewayv2_api" "lyria_lambda_api" {
  for_each      = local.environments
  name          = each.key == "prod" ? "${var.name-prefix}-lambda-api" : "${var.name-prefix}-lambda-api-${each.key}"
  protocol_type = "HTTP"

  cors_configuration {
    allow_methods = ["GET"]
    allow_origins = ["*"]
  }

  tags = {
    App = var.name-prefix
  }
}

resource "aws_apigatewayv2_integration" "lyria_lambda_integration" {
  for_each               = local.environments
  api_id                 = aws_apigatewayv2_api.lyria_lambda_api[each.key].id
  integration_type       = "AWS_PROXY"
  integration_uri        = local.player_arns[each.key]
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "lyria_lambda_route" {
  for_each  = local.environments
  api_id    = aws_apigatewayv2_api.lyria_lambda_api[each.key].id
  route_key = "GET /index"
  target    = "integrations/${aws_apigatewayv2_integration.lyria_lambda_integration[each.key].id}"
}

resource "aws_apigatewayv2_stage" "lyria" {
  for_each    = local.environments
  api_id      = aws_apigatewayv2_api.lyria_lambda_api[each.key].id
  name        = each.key
  auto_deploy = true

  # Only the original Lambda uses this
  stage_variables = {
    bucket = "lyria-storage-2024-${each.key}"
  }

  # Anyone can call this route, and each call writes to DynamoDB. The limit stops
  # runaway costs, and leaves the song list alone.
  route_settings {
    route_key              = aws_apigatewayv2_route.activity[each.key].route_key
    throttling_burst_limit = 20
    throttling_rate_limit  = 10
  }
}

resource "aws_lambda_permission" "apigw_lambda" {
  statement_id  = "AllowAPIGatewayInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.lyria.arn
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.lyria_lambda_api["prod"].execution_arn}/*/*"
}

resource "aws_lambda_permission" "player" {
  for_each      = local.environments
  statement_id  = "AllowAPIGatewayInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.player[each.key].function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.lyria_lambda_api[each.key].execution_arn}/*/*"
}

# The original API became prod's when dev got its own. These keep Terraform from
# recreating it.
moved {
  from = aws_apigatewayv2_api.lyria_lambda_api
  to   = aws_apigatewayv2_api.lyria_lambda_api["prod"]
}

moved {
  from = aws_apigatewayv2_integration.lyria_lambda_integration
  to   = aws_apigatewayv2_integration.lyria_lambda_integration["prod"]
}

moved {
  from = aws_apigatewayv2_route.lyria_lambda_route
  to   = aws_apigatewayv2_route.lyria_lambda_route["prod"]
}

moved {
  from = aws_apigatewayv2_stage.prod
  to   = aws_apigatewayv2_stage.lyria["prod"]
}

##########################################################
# Player Lambda - Returns the song list from the catalog
##########################################################

resource "aws_lambda_function" "player" {
  for_each      = local.environments
  function_name = "${var.name-prefix}-player-${each.key}"
  description   = "Returns the ${each.key} song list from the song catalog"
  handler       = "player.handler"
  runtime       = "python3.12"
  filename      = data.archive_file.player_zip.output_path
  role          = aws_iam_role.player[each.key].arn

  # The default of 128 MB makes cold starts slow, because it also limits CPU
  memory_size = 256
  timeout     = 10

  source_code_hash = data.archive_file.player_zip.output_base64sha256

  environment {
    variables = {
      CATALOG_TABLE = data.aws_dynamodb_table.song_catalog[each.key].name
      MEDIA_DOMAIN  = var.media_domain
    }
  }
}

data "archive_file" "player_zip" {
  type             = "zip"
  source_file      = "${path.module}/../../../src/player.py"
  output_path      = "${path.module}/../../../src/player.zip"
  output_file_mode = "0644"
}

resource "aws_iam_role" "player" {
  for_each = local.environments
  name     = "${var.name-prefix}-player-${each.key}"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "player_read_catalog" {
  for_each = local.environments
  name     = "read-catalog"
  role     = aws_iam_role.player[each.key].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = "dynamodb:GetItem"
      Resource = data.aws_dynamodb_table.song_catalog[each.key].arn
    }]
  })
}

resource "aws_iam_role_policy_attachment" "player_logs" {
  for_each   = local.environments
  role       = aws_iam_role.player[each.key].name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

##########################################################
# Original Lambda - Still used by prod, until it switches to the player Lambda
##########################################################


resource "aws_lambda_function" "lyria" {
  function_name = "${var.name-prefix}-lambda"
  description   = "Lambda function for Lyria - Gets song order from DynamoDB and returns song list, audio and image files"
  handler       = "lambda_function.handler"
  runtime       = "python3.12"
  filename      = data.archive_file.lambda_zip.output_path
  role          = aws_iam_role.lambda_exec.arn

  source_code_hash = data.archive_file.lambda_zip.output_base64sha256
}

resource "aws_iam_policy" "lambda_dynamodb_s3_access" {
  name = "${var.name-prefix}-lambda-dynamodb-s3-access"
  path = "/"
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = [
        "s3:ListBucket",
        "s3:GetObject"
      ]
      Resource = [
        data.aws_s3_bucket.lyria_storage_dev.arn,
        "${data.aws_s3_bucket.lyria_storage_dev.arn}/*",
        data.aws_s3_bucket.lyria_storage_prod.arn,
        "${data.aws_s3_bucket.lyria_storage_prod.arn}/*"
      ]
      },
      {
        Effect = "Allow"
        Action = "dynamodb:Scan"
        Resource = [
          data.aws_dynamodb_table.song_order_dev.arn,
          data.aws_dynamodb_table.song_order_prod.arn
        ]
      },
      {
        Effect = "Allow"
        Action = [
          "logs:CreateLogGroup",
          "logs:CreateLogStream",
          "logs:PutLogEvents"
        ]
        Resource = "arn:aws:logs:*:*:*"
    }]
  })
}

resource "aws_iam_role" "lambda_exec" {
  name = "${var.name-prefix}-lambda-exec"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Principal = {
        Service = "lambda.amazonaws.com"
      }
      Action = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy_attachment" "lyria_lambda_policy" {
  role       = aws_iam_role.lambda_exec.name
  policy_arn = aws_iam_policy.lambda_dynamodb_s3_access.arn
}

data "archive_file" "lambda_zip" {
  type             = "zip"
  source_file      = "${path.module}/../../../src/lambda_function.py"
  output_path      = "${path.module}/../../../src/lambda.zip"
  output_file_mode = "0644"
}

##########################################################
# CloudFront - For caching API Gateway Responses
##########################################################

resource "aws_cloudfront_distribution" "lyria_lambda_cloudfront" {
  comment = "Caches API Gateway response for Lyria - Song order and file URLs"
  origin {
    domain_name = replace(aws_apigatewayv2_api.lyria_lambda_api["prod"].api_endpoint, "https://", "")
    origin_id   = "api"

    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
    }
  }

  enabled             = true
  default_root_object = null

  default_cache_behavior {
    target_origin_id         = "api"
    allowed_methods          = ["GET", "HEAD", "OPTIONS"]
    cached_methods           = ["GET", "HEAD", "OPTIONS"]
    cache_policy_id          = var.cache_policy_id
    origin_request_policy_id = var.origin_request_policy_id
    viewer_protocol_policy   = "redirect-to-https"
    min_ttl                  = 0
    default_ttl              = 0
    max_ttl                  = 0
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = true
  }

  tags = {
    Name = "${var.name-prefix}-cloudfront"
  }
}
