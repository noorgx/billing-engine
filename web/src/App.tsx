import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, CircleDollarSign, CreditCard, RefreshCw, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

type Day = { day: string; mrr: number; activeSubscriptions: number; newSubscriptions: number; churned: number; collected: number; failedPayments: number };
type Summary = { mrr: number; arr: number; activeSubscriptions: number; monthlyChurn: number; arpu: number; ltv: number | null; collected30d: number; failedPayments30d: number; series: Day[] };
type Invoice = { id: string; status: string; total: number; amountDue: number; tax: number; periodStart: string; periodEnd: string; attemptCount: number; createdAt: string; customerId: string };
type InvoiceRow = { invoice: Invoice; email: string; gateway: string };
type Line = { kind: string; description: string; quantity: number; amount: number };
type CustomerRow = { id: string; email: string; name: string; gateway: string; plan: string | null; status: string | null; seats: number | null };
type Plan = { id: string; name: string; baseAmount: number; seatAmount: number | null };
type Portal = {
  customer: { id: string; email: string; name: string; gateway: string; creditBalance: number; taxRateBps: number };
  subscriptions: { id: string; planId: string; status: string; seats: number; currentPeriodStart: string; currentPeriodEnd: string; cancelAtPeriodEnd: boolean }[];
  invoices: Invoice[];
  upcoming: { lines: Line[]; total: number; amountDue: number } | null;
  plans: Plan[];
};

