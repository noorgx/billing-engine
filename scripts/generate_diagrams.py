"""Writes docs/diagrams/architecture.drawio (9 pages). Run: python scripts/generate_diagrams.py
Export: draw.io -x -f png -p <page, from 1> -o docs/diagrams/<n>.png docs/diagrams/architecture.drawio
"""

import pathlib
from xml.sax.saxutils import escape

OUT = pathlib.Path(__file__).resolve().parent.parent / "docs" / "diagrams" / "architecture.drawio"

# One color meaning on every page
OURS = "#1971C2"  # built in this repo
EXT = "#E8590C"  # outside systems and people's tools
DATA = "#2B8A3E"  # data stores, queues, caches
INFRA = "#495057"  # hosting, CI, network
RED = "#C92A2A"  # failure path
GREY = "#868E96"
FILL = {OURS: "#E7F5FF", EXT: "#FFF4E6", DATA: "#EBFBEE", INFRA: "#F1F3F5", RED: "#FFF5F5"}

# AWS architecture icon colors (official categories)
AWS_COMPUTE = "#ED7100"
AWS_DB = "#C925D1"
AWS_STORAGE = "#7AA116"
AWS_NET = "#8C4FFF"
AWS_SEC = "#DD344C"
AWS_MGMT = "#E7157B"
AWS_APP = "#E7157B"


