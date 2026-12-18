##########################################################
# API Gateway - The admin Lambda, for signed-in requests only
##########################################################

locals {
  admin_routes = ["GET /catalog", "PUT /catalog", "POST /uploads", "GET /stats"]
  # One per environment and route, such as "dev GET /catalog".
  env_routes = {
    for pair in setproduct(keys(local.environments), local.admin_routes) :
    "${pair[0]} ${pair[1]}" => { env = pair[0], route_key = pair[1] }
  }
}

resource "aws_apigatewayv2_api" "admin" {
  for_each      = local.environments
  name          = "${var.name_prefix}-admin-api-${each.key}"
  protocol_type = "HTTP"

  # API Gateway answers the browser's preflight requests itself, before sign in.
  cors_configuration {
    allow_origins = each.value.origins
    allow_methods = ["GET", "PUT", "POST"]
    allow_headers = ["authorization", "content-type"]
    max_age       = 3600
  }
}

# Refuses requests without a current ID token from this environment's Cognito.
resource "aws_apigatewayv2_authorizer" "admin" {
  for_each         = local.environments
  api_id           = aws_apigatewayv2_api.admin[each.key].id
  name             = "cognito"
  authorizer_type  = "JWT"
  identity_sources = ["$request.header.Authorization"]

  jwt_configuration {
    issuer   = "https://${aws_cognito_user_pool.admin[each.key].endpoint}"
    audience = [aws_cognito_user_pool_client.admin[each.key].id]
  }
}

resource "aws_apigatewayv2_integration" "admin" {
  for_each               = local.environments
  api_id                 = aws_apigatewayv2_api.admin[each.key].id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.admin[each.key].arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "admin" {
  for_each           = local.env_routes
  api_id             = aws_apigatewayv2_api.admin[each.value.env].id
  route_key          = each.value.route_key
  target             = "integrations/${aws_apigatewayv2_integration.admin[each.value.env].id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.admin[each.value.env].id
}

resource "aws_apigatewayv2_stage" "admin" {
  for_each    = local.environments
  api_id      = aws_apigatewayv2_api.admin[each.key].id
  name        = "$default"
  auto_deploy = true

  # One person uses this. The limit stops runaway costs if something loops.
  default_route_settings {
    throttling_burst_limit = 20
    throttling_rate_limit  = 10
  }
}

resource "aws_lambda_permission" "admin_api" {
  for_each      = local.environments
  statement_id  = "AllowAPIGatewayInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.admin[each.key].function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.admin[each.key].execution_arn}/*/*"
}
