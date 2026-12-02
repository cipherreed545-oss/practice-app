output "vpc_id" {
  value = aws_vpc.this.id
}

output "public_subnet_ids" {
  value = aws_subnet.public[*].id
}

output "private_subnet_ids" {
  value = aws_subnet.private[*].id
}

output "isolated_subnet_ids" {
  value = aws_subnet.isolated[*].id
}

output "cidr" {
  value = aws_vpc.this.cidr_block
}

output "private_subnet_cidrs" {
  description = "Address ranges of the private subnets (the internal load balancer and the API sit there)."
  value       = aws_subnet.private[*].cidr_block
}
