"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Image from "next/image";

type WorkspaceTab = "overview" | "properties" | "units" | "ledger" | "issues" | "reports" | "billing";
type JsonRecord = Record<string, unknown>;

interface WorkspaceProperty extends JsonRecord {
  id: string;
  property_name: string;
  location: string;
  property_code: string;
  rent_payment_instructions: string;
  caretaker_name: string | null;
  caretaker_phone: string | null;
}

interface WorkspaceUnit extends JsonRecord {
  id: string;
  manager_property_id: string;
  property_name: string;
  unit_label: string;
  unit_type: string;
  monthly_rent_kes: number;
  deposit_kes: number;
  default_garbage_fee_kes: number;
  water_rate_per_unit_kes: number;
  status: string;
  tenant_name: string | null;
  tenant_phone: string | null;
  move_in_date: string | null;
  listing_id: string | null;
  vacancy_flagged_by_caretaker: boolean;
}

interface WorkspaceLedger extends JsonRecord {
  id: string;
  unit_id: string;
  rent_due_kes: number;
  water_prev_reading: number;
  water_curr_reading: number;
  water_charge_kes: number;
  garbage_fee_kes: number;
  other_charges_kes: number;
  arrears_carried_forward_kes: number;
  total_due_kes: number;
  amount_paid_kes: number;
  balance_kes: number;
  mpesa_ref: string | null;
  notes: string | null;
}

interface WorkspaceIssue extends JsonRecord {
  id: string;
  unit_id: string;
  category: string;
  title: string;
  description: string;
  who_pays: string;
  repair_cost_kes: number;
  status: string;
  before_photo_url_signed?: string;
  after_photo_url_signed?: string;
}

interface PricingRule {
  rule_key: string;
  value: number;
  duration_days: number | null;
}

interface WorkspaceData {
  ok: boolean;
  month: string;
  access: {
    status: "free" | "active" | "grace" | "expired";
    canWrite: boolean;
    subscription: {
      tier: string;
      expires_at: string;
      grace_ends_at: string;
      max_properties: number | null;
      max_units: number;
    } | null;
    message: string | null;
  };
  properties: WorkspaceProperty[];
  units: WorkspaceUnit[];
  ledger: WorkspaceLedger[];
  issues: WorkspaceIssue[];
  summary: {
    unit_count: number;
    occupied_count: number;
    occupancy_percent: number;
    expected_rent_kes: number;
    collected_rent_kes: number;
    arrears_kes: number;
    open_issues: number;
  };
  error?: string;
}

const TABS: { id: WorkspaceTab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "properties", label: "Properties" },
  { id: "units", label: "Units & Tenants" },
  { id: "ledger", label: "Rent Ledger" },
  { id: "issues", label: "Maintenance" },
  { id: "reports", label: "Reports" },
  { id: "billing", label: "Billing & Access" },
];
const UNIT_TYPES = [
  "Bedsitter",
  "Single Room",
  "1-Bedroom",
  "2-Bedroom",
  "3-Bedroom",
  "Studio",
  "Commercial/Shop",
  "Other",
];
const ISSUE_CATEGORIES = [
  "Plumbing",
  "Electrical / Tokens",
  "Lock / Door",
  "Roof / Leak",
  "Paint / Walls",
  "Drainage / Toilet",
  "Water Supply",
  "Security",
  "Other",
];
const inputClass =
  "min-w-0 w-full rounded-xl border border-subtle bg-canvas px-3 py-2.5 text-sm text-ink outline-none focus:border-emerald-brand disabled:cursor-not-allowed disabled:opacity-60";
const panelClass = "min-w-0 rounded-2xl border border-subtle bg-card p-4 sm:p-5";
const buttonClass =
  "inline-flex min-h-10 items-center justify-center rounded-xl bg-emerald-brand px-4 py-2 text-sm font-bold text-white transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50";
const secondaryButtonClass =
  "inline-flex min-h-10 items-center justify-center rounded-xl border border-subtle bg-canvas px-4 py-2 text-sm font-semibold text-ink transition hover:border-emerald-brand disabled:cursor-not-allowed disabled:opacity-50";

function kes(value: unknown) {
  return `KES ${Number(value ?? 0).toLocaleString("en-KE")}`;
}

function monthInNairobi() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Nairobi",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date());
  return `${parts.find((part) => part.type === "year")?.value}-${parts.find((part) => part.type === "month")?.value}`;
}

function remainingDays(value: string) {
  return Math.max(0, Math.ceil((Date.parse(value) - Date.now()) / 86_400_000));
}

function phoneForWhatsApp(value: string | null | undefined) {
  const digits = (value ?? "").replace(/\D/g, "");
  if (/^0[17]\d{8}$/.test(digits)) return `254${digits.slice(1)}`;
  if (/^254[17]\d{8}$/.test(digits)) return digits;
  if (/^[17]\d{8}$/.test(digits)) return `254${digits}`;
  return null;
}

async function responseJson<T>(response: Response): Promise<T & { ok?: boolean; error?: string }> {
  const result = (await response.json()) as T & { ok?: boolean; error?: string };
  if (!response.ok || result.ok === false) {
    throw new Error(typeof result.error === "string" ? result.error : "Request failed.");
  }
  return result;
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="grid min-w-0 gap-1.5 text-xs font-semibold text-ink-secondary">
      {label}
      {children}
    </label>
  );
}