class Page:
    def __init__(self, key, name, w=1500, h=900):
        self.key, self.name, self.w, self.h = key, name, w, h
        self.cells, self.n = [], 1

    def id(self):
        self.n += 1
        return f"{self.key}{self.n}"

    def add(self, style, value="", x=0, y=0, w=120, h=60, parent="1", edge=False, src=None, tgt=None, points=None):
        cid = self.id()
        a = f'id="{cid}" value="{escape(value, {chr(34): "&quot;"})}" style="{style}" parent="{parent}"'
        if edge:
            a += ' edge="1"' + (f' source="{src}"' if src else "") + (f' target="{tgt}"' if tgt else "")
            pts = ""
            if points:
                pts = '<Array as="points">' + "".join(f'<mxPoint x="{px}" y="{py}"/>' for px, py in points) + "</Array>"
            geo = f'<mxGeometry relative="1" as="geometry">{pts}</mxGeometry>'
        else:
            a += ' vertex="1"'
            geo = f'<mxGeometry x="{x}" y="{y}" width="{w}" height="{h}" as="geometry"/>'
        self.cells.append(f"<mxCell {a}>{geo}</mxCell>")
        return cid

    def title(self, text, sub=""):
        self.add("text;html=1;fontSize=20;fontStyle=1;align=left;verticalAlign=middle;", text, 40, 16, 1000, 32)
        if sub:
            self.add(
                "text;html=1;fontSize=12;fontColor=#495057;align=left;verticalAlign=middle;", sub, 40, 46, 1300, 22
            )

    def box(self, label, x, y, w, h, color, bold=False, size=12):
        return self.add(
            f"rounded=1;arcSize=8;html=1;whiteSpace=wrap;fillColor={FILL.get(color, '#FFFFFF')};strokeColor={color};"
            f"strokeWidth=1.5;fontSize={size};{'fontStyle=1;' if bold else ''}",
            label,
            x,
            y,
            w,
            h,
        )

    def db(self, label, x, y, w=120, h=74, color=DATA):
        return self.add(
            f"shape=cylinder3;boundedLbl=1;backgroundOutline=1;size=10;html=1;whiteSpace=wrap;fillColor={FILL[color]};"
            f"strokeColor={color};strokeWidth=1.5;fontSize=11;",
            label,
            x,
            y,
            w,
            h,
        )

    def queue(self, label, x, y, w=150, h=48):
        return self.add(
            f"shape=mxgraph.basic.layered_rect;dx=8;html=1;whiteSpace=wrap;fillColor={FILL[DATA]};strokeColor={DATA};"
            "strokeWidth=1.5;fontSize=11;",
            label,
            x,
            y,
            w,
            h,
        )

    def redis(self, label, x, y, size=54):
        # Official Redis logo shape from the draw.io "mscae" / "cisco" set is not stable; use the AWS ElastiCache icon.
        return self.aws("elasticache_for_redis", label, x, y, AWS_DB, size)

    def group(self, label, x, y, w, h, color, dashed=True):
        return self.add(
            f"rounded=1;arcSize=3;html=1;fillColor=none;{'dashed=1;' if dashed else ''}strokeColor={color};strokeWidth=2;"
            f"verticalAlign=top;align=left;spacingLeft=10;spacingTop=4;fontStyle=1;fontColor={color};fontSize=12;",
            label,
            x,
            y,
            w,
            h,
        )

    def aws_group(self, kind, label, x, y, w, h, stroke, dashed=False):
        icons = {
            "cloud": "group_aws_cloud_alt",
            "region": "group_region",
            "vpc": "group_vpc2",
            "public": "group_security_group",
            "private": "group_security_group",
            "az": None,
        }
        icon = icons.get(kind)
        style = (
            f"points=[];outlineConnect=0;html=1;whiteSpace=wrap;fontSize=12;fontStyle=1;container=1;collapsible=0;"
            f"recursiveResize=0;shape=mxgraph.aws4.group;grIcon=mxgraph.aws4.{icon};strokeColor={stroke};fillColor=none;"
            f"verticalAlign=top;align=left;spacingLeft=30;fontColor={stroke};{'dashed=1;' if dashed else 'dashed=0;'}"
            if icon
            else f"rounded=0;html=1;fillColor=none;dashed=1;strokeColor={stroke};verticalAlign=top;align=center;fontColor={stroke};fontSize=12;fontStyle=1;"
        )
        return self.add(style, label, x, y, w, h)

    def aws(self, res, label, x, y, color, size=54):
        return self.add(
            f"sketch=0;outlineConnect=0;fontColor=#232F3E;gradientColor=none;fillColor={color};strokeColor=#ffffff;dashed=0;"
            f"verticalLabelPosition=bottom;verticalAlign=top;align=center;html=1;fontSize=11;fontStyle=0;aspect=fixed;"
            f"shape=mxgraph.aws4.resourceIcon;resIcon=mxgraph.aws4.{res};labelBackgroundColor=#FFFFFF;",
            label,
            x,
            y,
            size,
            size,
        )

    def person(self, label, x, y):
        return self.add(
            "shape=umlActor;verticalLabelPosition=bottom;verticalAlign=top;html=1;outlineConnect=0;fontSize=12;"
            "strokeColor=#343A40;fillColor=#FFFFFF;",
            label,
            x,
            y,
            30,
            56,
        )

    def arrow(self, s, t, label="", color=GREY, dashed=False, points=None, both=False):
        return self.add(
            f"edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;endArrow=block;endFill=1;strokeColor={color};strokeWidth=1.5;"
            f"fontSize=10;labelBackgroundColor=#FFFFFF;{'dashed=1;' if dashed else ''}{'startArrow=block;startFill=1;' if both else ''}",
            label,
            edge=True,
            src=s,
            tgt=t,
            points=points,
        )

    def line(self, s, t, label=""):
        return self.add(
            f"endArrow=none;html=1;strokeColor={GREY};fontSize=10;labelBackgroundColor=#FFFFFF;",
            label,
            edge=True,
            src=s,
            tgt=t,
        )

    def text(self, label, x, y, w=300, h=24, size=11, bold=False, color="#212529", align="left"):
        return self.add(
            f"text;html=1;whiteSpace=wrap;align={align};verticalAlign=middle;fontSize={size};fontColor={color};"
            f"{'fontStyle=1;' if bold else ''}",
            label,
            x,
            y,
            w,
            h,
        )

    def legend(self, x, y):
        self.text("Legend", x, y, 120, 20, 12, True)
        for i, (c, t) in enumerate(
            [
                (OURS, "Built in this repo"),
                (EXT, "Outside system / user tool"),
                (DATA, "Data store / queue / cache"),
                (INFRA, "Hosting / CI / network"),
                (RED, "Failure path"),
            ]
        ):
            self.add(
                f"rounded=1;html=1;fillColor={FILL[c]};strokeColor={c};strokeWidth=1.5;", "", x, y + 26 + i * 22, 16, 14
            )
            self.text(t, x + 24, y + 21 + i * 22, 190, 22, 11)

    def table(self, title, fields, x, y, color=DATA, w=240):
        h = 26 + 16 * len(fields)
        cid = self.add(
            f"swimlane;fontStyle=1;startSize=26;fillColor={FILL.get(color, '#fff')};strokeColor={color};html=1;fontSize=12;",
            title,
            x,
            y,
            w,
            h,
        )
        self.add(
            "text;html=1;align=left;verticalAlign=top;spacingLeft=6;fontSize=10;whiteSpace=wrap;",
            "<br>".join(fields),
            0,
            26,
            w,
            h - 26,
            parent=cid,
        )
        return cid

    def az(self, path, label, x, y, size=50):
        return self.add(
            f"image;aspect=fixed;html=1;points=[];align=center;fontSize=11;image=img/lib/azure2/{path}.svg;"
            "verticalLabelPosition=bottom;verticalAlign=top;labelBackgroundColor=#FFFFFF;",
            label,
            x,
            y,
            size,
            size,
        )

    def phone(self, label, x, y, color=OURS):
        return self.add(
            f"shape=mxgraph.android.phone2;strokeWidth=2;html=1;fillColor={FILL[color]};strokeColor={color};"
            "verticalLabelPosition=bottom;verticalAlign=top;fontSize=11;whiteSpace=wrap;",
            label,
            x,
            y,
            50,
            90,
        )

    def state(self, label, x, y, color=OURS, w=150, h=50):
        return self.add(
            f"rounded=1;arcSize=30;html=1;whiteSpace=wrap;fillColor={FILL[color]};strokeColor={color};fontSize=11;",
            label,
            x,
            y,
            w,
            h,
        )

    def dot(self, x, y):
        return self.add("ellipse;html=1;fillColor=#212529;strokeColor=none;", "", x, y, 20, 20)

    def xml(self):
        edges = [c for c in self.cells if 'edge="1"' in c]
        others = [c for c in self.cells if 'edge="1"' not in c]
        body = '<mxCell id="0"/><mxCell id="1" parent="0"/>' + "".join(edges + others)
        return (
            f'<diagram id="{self.key}" name="{escape(self.name)}"><mxGraphModel dx="{self.w}" dy="{self.h}" grid="1" gridSize="10" '
            f'guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="{self.w}" '
            f'pageHeight="{self.h}" math="0" shadow="0"><root>{body}</root></mxGraphModel></diagram>'
        )


