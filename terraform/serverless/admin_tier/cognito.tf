##########################################################
# Cognito - Signs in to the admin page with Google
#
# Cognito's own sign-in (passwords) is off: Google is the only way in, and
# Google's 2-Step Verification is the MFA. The first time someone signs in, the
# sign-up check refuses anyone not in admin_emails. The admin Lambda checks the
# email on every request too, so removing someone later locks them out.
##########################################################

resource "aws_cognito_user_pool" "admin" {
  for_each = local.environments
  name     = "${var.name_prefix}-admin-${each.key}"

  # New pools use the Essentials plan, free for up to 10,000 users a month.
  deletion_protection = each.key == "prod" ? "ACTIVE" : "INACTIVE"

  # No one has a Cognito password to recover.
  account_recovery_setting {
    recovery_mechanism {
      name     = "admin_only"
      priority = 1
    }
  }

  lambda_config {
    pre_sign_up = aws_lambda_function.signup_check.arn
  }
}

resource "aws_cognito_user_pool_domain" "admin" {
  for_each     = local.environments
  domain       = each.value.auth_domain
  user_pool_id = aws_cognito_user_pool.admin[each.key].id
}

resource "aws_cognito_identity_provider" "google" {
  for_each      = local.environments
  user_pool_id  = aws_cognito_user_pool.admin[each.key].id
  provider_name = "Google"
  provider_type = "Google"

  # The URLs are what Cognito fills in for Google. Listing them stops Terraform
  # from trying to remove them on every plan.
  provider_details = {
    client_id                     = var.google_client_id
    client_secret                 = var.google_client_secret
    authorize_scopes              = "openid email"
    attributes_url                = "https://people.googleapis.com/v1/people/me?personFields="
    attributes_url_add_attributes = "true"
    authorize_url                 = "https://accounts.google.com/o/oauth2/v2/auth"
    oidc_issuer                   = "https://accounts.google.com"
    token_request_method          = "POST"
    token_url                     = "https://www.googleapis.com/oauth2/v4/token"
  }

  attribute_mapping = {
    email          = "email"
    email_verified = "email_verified"
    username       = "sub"
  }
}

resource "aws_cognito_user_pool_client" "admin" {
  for_each     = local.environments
  name         = "admin-page"
  user_pool_id = aws_cognito_user_pool.admin[each.key].id

  # A browser can't keep a secret, so the page uses PKCE instead.
  generate_secret                      = false
  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = ["openid", "email"]
  supported_identity_providers         = [aws_cognito_identity_provider.google[each.key].provider_name]
  callback_urls                        = local.admin_page_urls[each.key]
  logout_urls                          = local.admin_page_urls[each.key]

  # Only renewing tokens: no passwords, so no other way to get them.
  explicit_auth_flows           = ["ALLOW_REFRESH_TOKEN_AUTH"]
  prevent_user_existence_errors = "ENABLED"
  enable_token_revocation       = true

  id_token_validity      = 60
  access_token_validity  = 60
  refresh_token_validity = 12
  token_validity_units {
    id_token      = "minutes"
    access_token  = "minutes"
    refresh_token = "hours"
  }
}
