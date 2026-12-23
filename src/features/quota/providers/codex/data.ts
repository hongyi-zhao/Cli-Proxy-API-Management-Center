/**
 * Codex 额度数据层：用量窗口 + 套餐 + 重置积分（含消费流程）。
 * React-free / SCSS-free —— 由 tests/codexQuota.test.ts 直接消费。
 */

import type { TFunction } from 'i18next';
import type {
  AuthFileItem,
  CodexAccountCredits,
  CodexRateLimitInfo,
  CodexRateLimitResetCredit,
  CodexQuotaState,
  CodexUsageWindow,
  CodexQuotaWindow,
  CodexUsagePayload,
} from '@/types';
import { apiCallApi, authFilesApi, getApiCallErrorMessage } from '@/services/api';
import { guardConfigConnection } from '@/services/api/configValue';
import { isRecord } from '@/utils/helpers';
import {
  CODEX_RATE_LIMIT_RESET_CREDITS_URL,
  CODEX_RATE_LIMIT_RESET_CREDITS_CONSUME_URL,
  CODEX_SUBSCRIPTION_URL,
  CODEX_USAGE_URL,
  CODEX_REQUEST_HEADERS,
  normalizeNumberValue,
  normalizePlanType,
  normalizeStringValue,
  normalizeCodexResetCreditsPayload,
  selectableResetCredits,
  parseCodexUsagePayload,
  parseOffsetSecondsToMs,
  periodHoursFromSeconds,
  resolveResetMs,
  resolveCodexChatgptAccountId,
  resolveCodexPlanType,
  resolveCodexSubscriptionActiveUntil,
  formatCodexResetLabel,
  createStatusError,
  isCodexFile,
  isDisabledAuthFile,
} from '@/utils/quota';
import { normalizeAuthIndex } from '@/utils/authIndex';
import type { QuotaProviderData } from '../types';

const CODEX_OPTIONAL_REQUEST_TIMEOUT_MS = 8000;
const CODEX_DETAILS_INTERVAL_MS = 60_000;

type CodexResetCreditsData = {
  availableCount: number | null;
  applicableAvailableCount: number | null;
  credits: CodexRateLimitResetCredit[];
  error: string;
};

export type CodexQuotaData = {
  detailsSource: CodexQuotaState['detailsSource'];
  recoveryResetAt?: number;
  planType: string | null;
  subscriptionActiveUntil: string | number | null;
  creditBalance: string | null;
  creditsUnlimited: boolean;
  rateLimitResetCreditsAvailableCount: number | null;
  rateLimitResetCreditsApplicableAvailableCount: number | null;
  rateLimitResetCredits: CodexRateLimitResetCredit[];
  rateLimitResetCreditsError: string;
  windows: CodexQuotaWindow[];
};

const codexWindowResetAt = (window: CodexUsageWindow) =>
  resolveResetMs([window.reset_at, window.resetAt]) ??
  parseOffsetSecondsToMs(window.reset_after_seconds ?? window.resetAfterSeconds, Date.now());