pages = []


def msg(p, xs, a, b, label, y, color="#212529"):
    p.add(
        f"endArrow=block;endFill=1;html=1;strokeColor={color};fontSize=10;labelBackgroundColor=#FFFFFF;verticalAlign=bottom;fontColor={color};",
        label,
        edge=True,
    )
    p.cells[-1] = p.cells[-1].replace(
        '<mxGeometry relative="1" as="geometry"></mxGeometry>',
        f'<mxGeometry relative="1" as="geometry"><mxPoint x="{xs[a]}" y="{y}" as="sourcePoint"/><mxPoint x="{xs[b]}" y="{y}" as="targetPoint"/></mxGeometry>'
        if a != b
        # A call to itself: a short loop to the right of the lifeline.
        else f'<mxGeometry relative="1" as="geometry"><mxPoint x="{xs[a]}" y="{y - 8}" as="sourcePoint"/><mxPoint x="{xs[a]}" y="{y + 8}" as="targetPoint"/>'
        f'<Array as="points"><mxPoint x="{xs[a] + 40}" y="{y - 8}"/><mxPoint x="{xs[a] + 40}" y="{y + 8}"/></Array></mxGeometry>',
    )


def lifelines(p, cols, top=90, gap=270, x0=60, height=780):
    xs = []
    for i, (n, c) in enumerate(cols):
        x = x0 + i * gap
        xs.append(x + 90)
        p.box(f"<b>{n}</b>", x, top, 180, 40, c)
        p.add(
            f"line;strokeWidth=1;direction=south;html=1;dashed=1;strokeColor={GREY};", "", x + 89, top + 40, 2, height
        )
    return xs


# ---------- 1. Context ----------
p = Page("ctx", "1 System context", 1450, 700)
p.title("System context (C4 level 1)", "One billing engine over three payment gateways")
saas = p.person("SaaS product (backend)", 60, 150)
cust = p.person("Customer (portal)", 60, 330)
fin = p.person("Finance (dashboard)", 60, 510)
app = p.box("<b>Billing engine</b><br>subscriptions, usage, proration,<br>invoices, dunning, MRR", 420, 300, 320, 110, OURS)
st = p.box("<b>Stripe</b><br>PaymentIntents, webhooks", 880, 150, 280, 60, EXT)
pp = p.box("<b>PayPal</b><br>vault tokens, Orders v2, webhooks", 880, 270, 280, 60, EXT)
pd = p.box("<b>Paddle</b><br>Billing API, webhooks", 880, 390, 280, 60, EXT)
p.arrow(saas, app, "usage events, subscribe")
p.arrow(cust, app, "change plan, new card")
p.arrow(fin, app, "MRR, churn, invoices")
p.arrow(app, st, "charge")
p.arrow(app, pp, "charge")
p.arrow(app, pd, "charge")
p.legend(1220, 520)
pages.append(p)

