######################################################
# Set in admin.tfvars, which git ignores. See README.md.
######################################################

variable "admin_emails" {
  description = "Google accounts that can sign in to the admin page"
  type        = list(string)
  sensitive   = true

  validation {
    condition     = length(var.admin_emails) > 0
    error_message = "At least one admin email is needed."
  }
}

variable "google_client_id" {
  description = "Client ID of the Google OAuth client that Cognito signs in with"
  type        = string
}

variable "google_client_secret" {
  description = "Secret of the Google OAuth client that Cognito signs in with"
  type        = string
  sensitive   = true
}

######################################################
# Defaults
######################################################

variable "name_prefix" {
  description = "Prefix for all resources"
  type        = string
  default     = "lyria"
}

variable "media_domain" {
  description = "CloudFront domain that serves the audio and image files"
  type        = string
  default     = "d339fsp1ckp0lm.cloudfront.net"
}

variable "site_domains" {
  description = "Domains that serve the production site, and so the admin page"
  type        = list(string)
  default     = ["meettheafflerbaughs.com", "www.meettheafflerbaughs.com"]
}

variable "dev_origin" {
  description = "Where dev's admin page runs: locally, as dev's site is plain HTTP"
  type        = string
  default     = "http://localhost:8080"
}

variable "stats_time_zone" {
  description = "When a day starts and ends in the listener stats. Keep the same as in application_tier."
  type        = string
  default     = "America/Chicago"
}
