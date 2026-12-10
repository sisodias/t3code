import type { SubscriptionBillingDateEntry } from "@t3tools/contracts";
import {
  CHATGPT_USAGE_URL,
  nativeUsageAccountIdentity,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";
import { T, useGT } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";
import { useEffect } from "react";

import {
  getClientSettings,
  updateClientSettings,
  useClientSettings,
} from "../../hooks/useSettings";
import { ensureLocalApi } from "../../localApi";
import { Button } from "../ui/button";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const LEGACY_STORAGE_PREFIX = "t3code:billing-date:v1:";
const billingDateFormat = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});

type BillingAccount = {
  readonly key: string;
  readonly fallbackKey: string;
  readonly name: string;
  readonly provider: "ChatGPT" | "Claude";
  readonly paidThrough: string | undefined;
  readonly checkedAt: string;
};

function isValidIsoTimestamp(value: string | undefined): value is string {
  return typeof value === "string" && value.length > 0 && Number.isFinite(Date.parse(value));
}

function readLegacyLocalStorageDate(key: string): string | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const raw = window.localStorage.getItem(`${LEGACY_STORAGE_PREFIX}${key}`);
    if (!raw) return undefined;
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "string" && ISO_DATE_RE.test(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function billingAccounts(presentations: LimitPresentations): BillingAccount[] {
  const rows = new Map<string, BillingAccount>();
  const resolveIdentity = nativeUsageAccountIdentity(presentations);
  for (const [, presentation] of presentations) {
    for (const instance of presentation.serverConfig?.providers ?? []) {
      const auth = instance.auth;
      if (
        !instance.enabled ||
        auth.status !== "authenticated" ||
        auth.endpoint ||
        auth.label === "ChatGPT Free Subscription"
      )
        continue;
      const chatGpt =
        instance.driver === "codex" &&
        (auth.type === "chatgpt" || instance.usageLimits?.externalUsage?.url === CHATGPT_USAGE_URL);
      const claude =
        instance.driver === "claudeAgent" &&
        auth.label?.startsWith("Claude ") &&
        auth.label.endsWith(" Subscription") &&
        auth.label !== "Claude Free Subscription";
      if (!chatGpt && !claude) continue;
      const identity = resolveIdentity(instance);
      const fallbackKey = `${instance.driver}:${instance.instanceId}`;
      const key = identity ?? fallbackKey;
      const previous = rows.get(key);
      const paidThrough = isValidIsoTimestamp(auth.paidThrough) ? auth.paidThrough : undefined;
      // Several environments can probe the same subscription. Prefer the freshest dated observation.
      if (
        previous &&
        (!paidThrough || (previous.paidThrough && previous.checkedAt >= instance.checkedAt))
      )
        continue;
      rows.set(key, {
        key,
        fallbackKey,
        name: instance.displayName?.trim() || instance.instanceId,
        provider: chatGpt ? "ChatGPT" : "Claude",
        paidThrough,
        checkedAt: instance.checkedAt,
      });
    }
  }
  return [...rows.values()];
}

function pickFresherTimestamp(a: string | undefined, b: string | undefined): string | undefined {
  if (!isValidIsoTimestamp(a)) return isValidIsoTimestamp(b) ? b : undefined;
  if (!isValidIsoTimestamp(b)) return a;
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

function buildEntry(
  recordedDate: string | undefined,
  paidThrough: string | undefined,
): SubscriptionBillingDateEntry | undefined {
  const cleanRecorded = recordedDate && ISO_DATE_RE.test(recordedDate) ? recordedDate : undefined;
  const cleanPaidThrough = isValidIsoTimestamp(paidThrough) ? paidThrough : undefined;
  if (!cleanRecorded && !cleanPaidThrough) return undefined;
  return {
    ...(cleanRecorded ? { recordedDate: cleanRecorded } : {}),
    ...(cleanPaidThrough ? { paidThrough: cleanPaidThrough } : {}),
    updatedAt: new Date().toISOString(),
  };
}

function BillingRow({
  account,
  stored,
  now,
}: {
  readonly account: BillingAccount;
  readonly stored: SubscriptionBillingDateEntry | undefined;
  readonly now: number;
}) {
  const gt = useGT();
  const effectivePaidThrough = pickFresherTimestamp(account.paidThrough, stored?.paidThrough);
  const savedDate = stored?.recordedDate ?? "";
  const isStalePaidThrough =
    effectivePaidThrough !== undefined && Date.parse(effectivePaidThrough) < now;
  const url =
    account.provider === "Claude"
      ? "https://claude.ai/settings/billing"
      : "https://chatgpt.com/#settings/Account";

  const handleDateChange = (nextValue: string) => {
    const current = getClientSettings().subscriptionBillingDates;
    const existing = current[account.key] ?? current[account.fallbackKey];
    const nextEntry = buildEntry(
      nextValue,
      pickFresherTimestamp(account.paidThrough, existing?.paidThrough),
    );
    const nextMap: Record<string, SubscriptionBillingDateEntry> = { ...current };
    if (account.fallbackKey !== account.key) {
      delete nextMap[account.fallbackKey];
    }
    if (nextEntry) {
      nextMap[account.key] = nextEntry;
    } else {
      delete nextMap[account.key];
    }
    void updateClientSettings({ subscriptionBillingDates: nextMap });
  };

  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2 text-sm">
      <div className="min-w-0">
        <span className="break-words font-medium">{account.name}</span>
        <span className="ms-2 text-xs text-muted-foreground">{account.provider}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {effectivePaidThrough ? (
          <time
            dateTime={effectivePaidThrough}
            className={isStalePaidThrough ? "text-muted-foreground" : undefined}
          >
            {gt`Last reported paid through ${{
              date: billingDateFormat.format(new Date(effectivePaidThrough)),
            }}`}
          </time>
        ) : null}
        <label className="flex items-center gap-2 text-muted-foreground">
          <T>Your date</T>
          <input
            type="date"
            aria-label={gt`Billing date for ${{ account: account.name }}`}
            aria-description={gt`Saved in client settings`}
            value={savedDate}
            className="rounded-md border border-input bg-transparent px-2 py-1 text-foreground"
            onChange={(event) => handleDateChange(event.currentTarget.value)}
          />
        </label>
        <Button
          variant="ghost-muted"
          size="xs"
          aria-label={gt`Open ${{ provider: account.provider }} billing for ${{ account: account.name }}`}
          onClick={() => void ensureLocalApi().shell.openExternal(url)}
        >
          <T>Billing</T>
          <ExternalLinkIcon className="size-3" aria-hidden />
        </Button>
      </div>
    </li>
  );
}

export function UsageBillingDates({
  presentations,
  now,
}: {
  readonly presentations: LimitPresentations;
  readonly now: number;
}) {
  const accounts = billingAccounts(presentations);
  const storedDates = useClientSettings((settings) => settings.subscriptionBillingDates);

  // Persist freshly detected paidThrough timestamps and migrate any fallback/legacy localStorage dates
  // into ClientSettings so once data is found or recorded, it stays permanently across restarts and failed probes.
  useEffect(() => {
    if (accounts.length === 0) return;
    const current = getClientSettings().subscriptionBillingDates;
    let nextMap: Record<string, SubscriptionBillingDateEntry> | null = null;
    const ensureMutable = () => {
      if (nextMap === null) nextMap = { ...current };
      return nextMap;
    };

    for (const account of accounts) {
      const primary = current[account.key];
      const fallback = account.fallbackKey !== account.key ? current[account.fallbackKey] : undefined;
      const legacyDate =
        primary?.recordedDate ??
        fallback?.recordedDate ??
        readLegacyLocalStorageDate(account.key) ??
        (account.fallbackKey !== account.key
          ? readLegacyLocalStorageDate(account.fallbackKey)
          : undefined);
      const mergedPaidThrough = pickFresherTimestamp(
        account.paidThrough,
        pickFresherTimestamp(primary?.paidThrough, fallback?.paidThrough),
      );
      const needsUpdate =
        primary?.recordedDate !== legacyDate ||
        primary?.paidThrough !== mergedPaidThrough ||
        fallback !== undefined;
      if (!needsUpdate) continue;
      const entry = buildEntry(legacyDate, mergedPaidThrough);
      const target = ensureMutable();
      if (account.fallbackKey !== account.key) {
        delete target[account.fallbackKey];
      }
      if (entry) {
        target[account.key] = entry;
      }
    }

    if (nextMap !== null) {
      void updateClientSettings({ subscriptionBillingDates: nextMap });
    }
  }, [accounts]);

  if (accounts.length === 0) return null;
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-medium">
        <T>Subscription billing dates</T>
      </h2>
      <ul className="divide-y divide-border rounded-xl border px-4">
        {accounts.map((account) => (
          <BillingRow
            key={account.key}
            account={account}
            stored={
              storedDates[account.key] ??
              (account.fallbackKey !== account.key ? storedDates[account.fallbackKey] : undefined)
            }
            now={now}
          />
        ))}
      </ul>
    </section>
  );
}
