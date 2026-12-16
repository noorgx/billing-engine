resource "aws_ecs_cluster" "main" {
  name = "be-${var.env}"
  setting {
    name  = "containerInsights"
    value = "enabled"
  }
}

resource "aws_cloudwatch_log_group" "app" {
  name              = "/be/${var.env}"
  retention_in_days = 90
}

data "aws_iam_policy_document" "assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "execution" {
  name               = "be-exec-${var.env}"
  assume_role_policy = data.aws_iam_policy_document.assume.json
}

resource "aws_iam_role_policy_attachment" "execution" {
  role       = aws_iam_role.execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role_policy" "secrets" {
  role = aws_iam_role.execution.id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = ["secretsmanager:GetSecretValue"], Resource = [aws_secretsmanager_secret.app.arn] }]
  })
}

resource "aws_iam_role" "task" {
  name               = "be-task-${var.env}"
  assume_role_policy = data.aws_iam_policy_document.assume.json
}

locals {
  secret_names = [
    "DATABASE_URL", "REDIS_URL",
    "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET",
    "PAYPAL_CLIENT_ID", "PAYPAL_SECRET", "PAYPAL_WEBHOOK_ID",
    "PADDLE_API_KEY", "PADDLE_WEBHOOK_SECRET",
  ]
  secrets = [for n in local.secret_names : { name = n, valueFrom = "${aws_secretsmanager_secret.app.arn}:${n}::" }]
  env = [
    { name = "TEST_CLOCK", value = "0" },
    { name = "STRIPE_API_BASE", value = "https://api.stripe.com" },
    { name = "PAYPAL_API_BASE", value = "https://api-m.paypal.com" },
    { name = "PADDLE_API_BASE", value = "https://api.paddle.com" },
  ]
  log = {
    logDriver = "awslogs"
    options   = { awslogs-group = aws_cloudwatch_log_group.app.name, awslogs-region = var.region, awslogs-stream-prefix = "be" }
  }
  services = {
    api    = { command = ["node", "--import", "tsx", "src/main.ts"], count = 2 }
    worker = { command = ["node", "--import", "tsx", "src/worker.ts"], count = 2 }
  }
}

resource "aws_ecs_task_definition" "svc" {
  for_each                 = local.services
  family                   = "be-${each.key}-${var.env}"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 512
  memory                   = 1024
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn
  container_definitions = jsonencode([{
    name             = each.key
    image            = var.image
    command          = each.value.command
    portMappings     = each.key == "api" ? [{ containerPort = 8030 }] : []
    environment      = local.env
    secrets          = local.secrets
    logConfiguration = local.log
    stopTimeout      = 60 # a charge in flight finishes before the task stops
  }])
}

resource "aws_ecs_service" "svc" {
  for_each        = local.services
  name            = each.key
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.svc[each.key].arn
  desired_count   = each.value.count
  launch_type     = "FARGATE"
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  network_configuration {
    subnets         = module.vpc.private_subnets
    security_groups = [aws_security_group.app.id]
  }
  dynamic "load_balancer" {
    for_each = each.key == "api" ? [1] : []
    content {
      target_group_arn = aws_lb_target_group.api.arn
      container_name   = "api"
      container_port   = 8030
    }
  }
}

# Migrations run as a one-off task before a deploy: aws ecs run-task --task-definition be-migrate-<env>.
resource "aws_ecs_task_definition" "migrate" {
  family                   = "be-migrate-${var.env}"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn
  container_definitions = jsonencode([{
    name = "migrate", image = var.image, command = ["node", "--import", "tsx", "src/db/migrate.ts"], secrets = local.secrets, logConfiguration = local.log
  }])
}
