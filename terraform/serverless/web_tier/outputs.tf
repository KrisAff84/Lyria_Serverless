output "cloudfront_distribution_id" {
  value = aws_cloudfront_distribution.static_files.id
}

# Plain HTTP: S3 website endpoints don't do HTTPS. Shows what the dev admin page saves.
output "dev_site_url" {
  value = "http://${aws_s3_bucket_website_configuration.static_files.website_endpoint}/"
}
