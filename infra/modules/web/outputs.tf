output "domain_name" {
  description = "The site's address until the company domain exists (https://<this>)."
  value       = aws_cloudfront_distribution.this.domain_name
}

output "distribution_id" {
  description = "For clearing CloudFront's cache after a web app release (step 7.6)."
  value       = aws_cloudfront_distribution.this.id
}

output "distribution_arn" {
  value = aws_cloudfront_distribution.this.arn
}

output "web_bucket" {
  description = "Where the deploy pipeline uploads the built web app (step 7.6)."
  value       = aws_s3_bucket.web.bucket
}

output "web_bucket_arn" {
  value = aws_s3_bucket.web.arn
}
