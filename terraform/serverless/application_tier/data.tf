data "aws_dynamodb_table" "song_order_dev" {
  name = "lyria_song_order_dev"
}

data "aws_dynamodb_table" "song_order_prod" {
  name = "lyria_song_order_prod"
}

data "aws_s3_bucket" "lyria_storage_dev" {
  bucket = "lyria-storage-2024-dev"
}

data "aws_s3_bucket" "lyria_storage_prod" {
  bucket = "lyria-storage-2024-prod"
}

data "aws_dynamodb_table" "song_catalog" {
  for_each = local.environments
  name     = "${var.name-prefix}_song_catalog_${each.key}"
}

data "aws_dynamodb_table" "listener_stats" {
  for_each = local.environments
  name     = "${var.name-prefix}_listener_stats_${each.key}"
}