# ---------- 2. Containers ----------
p = Page("cnt", "2 Containers", 1500, 800)
p.title("Containers (C4 level 2)", "API and worker share Postgres; Redis carries jobs; gateways sit behind one interface")
web = p.box("<b>Dashboard + portal</b><br>React, shadcn/ui", 60, 140, 220, 70, OURS)
api = p.box("<b>API</b> (Fastify)<br>customers, subscriptions, usage,<br>invoices, webhooks, metrics", 360, 130, 260, 90, OURS)
wk = p.box("<b>Worker</b> (BullMQ)<br>sweep, renew, charge,<br>dunning, daily metrics", 360, 380, 260, 90, OURS)
pg = p.db("PostgreSQL 17<br>unique keys enforce<br>exactly-once billing", 720, 240, 190, 100)
rd = p.add("shape=mxgraph.aws4.resourceIcon;resIcon=mxgraph.aws4.elasticache_for_redis;fillColor=#C925D1;strokeColor=#ffffff;verticalLabelPosition=bottom;verticalAlign=top;align=center;html=1;fontSize=11;aspect=fixed;", "Redis<br>BullMQ queue", 760, 420, 54, 54)
gw = p.group("Gateway adapters (src/gateways)", 1000, 110, 440, 400, OURS)
s1 = p.box("<b>Stripe</b>: official SDK", 1030, 160, 380, 50, OURS)
s2 = p.box("<b>PayPal</b>: REST, OAuth, verify API", 1030, 240, 380, 50, OURS)
s3 = p.box("<b>Paddle</b>: REST, HMAC signature", 1030, 320, 380, 50, OURS)
sim = p.box("<b>Simulator</b> (local, CI): all three APIs,<br>test cards, signed webhooks", 1030, 410, 380, 70, EXT)
p.arrow(web, api, "JSON")
p.arrow(api, pg, "")
p.arrow(wk, pg, "")
p.arrow(api, rd, "enqueue", dashed=True)
p.arrow(rd, wk, "jobs")
p.arrow(wk, gw, "charge")
p.arrow(sim, api, "webhooks", dashed=True, points=[(1220, 560), (490, 560)])
p.legend(60, 600)
pages.append(p)

