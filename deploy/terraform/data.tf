resource "aws_db_instance" "main" {
  identifier                   = "be-${var.env}"
  engine                       = "postgres"
  engine_version               = "17"
  instance_class               = "db.t4g.medium"
  allocated_storage            = 50
  max_allocated_storage        = 500
  db_name                      = "billing"
  username                     = "billing"
  manage_master_user_password  = true
  db_subnet_group_name         = module.vpc.database_subnet_group_name
  vpc_security_group_ids       = [aws_security_group.data.id]
  multi_az                     = var.env == "prod"
  storage_encrypted            = true
  backup_retention_period      = 14 # billing records: two weeks of point-in-time recovery
  deletion_protection          = var.env == "prod"
  skip_final_snapshot          = var.env != "prod"
  performance_insights_enabled = true
}

resource "aws_elasticache_subnet_group" "redis" {
  name       = "be-${var.env}"
  subnet_ids = module.vpc.database_subnets
}

resource "aws_elasticache_replication_group" "redis" {
  replication_group_id       = "be-${var.env}"
  description                = "BullMQ queue"
  engine                     = "redis"
  engine_version             = "7.1"
  node_type                  = "cache.t4g.small"
  num_cache_clusters         = 2
  automatic_failover_enabled = true
  parameter_group_name       = aws_elasticache_parameter_group.bullmq.name
  subnet_group_name          = aws_elasticache_subnet_group.redis.name
  security_group_ids         = [aws_security_group.data.id]
  at_rest_encryption_enabled = true
  transit_encryption_enabled = true
}

# BullMQ needs keys never evicted.
resource "aws_elasticache_parameter_group" "bullmq" {
  name   = "be-bullmq-${var.env}"
  family = "redis7"
  parameter {
    name  = "maxmemory-policy"
    value = "noeviction"
  }
}

# DATABASE_URL, REDIS_URL and the gateway keys and webhook secrets are set outside Terraform.
resource "aws_secretsmanager_secret" "app" {
  name = "be/${var.env}/app"
}
