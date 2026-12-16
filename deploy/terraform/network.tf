module "vpc" {
  source  = "terraform-aws-modules/vpc/aws"
  version = "~> 6.0"

  name               = "be-${var.env}"
  cidr               = "10.50.0.0/16"
  azs                = ["${var.region}a", "${var.region}b"]
  public_subnets     = ["10.50.0.0/24", "10.50.1.0/24"]
  private_subnets    = ["10.50.10.0/24", "10.50.11.0/24"]
  database_subnets   = ["10.50.20.0/24", "10.50.21.0/24"]
  enable_nat_gateway = true
  # One NAT: gateway calls leave from one fixed IP (PayPal and Paddle allowlists).
  single_nat_gateway = true
}

resource "aws_security_group" "alb" {
  name   = "be-alb-${var.env}"
  vpc_id = module.vpc.vpc_id
  ingress {
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_security_group" "app" {
  name   = "be-app-${var.env}"
  vpc_id = module.vpc.vpc_id
  ingress {
    from_port       = 8030
    to_port         = 8030
    protocol        = "tcp"
    security_groups = [aws_security_group.alb.id]
  }
  egress {
    description = "payment gateways over HTTPS, database, Redis"
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_security_group" "data" {
  name   = "be-data-${var.env}"
  vpc_id = module.vpc.vpc_id
  ingress {
    from_port       = 5432
    to_port         = 5432
    protocol        = "tcp"
    security_groups = [aws_security_group.app.id]
  }
  ingress {
    from_port       = 6379
    to_port         = 6379
    protocol        = "tcp"
    security_groups = [aws_security_group.app.id]
  }
}
