variable "region" {
  type    = string
  default = "us-east-1"
}
variable "env" {
  type    = string
  default = "prod"
}
variable "image" {
  description = "ECR image built from the Dockerfile"
  type        = string
}
variable "certificate_arn" {
  type = string
}
variable "alarm_email" {
  type = string
}
