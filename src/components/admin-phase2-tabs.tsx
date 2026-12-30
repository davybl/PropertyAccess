"use client";

import { useEffect, useState } from "react";

export type Phase2AdminTab =
  | "pricing"
  | "promos"
  | "users"
  | "captures"
  | "audit";

interface Props {
  tab: Phase2AdminTab;
}

interface PricingRule {
  id: string;
  rule_key: string;
  rule_type: "fixed_kes" | "percentage";
  value: number;
  duration_days: number | null;
  target_partner_id: string | null;
  effective_from: string;
  effective_until: string | null;
  is_active: boolean;
}

interface Promo {
  id: string;
  code: string;
  discount_type: string;
  discount_value: number;
  applies_to: string;
  target_category: string | null;
  target_user_id: string | null;
  min_amount_kes: number;
  used_count: number;
  max_total_uses: number | null;
  max_uses_per_user: number;
  first_time_only: boolean;
  starts_at: string;
  expires_at: string | null;
  redemption_count: number;
  total_discount_kes: number;
  is_active: boolean;
}

interface AdminUser {
  id: string;
  full_name: string;
  phone_number: string | null;
  role: string;
  strikes: number;
  is_suspended: boolean;
  suspension_reason: string | null;
}

interface Capture {
  id: string;
  title: string;
  category: string;
  county: string;
  neighborhood: string;
  concierge_window: string | null;
  capture_status: string;
}

interface AuditLog {
  id: string;
  created_at: string;
  actor_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  reason: string | null;
}

async function readJson<T>(response: Response): Promise<T & { error?: string }> {
  const result = (await response.json()) as T & { error?: string };
  if (!response.ok || result.error) {
    throw new Error(result.error || "Admin request failed.");
  }
  return result;
}

