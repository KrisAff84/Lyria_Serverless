# For static/lyria/config.js
output "admin_page_config" {
  value = {
    for env in keys(local.environments) : env => {
      apiUrl = aws_apigatewayv2_api.admin[env].api_endpoint
      auth = {
        domain   = "${aws_cognito_user_pool_domain.admin[env].domain}.auth.us-east-1.amazoncognito.com"
        clientId = aws_cognito_user_pool_client.admin[env].id
      }
    }
  }
}

# For the Google OAuth client. Known before applying, as the domains are fixed.
output "google_redirect_uris" {
  value = [
    for env, config in local.environments :
    "https://${config.auth_domain}.auth.us-east-1.amazoncognito.com/oauth2/idpresponse"
  ]
}