export const buildCodexQuotaWindows = (
  payload: CodexUsagePayload,
  t: TFunction
): CodexQuotaWindow[] => {
  const FIVE_HOUR_SECONDS = 18000;
  const WEEK_SECONDS = 604800;
  const MIN_MONTH_SECONDS = 28 * 24 * 60 * 60;
  const MAX_MONTH_SECONDS = 31 * 24 * 60 * 60;
  const WINDOW_META = {
    codeFiveHour: { id: 'five-hour', labelKey: 'codex_quota.primary_window' },
    codeWeekly: { id: 'weekly', labelKey: 'codex_quota.secondary_window' },
    codeMonthly: { id: 'monthly', labelKey: 'codex_quota.team_secondary_window' },
    codeReviewFiveHour: {
      id: 'code-review-five-hour',
      labelKey: 'codex_quota.code_review_primary_window',
    },
    codeReviewWeekly: {
      id: 'code-review-weekly',
      labelKey: 'codex_quota.code_review_secondary_window',
    },
    codeReviewMonthly: {
      id: 'code-review-monthly',
      labelKey: 'codex_quota.code_review_team_secondary_window',
    },
  } as const;

  const rateLimit = payload.rate_limit ?? payload.rateLimit ?? undefined;
  const codeReviewLimit =
    payload.code_review_rate_limit ?? payload.codeReviewRateLimit ?? undefined;
  const additionalRateLimits = payload.additional_rate_limits ?? payload.additionalRateLimits ?? [];
  const windows: CodexQuotaWindow[] = [];

  const addWindow = (
    id: string,
    label: string,
    labelKey: string | undefined,
    labelParams: Record<string, string | number> | undefined,
    window?: CodexUsageWindow | null,
    limitReached?: boolean,
    allowed?: boolean
  ) => {
    if (!window) return;
    const resetLabel = formatCodexResetLabel(window);
    const usedPercentRaw = normalizeNumberValue(window.used_percent ?? window.usedPercent);
    const isLimitReached = Boolean(limitReached) || allowed === false;
    const usedPercent = usedPercentRaw ?? (isLimitReached && resetLabel !== '-' ? 100 : null);
    // Keep the raw instant beside the label — see utils/quota/resetInstants.
    const resetAtMs = codexWindowResetAt(window);
    const periodHours = periodHoursFromSeconds(
      window.limit_window_seconds ?? window.limitWindowSeconds
    );
    windows.push({
      id,
      label,
      labelKey,
      labelParams,
      usedPercent,
      resetAtMs,
      periodHours,
      resetLabel,
    });
  };

  const getWindowSeconds = (window?: CodexUsageWindow | null): number | null => {
    if (!window) return null;
    return normalizeNumberValue(window.limit_window_seconds ?? window.limitWindowSeconds);
  };

  const isMonthlyWindow = (window?: CodexUsageWindow | null): boolean => {
    const seconds = getWindowSeconds(window);
    return seconds !== null && seconds >= MIN_MONTH_SECONDS && seconds <= MAX_MONTH_SECONDS;
  };

  const selectSecondaryWindowMeta = <
    TWeekly extends { id: string; labelKey: string },
    TMonthly extends { id: string; labelKey: string },
  >(
    window: CodexUsageWindow | null | undefined,
    weeklyMeta: TWeekly,
    monthlyMeta: TMonthly
  ): TWeekly | TMonthly => (isMonthlyWindow(window) ? monthlyMeta : weeklyMeta);

  const rawLimitReached = rateLimit?.limit_reached ?? rateLimit?.limitReached;
  const rawAllowed = rateLimit?.allowed;

  const pickClassifiedWindows = (
    limitInfo?: CodexRateLimitInfo | null,
    options?: { allowOrderFallback?: boolean }
  ): { fiveHourWindow: CodexUsageWindow | null; weeklyWindow: CodexUsageWindow | null } => {
    const allowOrderFallback = options?.allowOrderFallback ?? true;
    const primaryWindow = limitInfo?.primary_window ?? limitInfo?.primaryWindow ?? null;
    const secondaryWindow = limitInfo?.secondary_window ?? limitInfo?.secondaryWindow ?? null;
    const rawWindows = [primaryWindow, secondaryWindow];

    let fiveHourWindow: CodexUsageWindow | null = null;
    let weeklyWindow: CodexUsageWindow | null = null;

    for (const window of rawWindows) {
      if (!window) continue;
      const seconds = getWindowSeconds(window);
      if (seconds === FIVE_HOUR_SECONDS && !fiveHourWindow) {
        fiveHourWindow = window;
      } else if ((seconds === WEEK_SECONDS || isMonthlyWindow(window)) && !weeklyWindow) {
        weeklyWindow = window;
      }
    }

    // For legacy payloads without window duration, fallback to primary/secondary ordering.
    if (allowOrderFallback) {
      if (!fiveHourWindow) {
        fiveHourWindow = primaryWindow && primaryWindow !== weeklyWindow ? primaryWindow : null;
      }
      if (!weeklyWindow) {
        weeklyWindow =
          secondaryWindow && secondaryWindow !== fiveHourWindow ? secondaryWindow : null;
      }
    }

    return { fiveHourWindow, weeklyWindow };
  };

  const rateWindows = pickClassifiedWindows(rateLimit);
  addWindow(
    WINDOW_META.codeFiveHour.id,
    t(WINDOW_META.codeFiveHour.labelKey),
    WINDOW_META.codeFiveHour.labelKey,
    undefined,
    rateWindows.fiveHourWindow,
    rawLimitReached,
    rawAllowed
  );
  const codeSecondaryWindowMeta = selectSecondaryWindowMeta(
    rateWindows.weeklyWindow,
    WINDOW_META.codeWeekly,
    WINDOW_META.codeMonthly
  );
  addWindow(
    codeSecondaryWindowMeta.id,
    t(codeSecondaryWindowMeta.labelKey),
    codeSecondaryWindowMeta.labelKey,
    undefined,
    rateWindows.weeklyWindow,
    rawLimitReached,
    rawAllowed
  );

  const codeReviewWindows = pickClassifiedWindows(codeReviewLimit);
  const codeReviewLimitReached = codeReviewLimit?.limit_reached ?? codeReviewLimit?.limitReached;
  const codeReviewAllowed = codeReviewLimit?.allowed;
  addWindow(
    WINDOW_META.codeReviewFiveHour.id,
    t(WINDOW_META.codeReviewFiveHour.labelKey),
    WINDOW_META.codeReviewFiveHour.labelKey,
    undefined,
    codeReviewWindows.fiveHourWindow,
    codeReviewLimitReached,
    codeReviewAllowed
  );
  const codeReviewSecondaryWindowMeta = selectSecondaryWindowMeta(
    codeReviewWindows.weeklyWindow,
    WINDOW_META.codeReviewWeekly,
    WINDOW_META.codeReviewMonthly
  );
  addWindow(
    codeReviewSecondaryWindowMeta.id,
    t(codeReviewSecondaryWindowMeta.labelKey),
    codeReviewSecondaryWindowMeta.labelKey,
    undefined,
    codeReviewWindows.weeklyWindow,
    codeReviewLimitReached,
    codeReviewAllowed
  );

  const normalizeWindowId = (raw: string) =>
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');

  if (Array.isArray(additionalRateLimits)) {
    additionalRateLimits.forEach((limitItem, index) => {
      const rateInfo = limitItem?.rate_limit ?? limitItem?.rateLimit ?? null;
      if (!rateInfo) return;

      const limitName =
        normalizeStringValue(limitItem?.limit_name ?? limitItem?.limitName) ??
        normalizeStringValue(limitItem?.metered_feature ?? limitItem?.meteredFeature) ??
        `additional-${index + 1}`;

      const idPrefix = normalizeWindowId(limitName) || `additional-${index + 1}`;
      const additionalWindows = pickClassifiedWindows(rateInfo);
      const additionalLimitReached = rateInfo.limit_reached ?? rateInfo.limitReached;
      const additionalAllowed = rateInfo.allowed;

      addWindow(
        `${idPrefix}-five-hour-${index}`,
        t('codex_quota.additional_primary_window', { name: limitName }),
        'codex_quota.additional_primary_window',
        { name: limitName },
        additionalWindows.fiveHourWindow,
        additionalLimitReached,
        additionalAllowed
      );
      const additionalSecondaryMeta = selectSecondaryWindowMeta(
        additionalWindows.weeklyWindow,
        { id: 'weekly', labelKey: 'codex_quota.additional_secondary_window' },
        { id: 'monthly', labelKey: 'codex_quota.additional_team_secondary_window' }
      );
      addWindow(
        `${idPrefix}-${additionalSecondaryMeta.id}-${index}`,
        t(additionalSecondaryMeta.labelKey, { name: limitName }),
        additionalSecondaryMeta.labelKey,
        { name: limitName },
        additionalWindows.weeklyWindow,
        additionalLimitReached,
        additionalAllowed
      );
    });
  }

  return windows;
};

