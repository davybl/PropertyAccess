"use client";

import { useCallback, useEffect, useState } from "react";

interface CaretakerUnit {
  id: string;
  unit_label: string;
  unit_type: string;
}

const categories = [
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
  "w-full min-w-0 rounded-xl border border-subtle bg-canvas px-3 py-2.5 text-sm text-ink outline-none focus:border-emerald-brand";
const buttonClass =
  "inline-flex min-h-10 items-center justify-center rounded-xl bg-emerald-brand px-4 py-2 text-sm font-bold text-white disabled:opacity-50";

function currentMonth() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Nairobi",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date());
  return `${parts.find((part) => part.type === "year")?.value}-${parts.find((part) => part.type === "month")?.value}`;
}

export function CaretakerWorkspace() {
  const [propertyCode, setPropertyCode] = useState("");
  const [pin, setPin] = useState("");
  const [units, setUnits] = useState<CaretakerUnit[]>([]);
  const [selectedUnit, setSelectedUnit] = useState("");
  const [category, setCategory] = useState(categories[0]);
  const [customCategory, setCustomCategory] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [beforePhoto, setBeforePhoto] = useState<File | null>(null);
  const [afterPhoto, setAfterPhoto] = useState<File | null>(null);
  const [readingByUnit, setReadingByUnit] = useState<Record<string, string>>({});
  const [signedIn, setSignedIn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadWorkspace = useCallback(async () => {
    try {
      const response = await fetch("/api/caretaker/workspace", { cache: "no-store" });
      const result = (await response.json()) as {
        ok?: boolean;
        error?: string;
        units?: CaretakerUnit[];
      };
      setError("");
      if (!response.ok) {
        if (response.status === 401) {
          setSignedIn(false);
          return;
        }
        throw new Error(result.error || "Caretaker workspace could not be loaded.");
      }
      setUnits(result.units ?? []);
      setSelectedUnit((current) => current || result.units?.[0]?.id || "");
      setSignedIn(true);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Caretaker workspace could not be loaded.");
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadWorkspace(), 0);
    return () => window.clearTimeout(timer);
  }, [loadWorkspace]);

  async function signIn(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/caretaker/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ propertyCode, pin }),
      });
      const result = (await response.json()) as { ok?: boolean; error?: string };
      if (!response.ok) throw new Error(result.error || "Caretaker sign-in failed.");
      setPin("");
      await loadWorkspace();
    } catch (signInError) {
      setError(signInError instanceof Error ? signInError.message : "Caretaker sign-in failed.");
    } finally {
      setBusy(false);
    }
  }

  async function postAction(action: string, values: Record<string, unknown>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/caretaker/workspace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...values }),
      });
      const result = (await response.json()) as { ok?: boolean; error?: string };
      if (!response.ok) throw new Error(result.error || "Could not save your update.");
      setNotice("Update sent to the property manager.");
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : "Could not save your update.");
    } finally {
      setBusy(false);
    }
  }

  async function submitIssue(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    const form = new FormData();
    form.set("unitId", selectedUnit);
    form.set("category", category === "Other" && customCategory.trim() ? customCategory.trim() : category);
    form.set("title", title);
    form.set("description", description);
    if (beforePhoto) form.set("beforePhoto", beforePhoto);
    if (afterPhoto) form.set("afterPhoto", afterPhoto);
    try {
      const response = await fetch("/api/caretaker/workspace", { method: "POST", body: form });
      const result = (await response.json()) as { ok?: boolean; error?: string };
      if (!response.ok) throw new Error(result.error || "Repair issue could not be saved.");
      setTitle("");
      setDescription("");
      setCustomCategory("");
      setBeforePhoto(null);
      setAfterPhoto(null);
      setNotice("Repair issue sent to the property manager.");
    } catch (issueError) {
      setError(issueError instanceof Error ? issueError.message : "Repair issue could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/caretaker/session", { method: "DELETE" });
      if (!response.ok) throw new Error("Could not end caretaker session.");
      setUnits([]);
      setSignedIn(false);
      setNotice("");
    } catch (signOutError) {
      setError(signOutError instanceof Error ? signOutError.message : "Could not end caretaker session.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto w-full max-w-3xl min-w-0 px-3 py-6 sm:px-6 sm:py-10">
      <header className="mb-5 rounded-2xl border border-subtle bg-card p-5">
        <p className="text-[10px] font-black uppercase tracking-[0.18em] text-emerald-brand">PropertyAccess</p>
        <h1 className="mt-1 text-xl font-black text-ink">Caretaker workspace</h1>
        <p className="mt-2 text-xs leading-5 text-ink-secondary">Record water readings, flag vacant units, and report repairs. Rent, tenant contacts, and payment details are not shown here.</p>
      </header>

      {error && <p role="alert" className="mb-4 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300">{error}</p>}
      {notice && <p role="status" className="mb-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200">{notice}</p>}

      {!signedIn ? (
        <form onSubmit={signIn} className="grid gap-3 rounded-2xl border border-subtle bg-card p-5">
          <h2 className="font-bold text-ink">Property sign-in</h2>
          <label className="grid gap-1.5 text-xs font-semibold text-ink-secondary">Property code<input className={inputClass} required autoCapitalize="characters" maxLength={16} value={propertyCode} onChange={(event) => setPropertyCode(event.target.value.toUpperCase())} /></label>
          <label className="grid gap-1.5 text-xs font-semibold text-ink-secondary">Caretaker PIN<input className={inputClass} required type="password" inputMode="numeric" autoComplete="current-password" maxLength={6} value={pin} onChange={(event) => setPin(event.target.value.replace(/\D/g, "").slice(0, 6))} /></label>
          <button className={buttonClass} disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
          <p className="text-[10px] leading-5 text-ink-secondary">Ask the property manager for the property code and your 4–6 digit PIN.</p>
        </form>
      ) : (
        <div className="grid gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-subtle bg-card p-4">
            <div><h2 className="font-bold text-ink">Assigned units</h2><p className="text-xs text-ink-secondary">Only unit labels and types are available.</p></div>
            <button type="button" className="rounded-xl border border-subtle px-3 py-2 text-xs font-bold text-ink-secondary" disabled={busy} onClick={() => void signOut()}>Sign out</button>
          </div>
          {units.length === 0 ? (
            <div className="rounded-2xl border border-subtle bg-card p-5"><h2 className="font-bold text-ink">No units assigned</h2><p className="mt-1 text-xs text-ink-secondary">Contact the property manager to add units.</p></div>
          ) : (
            <>
              <section className="grid gap-3">
                {units.map((unit) => (
                  <article key={unit.id} className="grid min-w-0 gap-3 rounded-2xl border border-subtle bg-card p-4 sm:grid-cols-[1fr_auto] sm:items-end">
                    <div className="min-w-0"><h3 className="break-words font-bold text-ink">{unit.unit_label}</h3><p className="text-xs text-ink-secondary">{unit.unit_type}</p></div>
                    <button type="button" className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs font-bold text-amber-300" disabled={busy} onClick={() => void postAction("flag_vacant", { unitId: unit.id })}>Flag as vacant</button>
                    <div className="grid min-w-0 gap-2 sm:col-span-2 sm:grid-cols-[1fr_auto]">
                      <label className="grid gap-1.5 text-xs font-semibold text-ink-secondary">Current water meter reading<input className={inputClass} type="number" min="0" step="any" value={readingByUnit[unit.id] ?? ""} onChange={(event) => setReadingByUnit({ ...readingByUnit, [unit.id]: event.target.value })} /></label>
                      <button type="button" className={buttonClass} disabled={busy || readingByUnit[unit.id] === undefined || readingByUnit[unit.id] === ""} onClick={() => void postAction("record_water_reading", { unitId: unit.id, billingMonth: currentMonth(), currentReading: Number(readingByUnit[unit.id]) })}>Send reading</button>
                    </div>
                  </article>
                ))}
              </section>

              <form onSubmit={submitIssue} className="grid min-w-0 gap-3 rounded-2xl border border-subtle bg-card p-5">
                <div><h2 className="font-bold text-ink">Report a repair</h2><p className="mt-1 text-xs text-ink-secondary">Photos must be JPEG, PNG, WebP, or AVIF and no larger than 5 MB each.</p></div>
                <label className="grid gap-1.5 text-xs font-semibold text-ink-secondary">Unit<select className={inputClass} required value={selectedUnit} onChange={(event) => setSelectedUnit(event.target.value)}>{units.map((unit) => <option key={unit.id} value={unit.id}>{unit.unit_label} · {unit.unit_type}</option>)}</select></label>
                <label className="grid gap-1.5 text-xs font-semibold text-ink-secondary">Issue category<select className={inputClass} value={category} onChange={(event) => setCategory(event.target.value)}>{categories.map((item) => <option key={item}>{item}</option>)}</select></label>
                {category === "Other" && <label className="grid gap-1.5 text-xs font-semibold text-ink-secondary">Custom category<input className={inputClass} maxLength={60} value={customCategory} onChange={(event) => setCustomCategory(event.target.value)} /></label>}
                <label className="grid gap-1.5 text-xs font-semibold text-ink-secondary">Title<input className={inputClass} required maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
                <label className="grid gap-1.5 text-xs font-semibold text-ink-secondary">Description<textarea className={inputClass} rows={3} maxLength={2000} value={description} onChange={(event) => setDescription(event.target.value)} /></label>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="grid gap-1.5 text-xs font-semibold text-ink-secondary">Before photo<input className={inputClass} type="file" accept="image/jpeg,image/png,image/webp,image/avif" onChange={(event) => setBeforePhoto(event.target.files?.[0] ?? null)} /></label>
                  <label className="grid gap-1.5 text-xs font-semibold text-ink-secondary">After photo<input className={inputClass} type="file" accept="image/jpeg,image/png,image/webp,image/avif" onChange={(event) => setAfterPhoto(event.target.files?.[0] ?? null)} /></label>
                </div>
                <button className={buttonClass} disabled={busy}>{busy ? "Sending…" : "Send repair report"}</button>
              </form>
            </>
          )}
        </div>
      )}
    </main>
  );
}