const api = async <T,>(path: string, init?: RequestInit): Promise<T> => {
  const r = await fetch(`/api${path}`, { ...init, headers: init?.body ? { "content-type": "application/json" } : {} });
  return r.json();
};
const usd = (c: number) => `${c < 0 ? "−" : ""}$${(Math.abs(c) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const usdShort = (c: number) => (c >= 100_000_00 ? `$${(c / 100_000_00).toFixed(1)}M` : c >= 100_000 ? `$${(c / 100_000).toFixed(1)}k` : usd(c));
const date = (s: string) => new Date(s).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

const STATUS: Record<string, string> = { paid: "text-green-700", open: "text-amber-700", uncollectible: "text-red-700", active: "text-green-700", trialing: "text-blue-700", past_due: "text-amber-700", canceled: "text-muted-foreground", paused: "text-muted-foreground" };
const Status = ({ s }: { s: string }) => (
  <Badge variant="outline" className={STATUS[s] ?? ""}>
    {s.replace("_", " ")}
  </Badge>
);

function Kpi({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <Card className="gap-1 py-4">
      <CardContent className="px-4">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div className="text-2xl font-semibold tabular-nums">{value}</div>
        {sub && <div className="text-xs text-muted-foreground">{sub}</div>}
      </CardContent>
    </Card>
  );
}

/** MRR over time: one series, area under a 2px line, monthly ticks, hover crosshair with the value. */
function MrrChart({ series }: { series: Day[] }) {
  const [hover, setHover] = useState<number | null>(null);
  if (series.length < 2) return <p className="py-10 text-center text-sm text-muted-foreground">No data yet.</p>;
  const W = 760, H = 220, L = 56, B = 22;
  const max = Math.max(...series.map((d) => d.mrr)) * 1.08;
  const x = (i: number) => L + (i / (series.length - 1)) * (W - L - 8);
  const y = (v: number) => 8 + (1 - v / max) * (H - B - 8);
  const line = series.map((d, i) => `${i ? "L" : "M"}${x(i)},${y(d.mrr)}`).join(" ");
  const ticks = series.map((d, i) => [d, i] as const).filter(([d]) => d.day.endsWith("-01"));
  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        role="img"
        aria-label="Monthly recurring revenue over time"
        onMouseMove={(e) => {
          const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
          const px = ((e.clientX - r.left) / r.width) * W;
          setHover(Math.max(0, Math.min(series.length - 1, Math.round(((px - L) / (W - L - 8)) * (series.length - 1)))));
        }}
        onMouseLeave={() => setHover(null)}
      >
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={L} x2={W - 8} y1={y(max * f)} y2={y(max * f)} className="stroke-border" />
            <text x={L - 6} y={y(max * f) + 3} textAnchor="end" className="fill-muted-foreground text-[10px]">{usdShort(Math.round(max * f))}</text>
          </g>
        ))}
        <path d={`${line} L${x(series.length - 1)},${y(0)} L${x(0)},${y(0)} Z`} className="fill-blue-500/10" />
        <path d={line} fill="none" strokeWidth={2} className="stroke-blue-600" />
        {ticks.map(([d, i]) => (
          <text key={d.day} x={x(i)} y={H - 6} textAnchor="middle" className="fill-muted-foreground text-[10px]">
            {new Date(d.day).toLocaleDateString("en-US", { month: "short" })}
          </text>
        ))}
        {hover != null && (
          <>
            <line x1={x(hover)} x2={x(hover)} y1={8} y2={H - B} className="stroke-muted-foreground" strokeDasharray="3 3" />
            <circle cx={x(hover)} cy={y(series[hover].mrr)} r={4} className="fill-blue-600 stroke-background" strokeWidth={2} />
          </>
        )}
      </svg>
      {hover != null && (
        <div className="pointer-events-none absolute top-1 right-2 rounded-md border bg-background px-2 py-1 text-xs shadow-sm">
          {date(series[hover].day)} · MRR <b>{usd(series[hover].mrr)}</b> · {series[hover].activeSubscriptions} live · +{series[hover].newSubscriptions} / −{series[hover].churned}
        </div>
      )}
    </div>
  );
}

function PortalView({ id, onBack }: { id: string; onBack: () => void }) {
  const [p, setP] = useState<Portal | null>(null);
  const [preview, setPreview] = useState<{ plan: string; seats: number; net: number; lines: { description: string; amount: number }[] } | null>(null);
  const load = useCallback(async () => setP(await api<Portal>(`/customers/${id}`)), [id]);
  useEffect(() => {
    load();
  }, [load]);
  if (!p) return null;
  const sub = p.subscriptions.find((s) => s.status !== "canceled") ?? p.subscriptions[0];
  const ask = async (plan: string, seats: number) => {
    const r = await api<{ net: number; prorations: { description: string; amount: number }[] }>(`/subscriptions/${sub.id}/change?preview=1`, { method: "POST", body: JSON.stringify({ planId: plan, seats }) });
    setPreview({ plan, seats, net: r.net, lines: r.prorations });
  };
  return (
    <div className="space-y-4">
      <Button variant="outline" size="sm" onClick={onBack}>
        Back to customers
      </Button>
      <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              {p.customer.name} <Badge variant="outline">{p.customer.gateway}</Badge> {sub && <Status s={sub.status} />}
            </CardTitle>
            <CardDescription>{p.customer.email} · credit {usd(p.customer.creditBalance)} · tax {(p.customer.taxRateBps / 100).toFixed(0)}%</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {sub && (
              <div className="grid grid-cols-3 gap-3">
                <Kpi label="Plan" value={p.plans.find((x) => x.id === sub.planId)?.name ?? sub.planId} sub={`${sub.seats} seat${sub.seats > 1 ? "s" : ""}`} />
                <Kpi label="Current period" value={date(sub.currentPeriodEnd)} sub={`from ${date(sub.currentPeriodStart)}`} />
                <Kpi label="Next invoice" value={p.upcoming ? usd(p.upcoming.amountDue) : "-"} sub={sub.cancelAtPeriodEnd ? "cancels at period end" : "before usage"} />
              </div>
            )}
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Period</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Tax</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead className="text-right">Attempts</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {p.invoices.slice(0, 12).map((i) => (
                  <TableRow key={i.id}>
                    <TableCell>{date(i.periodStart)}</TableCell>
                    <TableCell><Status s={i.status} /></TableCell>
                    <TableCell className="text-right tabular-nums">{usd(i.tax)}</TableCell>
                    <TableCell className="text-right tabular-nums">{usd(i.total)}</TableCell>
                    <TableCell className="text-right tabular-nums">{i.attemptCount}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Change plan</CardTitle>
            <CardDescription>Prorated to the second; preview before saving</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {sub &&
              p.plans.map((pl) => (
                <div key={pl.id} className="flex items-center gap-2">
                  <span className="w-16 font-medium">{pl.name}</span>
                  <span className="text-muted-foreground tabular-nums">{usd(pl.baseAmount)}/mo</span>
                  <div className="ml-auto flex gap-1">
                    {[1, 5, 10].map((seats) => (
                      <Button key={seats} size="sm" variant={sub.planId === pl.id && sub.seats === seats ? "default" : "outline"} onClick={() => ask(pl.id, seats)}>
                        {seats}
                      </Button>
                    ))}
                  </div>
                </div>
              ))}
            {preview && (
              <div className="rounded-md border bg-muted/40 p-3">
                <div className="mb-1 font-medium">
                  {preview.plan} x {preview.seats}: {preview.net >= 0 ? "charge" : "credit"} {usd(Math.abs(preview.net))} now
                </div>
                {preview.lines.map((l) => (
                  <div key={l.description} className="flex justify-between text-muted-foreground">
                    <span>{l.description}</span>
                    <span className="tabular-nums">{usd(l.amount)}</span>
                  </div>
                ))}
                {preview.lines.length === 0 && <div className="text-muted-foreground">No proration (trial, or same price).</div>}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

export default function App() {
  const [tab, setTab] = useState("overview");
  const [s, setS] = useState<Summary | null>(null);
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [status, setStatus] = useState("all");
  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [lines, setLines] = useState<{ id: string; lines: Line[] } | null>(null);

  const load = useCallback(async () => {
    setS(await api<Summary>("/metrics/summary"));
    setInvoices(await api<InvoiceRow[]>(`/invoices?limit=100${status === "all" ? "" : `&status=${status}`}`));
    setCustomers(await api<CustomerRow[]>("/customers?limit=200"));
  }, [status]);
  useEffect(() => {
    load();
  }, [load]);

  const showLines = async (id: string) => setLines({ id, lines: (await api<{ lines: Line[] }>(`/invoices/${id}`)).lines });

  return (
    <div className="min-h-screen bg-muted/40">
      <header className="border-b bg-background">
        <div className="mx-auto flex max-w-7xl items-center gap-3 px-6 py-3">
          <CircleDollarSign className="size-5" />
          <span className="font-semibold">Billing</span>
          <Tabs value={tab} onValueChange={(v) => { setTab(String(v)); setOpen(null); }} className="ml-6">
            <TabsList>
              <TabsTrigger value="overview">Revenue</TabsTrigger>
              <TabsTrigger value="invoices">Invoices</TabsTrigger>
              <TabsTrigger value="customers">Customers</TabsTrigger>
            </TabsList>
          </Tabs>
          <Button size="sm" variant="outline" className="ml-auto" onClick={load}>
            <RefreshCw className="size-4" /> Refresh
          </Button>
        </div>
      </header>
      <main className="mx-auto max-w-7xl space-y-6 px-6 py-6">
        {tab === "overview" && s && (
          <>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
              <Kpi label="MRR" value={usd(s.mrr)} sub="recurring fees, usage excluded" />
              <Kpi label="ARR" value={usdShort(s.arr)} />
              <Kpi label="Live subscriptions" value={String(s.activeSubscriptions)} />
              <Kpi label="Monthly churn" value={`${(s.monthlyChurn * 100).toFixed(1)}%`} sub="last 30 days" />
              <Kpi label="ARPU" value={usd(s.arpu)} />
              <Kpi label="LTV" value={s.ltv ? usdShort(s.ltv) : "-"} sub="ARPU / monthly churn" />
            </div>
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Monthly recurring revenue</CardTitle>
                <CardDescription>From daily snapshots of live subscriptions</CardDescription>
              </CardHeader>
              <CardContent>
                <MrrChart series={s.series} />
              </CardContent>
            </Card>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Kpi label="Collected, last 30 days" value={usd(s.collected30d)} />
              <Kpi label="Failed payments, last 30 days" value={String(s.failedPayments30d)} sub="retried by dunning" />
            </div>
          </>
        )}

        {tab === "invoices" && (
          <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
            <Card className="pb-0">
              <CardHeader className="flex flex-row items-center justify-between">
                <CardTitle className="text-base">Invoices</CardTitle>
                <Tabs value={status} onValueChange={(v) => setStatus(String(v))}>
                  <TabsList>
                    {["all", "paid", "open", "uncollectible"].map((x) => (
                      <TabsTrigger key={x} value={x}>{x}</TabsTrigger>
                    ))}
                  </TabsList>
                </Tabs>
              </CardHeader>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Period</TableHead>
                    <TableHead>Customer</TableHead>
                    <TableHead>Gateway</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                    <TableHead className="text-right">Tries</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {invoices.slice(0, 20).map(({ invoice: i, email, gateway }) => (
                    <TableRow key={i.id} className="cursor-pointer" onClick={() => showLines(i.id)}>
                      <TableCell>{date(i.periodStart)}</TableCell>
                      <TableCell className="max-w-48 truncate">{email}</TableCell>
                      <TableCell><Badge variant="outline">{gateway}</Badge></TableCell>
                      <TableCell><Status s={i.status} /></TableCell>
                      <TableCell className="text-right tabular-nums">{usd(i.total)}</TableCell>
                      <TableCell className="text-right tabular-nums">{i.attemptCount}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Lines</CardTitle>
                <CardDescription>Fee in advance, usage in arrears, prorations</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                {lines ? (
                  lines.lines.map((l) => (
                    <div key={l.description + l.amount} className="flex justify-between gap-3">
                      <span>
                        <span className="text-muted-foreground">{l.kind}</span> {l.description}
                        {l.kind === "usage" && <span className="text-muted-foreground"> ({l.quantity.toLocaleString()})</span>}
                      </span>
                      <span className={`tabular-nums ${l.amount < 0 ? "text-green-700" : ""}`}>{usd(l.amount)}</span>
                    </div>
                  ))
                ) : (
                  <p className="text-muted-foreground">Pick an invoice.</p>
                )}
              </CardContent>
            </Card>
          </div>
        )}

        {tab === "customers" &&
          (open ? (
            <PortalView id={open} onBack={() => setOpen(null)} />
          ) : (
            <Card className="pb-0">
              <CardHeader>
                <CardTitle className="text-base">Customers</CardTitle>
                <CardDescription>Open one for the customer portal view</CardDescription>
              </CardHeader>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Customer</TableHead>
                    <TableHead>Gateway</TableHead>
                    <TableHead>Plan</TableHead>
                    <TableHead className="text-right">Seats</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {customers.slice(0, 25).map((c) => (
                    <TableRow key={c.id} className="cursor-pointer" onClick={() => setOpen(c.id)}>
                      <TableCell>
                        <div className="font-medium">{c.name}</div>
                        <div className="text-xs text-muted-foreground">{c.email}</div>
                      </TableCell>
                      <TableCell className="flex items-center gap-1"><CreditCard className="size-3" /> {c.gateway}</TableCell>
                      <TableCell>{c.plan}</TableCell>
                      <TableCell className="text-right tabular-nums">{c.seats}</TableCell>
                      <TableCell>
                        {c.status === "past_due" ? (
                          <span className="flex items-center gap-1 text-amber-700"><AlertTriangle className="size-4" /> past due</span>
                        ) : c.status === "canceled" ? (
                          <span className="flex items-center gap-1 text-muted-foreground"><XCircle className="size-4" /> canceled</span>
                        ) : (
                          <span className="flex items-center gap-1 text-green-700"><CheckCircle2 className="size-4" /> {c.status}</span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Card>
          ))}
      </main>
    </div>
  );
}