export const normalizeCodexAccountCredits = (
  credits: CodexAccountCredits | null | undefined
): { balance: string | null; unlimited: boolean } => {
  const value = credits?.balance;
  const balance =
    typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : null;
  return {
    balance:
      balance && /^\d+(?:\.\d+)?$/.test(balance) && Number.isFinite(Number(balance))
        ? balance
        : null,
    unlimited: credits?.unlimited === true,
  };
};

export const buildCodexRequestHeader = (file: AuthFileItem): Record<string, string> => {
  const accountId = resolveCodexChatgptAccountId(file);
  const requestHeader: Record<string, string> = {
    ...CODEX_REQUEST_HEADERS,
  };
  if (accountId) {
    requestHeader['Chatgpt-Account-Id'] = accountId;
  }
  return requestHeader;
};

const parseCodexSubscriptionActiveUntil = (payload: unknown): string | number | null => {
  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    if (!trimmed) return null;
    try {
      return parseCodexSubscriptionActiveUntil(JSON.parse(trimmed));
    } catch {
      return null;
    }
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const subscription = payload as Record<string, unknown>;
  const value = subscription.active_until ?? subscription.activeUntil;
  const numberValue = normalizeNumberValue(value);
  if (numberValue !== null && numberValue !== 0) return numberValue;
  const stringValue = normalizeStringValue(value);
  return stringValue && stringValue !== '0' ? stringValue : null;
};

