"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  Building2,
  CheckCircle2,
  ExternalLink,
  FileSearch,
  Flag,
  Orbit,
  PauseCircle,
  PlayCircle,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  X,
  XCircle,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { AppShell } from "@/components/app-shell";
import {
  AdminPhase2TabContent,
  type Phase2AdminTab,
} from "@/components/admin-phase2-tabs";

type PendingManager = {
  id: string;
  full_name: string;
  phone_number: string | null;
  kra_pin: string | null;
  id_doc_url: string | null;
  ownership_doc_url: string | null;
  kyc_status: string;
};

type AdminListing = {
  id: string;
  title: string;
  unit_tag: string | null;
  category: string;
  price_kes: number;
  neighborhood: string;
  county: string;
  status: string;
  is_featured: boolean;
  has_3d_tour: boolean;
};

type DisputedReveal = {
  id: string;
  listing_id: string;
  viewing_status: string;
  revealed_at: string;
  listings: {
    id: string;
    title: string;
    neighborhood: string;
    county: string;
    status: string;
  } | null;
};

type ListingReport = {
  id: string;
  listing_id: string;
  reporter_id: string;
  reason: string;
  details: string | null;
  status: string;
  created_at: string;
  listings: {
    id: string;
    title: string;
    neighborhood: string;
    county: string;
    status: string;
  } | null;
};

const REPORT_REASON_LABELS: Record<string, string> = {
  broker_agent: "Broker or agent",
  already_rented: "Already rented or occupied",
  wrong_price_info: "Incorrect price or information",
  scam_suspected: "Suspected scam",
  other: "Other",
};

async function postAdminAction<T>(
  path: string,
  body: Record<string, string>
): Promise<T> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = (await response.json()) as T & { error?: string };
  if (!response.ok) {
    throw new Error(result.error || "Admin action failed.");
  }
  return result;
}

