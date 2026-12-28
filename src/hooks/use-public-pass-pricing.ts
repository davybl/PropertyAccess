"use client";

import { useEffect, useState } from "react";
import type { PropertyCategory } from "@/types/property";

interface PublicPricingRule {
  rule_key: string;
  rule_type: string;
  value: number | string;
  duration_days: number | null;
}

export function usePublicPassPricing(category?: PropertyCategory) {
  const [pricing, setPricing] = useState<{
    amountKes: number;
    durationDays: number;
  } | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/pricing", { cache: "no-store" })
      .then(async (response) => {
        const result = (await response.json()) as {
          ok?: boolean;
          rules?: PublicPricingRule[];
          error?: string;
        };
        if (!response.ok || !result.ok) {
          throw new Error(result.error || "Public pricing could not be loaded.");
        }
        const key = category ? `pass_${category}` : "pass_default";
        const rule =
          result.rules?.find(
            (item) => item.rule_key === key && item.rule_type === "fixed_kes"
          ) ??
          result.rules?.find(
            (item) =>
              item.rule_key === "pass_default" &&
              item.rule_type === "fixed_kes"
          );
        if (!rule) throw new Error("No active category pass price was returned.");
        if (active) {
          setPricing({
            amountKes: Number(rule.value),
            durationDays: rule.duration_days ?? 7,
          });
        }
      })
      .catch((error: unknown) => {
        console.error("Could not load category pass pricing.", error);
      });

    return () => {
      active = false;
    };
  }, [category]);

  return pricing;
}