const fetchCodexSubscriptionActiveUntil = async (
  authIndex: string,
  accountId: string | null,
  requestHeader: Record<string, string>
): Promise<string | number | null> => {
  if (!accountId) return null;

  try {
    const result = await apiCallApi.request(
      {
        authIndex,
        method: 'GET',
        url: `${CODEX_SUBSCRIPTION_URL}?account_id=${encodeURIComponent(accountId)}`,
        header: requestHeader,
      },
      { timeout: CODEX_OPTIONAL_REQUEST_TIMEOUT_MS }
    );
    if (result.statusCode < 200 || result.statusCode >= 300) return null;
    return parseCodexSubscriptionActiveUntil(result.body ?? result.bodyText);
  } catch {
    return null;
  }
};

const fetchCodexResetCredits = async (
  authIndex: string,
  requestHeader: Record<string, string>,
  t: TFunction
): Promise<CodexResetCreditsData> => {
  try {
    const result = await apiCallApi.request(
      {
        authIndex,
        method: 'GET',
        url: CODEX_RATE_LIMIT_RESET_CREDITS_URL,
        header: {
          ...requestHeader,
          Accept: 'application/json',
          'OpenAI-Beta': 'codex-1',
          Originator: 'Codex Desktop',
        },
      },
      { timeout: CODEX_OPTIONAL_REQUEST_TIMEOUT_MS }
    );

    if (result.statusCode < 200 || result.statusCode >= 300) {
      return {
        availableCount: null,
        applicableAvailableCount: null,
        credits: [],
        error: getApiCallErrorMessage(result),
      };
    }

    const summary = normalizeCodexResetCreditsPayload(result.body ?? result.bodyText);
    if (summary.invalidPayload) {
      return {
        availableCount: null,
        applicableAvailableCount: null,
        credits: [],
        error: t('codex_quota.reset_credits_invalid_payload'),
      };
    }

    return {
      availableCount: summary.availableCount,
      applicableAvailableCount: summary.applicableAvailableCount,
      credits: summary.credits,
      error: '',
    };
  } catch (err: unknown) {
    return {
      availableCount: null,
      applicableAvailableCount: null,
      credits: [],
      error: err instanceof Error ? err.message : t('common.unknown_error'),
    };
  }
};

// Never infer a block from a rounded percentage, a review quota or a model-specific limit.
function recoveryResetAt(payload: CodexUsagePayload, data: CodexQuotaData): number | undefined {
  const limit = payload.rate_limit ?? payload.rateLimit;
  const reached = limit?.limit_reached ?? limit?.limitReached;
  if (
    !limit ||
    limit.allowed === true ||
    reached === false ||
    (limit.allowed !== false && reached !== true) ||
    payload.credits?.has_credits === true ||
    data.creditsUnlimited ||
    data.creditBalance === null ||
    Number(data.creditBalance) !== 0 ||
    data.rateLimitResetCreditsAvailableCount !== 0 ||
    data.rateLimitResetCreditsApplicableAvailableCount !== 0 ||
    data.rateLimitResetCreditsError ||
    data.rateLimitResetCredits.length > 0
  )
    return;
  const blocked = [
    limit.primary_window ?? limit.primaryWindow,
    limit.secondary_window ?? limit.secondaryWindow,
  ].filter(
    (w): w is CodexUsageWindow =>
      !!w && normalizeNumberValue(w.used_percent ?? w.usedPercent) === 100
  );
  if (!blocked.length) return;
  const reset = Math.min(...blocked.map((w) => codexWindowResetAt(w) ?? 0));
  return Number.isFinite(reset) && reset > Date.now() ? reset : undefined;
}