export default function AdminModerationPage() {
  const router = useRouter();
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [authorized, setAuthorized] = useState(false);
  const [activeTab, setActiveTab] = useState<
    "kyc" | "listings" | "disputes" | "reports" | Phase2AdminTab
  >("kyc");
  const [managers, setManagers] = useState<PendingManager[]>([]);
  const [listings, setListings] = useState<AdminListing[]>([]);
  const [disputes, setDisputes] = useState<DisputedReveal[]>([]);
  const [reports, setReports] = useState<ListingReport[]>([]);
  const [documentPreview, setDocumentPreview] = useState<{
    title: string;
    url: string;
    isPdf: boolean;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [documentBusy, setDocumentBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [listingSearch, setListingSearch] = useState("");
  const [listingQuery, setListingQuery] = useState("");
  const [listingPage, setListingPage] = useState(1);
  const [listingTotal, setListingTotal] = useState(0);

  useEffect(() => {
    const loadControlRoom = async () => {
      const supabase = createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!user) {
        router.push("/login");
        return;
      }

      setUserEmail(user.email ?? null);

      const { data: me } = await supabase
        .from("profiles")
        .select("role")
        .eq("id", user.id)
        .single();

      if (me?.role !== "admin") {
        setAuthorized(false);
        setLoading(false);
        return;
      }

      setAuthorized(true);

      const [pendingRes, disputesRes, reportsRes] = await Promise.all([
        supabase
          .from("profiles")
          .select(
            "id, full_name, phone_number, kra_pin, id_doc_url, ownership_doc_url, kyc_status"
          )
          .eq("role", "manager")
          .eq("kyc_status", "pending"),
        supabase
          .from("contact_reveals")
          .select(
            `
            id,
            listing_id,
            viewing_status,
            revealed_at,
            listings (
              id,
              title,
              neighborhood,
              county,
              status
            )
          `
          )
          .eq("viewing_status", "disputed")
          .order("revealed_at", { ascending: false }),
        supabase
          .from("listing_reports")
          .select(
            `
            id,
            listing_id,
            reporter_id,
            reason,
            details,
            status,
            created_at,
            listings (
              id,
              title,
              neighborhood,
              county,
              status
            )
          `
          )
          .eq("status", "open")
          .order("created_at", { ascending: false }),
      ]);

      const loadError =
        pendingRes.error ||
        disputesRes.error ||
        reportsRes.error;
      if (loadError) setActionError(loadError.message);

      setManagers((pendingRes.data as PendingManager[]) || []);

      const normalizedDisputes: DisputedReveal[] = (
        disputesRes.data || []
      ).map((row) => {
        const joined = row.listings as unknown as
          | DisputedReveal["listings"]
          | DisputedReveal["listings"][];
        return {
          id: row.id,
          listing_id: row.listing_id,
          viewing_status: row.viewing_status,
          revealed_at: row.revealed_at,
          listings: Array.isArray(joined) ? joined[0] ?? null : joined,
        };
      });

      setDisputes(normalizedDisputes);

      const normalizedReports: ListingReport[] = (reportsRes.data || []).map(
        (row) => {
          const joined = row.listings as unknown as
            | ListingReport["listings"]
            | ListingReport["listings"][];
          return {
            id: row.id,
            listing_id: row.listing_id,
            reporter_id: row.reporter_id,
            reason: row.reason,
            details: row.details,
            status: row.status,
            created_at: row.created_at,
            listings: Array.isArray(joined) ? joined[0] ?? null : joined,
          };
        }
      );
      setReports(normalizedReports);
      setLoading(false);
    };

    loadControlRoom();
  }, [router]);

  useEffect(() => {
    if (!authorized) return;
    const params = new URLSearchParams({
      page: String(listingPage),
      pageSize: "40",
      q: listingQuery,
    });
    let active = true;
    fetch(`/api/admin/listings?${params}`, { cache: "no-store" })
      .then(async (response) => {
        const result = (await response.json()) as {
          ok?: boolean;
          listings?: AdminListing[];
          total?: number;
          error?: string;
        };
        if (!response.ok || !result.ok) {
          throw new Error(result.error || "Could not load listings.");
        }
        if (active) {
          setListings(result.listings ?? []);
          setListingTotal(result.total ?? 0);
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setActionError(
            error instanceof Error ? error.message : "Could not load listings."
          );
        }
      });
    return () => {
      active = false;
    };
  }, [authorized, listingPage, listingQuery]);

  const openPrivateDoc = async (path: string | null, title: string) => {
    if (!path) return;
    setDocumentBusy(title);
    setActionError(null);
    try {
      const response = await fetch(
        `/api/admin/kyc-file?path=${encodeURIComponent(path)}`
      );
      const result = (await response.json()) as {
        signedUrl?: string;
        error?: string;
      };

      if (!response.ok || !result.signedUrl) {
        setActionError(result.error || "Could not open the KYC document.");
        return;
      }

      setDocumentPreview({
        title,
        url: result.signedUrl,
        isPdf: /\.pdf(?:$|[?#])/i.test(path),
      });
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : "Could not open the KYC document."
      );
    } finally {
      setDocumentBusy(null);
    }
  };

  const handleKycDecision = async (
    managerId: string,
    decision: "approved" | "rejected"
  ) => {
    setBusyId(managerId);
    setActionError(null);
    try {
      await postAdminAction("/api/admin/kyc-decision", {
        managerId,
        decision,
      });
      setManagers((prev) => prev.filter((m) => m.id !== managerId));
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : "Could not save KYC decision."
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleListingReportAction = async (
    report: ListingReport,
    action: "review" | "dismiss" | "archive"
  ) => {
    setBusyId(report.id);
    setActionError(null);
    try {
      await postAdminAction("/api/admin/report-action", {
        reportId: report.id,
        action,
      });
      if (action === "archive") {
        setListings((current) =>
          current.map((item) =>
            item.id === report.listing_id
              ? { ...item, status: "archived" }
              : item
          )
        );
      }
      setReports((current) => current.filter((item) => item.id !== report.id));
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : "Could not update listing report."
      );
    } finally {
      setBusyId(null);
    }
  };

  const toggleListingField = async (
    listing: AdminListing,
    field: "is_featured" | "has_3d_tour"
  ) => {
    setBusyId(listing.id);
    setActionError(null);
    const action = field === "is_featured" ? "toggle_featured" : "toggle_3d";
    try {
      const result = await postAdminAction<{
        listing: Pick<AdminListing, "id" | "is_featured" | "has_3d_tour" | "status">;
      }>("/api/admin/listing-action", { listingId: listing.id, action });
      setListings((prev) =>
        prev.map((item) =>
          item.id === listing.id
            ? { ...item, [field]: result.listing[field] }
            : item
        )
      );
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : "Could not update listing."
      );
    } finally {
      setBusyId(null);
    }
  };

  const toggleListingStatus = async (listing: AdminListing) => {
    setBusyId(listing.id);
    setActionError(null);
    try {
      const result = await postAdminAction<{
        listing: Pick<AdminListing, "id" | "is_featured" | "has_3d_tour" | "status">;
      }>("/api/admin/listing-action", {
        listingId: listing.id,
        action: "toggle_status",
      });
      setListings((prev) =>
        prev.map((item) =>
          item.id === listing.id
            ? { ...item, status: result.listing.status }
            : item
        )
      );
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : "Could not update listing status."
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleDisputeAction = async (
    dispute: DisputedReveal,
    action: "pause_and_approve" | "dismiss"
  ) => {
    setBusyId(dispute.id);
    setActionError(null);
    try {
      await postAdminAction("/api/admin/dispute-action", {
        revealId: dispute.id,
        action: action === "pause_and_approve" ? "restore_pass" : "dismiss",
      });
      if (action === "pause_and_approve" && dispute.listing_id) {
        setListings((prev) =>
          prev.map((listing) =>
            listing.id === dispute.listing_id
              ? { ...listing, status: "paused" }
              : listing
          )
        );
      }
      setDisputes((prev) => prev.filter((item) => item.id !== dispute.id));
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : "Could not resolve dispute."
      );
    } finally {
      setBusyId(null);
    }
  };

  if (loading) {
    return (
      <main className="mx-auto flex min-h-screen max-w-3xl items-center justify-center px-4">
        <p className="text-sm text-ink-secondary">Checking admin access...</p>
      </main>
    );
  }

  if (!authorized) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4">
        <div className="rounded-2xl border border-danger/30 bg-card p-6 text-center">
          <ShieldAlert className="mx-auto h-8 w-8 text-danger" />
          <h1 className="mt-3 text-lg font-bold">Admin Access Only</h1>
          <p className="mt-1.5 text-xs text-ink-secondary">
            To promote your own account to Admin for testing, run this in Supabase SQL Editor:
          </p>
          <pre className="mt-3 overflow-x-auto rounded-xl bg-canvas p-3 text-left text-[11px] text-emerald-brand">
            {`update public.profiles set role = 'admin' where phone_number = '+2547XXXXXXXX';`}
          </pre>
          <Link
            href="/"
            className="mt-4 inline-block text-xs font-bold text-emerald-brand hover:underline"
          >
            Back to Home
          </Link>
        </div>
      </main>
    );
  }

  return (
    <AppShell userEmail={userEmail} userRole="admin">
      <div className="mx-auto min-w-0 max-w-4xl space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-extrabold tracking-tight sm:text-2xl">
              Admin Control Room
            </h1>
            <p className="mt-0.5 text-xs text-ink-secondary">
              Verify managers, manage Featured &amp; 360° badges, and resolve 24h disputes
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-brand/10 px-3 py-1 text-xs font-bold text-emerald-brand">
            <ShieldCheck className="h-3.5 w-3.5" />
            Operator Mode
          </span>
        </div>

        {actionError && (
          <p
            role="alert"
            className="rounded-xl border border-danger/30 bg-danger/10 p-3 text-xs font-semibold text-danger"
          >
            {actionError}
          </p>
        )}

        {/* Control-room navigation */}
        <div className="-mx-4 min-w-0 overflow-hidden sm:mx-0">
          <div className="flex snap-x snap-mandatory gap-2 overflow-x-auto overscroll-x-contain px-4 pb-2 scroll-px-4 sm:px-0">
          <button
            type="button"
            onClick={() => setActiveTab("kyc")}
            className={`inline-flex shrink-0 snap-start items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition ${
              activeTab === "kyc"
                ? "bg-emerald-brand text-white"
                : "border border-subtle bg-card text-ink-secondary hover:text-ink"
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            KYC Queue ({managers.length})
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("listings")}
            className={`inline-flex shrink-0 snap-start items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition ${
              activeTab === "listings"
                ? "bg-emerald-brand text-white"
                : "border border-subtle bg-card text-ink-secondary hover:text-ink"
            }`}
          >
            <Building2 className="h-3.5 w-3.5" />
            Listings &amp; Boosts ({listings.length})
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("disputes")}
            className={`inline-flex shrink-0 snap-start items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition ${
              activeTab === "disputes"
                ? "bg-emerald-brand text-white"
                : "border border-subtle bg-card text-ink-secondary hover:text-ink"
            }`}
          >
            <Flag className="h-3.5 w-3.5" />
            24h Disputes ({disputes.length})
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("reports")}
            className={`inline-flex shrink-0 snap-start items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition ${
              activeTab === "reports"
                ? "bg-emerald-brand text-white"
                : "border border-subtle bg-card text-ink-secondary hover:text-ink"
            }`}
          >
            <FileSearch className="h-3.5 w-3.5" />
            Listing Reports ({reports.length})
          </button>
          {([
            ["pricing", "Pricing & Commissions"],
            ["promos", "Discounts & Promos"],
            ["users", "Users & Support"],
            ["captures", "360° Capture Queue"],
            ["audit", "Audit Log & Revenue"],
          ] as const).map(([tab, label]) => (
            <button
              key={tab}
              type="button"
              onClick={() => setActiveTab(tab)}
              className={`inline-flex shrink-0 snap-start items-center rounded-xl px-3.5 py-2 text-xs font-bold transition ${
                activeTab === tab
                  ? "bg-emerald-brand text-white"
                  : "border border-subtle bg-card text-ink-secondary hover:text-ink"
              }`}
            >
              {label}
            </button>
          ))}
          </div>
        </div>

        {/* TAB 1: MANAGER KYC QUEUE */}
        {activeTab === "kyc" && (
          <>
            {managers.length === 0 ? (
              <div className="rounded-2xl border border-subtle bg-card p-8 text-center">
                <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-brand" />
                <p className="mt-2 text-sm font-semibold">All caught up</p>
                <p className="text-xs text-ink-secondary">
                  No pending manager KYC submissions right now.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {managers.map((m) => (
                  <div
                    key={m.id}
                    className="rounded-2xl border border-subtle bg-card p-5 shadow-sm"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <h2 className="text-base font-bold">{m.full_name}</h2>
                        <p className="text-xs text-ink-secondary">
                          Phone: {m.phone_number || "N/A"} • KRA PIN:{" "}
                          <span className="font-mono font-semibold text-ink">
                            {m.kra_pin || "N/A"}
                          </span>
                        </p>
                      </div>

                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={!m.id_doc_url || documentBusy === "National ID"}
                          onClick={() =>
                            openPrivateDoc(m.id_doc_url, "National ID")
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-subtle bg-canvas px-3 py-1.5 text-xs font-semibold hover:border-emerald-brand"
                        >
                          View National ID <ExternalLink className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          disabled={
                            !m.ownership_doc_url ||
                            documentBusy === "Ownership Doc"
                          }
                          onClick={() =>
                            openPrivateDoc(m.ownership_doc_url, "Ownership Doc")
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-subtle bg-canvas px-3 py-1.5 text-xs font-semibold hover:border-emerald-brand"
                        >
                          View Ownership Doc <ExternalLink className="h-3 w-3" />
                        </button>
                      </div>
                    </div>

                    <div className="mt-4 flex gap-3 border-t border-subtle pt-4">
                      <button
                        type="button"
                        disabled={busyId === m.id}
                        onClick={() => handleKycDecision(m.id, "approved")}
                        className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-brand py-2.5 text-xs font-bold text-white hover:bg-emerald-hover disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-4 w-4" /> Approve Manager
                      </button>
                      <button
                        type="button"
                        disabled={busyId === m.id}
                        onClick={() => handleKycDecision(m.id, "rejected")}
                        className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-danger/40 bg-danger/10 py-2.5 text-xs font-bold text-danger hover:bg-danger/20 disabled:opacity-50"
                      >
                        <XCircle className="h-4 w-4" /> Reject
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {/* TAB 2: LISTINGS, FEATURED BOOSTS & 360° BADGES */}
        {activeTab === "listings" && (
          <div className="space-y-3">
            <form
              className="flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                setListingPage(1);
                setListingQuery(listingSearch.trim());
              }}
            >
              <input
                value={listingSearch}
                onChange={(event) => setListingSearch(event.target.value)}
                placeholder="Search listing titles"
                className="min-w-0 flex-1 rounded-xl border border-subtle bg-canvas px-3 py-2 text-xs text-ink outline-none focus:border-emerald-brand"
              />
              <button
                type="submit"
                className="rounded-xl bg-emerald-brand px-4 py-2 text-xs font-bold text-white"
              >
                Search
              </button>
            </form>
            {listings.map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-subtle bg-card p-4"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-md bg-muted-surface px-2 py-0.5 text-[10px] font-extrabold uppercase text-ink-secondary">
                      {item.category}
                    </span>
                    <span
                      className={`rounded-md px-2 py-0.5 text-[10px] font-bold uppercase ${
                        item.status === "active"
                          ? "bg-emerald-brand/10 text-emerald-brand"
                          : "bg-danger/10 text-danger"
                      }`}
                    >
                      {item.status}
                    </span>
                  </div>
                  <Link
                    href={`/listings/${item.id}`}
                    className="mt-1 block truncate text-sm font-bold text-ink hover:text-emerald-brand"
                  >
                    {item.title}
                  </Link>
                  <p className="text-xs text-ink-secondary">
                    {item.neighborhood}, {item.county} • KES{" "}
                    {Number(item.price_kes).toLocaleString()}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busyId === item.id}
                    onClick={() => toggleListingField(item, "is_featured")}
                    className={`inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-bold transition ${
                      item.is_featured
                        ? "bg-amber-featured text-slate-950"
                        : "border border-subtle bg-canvas text-ink-secondary hover:text-ink"
                    }`}
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {item.is_featured ? "Featured" : "Feature"}
                  </button>

                  <button
                    type="button"
                    disabled={busyId === item.id}
                    onClick={() => toggleListingField(item, "has_3d_tour")}
                    className={`inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-bold transition ${
                      item.has_3d_tour
                        ? "bg-emerald-brand/15 text-emerald-brand"
                        : "border border-subtle bg-canvas text-ink-secondary hover:text-ink"
                    }`}
                  >
                    <Orbit className="h-3.5 w-3.5" />
                    360°
                  </button>

                  <button
                    type="button"
                    disabled={busyId === item.id}
                    onClick={() => toggleListingStatus(item)}
                    className="inline-flex items-center gap-1 rounded-xl border border-subtle bg-canvas px-3 py-1.5 text-xs font-bold text-ink hover:border-emerald-brand"
                  >
                    {item.status === "active" ? (
                      <>
                        <PauseCircle className="h-3.5 w-3.5 text-danger" />
                        Pause
                      </>
                    ) : (
                      <>
                        <PlayCircle className="h-3.5 w-3.5 text-emerald-brand" />
                        Activate
                      </>
                    )}
                  </button>
                </div>
              </div>
            ))}
            <div className="flex items-center justify-between text-xs">
              <button
                type="button"
                disabled={listingPage <= 1}
                onClick={() => setListingPage((page) => page - 1)}
                className="rounded-lg border border-subtle px-3 py-1.5 disabled:opacity-40"
              >
                Previous
              </button>
              <span>
                Page {listingPage} of {Math.max(1, Math.ceil(listingTotal / 40))} · {listingTotal} listings
              </span>
              <button
                type="button"
                disabled={listingPage >= Math.ceil(listingTotal / 40)}
                onClick={() => setListingPage((page) => page + 1)}
                className="rounded-lg border border-subtle px-3 py-1.5 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        )}

        {/* TAB 3: 24H REFUND & UNAVAILABLE DISPUTES */}
        {activeTab === "disputes" && (
          <>
            <p className="rounded-xl border border-amber-featured/30 bg-amber-featured/10 p-3 text-xs text-ink-secondary">
              Business Till payments do not support automated B2C refunds or
              reversals. Approved disputes pause the listing and extend the
              tenant&apos;s pass by 24 hours.
            </p>
            {disputes.length === 0 ? (
              <div className="rounded-2xl border border-subtle bg-card p-8 text-center">
                <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-brand" />
                <p className="mt-2 text-sm font-semibold">No open disputes</p>
                <p className="text-xs text-ink-secondary">
                  Flagged unavailable or occupied units will appear here.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {disputes.map((d) => (
                  <div
                    key={d.id}
                    className="rounded-2xl border border-danger/30 bg-card p-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <span className="rounded-md bg-danger/10 px-2 py-0.5 text-[10px] font-extrabold uppercase text-danger">
                          Reported Occupied / Unreachable
                        </span>
                        <h3 className="mt-1.5 text-sm font-bold text-ink">
                          {d.listings?.title || "Listing"}
                        </h3>
                        <p className="text-xs text-ink-secondary">
                          {d.listings?.neighborhood}, {d.listings?.county} •
                          Revealed{" "}
                          {new Date(d.revealed_at).toLocaleString("en-KE")}
                        </p>
                      </div>

                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={busyId === d.id}
                          onClick={() => handleDisputeAction(d, "pause_and_approve")}
                          className="rounded-xl bg-danger px-3 py-2 text-xs font-bold text-white hover:opacity-90 disabled:opacity-50"
                        >
                          Pause Unit &amp; Extend Pass 24h
                        </button>
                        <button
                          type="button"
                          disabled={busyId === d.id}
                          onClick={() => handleDisputeAction(d, "dismiss")}
                          className="rounded-xl border border-subtle bg-canvas px-3 py-2 text-xs font-bold text-ink hover:border-emerald-brand disabled:opacity-50"
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {activeTab === "reports" && (
          <section className="space-y-3">
            {reports.length === 0 ? (
              <div className="rounded-2xl border border-subtle bg-card p-8 text-center">
                <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-brand" />
                <p className="mt-2 text-sm font-semibold">No open listing reports</p>
                <p className="text-xs text-ink-secondary">
                  New tenant reports will appear here for moderation.
                </p>
              </div>
            ) : (
              reports.map((report) => (
                <article
                  key={report.id}
                  className="rounded-2xl border border-subtle bg-card p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="inline-flex rounded-full bg-muted-surface px-2.5 py-1 text-[10px] font-bold uppercase text-ink-secondary">
                        {REPORT_REASON_LABELS[report.reason] || report.reason}
                      </p>
                      <Link
                        href={`/listings/${report.listing_id}`}
                        className="mt-2 block text-sm font-bold text-ink hover:text-emerald-brand"
                      >
                        {report.listings?.title || "Listing"}
                      </Link>
                      <p className="text-xs text-ink-secondary">
                        {report.listings?.neighborhood},{" "}
                        {report.listings?.county} · Reported{" "}
                        {new Date(report.created_at).toLocaleString("en-KE")}
                      </p>
                      {report.details && (
                        <p className="mt-2 whitespace-pre-wrap text-xs text-ink">
                          {report.details}
                        </p>
                      )}

                    </div>

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busyId === report.id}
                        onClick={() =>
                          handleListingReportAction(report, "review")
                        }
                        className="rounded-xl border border-subtle bg-canvas px-3 py-2 text-xs font-bold text-ink-secondary hover:border-emerald-brand hover:text-emerald-brand disabled:opacity-50"
                      >
                        Mark Reviewed
                      </button>
                      <button
                        type="button"
                        disabled={busyId === report.id}
                        onClick={() =>
                          handleListingReportAction(report, "dismiss")
                        }
                        className="rounded-xl border border-subtle bg-canvas px-3 py-2 text-xs font-bold text-ink-secondary hover:text-ink disabled:opacity-50"
                      >
                        Dismiss
                      </button>
                      <button
                        type="button"
                        disabled={
                          busyId === report.id ||
                          report.listings?.status === "archived"
                        }
                        onClick={() =>
                          handleListingReportAction(report, "archive")
                        }
                        className="rounded-xl bg-danger px-3 py-2 text-xs font-bold text-white disabled:opacity-50"
                      >
                        Archive Listing
                      </button>
                    </div>
                  </div>
                </article>
              ))
            )}
          </section>
        )}
        {(
          ["pricing", "promos", "users", "captures", "audit"] as Phase2AdminTab[]
        ).includes(activeTab as Phase2AdminTab) && (
          <AdminPhase2TabContent tab={activeTab as Phase2AdminTab} />
        )}
      </div>

      {documentPreview && (
        <div
          className="fixed inset-0 z-100 flex items-end justify-center bg-canvas/90 backdrop-blur-sm sm:items-center sm:p-4"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setDocumentPreview(null);
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="kyc-document-title"
            className="max-h-[90dvh] w-full max-w-4xl overflow-hidden rounded-t-[28px] border border-subtle bg-card p-4 shadow-2xl sm:rounded-[28px] sm:p-5"
          >
            <div className="mb-3 flex items-center justify-between">
              <h2
                id="kyc-document-title"
                className="text-sm font-extrabold text-ink"
              >
                {documentPreview.title}
              </h2>
              <button
                type="button"
                onClick={() => setDocumentPreview(null)}
                aria-label="Close document preview"
                className="flex h-8 w-8 items-center justify-center rounded-full bg-muted-surface text-ink-secondary hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {documentPreview.isPdf ? (
              <iframe
                title={documentPreview.title}
                src={documentPreview.url}
                className="h-[75dvh] w-full rounded-xl border border-subtle bg-canvas"
              />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={documentPreview.url}
                alt={documentPreview.title}
                className="mx-auto max-h-[75dvh] max-w-full rounded-xl object-contain"
              />
            )}
          </section>
        </div>
      )}
    </AppShell>
  );
}
