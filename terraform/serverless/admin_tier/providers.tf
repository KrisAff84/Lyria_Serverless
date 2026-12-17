terraform {
  required_version = "~> 1.7"
  required_providers {
    aws = {
      version = "~> 5.82.0"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.7"
    }
  }
  backend "s3" {
    bucket         = "lyria-terraform-state-2024"
    encrypt        = true
    dynamodb_table = "lyria-state-locks-2024"
    key            = "serverless/admin_tier/terraform.tfstate"
    region         = "us-east-1"
    profile        = "kris84"
  }
}

provider "aws" {
  region  = "us-east-1"
  profile = "kris84"

  default_tags {
    tags = {
      App = var.name_prefix
    }
  }
}