const fetchCodexQuota = async (
  file: AuthFileItem,
  t: TFunction,
  previous?: CodexQuotaState
): Promise<CodexQuotaData> => {
  const rawAuthIndex = file['auth_index'] ?? file.authIndex;
  const authIndex = normalizeAuthIndex(rawAuthIndex);
  if (!authIndex) {
    throw new Error(t('codex_quota.missing_auth_index'));
  }

  const planTypeFromFile = resolveCodexPlanType(file);
  const subscriptionActiveUntilFromFile = resolveCodexSubscriptionActiveUntil(file);
  const accountId = resolveCodexChatgptAccountId(file);
  const requestHeader = buildCodexRequestHeader(file);
  const startedAt = Date.now();
  const source = previous?.detailsSource;
  const cached =
    previous?.status === 'success' &&
    // A manual recovery check must be able to discover a newly granted reset immediately.
    previous.recoveryResetAt === undefined &&
    source?.authIndex === authIndex &&
    source.accountId === accountId &&
    startedAt >= source.startedAt &&
    startedAt - source.startedAt < CODEX_DETAILS_INTERVAL_MS
      ? previous
      : undefined;

  const [result, liveSubscriptionActiveUntil] = await Promise.all([
    apiCallApi.request({
      authIndex,
      method: 'GET',
      url: CODEX_USAGE_URL,
      header: requestHeader,
    }),
    cached
      ? cached.subscriptionActiveUntil
      : fetchCodexSubscriptionActiveUntil(authIndex, accountId, requestHeader),
  ]);

  if (result.statusCode < 200 || result.statusCode >= 300) {
    throw createStatusError(getApiCallErrorMessage(result), result.statusCode);
  }

  const payload = parseCodexUsagePayload(result.body ?? result.bodyText);
  if (!payload) {
    throw new Error(t('codex_quota.empty_windows'));
  }

  const planTypeFromUsage = normalizePlanType(payload.plan_type ?? payload.planType);
  const accountCredits = normalizeCodexAccountCredits(payload.credits);
  const resetCredits = payload.rate_limit_reset_credits ?? payload.rateLimitResetCredits ?? null;
  const usageResetCreditsData = normalizeCodexResetCreditsPayload(resetCredits);
  // Always read live usage. Recheck grant details early if the usage summary changed.
  const resetCreditsData =
    cached &&
    (usageResetCreditsData.availableCount === null ||
      usageResetCreditsData.availableCount === cached.rateLimitResetCreditsAvailableCount)
      ? {
          availableCount: cached.rateLimitResetCreditsAvailableCount ?? null,
          applicableAvailableCount: cached.rateLimitResetCreditsApplicableAvailableCount ?? null,
          credits: cached.rateLimitResetCredits ?? [],
          error: cached.rateLimitResetCreditsError ?? '',
        }
      : await fetchCodexResetCredits(authIndex, requestHeader, t);
  const resetCreditsCountFromDetails =
    resetCreditsData.credits.length > 0 ? resetCreditsData.credits.length : null;
  const rateLimitResetCreditsAvailableCount =
    resetCreditsData.availableCount ??
    resetCreditsCountFromDetails ??
    usageResetCreditsData.availableCount;
  const rateLimitResetCreditsApplicableAvailableCount =
    usageResetCreditsData.applicableAvailableCount ??
    resetCreditsData.applicableAvailableCount ??
    rateLimitResetCreditsAvailableCount;
  const planType = planTypeFromUsage ?? planTypeFromFile;
  const subscriptionActiveUntil = liveSubscriptionActiveUntil ?? subscriptionActiveUntilFromFile;
  const windows = buildCodexQuotaWindows(payload, t);
  const data: CodexQuotaData = {
    detailsSource: cached?.detailsSource ?? { authIndex, accountId, startedAt },
    planType,
    subscriptionActiveUntil,
    creditBalance: accountCredits.balance,
    creditsUnlimited: accountCredits.unlimited,
    rateLimitResetCreditsAvailableCount,
    rateLimitResetCreditsApplicableAvailableCount,
    rateLimitResetCredits: resetCreditsData.credits,
    rateLimitResetCreditsError: resetCreditsData.error,
    windows,
  };
  // A grant can show up in the usage summary before the details endpoint catches up.
  if (!usageResetCreditsData.availableCount && !resetCreditsData.applicableAvailableCount) {
    data.recoveryResetAt = recoveryResetAt(payload, data);
  }
  return data;
};

const createCodexRedeemRequestId = (): string => {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }

  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const value = Math.floor(Math.random() * 16);
    const segment = char === 'x' ? value : (value & 0x3) | 0x8;
    return segment.toString(16);
  });
};

