##########################################################
# Activity Lambda - Counts visits and listening on the player
# The player calls the API directly, not through CloudFront, which only allows reads
##########################################################

resource "aws_apigatewayv2_integration" "activity" {
  for_each               = local.environments
  api_id                 = aws_apigatewayv2_api.lyria_lambda_api[each.key].id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.activity[each.key].arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "activity" {
  for_each  = local.environments
  api_id    = aws_apigatewayv2_api.lyria_lambda_api[each.key].id
  route_key = "POST /activity"
  target    = "integrations/${aws_apigatewayv2_integration.activity[each.key].id}"
}

resource "aws_lambda_permission" "activity" {
  for_each      = local.environments
  statement_id  = "AllowAPIGatewayInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.activity[each.key].function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.lyria_lambda_api[each.key].execution_arn}/*/*"
}

resource "aws_lambda_function" "activity" {
  for_each      = local.environments
  function_name = "${var.name-prefix}-activity-${each.key}"
  description   = "Counts visits and listening on the ${each.key} player"
  handler       = "activity.handler"
  runtime       = "python3.12"
  filename      = data.archive_file.activity_zip.output_path
  role          = aws_iam_role.activity[each.key].arn
  memory_size   = 256
  timeout       = 10

  source_code_hash = data.archive_file.activity_zip.output_base64sha256

  environment {
    variables = {
      CATALOG_TABLE   = data.aws_dynamodb_table.song_catalog[each.key].name
      STATS_TABLE     = data.aws_dynamodb_table.listener_stats[each.key].name
      STATS_TIME_ZONE = var.stats_time_zone
    }
  }

  depends_on = [aws_cloudwatch_log_group.activity]
}

data "archive_file" "activity_zip" {
  type             = "zip"
  source_file      = "${path.module}/../../../src/activity.py"
  output_path      = "${path.module}/../../../src/activity.zip"
  output_file_mode = "0644"
}

resource "aws_cloudwatch_log_group" "activity" {
  for_each          = local.environments
  name              = "/aws/lambda/${var.name-prefix}-activity-${each.key}"
  retention_in_days = 90
}

resource "aws_iam_role" "activity" {
  for_each = local.environments
  name     = "${var.name-prefix}-activity-${each.key}"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "activity" {
  for_each = local.environments
  name     = "count-activity"
  role     = aws_iam_role.activity[each.key].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = "dynamodb:GetItem"
        Resource = data.aws_dynamodb_table.song_catalog[each.key].arn
      },
      {
        Effect   = "Allow"
        Action   = "dynamodb:UpdateItem"
        Resource = data.aws_dynamodb_table.listener_stats[each.key].arn
      },
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.activity[each.key].arn}:*"
      }
    ]
  })
}
