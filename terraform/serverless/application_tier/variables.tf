######################################################
# Global Variables
######################################################

variable "name-prefix" {
  description = "Prefix for all resources"
  type        = string
  default     = "lyria"
}

######################################################
# API Gateway Variables
######################################################

variable "api_gateway_route" {
  description = "Route for API Gateway"
  type        = string
  default     = "index"
}

######################################################
# CloudFront Variables
######################################################

variable "cache_policy_id" {
  description = "ID of the cache policy for CloudFront"
  default     = "658327ea-f89d-4fab-a63d-7e88639e58f6" # CachingOptimized
}

variable "origin_request_policy_id" {
  description = "ID of the origin request policy for CloudFront"
  default     = "b689b0a8-53d0-40ab-baf2-68738e2966ac" # AllViewerExceptHostHeader
}

variable "media_domain" {
  description = "CloudFront domain that serves the audio and image files"
  type        = string
  default     = "d339fsp1ckp0lm.cloudfront.net"
}

######################################################
# Listener Stats Variables
######################################################

variable "stats_time_zone" {
  description = "When a day starts and ends in the listener stats. Keep the same as in admin_tier."
  type        = string
  default     = "America/Chicago"
}