const consumeCodexRateLimitResetCredit = async (
  file: AuthFileItem,
  t: TFunction,
  creditId: string
): Promise<string> => {
  if (typeof creditId !== 'string' || !creditId.trim()) {
    throw new Error(t('codex_quota.reset_not_confirmed'));
  }
  const rawAuthIndex = file['auth_index'] ?? file.authIndex;
  const authIndex = normalizeAuthIndex(rawAuthIndex);
  if (!authIndex) {
    throw new Error(t('codex_quota.missing_auth_index'));
  }

  const requestHeader = buildCodexRequestHeader(file);

  const result = await apiCallApi.request({
    authIndex,
    method: 'POST',
    url: CODEX_RATE_LIMIT_RESET_CREDITS_CONSUME_URL,
    header: requestHeader,
    data: JSON.stringify({
      credit_id: creditId.trim(),
      redeem_request_id: createCodexRedeemRequestId(),
    }),
  });

  if (result.statusCode < 200 || result.statusCode >= 300) {
    throw createStatusError(getApiCallErrorMessage(result), result.statusCode);
  }
  const code = isRecord(result.body) ? result.body.code : undefined;
  if (code !== 'reset' && code !== 'already_redeemed') {
    throw new Error(t('codex_quota.reset_not_confirmed'));
  }
  return authIndex;
};

const resetCodexQuota = async (
  file: AuthFileItem,
  t: TFunction,
  creditId: string
): Promise<CodexQuotaState> => {
  const assertConnection = guardConfigConnection();
  const authIndex = await consumeCodexRateLimitResetCredit(file, t, creditId);
  try {
    // Never clear a different connection's cooldown after awaiting redemption.
    assertConnection();
    const result = await authFilesApi.resetCooldown(authIndex);
    assertConnection();
    if (result.status !== 'ok' || result.auth_index !== authIndex) {
      throw new Error('Invalid cooldown reset response');
    }
  } catch {
    // Redemption already succeeded: direct the operator to the existing clear action.
    return CODEX_CONFIG.buildErrorState(t('codex_quota.reset_cooldown_failed'));
  }
  try {
    const data = await fetchCodexQuota(file, t);
    if (!data.rateLimitResetCreditsError) return CODEX_CONFIG.buildSuccessState(data);
  } catch {
    // The credit was spent; only the read should be retried.
  }
  return CODEX_CONFIG.buildErrorState(t('codex_quota.reset_refresh_failed'));
};

export const CODEX_CONFIG: QuotaProviderData<CodexQuotaState, CodexQuotaData> = {
  type: 'codex',
  i18nPrefix: 'codex_quota',
  filterFn: (file) => isCodexFile(file) && !isDisabledAuthFile(file),
  fetchQuota: fetchCodexQuota,
  resetQuota: resetCodexQuota,
  canResetQuota: (quota) =>
    (quota.rateLimitResetCreditsAvailableCount ?? 0) > 0 &&
    selectableResetCredits(quota.rateLimitResetCredits ?? []).length > 0,
  storeSelector: (state) => state.codexQuota,
  storeSetter: 'setCodexQuota',
  buildLoadingState: () => ({
    status: 'loading',
    windows: [],
    rateLimitResetCredits: [],
    rateLimitResetCreditsError: '',
  }),
  buildSuccessState: (data) => ({
    status: 'success',
    recoveryResetAt: data.recoveryResetAt,
    detailsSource: data.detailsSource,
    windows: data.windows,
    planType: data.planType,
    subscriptionActiveUntil: data.subscriptionActiveUntil,
    creditBalance: data.creditBalance,
    creditsUnlimited: data.creditsUnlimited,
    rateLimitResetCreditsAvailableCount: data.rateLimitResetCreditsAvailableCount,
    rateLimitResetCreditsApplicableAvailableCount:
      data.rateLimitResetCreditsApplicableAvailableCount,
    rateLimitResetCredits: data.rateLimitResetCredits,
    rateLimitResetCreditsError: data.rateLimitResetCreditsError,
  }),
  buildErrorState: (message, status) => ({
    status: 'error',
    windows: [],
    rateLimitResetCredits: [],
    rateLimitResetCreditsError: '',
    error: message,
    errorStatus: status,
  }),
};