export function ManagerWorkspace({ children }: { children?: React.ReactNode }) {
  const [month, setMonth] = useState(monthInNairobi);
  const [data, setData] = useState<WorkspaceData | null>(null);
  const [rules, setRules] = useState<PricingRule[]>([]);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("overview");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [pricingError, setPricingError] = useState("");
  const [notice, setNotice] = useState("");
  const [checkoutTier, setCheckoutTier] = useState("lite");
  const [checkoutPhone, setCheckoutPhone] = useState("");
  const [checkoutPromo, setCheckoutPromo] = useState("");
  const [checkoutPending, setCheckoutPending] = useState(false);
  const [pendingBaselineExpiry, setPendingBaselineExpiry] = useState<string | null>(null);
  const [editingProperty, setEditingProperty] = useState<string | null>(null);
  const [propertyForm, setPropertyForm] = useState({
    propertyName: "",
    location: "",
    rentPaymentInstructions: "",
    caretakerName: "",
    caretakerPhone: "",
  });
  const [unitForm, setUnitForm] = useState({
    propertyId: "",
    unitLabel: "",
    unitType: UNIT_TYPES[0],
    monthlyRentKes: "",
    depositKes: "",
    garbageFeeKes: "0",
    waterRateKes: "0",
  });
  const [pinInputs, setPinInputs] = useState<Record<string, string>>({});
  const [ledgerInputs, setLedgerInputs] = useState<Record<string, { reading: string; paid: string; ref: string; notes: string }>>({});
  const [issueForm, setIssueForm] = useState({
    unitId: "",
    category: ISSUE_CATEGORIES[0],
    customCategory: "",
    title: "",
    description: "",
    whoPays: "shared",
    repairCostKes: "0",
    beforePhoto: null as File | null,
    afterPhoto: null as File | null,
  });
  const [taxRate, setTaxRate] = useState("");

  const loadWorkspace = useCallback(async (selectedMonth: string, initial = false) => {
    try {
      const response = await fetch(
        `/api/manager/workspace?month=${encodeURIComponent(selectedMonth)}`,
        { cache: "no-store" }
      );
      setError("");
      const result = await responseJson<WorkspaceData>(response);
      setData(result);
      setUnitForm((current) => ({
        ...current,
        propertyId: current.propertyId || result.properties[0]?.id || "",
      }));
      setIssueForm((current) => ({
        ...current,
        unitId: current.unitId || result.units[0]?.id || "",
      }));
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Workspace could not be loaded.");
    } finally {
      if (initial) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadWorkspace(month, true), 0);
    return () => window.clearTimeout(timer);
  }, [loadWorkspace, month]);

  useEffect(() => {
    let active = true;
    void fetch("/api/pricing", { cache: "no-store" })
      .then(responseJson<{ ok: boolean; rules: PricingRule[] }>)
      .then((result) => {
        if (active) setRules(result.rules);
      })
      .catch((pricingError: unknown) => {
        if (active) setPricingError(pricingError instanceof Error ? pricingError.message : "Plan prices could not be loaded.");
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!checkoutPending) return;
    const timer = window.setInterval(() => {
      void loadWorkspace(month).then(() => {
        setData((current) => {
          if (
            current?.access.subscription?.tier === checkoutTier &&
            current.access.status === "active" &&
            current.access.subscription.expires_at !== pendingBaselineExpiry
          ) {
            setCheckoutPending(false);
            setPendingBaselineExpiry(null);
            setNotice("Your Manager Workspace plan is active.");
          }
          return current;
        });
      });
    }, 5000);
    return () => window.clearInterval(timer);
  }, [checkoutPending, checkoutTier, loadWorkspace, month, pendingBaselineExpiry]);

  const writable = Boolean(data?.access.canWrite) && !busy;
  const paidWorkspace = data?.access.status !== "free";
  const propertyById = useMemo(
    () => new Map((data?.properties ?? []).map((property) => [property.id, property])),
    [data?.properties]
  );
  const unitById = useMemo(
    () => new Map((data?.units ?? []).map((unit) => [unit.id, unit])),
    [data?.units]
  );
  const priceByKey = useMemo(
    () => new Map(rules.map((rule) => [rule.rule_key, rule])),
    [rules]
  );
  const tierNames = ["lite", "portfolio", "agency"] as const;
  const tierLimits: Record<(typeof tierNames)[number], { properties: number | null; units: number }> = {
    lite: { properties: 3, units: 30 },
    portfolio: { properties: 10, units: 100 },
    agency: { properties: null, units: 250 },
  };

  async function postAction(action: string, fields: JsonRecord = {}) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/manager/workspace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...fields }),
      });
      const result = await responseJson<JsonRecord & { ok: boolean }>(response);
      setNotice("Changes saved.");
      await loadWorkspace(month);
      return result;
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : "The change could not be saved.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  function editProperty(property: WorkspaceProperty) {
    setEditingProperty(property.id);
    setPropertyForm({
      propertyName: property.property_name,
      location: property.location,
      rentPaymentInstructions: property.rent_payment_instructions,
      caretakerName: property.caretaker_name ?? "",
      caretakerPhone: property.caretaker_phone ?? "",
    });
    setActiveTab("properties");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function submitProperty(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = await postAction(
      editingProperty ? "update_property" : "create_property",
      {
        ...(editingProperty ? { propertyId: editingProperty } : {}),
        ...propertyForm,
      }
    );
    if (result) {
      setEditingProperty(null);
      setPropertyForm({
        propertyName: "",
        location: "",
        rentPaymentInstructions: "",
        caretakerName: "",
        caretakerPhone: "",
      });
    }
  }

  async function submitUnit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = await postAction("create_unit", unitForm);
    if (result) {
      setUnitForm((current) => ({
        ...current,
        unitLabel: "",
        monthlyRentKes: "",
        depositKes: "",
      }));
    }
  }

  function ledgerInput(row: WorkspaceLedger) {
    return ledgerInputs[row.id] ?? {
      reading: String(row.water_curr_reading ?? 0),
      paid: String(row.amount_paid_kes ?? 0),
      ref: row.mpesa_ref ?? "",
      notes: row.notes ?? "",
    };
  }

  async function updateLedger(event: React.FormEvent<HTMLFormElement>, row: WorkspaceLedger) {
    event.preventDefault();
    const fields = ledgerInput(row);
    const result = await postAction("update_ledger", {
      ledgerId: row.id,
      waterCurrentReading: Number(fields.reading),
      amountPaidKes: Number(fields.paid),
      mpesaRef: fields.ref,
      notes: fields.notes,
    });
    if (result) setLedgerInputs((current) => ({ ...current, [row.id]: fields }));
  }

  async function submitIssue(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!issueForm.unitId) {
      setError("Add a unit before reporting maintenance.");
      return;
    }
    const form = new FormData();
    const customCategory = issueForm.category === "Other" ? issueForm.customCategory.trim() : "";
    form.set("unitId", issueForm.unitId);
    form.set("category", customCategory || issueForm.category);
    form.set("title", issueForm.title);
    form.set("description", issueForm.description);
    form.set("whoPays", issueForm.whoPays);
    form.set("repairCostKes", issueForm.repairCostKes || "0");
    if (issueForm.beforePhoto) form.set("beforePhoto", issueForm.beforePhoto);
    if (issueForm.afterPhoto) form.set("afterPhoto", issueForm.afterPhoto);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/manager/workspace/issues", { method: "POST", body: form });
      await responseJson<JsonRecord & { ok: boolean }>(response);
      setIssueForm((current) => ({
        ...current,
        title: "",
        description: "",
        repairCostKes: "0",
        beforePhoto: null,
        afterPhoto: null,
      }));
      setNotice("Maintenance issue saved.");
      await loadWorkspace(month);
    } catch (issueError) {
      setError(issueError instanceof Error ? issueError.message : "Issue could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  async function submitSubscription(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const baselineExpiry = data?.access.subscription?.expires_at ?? null;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/mpesa/stkpush", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          checkoutType: "manager_subscription",
          tier: checkoutTier,
          phoneNumber: checkoutPhone,
          promoCode: checkoutPromo.trim() || null,
        }),
      });
      const result = await responseJson<JsonRecord & {
        ok: boolean;
        alreadyHasPass?: boolean;
        subscriptionActivated?: boolean;
        customerMessage?: string;
      }>(response);
      if (result.subscriptionActivated) {
        setNotice("Your Manager Workspace plan is active.");
        await loadWorkspace(month);
      } else if (result.customerMessage) {
        setPendingBaselineExpiry(baselineExpiry);
        setCheckoutPending(true);
        setNotice(result.customerMessage);
      } else if (result.alreadyHasPass) {
        setNotice("Your account is already active.");
      } else {
        setNotice("Payment request submitted. Approve the M-Pesa prompt, then refresh workspace status.");
      }
    } catch (checkoutError) {
      setError(checkoutError instanceof Error ? checkoutError.message : "Plan checkout could not be started.");
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <section className="mx-auto w-full max-w-7xl px-3 py-6 sm:px-6">
        <p className="rounded-2xl border border-subtle bg-card p-5 text-sm text-ink-secondary">Loading Manager Workspace…</p>
      </section>
    );
  }

  const status = data?.access.status ?? "free";
  const subscription = data?.access.subscription;
  const daysLeft = subscription ? remainingDays(subscription.expires_at) : 0;

  return (
    <section className="mx-auto w-full max-w-7xl min-w-0 px-3 py-5 sm:px-6 sm:py-8">
      <header className={`${panelClass} mb-4 flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between`}>
        <div className="min-w-0">
          <p className="text-[10px] font-black uppercase tracking-[0.18em] text-emerald-brand">PropertyAccess Manager</p>
          <h1 className="mt-1 text-xl font-black text-ink sm:text-2xl">Manager Workspace</h1>
          <p className="mt-1 text-xs text-ink-secondary">Portfolio, rent collection, maintenance, and caretaker access.</p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className={`rounded-full px-3 py-1.5 text-xs font-bold ${status === "active" ? "bg-emerald-500/15 text-emerald-500" : status === "grace" ? "bg-amber-500/15 text-amber-500" : "bg-red-500/15 text-red-500"}`}>
            {status === "active" ? `${subscription?.tier.toUpperCase()} · ${daysLeft} days left` : status === "grace" ? "READ-ONLY GRACE" : status === "expired" ? "PLAN EXPIRED" : "NO ACTIVE PLAN"}
          </span>
          <button type="button" className={secondaryButtonClass} onClick={() => void loadWorkspace(month)}>Refresh</button>
        </div>
      </header>

      {status !== "active" && (
        <div className={`mb-4 rounded-2xl border p-4 text-sm ${status === "grace" ? "border-amber-500/40 bg-amber-500/10 text-amber-200" : "border-red-500/40 bg-red-500/10 text-red-200"}`}>
          <strong className="block">{status === "grace" ? "14-day read-only grace period" : status === "expired" ? "Renew to restore workspace changes" : "A paid plan is required for Manager Workspace tools"}</strong>
          <span className="mt-1 block text-xs">{data?.access.message ?? "Choose a plan below to manage properties and units."} Grace accounts can read records and export the rent ledger; edits and caretaker access changes require an active subscription.</span>
        </div>
      )}

      {error && <div role="alert" className="mb-4 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300">{error}</div>}
      {notice && <div role="status" className="mb-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200">{notice}</div>}

      <nav aria-label="Manager workspace sections" className="-mx-3 mb-4 overflow-x-auto overscroll-x-contain px-3 scrollbar-thin sm:mx-0 sm:px-0">
        <div className="flex w-max min-w-full gap-2 pb-2 sm:min-w-0">
          {TABS.filter((tab) => paidWorkspace || tab.id === "overview" || tab.id === "billing").map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`min-h-10 shrink-0 rounded-xl px-3 text-xs font-bold transition ${activeTab === tab.id ? "bg-emerald-brand text-white" : "border border-subtle bg-card text-ink-secondary hover:text-ink"}`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </nav>

      {activeTab === "overview" && (
        <div className="grid min-w-0 gap-4 lg:grid-cols-[1.4fr_1fr]">
          <div className={panelClass}>
            <h2 className="text-base font-black text-ink">Portfolio snapshot</h2>
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              {[
                ["Properties", data?.properties.length ?? 0],
                ["Units", data?.summary.unit_count ?? 0],
                ["Occupancy", `${data?.summary.occupancy_percent ?? 0}%`],
                ["Open repairs", data?.summary.open_issues ?? 0],
                ["Expected", kes(data?.summary.expected_rent_kes)],
                ["Collected", kes(data?.summary.collected_rent_kes)],
                ["Arrears", kes(data?.summary.arrears_kes)],
                ["Occupied", data?.summary.occupied_count ?? 0],
              ].map(([label, value]) => (
                <div key={String(label)} className="min-w-0 rounded-xl bg-canvas p-3">
                  <p className="text-[10px] font-bold uppercase tracking-wide text-ink-secondary">{label}</p>
                  <p className="mt-1 wrap-break-word text-sm font-black text-ink">{value}</p>
                </div>
              ))}
            </div>
          </div>
          <div className={`${panelClass} flex flex-col gap-3`}>
            <h2 className="text-base font-black text-ink">Quick actions</h2>
            <p className="text-xs leading-5 text-ink-secondary">Keep the portfolio and monthly charges in sync. Payment details are instructions you provide to tenants; this workspace does not hold or route their rent.</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={buttonClass} onClick={() => setActiveTab("properties")}>Add property</button>
              <button type="button" className={secondaryButtonClass} onClick={() => setActiveTab("units")}>Add unit</button>
              <button type="button" className={secondaryButtonClass} onClick={() => setActiveTab("ledger")}>Open rent ledger</button>
              <button type="button" className={secondaryButtonClass} onClick={() => setActiveTab("billing")}>Plans & billing</button>
              <a className={secondaryButtonClass} href="/caretaker">Caretaker sign-in</a>
            </div>
            <p className="mt-auto rounded-xl border border-subtle p-3 text-xs text-ink-secondary">Caretakers use the property code and PIN you set below at <strong>/caretaker</strong>. They cannot see rent, tenant, or payment information.</p>
          </div>
        </div>
      )}

      {activeTab === "properties" && (
        <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
          <form onSubmit={submitProperty} className={`${panelClass} grid content-start gap-3`}>
            <div>
              <h2 className="text-base font-black text-ink">{editingProperty ? "Edit property" : "Add property"}</h2>
              <p className="mt-1 text-xs text-ink-secondary">Location should be entered as county, neighborhood for listing publication.</p>
            </div>
            <Field label="Property name"><input className={inputClass} required maxLength={120} value={propertyForm.propertyName} disabled={!writable} onChange={(event) => setPropertyForm({ ...propertyForm, propertyName: event.target.value })} /></Field>
            <Field label="County, neighborhood"><input className={inputClass} required maxLength={160} placeholder="Nairobi, Westlands" value={propertyForm.location} disabled={!writable} onChange={(event) => setPropertyForm({ ...propertyForm, location: event.target.value })} /></Field>
            <Field label="Landlord rent payment instructions"><textarea className={inputClass} required rows={3} maxLength={1000} placeholder="e.g. Pay to the landlord&apos;s M-Pesa number or bank details" value={propertyForm.rentPaymentInstructions} disabled={!writable} onChange={(event) => setPropertyForm({ ...propertyForm, rentPaymentInstructions: event.target.value })} /></Field>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <Field label="Caretaker name (optional)"><input className={inputClass} maxLength={100} value={propertyForm.caretakerName} disabled={!writable} onChange={(event) => setPropertyForm({ ...propertyForm, caretakerName: event.target.value })} /></Field>
              <Field label="Caretaker phone (optional)"><input className={inputClass} maxLength={30} inputMode="tel" value={propertyForm.caretakerPhone} disabled={!writable} onChange={(event) => setPropertyForm({ ...propertyForm, caretakerPhone: event.target.value })} /></Field>
            </div>
            <div className="flex flex-wrap gap-2">
              <button className={buttonClass} disabled={!writable || busy}>{editingProperty ? "Save property" : "Create property"}</button>
              {editingProperty && <button type="button" className={secondaryButtonClass} onClick={() => { setEditingProperty(null); setPropertyForm({ propertyName: "", location: "", rentPaymentInstructions: "", caretakerName: "", caretakerPhone: "" }); }}>Cancel</button>}
            </div>
          </form>
          <div className="grid min-w-0 content-start gap-3">
            {data?.properties.length === 0 && <div className={panelClass}><h2 className="font-bold text-ink">No properties yet</h2><p className="mt-1 text-xs text-ink-secondary">Create a property to start adding units.</p></div>}
            {data?.properties.map((property) => (
              <article key={property.id} className={`${panelClass} min-w-0`}>
                <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0"><h3 className="wrap-break-word font-black text-ink">{property.property_name}</h3><p className="mt-1 wrap-break-word text-xs text-ink-secondary">{property.location}</p><p className="mt-2 text-[10px] font-bold uppercase tracking-wide text-emerald-brand">Caretaker code: {property.property_code}</p></div>
                  <button type="button" className={secondaryButtonClass} disabled={!writable} onClick={() => editProperty(property)}>Edit</button>
                </div>
                <p className="mt-3 wrap-break-word rounded-xl bg-canvas p-3 text-xs text-ink-secondary">{property.rent_payment_instructions}</p>
                <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_auto]">
                  <Field label="Set 4–6 digit caretaker PIN"><input className={inputClass} type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} value={pinInputs[property.id] ?? ""} disabled={!writable} onChange={(event) => setPinInputs({ ...pinInputs, [property.id]: event.target.value.replace(/\D/g, "").slice(0, 6) })} /></Field>
                  <div className="flex flex-wrap items-end gap-2">
                    <button type="button" className={secondaryButtonClass} disabled={!writable || busy || !(pinInputs[property.id] ?? "").match(/^\d{4,6}$/)} onClick={async () => { const result = await postAction("set_caretaker_pin", { propertyId: property.id, pin: pinInputs[property.id] }); if (result) setPinInputs({ ...pinInputs, [property.id]: "" }); }}>Save PIN</button>
                    <button type="button" className={secondaryButtonClass} disabled={!writable || busy} onClick={() => void postAction("revoke_caretaker_pin", { propertyId: property.id })}>Revoke</button>
                  </div>
                </div>
                <p className="mt-2 text-[10px] text-ink-secondary">Share the property code and PIN with the caretaker. Never use a landlord or tenant payment PIN.</p>
              </article>
            ))}
          </div>
        </div>
      )}

      {activeTab === "units" && (
        <div className="grid min-w-0 gap-4">
          <form onSubmit={submitUnit} className={`${panelClass} grid min-w-0 gap-3 md:grid-cols-4`}>
            <div className="md:col-span-4"><h2 className="text-base font-black text-ink">Add a unit</h2><p className="mt-1 text-xs text-ink-secondary">Plan capacity: {subscription?.max_properties === null ? "Unlimited" : subscription?.max_properties ?? "—"} properties · {subscription?.max_units ?? "—"} units.</p></div>
            <Field label="Property"><select className={inputClass} required value={unitForm.propertyId} disabled={!writable || !data?.properties.length} onChange={(event) => setUnitForm({ ...unitForm, propertyId: event.target.value })}><option value="">Select property</option>{data?.properties.map((property) => <option key={property.id} value={property.id}>{property.property_name}</option>)}</select></Field>
            <Field label="Unit label"><input className={inputClass} required maxLength={50} placeholder="A-01" value={unitForm.unitLabel} disabled={!writable} onChange={(event) => setUnitForm({ ...unitForm, unitLabel: event.target.value })} /></Field>
            <Field label="Unit type"><select className={inputClass} value={unitForm.unitType} disabled={!writable} onChange={(event) => setUnitForm({ ...unitForm, unitType: event.target.value })}>{UNIT_TYPES.map((type) => <option key={type}>{type}</option>)}</select></Field>
            <Field label="Monthly rent (KES)"><input className={inputClass} required min="0" step="1" type="number" value={unitForm.monthlyRentKes} disabled={!writable} onChange={(event) => setUnitForm({ ...unitForm, monthlyRentKes: event.target.value })} /></Field>
            <Field label="Deposit (KES)"><input className={inputClass} min="0" step="1" type="number" value={unitForm.depositKes} disabled={!writable} onChange={(event) => setUnitForm({ ...unitForm, depositKes: event.target.value })} /></Field>
            <Field label="Garbage fee / month (KES)"><input className={inputClass} min="0" step="1" type="number" value={unitForm.garbageFeeKes} disabled={!writable} onChange={(event) => setUnitForm({ ...unitForm, garbageFeeKes: event.target.value })} /></Field>
            <Field label="Water rate / unit (KES)"><input className={inputClass} min="0" step="1" type="number" value={unitForm.waterRateKes} disabled={!writable} onChange={(event) => setUnitForm({ ...unitForm, waterRateKes: event.target.value })} /></Field>
            <div className="flex items-end"><button className={buttonClass} disabled={!writable || busy || !data?.properties.length}>Add unit</button></div>
          </form>
          {data?.units.length === 0 && <div className={panelClass}><h2 className="font-bold text-ink">No units yet</h2><p className="mt-1 text-xs text-ink-secondary">Add a unit after creating a property.</p></div>}
          <div className="grid min-w-0 gap-3 md:grid-cols-2">
            {data?.units.map((unit) => (
              <article key={unit.id} className={`${panelClass} min-w-0`}>
                <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0"><h3 className="wrap-break-word font-black text-ink">{unit.unit_label} · {unit.unit_type}</h3><p className="text-xs text-ink-secondary">{unit.property_name}</p></div>
                  <span className="rounded-full bg-canvas px-2.5 py-1 text-[10px] font-bold uppercase text-ink-secondary">{unit.status}</span>
                </div>
                {unit.vacancy_flagged_by_caretaker && <p className="mt-2 rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-300">Caretaker flagged this unit as vacant.</p>}
                <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                  <p className="rounded-lg bg-canvas p-2">Rent <strong className="block text-ink">{kes(unit.monthly_rent_kes)}</strong></p>
                  <p className="rounded-lg bg-canvas p-2">Deposit <strong className="block text-ink">{kes(unit.deposit_kes)}</strong></p>
                </div>
                <form className="mt-3 grid gap-2 sm:grid-cols-2" onSubmit={(event) => { event.preventDefault(); void postAction("update_unit", { unitId: unit.id, tenantName: (event.currentTarget.elements.namedItem("tenantName") as HTMLInputElement).value, tenantPhone: (event.currentTarget.elements.namedItem("tenantPhone") as HTMLInputElement).value, moveInDate: (event.currentTarget.elements.namedItem("moveInDate") as HTMLInputElement).value || null }); }}>
                  <Field label="Tenant name"><input name="tenantName" className={inputClass} defaultValue={unit.tenant_name ?? ""} disabled={!writable} /></Field>
                  <Field label="Tenant phone"><input name="tenantPhone" className={inputClass} defaultValue={unit.tenant_phone ?? ""} inputMode="tel" disabled={!writable} /></Field>
                  <Field label="Move-in date"><input name="moveInDate" className={inputClass} type="date" defaultValue={unit.move_in_date ?? ""} disabled={!writable} /></Field>
                  <Field label="Unit occupancy"><select className={inputClass} value={unit.status} disabled={!writable} onChange={(event) => void postAction("update_unit", { unitId: unit.id, status: event.target.value })}><option value="vacant">Vacant</option><option value="occupied">Occupied</option><option value="notice">Notice given</option></select></Field>
                  <button className={`${secondaryButtonClass} sm:col-span-2`} disabled={!writable || busy}>Save tenant details</button>
                </form>
                <div className="mt-2 flex flex-wrap gap-2">
                  {!unit.listing_id || unit.status !== "vacant" ? <button type="button" className={secondaryButtonClass} disabled={!writable || unit.status !== "vacant" || busy} onClick={() => void postAction("publish_unit", { unitId: unit.id })}>Publish vacant unit</button> : <button type="button" className={secondaryButtonClass} disabled={!writable || busy} onClick={() => void postAction("unpublish_unit", { unitId: unit.id })}>Pause listing</button>}
                </div>
              </article>
            ))}
          </div>
        </div>
      )}

      {activeTab === "ledger" && (
        <div className="grid min-w-0 gap-4">
          <div className={`${panelClass} flex min-w-0 flex-wrap items-end justify-between gap-3`}>
            <div className="flex min-w-0 flex-wrap items-end gap-3">
              <Field label="Billing month"><input className={inputClass} type="month" value={month} onChange={(event) => setMonth(event.target.value)} /></Field>
              <div><p className="text-[10px] font-bold uppercase text-ink-secondary">Total collected</p><p className="mt-1 font-black text-ink">{kes(data?.summary.collected_rent_kes)}</p></div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={secondaryButtonClass} disabled={!writable || busy} onClick={() => void postAction("roll_forward", { month })}>Create month ledger</button>
              <a className={secondaryButtonClass} href={`/api/manager/workspace?format=csv&month=${encodeURIComponent(month)}`}>Download CSV</a>
            </div>
          </div>
          {data?.ledger.length === 0 && <div className={panelClass}><h2 className="font-bold text-ink">No ledger rows for {month}</h2><p className="mt-1 text-xs text-ink-secondary">Create the monthly ledger to carry forward previous balances and add this month&apos;s rent and fees.</p></div>}
          <div className="grid min-w-0 gap-3">
            {data?.ledger.map((row) => {
              const unit = unitById.get(row.unit_id);
              const property = unit ? propertyById.get(unit.manager_property_id) : null;
              const values = ledgerInput(row);
              const message = `Hello${unit?.tenant_name ? ` ${unit.tenant_name}` : ""}, here is your ${month} rent statement for ${property?.property_name ?? unit?.property_name ?? "the property"}${unit ? `, unit ${unit.unit_label}` : ""}:\nRent: KES ${Number(row.rent_due_kes).toLocaleString("en-KE")}\nWater: KES ${Number(row.water_charge_kes).toLocaleString("en-KE")}\nGarbage: KES ${Number(row.garbage_fee_kes).toLocaleString("en-KE")}\nOther charges: KES ${Number(row.other_charges_kes).toLocaleString("en-KE")}\nPrevious balance: KES ${Number(row.arrears_carried_forward_kes).toLocaleString("en-KE")}\nTotal due: KES ${Number(row.total_due_kes).toLocaleString("en-KE")}\nPaid: KES ${Number(row.amount_paid_kes).toLocaleString("en-KE")}\nBalance: KES ${Number(row.balance_kes).toLocaleString("en-KE")}\nPayment instructions: ${property?.rent_payment_instructions ?? ""}`;
              const whatsappNumber = phoneForWhatsApp(unit?.tenant_phone);
              return (
                <article key={row.id} className={`${panelClass} min-w-0`}>
                  <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0"><h3 className="wrap-break-word font-black text-ink">{unit?.property_name} · {unit?.unit_label} {unit?.tenant_name ? `· ${unit.tenant_name}` : ""}</h3><p className="mt-1 text-xs text-ink-secondary">Due {kes(row.total_due_kes)} · Paid {kes(row.amount_paid_kes)} · Balance <strong className="text-amber-400">{kes(row.balance_kes)}</strong></p></div>
                    {whatsappNumber && <a className={secondaryButtonClass} target="_blank" rel="noreferrer" href={`https://wa.me/${whatsappNumber}?text=${encodeURIComponent(message)}`}>WhatsApp reminder</a>}
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2 text-[11px] text-ink-secondary sm:grid-cols-4"><span>Rent {kes(row.rent_due_kes)}</span><span>Water {kes(row.water_charge_kes)}</span><span>Garbage {kes(row.garbage_fee_kes)}</span><span>Prior arrears {kes(row.arrears_carried_forward_kes)}</span></div>
                  <form className="mt-3 grid min-w-0 gap-2 sm:grid-cols-2 lg:grid-cols-4" onSubmit={(event) => void updateLedger(event, row)}>
                    <Field label="Current water reading"><input className={inputClass} type="number" min={row.water_prev_reading} step="any" value={values.reading} disabled={!writable} onChange={(event) => setLedgerInputs({ ...ledgerInputs, [row.id]: { ...values, reading: event.target.value } })} /></Field>
                    <Field label="Amount paid (KES)"><input className={inputClass} type="number" min="0" step="1" value={values.paid} disabled={!writable} onChange={(event) => setLedgerInputs({ ...ledgerInputs, [row.id]: { ...values, paid: event.target.value } })} /></Field>
                    <Field label="M-Pesa reference"><input className={inputClass} maxLength={32} value={values.ref} disabled={!writable} onChange={(event) => setLedgerInputs({ ...ledgerInputs, [row.id]: { ...values, ref: event.target.value } })} /></Field>
                    <Field label="Notes"><input className={inputClass} maxLength={300} value={values.notes} disabled={!writable} onChange={(event) => setLedgerInputs({ ...ledgerInputs, [row.id]: { ...values, notes: event.target.value } })} /></Field>
                    <button className={`${buttonClass} sm:col-span-2 lg:col-span-4`} disabled={!writable || busy}>Save reading & payment</button>
                  </form>
                </article>
              );
            })}
          </div>
        </div>
      )}

      {activeTab === "issues" && (
        <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
          <form onSubmit={submitIssue} className={`${panelClass} grid content-start gap-3`}>
            <div><h2 className="text-base font-black text-ink">Log maintenance</h2><p className="mt-1 text-xs text-ink-secondary">Upload before/after photos (JPEG, PNG, WebP, or AVIF; up to 5 MB each).</p></div>
            <Field label="Unit"><select className={inputClass} required value={issueForm.unitId} disabled={!writable} onChange={(event) => setIssueForm({ ...issueForm, unitId: event.target.value })}><option value="">Select a unit</option>{data?.units.map((unit) => <option key={unit.id} value={unit.id}>{unit.property_name} · {unit.unit_label}</option>)}</select></Field>
            <Field label="Issue category"><select className={inputClass} value={issueForm.category} disabled={!writable} onChange={(event) => setIssueForm({ ...issueForm, category: event.target.value })}>{ISSUE_CATEGORIES.map((category) => <option key={category}>{category}</option>)}</select></Field>
            {issueForm.category === "Other" && <Field label="Custom category"><input className={inputClass} maxLength={60} value={issueForm.customCategory} disabled={!writable} onChange={(event) => setIssueForm({ ...issueForm, customCategory: event.target.value })} /></Field>}
            <Field label="Issue title"><input className={inputClass} required maxLength={120} value={issueForm.title} disabled={!writable} onChange={(event) => setIssueForm({ ...issueForm, title: event.target.value })} /></Field>
            <Field label="Description"><textarea className={inputClass} required rows={3} maxLength={2000} value={issueForm.description} disabled={!writable} onChange={(event) => setIssueForm({ ...issueForm, description: event.target.value })} /></Field>
            <div className="grid gap-3 sm:grid-cols-2"><Field label="Who pays"><select className={inputClass} value={issueForm.whoPays} disabled={!writable} onChange={(event) => setIssueForm({ ...issueForm, whoPays: event.target.value })}><option value="landlord">Landlord</option><option value="tenant">Tenant</option><option value="shared">Shared</option></select></Field><Field label="Repair cost (KES)"><input className={inputClass} type="number" min="0" step="1" value={issueForm.repairCostKes} disabled={!writable} onChange={(event) => setIssueForm({ ...issueForm, repairCostKes: event.target.value })} /></Field></div>
            <div className="grid gap-3 sm:grid-cols-2"><Field label="Before photo"><input className={inputClass} type="file" accept="image/jpeg,image/png,image/webp,image/avif" disabled={!writable} onChange={(event) => setIssueForm({ ...issueForm, beforePhoto: event.target.files?.[0] ?? null })} /></Field><Field label="After photo"><input className={inputClass} type="file" accept="image/jpeg,image/png,image/webp,image/avif" disabled={!writable} onChange={(event) => setIssueForm({ ...issueForm, afterPhoto: event.target.files?.[0] ?? null })} /></Field></div>
            <button className={buttonClass} disabled={!writable || busy || !data?.units.length}>Save issue</button>
          </form>
          <div className="grid min-w-0 content-start gap-3">
            {data?.issues.length === 0 && <div className={panelClass}><h2 className="font-bold text-ink">No maintenance issues</h2><p className="mt-1 text-xs text-ink-secondary">New manager and caretaker reports appear here.</p></div>}
            {data?.issues.map((issue) => {
              const unit = unitById.get(issue.unit_id);
              return (
                <article key={issue.id} className={`${panelClass} min-w-0`}>
                  <div className="flex flex-wrap items-start justify-between gap-2"><div className="min-w-0"><h3 className="wrap-break-word font-black text-ink">{issue.title}</h3><p className="mt-1 text-xs text-ink-secondary">{unit?.property_name} · {unit?.unit_label} · {issue.category}</p></div><span className="rounded-full bg-canvas px-2.5 py-1 text-[10px] font-bold uppercase text-ink-secondary">{issue.status}</span></div>
                  <p className="mt-2 wrap-break-word text-xs leading-5 text-ink-secondary">{issue.description}</p>
                  <div className="mt-3 grid grid-cols-2 gap-2">{issue.before_photo_url_signed && <a href={issue.before_photo_url_signed} target="_blank" rel="noreferrer"><Image unoptimized width={640} height={360} className="max-h-44 w-full rounded-xl object-cover" src={issue.before_photo_url_signed} alt="Before maintenance work" /></a>}{issue.after_photo_url_signed && <a href={issue.after_photo_url_signed} target="_blank" rel="noreferrer"><Image unoptimized width={640} height={360} className="max-h-44 w-full rounded-xl object-cover" src={issue.after_photo_url_signed} alt="After maintenance work" /></a>}</div>
                  <div className="mt-3 grid min-w-0 gap-2 sm:grid-cols-[1fr_1fr_auto]">
                    <Field label="Status"><select className={inputClass} value={issue.status} disabled={!writable} onChange={(event) => void postAction("update_issue", { issueId: issue.id, status: event.target.value, whoPays: issue.who_pays, repairCostKes: Number(issue.repair_cost_kes) })}><option value="open">Open</option><option value="in_progress">In progress</option><option value="resolved">Resolved</option></select></Field>
                    <Field label="Who pays"><select className={inputClass} value={issue.who_pays} disabled={!writable} onChange={(event) => void postAction("update_issue", { issueId: issue.id, status: issue.status, whoPays: event.target.value, repairCostKes: Number(issue.repair_cost_kes) })}><option value="landlord">Landlord</option><option value="tenant">Tenant</option><option value="shared">Shared</option></select></Field>
                    <Field label="Repair cost (KES)"><input className={inputClass} type="number" min="0" step="1" defaultValue={issue.repair_cost_kes} disabled={!writable} onBlur={(event) => { const value = Number(event.currentTarget.value); if (Number.isSafeInteger(value) && value >= 0 && value !== Number(issue.repair_cost_kes)) void postAction("update_issue", { issueId: issue.id, status: issue.status, whoPays: issue.who_pays, repairCostKes: value }); }} /></Field>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      )}

      {activeTab === "reports" && (
        <div className="grid min-w-0 gap-4">
          <div className={panelClass}>
            <div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="text-base font-black text-ink">Occupancy & collections</h2><p className="mt-1 text-xs text-ink-secondary">Planning estimate only, not tax advice. Confirm applicable rates and obligations with KRA or a qualified adviser.</p></div><div className="flex flex-wrap gap-3"><Field label="Month"><input className={inputClass} type="month" value={month} onChange={(event) => setMonth(event.target.value)} /></Field><Field label="Your estimated tax rate (%)"><input className={inputClass} type="number" min="0" max="100" step="0.01" value={taxRate} onChange={(event) => setTaxRate(event.target.value)} placeholder="Enter rate" /></Field></div></div>
            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <div className="rounded-xl bg-canvas p-4"><p className="text-xs text-ink-secondary">Occupancy</p><p className="mt-1 text-xl font-black text-ink">{data?.summary.occupancy_percent ?? 0}%</p><p className="text-[10px] text-ink-secondary">{data?.summary.occupied_count ?? 0} / {data?.summary.unit_count ?? 0} occupied</p></div>
              <div className="rounded-xl bg-canvas p-4"><p className="text-xs text-ink-secondary">Collected this month</p><p className="mt-1 text-xl font-black text-ink">{kes(data?.summary.collected_rent_kes)}</p></div>
              <div className="rounded-xl bg-canvas p-4"><p className="text-xs text-ink-secondary">Outstanding balance</p><p className="mt-1 text-xl font-black text-amber-400">{kes(data?.summary.arrears_kes)}</p></div>
              <div className="rounded-xl bg-canvas p-4"><p className="text-xs text-ink-secondary">Estimated tax{taxRate ? ` @ ${taxRate}%` : ""}</p><p className="mt-1 text-xl font-black text-ink">{taxRate && Number(taxRate) >= 0 && Number(taxRate) <= 100 ? kes(Math.round((data?.summary.collected_rent_kes ?? 0) * Number(taxRate) / 100)) : "Set a rate"}</p><p className="text-[10px] text-ink-secondary">Approximation on recorded collections</p></div>
            </div>
          </div>
          <div className={panelClass}><h3 className="font-bold text-ink">Download records</h3><p className="mt-1 text-xs text-ink-secondary">Export the selected month&apos;s unit-by-unit charges, receipts entered, and balances.</p><div className="mt-3"><a className={buttonClass} href={`/api/manager/workspace?format=csv&month=${encodeURIComponent(month)}`}>Export monthly ledger CSV</a></div></div>
        </div>
      )}

      {activeTab === "billing" && (
        <div className="grid min-w-0 gap-4">
          <div className={`${panelClass} grid min-w-0 gap-4 md:grid-cols-[1fr_auto] md:items-center`}>
            <div><h2 className="text-base font-black text-ink">Workspace access</h2><p className="mt-1 text-xs text-ink-secondary">{status === "active" && subscription ? `Your ${subscription.tier} subscription is active through ${new Date(subscription.expires_at).toLocaleDateString("en-KE")}.` : status === "grace" && subscription ? `Read-only grace ends ${new Date(subscription.grace_ends_at).toLocaleDateString("en-KE")}.` : "Choose a plan to activate manager tools. Existing property data is retained."}</p></div>
            <button type="button" className={secondaryButtonClass} onClick={() => void loadWorkspace(month)}>Refresh access</button>
          </div>
          <form onSubmit={submitSubscription} className={`${panelClass} grid min-w-0 gap-4`}>
            <div><h2 className="text-base font-black text-ink">Monthly plans</h2><p className="mt-1 text-xs text-ink-secondary">Checkout prices come from live platform pricing rules. A paid prompt is sent to your M-Pesa phone.</p></div>
            {pricingError && <p role="alert" className="rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">Plan prices could not be loaded: {pricingError}</p>}
            <div className="grid min-w-0 gap-3 md:grid-cols-3">
              {tierNames.map((tier) => {
                const rule = priceByKey.get(`manager_${tier}_monthly`);
                const limits = tierLimits[tier];
                return (
                  <button key={tier} type="button" onClick={() => setCheckoutTier(tier)} className={`min-w-0 rounded-2xl border p-4 text-left ${checkoutTier === tier ? "border-emerald-brand bg-emerald-500/5" : "border-subtle bg-canvas"}`}>
                    <span className="text-[10px] font-black uppercase tracking-widest text-emerald-brand">{tier}</span>
                    <span className="mt-2 block text-xl font-black text-ink">{rule ? kes(rule.value) : "Price unavailable"}<small className="text-xs font-semibold text-ink-secondary"> / month</small></span>
                    <span className="mt-2 block text-xs text-ink-secondary">{limits.properties === null ? "Unlimited" : `Up to ${limits.properties}`} properties · {limits.units.toLocaleString("en-KE")} units</span>
                    <span className="mt-1 block text-[10px] text-ink-secondary">30-day access</span>
                  </button>
                );
              })}
            </div>
            <div className="grid min-w-0 gap-3 sm:grid-cols-3">
              <Field label="M-Pesa phone number"><input className={inputClass} required inputMode="tel" placeholder="0711 431 522" value={checkoutPhone} onChange={(event) => setCheckoutPhone(event.target.value)} /></Field>
              <Field label="Promo code (optional)"><input className={inputClass} autoCapitalize="characters" maxLength={40} value={checkoutPromo} onChange={(event) => setCheckoutPromo(event.target.value)} /></Field>
              <div className="flex items-end"><button className={buttonClass} disabled={busy || !priceByKey.has(`manager_${checkoutTier}_monthly`)}>{busy ? "Starting…" : "Subscribe / renew"}</button></div>
            </div>
            {checkoutPending && <p className="text-xs text-amber-300">Waiting for the M-Pesa callback. This page checks access status periodically; you can also refresh manually.</p>}
            <p className="text-[10px] leading-5 text-ink-secondary">Renewal is not automatic. Your listing data remains yours if access expires. The 14-day grace period is read-only; edits, publishing, and caretaker access require an active plan.</p>
          </form>
        </div>
      )}

      {paidWorkspace && children}
    </section>
  );
}