# ---------- 3. Deployment ----------
p = Page("dep", "3 Deployment (AWS)", 1500, 820)
p.title("Deployment (AWS, Terraform)", "Private subnets; only the ALB is public; secrets in Secrets Manager")
cloud = p.aws_group("cloud", "AWS account", 40, 90, 1120, 680, "#232F3E")
vpc = p.aws_group("vpc", "VPC 10.50.0.0/16", 70, 130, 1060, 610, "#8C4FFF")
items = [
    ("application_load_balancer", "ALB (TLS 1.3)<br>API + webhooks", AWS_NET), ("ecs", "ECS Fargate: API x2", AWS_COMPUTE), ("ecs", "ECS Fargate: worker x2", AWS_COMPUTE), ("rds", "RDS PostgreSQL 17<br>Multi-AZ, PITR", AWS_DB),
    ("elasticache_for_redis", "ElastiCache Redis<br>noeviction", AWS_DB), ("secrets_manager", "Secrets Manager<br>gateway keys, webhook secrets", AWS_SEC), ("waf", "WAF on the ALB", AWS_SEC), ("nat_gateway", "NAT (gateway calls out)", AWS_NET),
    ("cloudwatch_2", "CloudWatch logs + alarms<br>(5xx, queue failures)", AWS_MGMT), ("s3", "S3 static dashboard", AWS_STORAGE), ("cloudfront", "CloudFront", AWS_NET), ("identity_and_access_management", "IAM: task roles", AWS_SEC),
]
for i, (r, lbl, c) in enumerate(items):
    p.aws(r, lbl, 130 + (i % 4) * 250, 200 + (i // 4) * 170, c)
gh = p.box("<b>GitHub Actions</b><br>OIDC, image to ECR,<br>terraform apply", 1200, 200, 260, 80, INFRA)
gws = p.box("<b>Stripe / PayPal / Paddle</b><br>live APIs; webhooks to the ALB", 1200, 420, 260, 80, EXT)
p.arrow(gh, cloud, "deploy")
pages.append(p)

# ---------- 4. Data flow ----------
p = Page("df", "4 Data flow", 1500, 700)
p.title("Data flow", "From usage events and a renewal to a paid invoice and a metrics row")
nodes = [("usage events<br>(client ids)", EXT), ("usage_events<br>PK = event id", DATA), ("renewal sweep", OURS), ("invoice + lines<br>unique per period", DATA), ("charge job<br>invoice:attempt", OURS),
         ("gateway charge<br>idempotency key", EXT), ("payments<br>unique per attempt", DATA), ("webhook_inbox<br>dedup", DATA), ("daily_metrics", DATA)]
ids = []
for i, (lbl, c) in enumerate(nodes):
    ids.append(p.box(lbl, 40 + (i % 5) * 285, 140 if i < 5 else 380, 200, 70, c))
for a, b, lbl in [(0, 1, "POST /usage"), (1, 3, "sum in arrears"), (2, 3, "period ended"), (3, 4, "amount due > 0"), (4, 5, "adapter"), (5, 6, "result"), (5, 7, "signed event"), (6, 8, "nightly snapshot")]:
    p.arrow(ids[a], ids[b], lbl)
pages.append(p)

# ---------- 5. Sequence ----------
p = Page("seq", "5 Sequence: renewal and dunning", 1600, 900)
p.title("Sequence: a renewal that fails, then recovers (failure paths in red)", "")
cols = [("Worker", OURS), ("Postgres", DATA), ("Gateway adapter", OURS), ("Stripe / PayPal / Paddle", EXT), ("API (webhooks)", OURS), ("Customer", EXT)]
xs = lifelines(p, cols, gap=250, height=780)
y = 160
for a, b, t, c in [
    (0, 1, "sweep: periods ended, retries due", "#212529"),
    (0, 1, "renew: lock sub, invoice (unique period), move period", "#212529"),
    (0, 2, "charge invoice, attempt 1", "#212529"),
    (2, 3, "charge with key invoice:1", "#212529"),
    (3, 2, "declined: insufficient_funds", RED),
    (0, 1, "payment row; sub past_due; retry in 1 day", RED),
    (3, 4, "signed payment_failed event: recorded", "#212529"),
    (5, 4, "portal: new card", "#212529"),
    (4, 1, "open invoices: retry now", "#212529"),
    (0, 2, "charge invoice, attempt 2", "#212529"),
    (3, 2, "succeeded", "#212529"),
    (0, 1, "invoice paid; sub active", "#212529"),
    (3, 4, "signed succeeded event: already settled", "#212529"),
    (0, 1, "no fix after the day-7 retry: canceled, uncollectible", RED),
]:
    msg(p, xs, a, b, t, y, c)
    y += 46
pages.append(p)

# ---------- 6. Use cases ----------
p = Page("uc", "6 Use cases", 1300, 700)
p.title("Use cases", "")
p.group("Billing engine", 330, 90, 620, 560, OURS, dashed=False)
u1 = p.person("SaaS backend", 120, 170)
u2 = p.person("Customer", 120, 400)
u3 = p.person("Finance", 1080, 300)
ucs = ["Report usage", "Start a subscription (trial)", "Change plan or seats (prorated)", "Update the payment method", "Cancel at period end", "See MRR, churn, LTV", "Review invoices and dunning"]
uid = [p.add("ellipse;html=1;whiteSpace=wrap;fillColor=#E7F5FF;strokeColor=#1971C2;fontSize=11;", t, 470, 120 + i * 72, 300, 50) for i, t in enumerate(ucs)]
for a, i in [(u1, 0), (u1, 1), (u2, 2), (u2, 3), (u2, 4), (u3, 5), (u3, 6)]:
    p.line(a, uid[i])
pages.append(p)

# ---------- 7. Modules ----------
p = Page("mod", "7 Modules", 1500, 760)
p.title("Modules (TypeScript)", "Pure domain functions; services own transactions; adapters own gateways")
groups = [
    ("src/domain (pure, unit tested)", ["money: minor units, half-even", "pricing: flat, graduated, volume", "proration: by the second, calendar months", "invoice: advance, arrears, tax, credit", "dunning: states and retry days"]),
    ("src/service", ["billing: subscribe, change, renew, charge, webhooks", "clock: test clock", "metrics: daily snapshot, summary"]),
    ("src/gateways", ["types: one interface", "stripe (SDK)", "paypal (REST)", "paddle (REST)"]),
    ("src/jobs + entry points", ["queue (BullMQ)", "sweep: deterministic job ids", "main.ts: Fastify API", "worker.ts"]),
]
for gi, (title, items) in enumerate(groups):
    x = 40 + gi * 360
    p.group(title, x, 100, 340, 120 + 70 * len(items), OURS)
    for i, it in enumerate(items):
        p.box(it, x + 20, 150 + i * 70, 300, 50, OURS)
p.db("db/schema.ts (Drizzle)<br>migrations by drizzle-kit", 600, 600, 260, 90)
pages.append(p)

# ---------- 8. ERD ----------
p = Page("erd", "8 ERD", 1400, 720)
p.title("ERD (PostgreSQL)", "Money in bigint minor units; key constraints make retries safe")
t1 = p.table("plans", ["id PK", "base_amount, seat_amount", "interval_months, trial_days", "usage_metric, usage_price (tiers)"], 40, 110)
t2 = p.table("customers", ["id PK", "email UNIQUE", "gateway, gateway_customer_id", "payment_method_id", "tax_rate_bps", "credit_balance CHECK >= 0"], 40, 300)
t3 = p.table("subscriptions", ["id PK", "customer_id FK, plan_id FK", "status, seats CHECK >= 1", "anchor, current_period_*", "trial_end, cancel_at_period_end", "index (status, period_end)"], 340, 110, w=260)
t4 = p.table("invoices", ["id PK", "subscription_id FK, customer_id FK", "status, subtotal, tax, total", "credit_applied, amount_due CHECK", "attempt_count, next_attempt_at", "UNIQUE (subscription, period_start)"], 680, 110, w=280)
t5 = p.table("invoice_lines", ["invoice_id FK", "kind, description", "quantity, amount, period"], 680, 360, w=280)
t6 = p.table("payments", ["invoice_id FK", "gateway, attempt", "amount, succeeded, code", "UNIQUE (invoice, attempt)"], 1030, 110, w=260)
t7 = p.table("usage_events", ["id PK (client id)", "subscription_id FK", "metric, quantity CHECK > 0", "index (subscription, time)"], 340, 380, w=260)
t8 = p.table("prorations", ["subscription_id FK", "amount, period", "invoice_id (null = unbilled)"], 340, 560, w=260)
t9 = p.table("webhook_inbox", ["PK (gateway, event_id)"], 1030, 330, w=260)
t10 = p.table("daily_metrics", ["day PK", "mrr, active, new, churned", "collected, failed"], 1030, 450, w=260)
for a, b in [(t2, t3), (t1, t3), (t3, t4), (t4, t5), (t4, t6), (t3, t7), (t3, t8)]:
    p.arrow(b, a, "n:1")
pages.append(p)

# ---------- 9. State machines ----------
p = Page("sm", "9 State machines", 1400, 640)
p.title("State machines", "Subscription (top) and invoice (bottom)")
d0 = p.dot(40, 165)
tr = p.state("trialing", 100, 150, EXT)
ac = p.state("active", 340, 150, DATA)
pdu = p.state("past_due<br>retry day 1, 3, 5, 7", 580, 150, EXT, 170)
pa = p.state("paused", 340, 280, INFRA)
ca = p.state("canceled", 860, 150, RED)
p.arrow(d0, tr, "subscribe")
p.arrow(tr, ac, "trial ends, paid")
p.arrow(ac, pdu, "charge failed")
p.arrow(pdu, ac, "retry or new card paid", dashed=True, points=[(665, 120), (415, 120)])
p.arrow(pdu, ca, "4th retry failed")
p.arrow(ac, pa, "pause")
p.arrow(pa, ac, "resume", dashed=True, points=[(380, 250)])
p.arrow(ac, ca, "cancel (at period end)", points=[(415, 230), (935, 230)])
e0 = p.dot(40, 455)
op = p.state("open", 100, 440, EXT)
pd2 = p.state("paid", 380, 380, DATA)
un = p.state("uncollectible", 380, 510, RED)
p.arrow(e0, op, "renewal")
p.arrow(op, pd2, "charge or webhook succeeded")
p.arrow(op, un, "dunning gave up")
pages.append(p)

OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text('<mxfile host="generate_diagrams.py">' + "".join(pg.xml() for pg in pages) + "</mxfile>\n", encoding="utf-8")
print(f"{OUT}: {len(pages)} pages")