async function postJson(path: string, method: "POST" | "PATCH", body: unknown) {
  const response = await fetch(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return readJson<{ ok: boolean }>(response);
}

function inputClass() {
  return "w-full rounded-xl border border-subtle bg-canvas px-3 py-2 text-xs text-ink outline-none focus:border-emerald-brand";
}

function panelClass() {
  return "rounded-2xl border border-subtle bg-card p-4 sm:p-5";
}

export function AdminPhase2TabContent({ tab }: Props) {
  const [loading, setLoading] = useState(true);
  const [loadedTab, setLoadedTab] = useState<Phase2AdminTab | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [rules, setRules] = useState<PricingRule[]>([]);
  const [promos, setPromos] = useState<Promo[]>([]);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [captures, setCaptures] = useState<Capture[]>([]);
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditPage, setAuditPage] = useState(1);
  const [summary, setSummary] = useState<Record<string, number>>({});

  const [ruleId, setRuleId] = useState<string | null>(null);
  const [ruleKey, setRuleKey] = useState("pass_default");
  const [ruleType, setRuleType] = useState<"fixed_kes" | "percentage">("fixed_kes");
  const [ruleValue, setRuleValue] = useState("200");
  const [ruleDuration, setRuleDuration] = useState("7");
  const [partnerId, setPartnerId] = useState("");
  const [effectiveFrom, setEffectiveFrom] = useState(
    new Date().toISOString().slice(0, 16)
  );
  const [effectiveUntil, setEffectiveUntil] = useState("");

  const [promoCode, setPromoCode] = useState("");
  const [promoId, setPromoId] = useState<string | null>(null);
  const [promoType, setPromoType] = useState("percent_off");
  const [promoValue, setPromoValue] = useState("10");
  const [promoScope, setPromoScope] = useState("category_pass");
  const [promoCategory, setPromoCategory] = useState("");
  const [promoUser, setPromoUser] = useState("");
  const [promoMin, setPromoMin] = useState("0");
  const [promoMax, setPromoMax] = useState("");
  const [promoPerUser, setPromoPerUser] = useState("1");
  const [promoStarts, setPromoStarts] = useState("");
  const [promoExpires, setPromoExpires] = useState("");
  const [firstTimeOnly, setFirstTimeOnly] = useState(false);

  const [userSearch, setUserSearch] = useState("");
  const [userQuery, setUserQuery] = useState("");
  const [userPage, setUserPage] = useState(1);
  const [userTotal, setUserTotal] = useState(0);
  const [extendDays, setExtendDays] = useState("1");
  const [auditFilter, setAuditFilter] = useState("");
  const [auditQuery, setAuditQuery] = useState("");

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        if (tab === "pricing") {
          const data = await readJson<{ rules: PricingRule[] }>(
            await fetch("/api/admin/pricing", { cache: "no-store" })
          );
          if (active) setRules(data.rules);
        } else if (tab === "promos") {
          const data = await readJson<{ promos: Promo[] }>(
            await fetch("/api/admin/promos", { cache: "no-store" })
          );
          if (active) setPromos(data.promos);
        } else if (tab === "users") {
          const params = new URLSearchParams({
            page: String(userPage),
            pageSize: "30",
            q: userQuery,
          });
          const data = await readJson<{
            users: AdminUser[];
            total: number;
          }>(await fetch(`/api/admin/users?${params}`, { cache: "no-store" }));
          if (active) {
            setUsers(data.users);
            setUserTotal(data.total);
          }
        } else if (tab === "captures") {
          const data = await readJson<{ captures: Capture[] }>(
            await fetch("/api/admin/captures", { cache: "no-store" })
          );
          if (active) setCaptures(data.captures);
        } else {
          const params = new URLSearchParams({
            page: String(auditPage),
            pageSize: "50",
            action: auditQuery,
          });
          const [logData, summaryData] = await Promise.all([
            readJson<{ logs: AuditLog[]; total: number }>(
              await fetch(`/api/admin/audit-logs?${params}`, {
                cache: "no-store",
              })
            ),
            readJson<{ summary: Record<string, number> }>(
              await fetch("/api/admin/revenue-summary", { cache: "no-store" })
            ),
          ]);
          if (active) {
            setLogs(logData.logs);
            setAuditTotal(logData.total);
            setSummary(summaryData.summary);
          }
        }
        if (active) setError(null);
      } catch (loadError) {
        if (active) {
          setError(
            loadError instanceof Error ? loadError.message : "Could not load admin data."
          );
        }
      } finally {
        if (active) {
          setLoadedTab(tab);
          setLoading(false);
        }
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [tab, userPage, userQuery, auditQuery, auditPage]);

  const reloadCurrentTab = async () => {
    setNotice(null);
    setError(null);
    setLoading(true);
    try {
      if (tab === "pricing") {
        const data = await readJson<{ rules: PricingRule[] }>(
          await fetch("/api/admin/pricing", { cache: "no-store" })
        );
        setRules(data.rules);
      } else if (tab === "promos") {
        const data = await readJson<{ promos: Promo[] }>(
          await fetch("/api/admin/promos", { cache: "no-store" })
        );
        setPromos(data.promos);
      } else if (tab === "users") {
        const params = new URLSearchParams({
          page: String(userPage),
          pageSize: "30",
          q: userQuery,
        });
        const data = await readJson<{ users: AdminUser[]; total: number }>(
          await fetch(`/api/admin/users?${params}`, { cache: "no-store" })
        );
        setUsers(data.users);
        setUserTotal(data.total);
      } else if (tab === "captures") {
        const data = await readJson<{ captures: Capture[] }>(
          await fetch("/api/admin/captures", { cache: "no-store" })
        );
        setCaptures(data.captures);
      } else {
        const params = new URLSearchParams({ page: String(auditPage), pageSize: "50", action: auditQuery });
        const [logData, summaryData] = await Promise.all([
          readJson<{ logs: AuditLog[]; total: number }>(
            await fetch(`/api/admin/audit-logs?${params}`, { cache: "no-store" })
          ),
          readJson<{ summary: Record<string, number> }>(
            await fetch("/api/admin/revenue-summary", { cache: "no-store" })
          ),
        ]);
        setLogs(logData.logs);
        setAuditTotal(logData.total);
        setSummary(summaryData.summary);
      }
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Could not refresh admin data.");
    } finally {
      setLoading(false);
    }
  };

  const toggleRule = async (rule: PricingRule) => {
    try {
      await postJson("/api/admin/pricing", "PATCH", {
        id: rule.id,
        is_active: !rule.is_active,
        reason: rule.is_active
          ? "Paused from Admin Control Room"
          : "Resumed from Admin Control Room",
      });
      await reloadCurrentTab();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : "Pricing rule state could not be changed.");
    }
  };

  const handleRuleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setNotice(null);
    const body = {
      rule_key: ruleKey,
      rule_type: ruleType,
      value: Number(ruleValue),
      duration_days: ruleKey.startsWith("manager_")
        ? 30
        : ruleDuration
          ? Number(ruleDuration)
          : null,
      target_partner_id: partnerId.trim() || null,
      effective_from: new Date(effectiveFrom).toISOString(),
      effective_until: effectiveUntil
        ? new Date(effectiveUntil).toISOString()
        : null,
      reason: "Admin pricing configuration",
    };
    try {
      await postJson("/api/admin/pricing", ruleId ? "PATCH" : "POST", {
        ...(ruleId ? { id: ruleId } : {}),
        ...body,
      });
      setRuleId(null);
      setNotice("Pricing rule saved.");
      await reloadCurrentTab();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Pricing rule could not be saved.");
    }
  };

  const editRule = (rule: PricingRule) => {
    setRuleId(rule.id);
    setRuleKey(rule.rule_key);
    setRuleType(rule.rule_type);
    setRuleValue(String(rule.value));
    setRuleDuration(rule.duration_days ? String(rule.duration_days) : "");
    setPartnerId(rule.target_partner_id ?? "");
    setEffectiveFrom(new Date(rule.effective_from).toISOString().slice(0, 16));
    setEffectiveUntil(
      rule.effective_until
        ? new Date(rule.effective_until).toISOString().slice(0, 16)
        : ""
    );
  };

  const togglePromo = async (promo: Promo) => {
    try {
      await postJson("/api/admin/promos", "PATCH", {
        id: promo.id,
        is_active: !promo.is_active,
        reason: promo.is_active ? "Paused from Admin Control Room" : "Resumed from Admin Control Room",
      });
      await reloadCurrentTab();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : "Promo state could not be changed.");
    }
  };

  const createPromo = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await postJson("/api/admin/promos", promoId ? "PATCH" : "POST", {
        ...(promoId ? { id: promoId } : {}),
        code: promoCode.toUpperCase().trim(),
        discount_type: promoType,
        discount_value: Number(promoValue),
        applies_to: promoScope,
        target_category: promoCategory || null,
        target_user_id: promoUser.trim() || null,
        min_amount_kes: Number(promoMin),
        max_total_uses: promoMax ? Number(promoMax) : null,
        max_uses_per_user: Number(promoPerUser),
        first_time_only: firstTimeOnly,
        starts_at: promoStarts
          ? new Date(promoStarts).toISOString()
          : new Date().toISOString(),
        expires_at: promoExpires ? new Date(promoExpires).toISOString() : null,
        reason: "Promo created from Admin Control Room",
      });
      setPromoId(null);
      setPromoCode("");
      setPromoUser("");
      setNotice(promoId ? "Promo code updated." : "Promo code created.");
      await reloadCurrentTab();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Promo code could not be saved.");
    }
  };

  const editPromo = (promo: Promo) => {
    setPromoId(promo.id);
    setPromoCode(promo.code);
    setPromoType(promo.discount_type);
    setPromoValue(String(promo.discount_value));
    setPromoScope(promo.applies_to);
    setPromoCategory(promo.target_category ?? "");
    setPromoUser(promo.target_user_id ?? "");
    setPromoMin(String(promo.min_amount_kes));
    setPromoMax(promo.max_total_uses === null ? "" : String(promo.max_total_uses));
    setPromoPerUser(String(promo.max_uses_per_user));
    setFirstTimeOnly(promo.first_time_only);
    setPromoStarts(new Date(promo.starts_at).toISOString().slice(0, 16));
    setPromoExpires(
      promo.expires_at
        ? new Date(promo.expires_at).toISOString().slice(0, 16)
        : ""
    );
  };

  const userAction = async (
    user: AdminUser,
    action: "suspend" | "unsuspend" | "reset_device_cap" | "extend_pass"
  ) => {
    setError(null);
    setNotice(null);
    try {
      await postJson("/api/admin/users/actions", "POST", {
        userId: user.id,
        action,
        days: action === "extend_pass" ? Number(extendDays) : undefined,
        reason: `Admin support action: ${action}`,
      });
      setNotice(`${action.replace(/_/g, " ")} completed for ${user.full_name}.`);
      await reloadCurrentTab();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : "User support action failed.");
    }
  };

  const advanceCapture = async (capture: Capture) => {
    const next = {
      requested: "scheduled",
      scheduled: "shot",
      shot: "published",
    }[capture.capture_status];
    if (!next) return;
    try {
      await postJson("/api/admin/captures", "PATCH", {
        listingId: capture.id,
        status: next,
        reason: "Capture queue status advanced",
      });
      await reloadCurrentTab();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : "Capture status update failed.");
    }
  };

  const pageCount = Math.max(1, Math.ceil(userTotal / 30));
  const tabLoading = loading || loadedTab !== tab;

  return (
    <section className="space-y-4">
      {error && (
        <p role="alert" className="rounded-xl border border-danger/30 bg-danger/10 p-3 text-xs font-semibold text-danger">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-xl border border-emerald-brand/30 bg-emerald-brand/10 p-3 text-xs font-semibold text-emerald-brand">
          {notice}
        </p>
      )}
      {tabLoading && <p className="text-xs text-ink-secondary">Loading control-room data...</p>}

      {tab === "pricing" && (
        <>
          <form onSubmit={handleRuleSubmit} className={`${panelClass()} grid gap-3 sm:grid-cols-2`}>
            <h2 className="text-sm font-extrabold sm:col-span-2">
              {ruleId ? "Edit pricing rule" : "Create pricing rule"}
            </h2>
            <label className="space-y-1 text-[11px] font-semibold text-ink-secondary">
              Rule
              <select className={inputClass()} value={ruleKey} onChange={(event) => {
                const nextKey = event.target.value;
                setRuleKey(nextKey);
                if (nextKey.startsWith("manager_")) {
                  setRuleType("fixed_kes");
                  setRuleDuration("30");
                }
              }}>
                {[
                  "pass_default", "pass_rent", "pass_buy", "pass_land", "pass_auction",
                  "boost_standard_7d", "boost_prime_7d", "auction_success_fee",
                  "vendor_commission_default", "vendor_commission_furniture", "vendor_commission_moving",
                  "manager_lite_monthly", "manager_portfolio_monthly", "manager_agency_monthly",
                ].map((key) => <option key={key} value={key}>{key}</option>)}
              </select>
            </label>
            <label className="space-y-1 text-[11px] font-semibold text-ink-secondary">
              Rule type
              <select className={inputClass()} value={ruleType} onChange={(event) => setRuleType(event.target.value as typeof ruleType)}>
                <option value="fixed_kes">Fixed KES</option>
                <option value="percentage" disabled={ruleKey.startsWith("manager_")}>Percentage</option>
              </select>
            </label>
            <label className="space-y-1 text-[11px] font-semibold text-ink-secondary">
              Value
              <input required min="0" step="0.01" type="number" className={inputClass()} value={ruleValue} onChange={(event) => setRuleValue(event.target.value)} />
            </label>
            <label className="space-y-1 text-[11px] font-semibold text-ink-secondary">
              Duration in days (subscriptions are 30)
              <input min="1" step="1" type="number" className={inputClass()} value={ruleKey.startsWith("manager_") ? "30" : ruleDuration} disabled={ruleKey.startsWith("manager_")} onChange={(event) => setRuleDuration(event.target.value)} />
            </label>
            <label className="space-y-1 text-[11px] font-semibold text-ink-secondary">
              Partner profile UUID (optional)
              <input className={inputClass()} value={partnerId} onChange={(event) => setPartnerId(event.target.value)} placeholder="Global rule when blank" />
            </label>
            <label className="space-y-1 text-[11px] font-semibold text-ink-secondary">
              Effective from
              <input required type="datetime-local" className={inputClass()} value={effectiveFrom} onChange={(event) => setEffectiveFrom(event.target.value)} />
            </label>
            <label className="space-y-1 text-[11px] font-semibold text-ink-secondary">
              Effective until
              <input type="datetime-local" className={inputClass()} value={effectiveUntil} onChange={(event) => setEffectiveUntil(event.target.value)} />
            </label>
            <div className="flex gap-2 sm:col-span-2">
              <button className="rounded-xl bg-emerald-brand px-4 py-2 text-xs font-bold text-white" type="submit">
                {ruleId ? "Save rule" : "Create rule"}
              </button>
              {ruleId && <button className="rounded-xl border border-subtle px-4 py-2 text-xs font-bold" type="button" onClick={() => setRuleId(null)}>Cancel edit</button>}
            </div>
          </form>
          <div className="space-y-2">
            {rules.length === 0 && !tabLoading && !error && (
              <div className={panelClass()}>
                <p className="text-xs text-ink-secondary">No pricing rules configured yet.</p>
              </div>
            )}
            {rules.map((rule) => (
              <article key={rule.id} className={`${panelClass()} flex flex-wrap items-center justify-between gap-3`}>
                <div>
                  <p className="text-xs font-bold">{rule.rule_key} · {rule.rule_type === "percentage" ? `${rule.value}%` : `KES ${Number(rule.value).toLocaleString()}`}</p>
                  <p className="mt-1 text-[11px] text-ink-secondary">
                    {rule.duration_days ? `${rule.duration_days} days · ` : ""}
                    {rule.target_partner_id ? `Partner ${rule.target_partner_id}` : "Global"}
                    {" · "}{rule.is_active ? "Active" : "Paused"}
                  </p>
                </div>
                <div className="flex gap-2">
                  <button type="button" onClick={() => editRule(rule)} className="rounded-lg border border-subtle px-3 py-1.5 text-xs font-bold">Edit</button>
                  <button type="button" onClick={() => void toggleRule(rule)} className="rounded-lg border border-subtle px-3 py-1.5 text-xs font-bold">
                    {rule.is_active ? "Pause" : "Resume"}
                  </button>
                </div>
              </article>
            ))}
          </div>
        </>
      )}

      {tab === "promos" && (
        <>
          <form onSubmit={createPromo} className={`${panelClass()} grid gap-3 sm:grid-cols-2`}>
            <h2 className="text-sm font-extrabold sm:col-span-2">
              {promoId ? "Update discount or compensation code" : "Create discount or private compensation code"}
            </h2>
            <input required className={inputClass()} value={promoCode} onChange={(event) => setPromoCode(event.target.value.toUpperCase())} placeholder="CODE" />
            <select className={inputClass()} value={promoType} onChange={(event) => setPromoType(event.target.value)}>
              <option value="percent_off">Percent off</option>
              <option value="fixed_kes_off">Fixed KES off</option>
              <option value="free_item">Free item</option>
              <option value="bonus_reveal_credits">Bonus reveal credits</option>
            </select>
            <input required min="0" step="0.01" type="number" className={inputClass()} value={promoValue} onChange={(event) => setPromoValue(event.target.value)} placeholder="Discount value" />
            <select className={inputClass()} value={promoScope} onChange={(event) => setPromoScope(event.target.value)}>
              {["category_pass", "featured_boost", "vendor_order", "auction_fee", "all"].map((scope) => <option key={scope} value={scope}>{scope}</option>)}
            </select>
            <select className={inputClass()} value={promoCategory} onChange={(event) => setPromoCategory(event.target.value)}>
              <option value="">All categories</option>
              {["rent", "buy", "land", "auction"].map((category) => <option key={category} value={category}>{category}</option>)}
            </select>
            <input className={inputClass()} value={promoUser} onChange={(event) => setPromoUser(event.target.value)} placeholder="Private target user UUID (optional)" />
            <input min="0" type="number" className={inputClass()} value={promoMin} onChange={(event) => setPromoMin(event.target.value)} placeholder="Minimum amount KES" />
            <input min="1" type="number" className={inputClass()} value={promoMax} onChange={(event) => setPromoMax(event.target.value)} placeholder="Maximum total uses (blank = unlimited)" />
            <input required min="1" type="number" className={inputClass()} value={promoPerUser} onChange={(event) => setPromoPerUser(event.target.value)} placeholder="Maximum uses per user" />
            <input type="datetime-local" className={inputClass()} value={promoStarts} onChange={(event) => setPromoStarts(event.target.value)} aria-label="Promo start" />
            <input type="datetime-local" className={inputClass()} value={promoExpires} onChange={(event) => setPromoExpires(event.target.value)} aria-label="Promo expiry (optional)" />
            <label className="flex items-center gap-2 text-xs font-semibold text-ink-secondary">
              <input type="checkbox" checked={firstTimeOnly} onChange={(event) => setFirstTimeOnly(event.target.checked)} />
              First-time pass buyers only
            </label>
            <div className="flex gap-2 sm:col-span-2">
              <button type="submit" className="rounded-xl bg-emerald-brand px-4 py-2 text-xs font-bold text-white">
                {promoId ? "Save code" : "Create code"}
              </button>
              {promoId && (
                <button type="button" onClick={() => setPromoId(null)} className="rounded-xl border border-subtle px-4 py-2 text-xs font-bold">
                  Cancel edit
                </button>
              )}
            </div>
          </form>
          <div className="space-y-2">
            {promos.length === 0 && !tabLoading && !error && (
              <div className={panelClass()}>
                <p className="text-xs text-ink-secondary">No promo codes created yet.</p>
              </div>
            )}
            {promos.map((promo) => (
              <article key={promo.id} className={`${panelClass()} flex flex-wrap items-center justify-between gap-3`}>
                <div>
                  <p className="text-xs font-bold">{promo.code} · {promo.discount_type} {promo.discount_value}</p>
                  <p className="mt-1 text-[11px] text-ink-secondary">
                    {promo.applies_to} · {promo.used_count}/{promo.max_total_uses ?? "∞"} uses · {promo.redemption_count} redemptions · KES {Number(promo.total_discount_kes).toLocaleString()} discounted
                    {promo.target_user_id ? ` · private to ${promo.target_user_id}` : ""}
                  </p>
                </div>
                <div className="flex gap-2">
                  <button type="button" onClick={() => editPromo(promo)} className="rounded-lg border border-subtle px-3 py-1.5 text-xs font-bold">Edit</button>
                  <button type="button" onClick={() => void togglePromo(promo)} className="rounded-lg border border-subtle px-3 py-1.5 text-xs font-bold">
                    {promo.is_active ? "Pause" : "Resume"}
                  </button>
                </div>
              </article>
            ))}
          </div>
        </>
      )}

      {tab === "users" && (
        <>
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              setUserPage(1);
              setUserQuery(userSearch.trim());
            }}
          >
            <input className={inputClass()} value={userSearch} onChange={(event) => setUserSearch(event.target.value)} placeholder="Search by user name" />
            <button className="shrink-0 rounded-xl bg-emerald-brand px-4 py-2 text-xs font-bold text-white" type="submit">Search</button>
          </form>
          <label className="flex max-w-xs items-center gap-2 text-[11px] font-semibold text-ink-secondary">
            Extend pass (days)
            <input min="1" max="365" type="number" className={inputClass()} value={extendDays} onChange={(event) => setExtendDays(event.target.value)} />
          </label>
          <div className="space-y-2">
            {users.length === 0 && !tabLoading && !error && (
              <div className={panelClass()}>
                <p className="text-xs text-ink-secondary">No users matched this search.</p>
              </div>
            )}
            {users.map((user) => (
              <article key={user.id} className={`${panelClass()} space-y-3`}>
                <div>
                  <p className="text-xs font-bold">{user.full_name} · {user.role}</p>
                  <p className="text-[11px] text-ink-secondary">
                    {user.phone_number || "No phone"} · {user.strikes} strikes · {user.is_suspended ? `Suspended: ${user.suspension_reason || "no reason"}` : "Active"}
                  </p>
                  <p className="break-all text-[10px] text-ink-muted">{user.id}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => void userAction(user, user.is_suspended ? "unsuspend" : "suspend")} className="rounded-lg border border-subtle px-3 py-1.5 text-xs font-bold">
                    {user.is_suspended ? "Unsuspend" : "Suspend"}
                  </button>
                  <button type="button" onClick={() => void userAction(user, "reset_device_cap")} className="rounded-lg border border-subtle px-3 py-1.5 text-xs font-bold">Reset 3-device cap</button>
                  <button type="button" onClick={() => void userAction(user, "extend_pass")} className="rounded-lg border border-subtle px-3 py-1.5 text-xs font-bold">Extend active pass</button>
                </div>
              </article>
            ))}
          </div>
          <div className="flex items-center justify-between text-xs">
            <button disabled={userPage <= 1} onClick={() => setUserPage((page) => page - 1)} className="rounded-lg border border-subtle px-3 py-1.5 disabled:opacity-40">Previous</button>
            <span>Page {userPage} of {pageCount}</span>
            <button disabled={userPage >= pageCount} onClick={() => setUserPage((page) => page + 1)} className="rounded-lg border border-subtle px-3 py-1.5 disabled:opacity-40">Next</button>
          </div>
        </>
      )}

      {tab === "captures" && (
        <div className="space-y-2">
          {captures.length === 0 && !tabLoading && !error && <div className={panelClass()}><p className="text-xs text-ink-secondary">No 360° capture requests.</p></div>}
          {captures.map((capture) => (
            <article key={capture.id} className={`${panelClass()} flex flex-wrap items-center justify-between gap-3`}>
              <div>
                <p className="text-xs font-bold">{capture.title}</p>
                <p className="text-[11px] text-ink-secondary">{capture.category} · {capture.neighborhood}, {capture.county} · {capture.concierge_window || "No preferred time"}</p>
                <p className="mt-1 text-[11px] font-bold uppercase text-emerald-brand">{capture.capture_status}</p>
              </div>
              {capture.capture_status !== "published" && (
                <button type="button" onClick={() => void advanceCapture(capture)} className="rounded-lg bg-emerald-brand px-3 py-1.5 text-xs font-bold text-white">
                  Mark {({ requested: "scheduled", scheduled: "shot", shot: "published" } as Record<string, string>)[capture.capture_status]}
                </button>
              )}
            </article>
          ))}
        </div>
      )}

      {tab === "audit" && (
        <>
          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {[
              ["Gross collected", `KES ${Number(summary.gross_collected_kes ?? 0).toLocaleString()}`],
              ["Manager subscriptions", `KES ${Number(summary.manager_subscription_gross_kes ?? 0).toLocaleString()}`],
              ["Active manager plans", String(summary.active_manager_subscriptions ?? 0)],
              ["Discounts given", `KES ${Number(summary.discounts_given_kes ?? 0).toLocaleString()}`],
              ["Reveal credits issued", String(summary.credits_issued ?? 0)],
              ["Active passes", String(summary.active_passes ?? 0)],
            ].map(([label, value]) => (
              <div key={label} className={panelClass()}>
                <p className="text-[11px] font-semibold text-ink-secondary">{label}</p>
                <p className="mt-1 text-base font-extrabold">{value}</p>
              </div>
            ))}
          </div>
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              setAuditPage(1);
              setAuditQuery(auditFilter.trim());
            }}
          >
            <input className={`${inputClass()} min-w-[12rem] flex-1`} value={auditFilter} onChange={(event) => setAuditFilter(event.target.value)} placeholder="Filter audit action" />
            <button type="submit" className="rounded-xl bg-emerald-brand px-4 py-2 text-xs font-bold text-white">Filter</button>
            <a href="/api/admin/audit-logs?format=csv" className="rounded-xl border border-subtle px-4 py-2 text-xs font-bold">Export CSV</a>
          </form>
          <div className="space-y-2">
            {logs.length === 0 && !tabLoading && !error && (
              <div className={panelClass()}>
                <p className="text-xs text-ink-secondary">No audit log entries match this filter.</p>
              </div>
            )}
            {logs.map((log) => (
              <article key={log.id} className={panelClass()}>
                <div className="flex flex-wrap justify-between gap-2">
                  <p className="text-xs font-bold">{log.action} · {log.entity_type}</p>
                  <time className="text-[10px] text-ink-muted">{new Date(log.created_at).toLocaleString("en-KE")}</time>
                </div>
                <p className="mt-1 break-all text-[10px] text-ink-secondary">{log.entity_id || "No entity ID"} · actor {log.actor_id || "unknown"}</p>
                {log.reason && <p className="mt-1 text-[11px] text-ink-secondary">{log.reason}</p>}
              </article>
            ))}
          </div>
          <div className="flex items-center justify-between text-xs">
            <button
              type="button"
              disabled={auditPage <= 1}
              onClick={() => setAuditPage((page) => page - 1)}
              className="rounded-lg border border-subtle px-3 py-1.5 disabled:opacity-40"
            >
              Previous
            </button>
            <span>
              Page {auditPage} of {Math.max(1, Math.ceil(auditTotal / 50))} · {auditTotal} entries
            </span>
            <button
              type="button"
              disabled={auditPage >= Math.ceil(auditTotal / 50)}
              onClick={() => setAuditPage((page) => page + 1)}
              className="rounded-lg border border-subtle px-3 py-1.5 disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </>
      )}
    </section>
  );
}
