import React, { useEffect, useRef, useState } from 'react';
import { initializePaddle } from '@paddle/paddle-js';

type Plan = { id: '1month' | '3months' | '12months'; priceId: string; billing: 'month' | 'quarter' | 'one-time' };
type PendingPlanId = Plan['id'] | 'lifetime';
type PaddleConfig = { configured: boolean; environment: 'sandbox'; clientToken?: string; plans: Plan[] };
type PaddleRuntime = {
  Checkout: { open: (args: Record<string, unknown>) => void };
  PricePreview?: (args: Record<string, unknown>) => Promise<unknown>;
};
type PriceLabels = Record<string, string>;

export function isCurrentPaddleSessionAction(actionEpoch: number, currentEpoch: number): boolean {
  return Number.isSafeInteger(actionEpoch) && Number.isSafeInteger(currentEpoch) && actionEpoch === currentEpoch;
}

const PLAN_LABELS: Record<PendingPlanId, { title: string; description: string }> = {
  '1month': { title: 'Premium на 1 месяц', description: 'Месячный доступ' },
  '3months': { title: 'Premium на 3 месяца', description: 'Доступ на квартал' },
  '12months': { title: 'Premium на 12 месяцев', description: 'Разовый платёж, без автопродления' },
  lifetime: { title: 'Старый тариф — требуется сверка', description: 'Новые покупки этого тарифа отключены' }
};

function formattedTotal(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const direct = record.formattedTotals;
  if (direct && typeof direct === 'object') {
    const totals = direct as Record<string, unknown>;
    for (const key of ['total', 'grandTotal', 'grand_total']) {
      if (typeof totals[key] === 'string') return totals[key] as string;
    }
  }
  const details = record.data && typeof record.data === 'object' ? record.data as Record<string, unknown> : record;
  const detailTotals = details.details && typeof details.details === 'object'
    ? (details.details as Record<string, unknown>).totals as Record<string, unknown> | undefined : undefined;
  if (detailTotals) {
    for (const key of ['total', 'grandTotal', 'grand_total']) {
      if (typeof detailTotals[key] === 'string') return detailTotals[key] as string;
    }
  }
  const lineItems = details.lineItems || details.line_items;
  if (Array.isArray(lineItems) && lineItems.length > 0) {
    const item = lineItems[0] as Record<string, unknown>;
    const totals = item.formattedTotals && typeof item.formattedTotals === 'object'
      ? item.formattedTotals as Record<string, unknown> : null;
    if (totals && typeof totals.total === 'string') return totals.total;
  }
  return null;
}

export const PaddleSubscriptionPanel: React.FC<{ email: string }> = ({ email }) => {
  const [config, setConfig] = useState<PaddleConfig | null>(null);
  const [prices, setPrices] = useState<PriceLabels>({});
  const [loading, setLoading] = useState(true);
  const [busyPlan, setBusyPlan] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [premiumActive, setPremiumActive] = useState(false);
  const [premiumUntil, setPremiumUntil] = useState<string | null>(null);
  const [billingManageable, setBillingManageable] = useState(false);
  const [billingNeedsAttention, setBillingNeedsAttention] = useState(false);
  const [pendingCheckoutStatus, setPendingCheckoutStatus] = useState<string | null>(null);
  const [pendingCheckoutPlan, setPendingCheckoutPlan] = useState<PendingPlanId | null>(null);
  const [pendingCancelBusy, setPendingCancelBusy] = useState(false);
  const [portalBusy, setPortalBusy] = useState(false);
  const paddleRef = useRef<PaddleRuntime | null>(null);
  const mountedRef = useRef(true);
  const sessionEpoch = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;
    const load = async () => {
      const loadEpoch = sessionEpoch.current;
      try {
        const [response, statusResponse] = await Promise.all([
          fetch('/api/paddle/config', { credentials: 'include' }),
          fetch('/api/billing/status', { credentials: 'include' })
        ]);
        const [next, status] = await Promise.all([
          response.json() as Promise<PaddleConfig>,
          statusResponse.json() as Promise<{ premiumActive?: boolean; premiumUntil?: string | null; billingManageable?: boolean; billingNeedsAttention?: boolean; pendingCheckoutStatus?: string | null; pendingCheckoutPlan?: PendingPlanId | null }>
        ]);
        if (!response.ok || !statusResponse.ok) throw new Error('paddle_status_unavailable');
        if (cancelled || !isCurrentPaddleSessionAction(loadEpoch, sessionEpoch.current)) return;
        if (!cancelled && isCurrentPaddleSessionAction(loadEpoch, sessionEpoch.current)) {
          setPremiumActive(status.premiumActive === true);
          setPremiumUntil(typeof status.premiumUntil === 'string' ? status.premiumUntil : null);
          setBillingManageable(status.billingManageable === true);
          setBillingNeedsAttention(status.billingNeedsAttention === true);
          setPendingCheckoutStatus(status.pendingCheckoutStatus || null);
          setPendingCheckoutPlan(status.pendingCheckoutPlan || null);
        }
        if (!next.configured || next.environment !== 'sandbox' || !next.clientToken?.startsWith('test_')) {
          if (!cancelled) setConfig({ configured: false, environment: 'sandbox', plans: [] });
          return;
        }
        const paddle = await initializePaddle({ token: next.clientToken, environment: 'sandbox' });
        if (cancelled || !isCurrentPaddleSessionAction(loadEpoch, sessionEpoch.current)) return;
        if (!paddle) throw new Error('paddle_sdk_initialization_failed');
        paddleRef.current = paddle as unknown as PaddleRuntime;
        setConfig(next);

        const runtime = paddle as unknown as PaddleRuntime;
        if (typeof runtime.PricePreview === 'function') {
          const previews = await Promise.all(next.plans.map(async plan => {
            try {
              // No country is forced here: Paddle can localize using the visitor's IP.
              const preview = await runtime.PricePreview!({ items: [{ priceId: plan.priceId, quantity: 1 }] });
              return [plan.id, formattedTotal(preview)] as const;
            } catch {
              return [plan.id, null] as const;
            }
          }));
          if (!cancelled && isCurrentPaddleSessionAction(loadEpoch, sessionEpoch.current)) setPrices(Object.fromEntries(previews.filter(entry => Boolean(entry[1])) as Array<readonly [string, string]>));
        }
      } catch {
        if (!cancelled && isCurrentPaddleSessionAction(loadEpoch, sessionEpoch.current)) {
          setConfig({ configured: false, environment: 'sandbox', plans: [] });
          setNotice('Не удалось подключить Paddle Sandbox. Проверьте test-токен и настройки.');
        }
      } finally {
        if (!cancelled && isCurrentPaddleSessionAction(loadEpoch, sessionEpoch.current)) setLoading(false);
      }
    };
    const refreshOnSession = () => {
      sessionEpoch.current += 1;
      setConfig(null);
      setPrices({});
      paddleRef.current = null;
      setLoading(true);
      setPremiumActive(false);
      setPremiumUntil(null);
      setBillingManageable(false);
      setBillingNeedsAttention(false);
      setPendingCheckoutStatus(null);
      setPendingCheckoutPlan(null);
      setBusyPlan(null);
      setPendingCancelBusy(false);
      setPortalBusy(false);
      setNotice('');
      void load();
    };
    void load();
    window.addEventListener('vow:session-changed', refreshOnSession);
    return () => {
      cancelled = true;
      sessionEpoch.current += 1;
      window.removeEventListener('vow:session-changed', refreshOnSession);
      mountedRef.current = false;
    };
  }, []);


  const openCustomerPortal = async () => {
    if (portalBusy || !billingManageable) return;
    const actionEpoch = sessionEpoch.current;
    setPortalBusy(true);
    setNotice('');
    try {
      const response = await fetch('/api/paddle/portal', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      });
      if (!isCurrentPaddleSessionAction(actionEpoch, sessionEpoch.current)) return;
      const result = await response.json() as { url?: string; error?: string };
      if (!isCurrentPaddleSessionAction(actionEpoch, sessionEpoch.current)) return;
      if (!response.ok || typeof result.url !== 'string') {
        throw new Error(result.error || 'paddle_portal_unavailable');
      }
      const portalUrl = new URL(result.url);
      if (portalUrl.protocol !== 'https:' || portalUrl.hostname !== 'customer-portal.paddle.com') {
        throw new Error('paddle_portal_url_invalid');
      }
      window.location.assign(portalUrl.toString());
    } catch {
      if (mountedRef.current && isCurrentPaddleSessionAction(actionEpoch, sessionEpoch.current)) setNotice('Не удалось открыть управление подпиской Paddle. Попробуйте ещё раз.');
    } finally {
      if (mountedRef.current && isCurrentPaddleSessionAction(actionEpoch, sessionEpoch.current)) setPortalBusy(false);
    }
  };


  const cancelPendingCheckout = async () => {
    if (pendingCancelBusy) return;
    const actionEpoch = sessionEpoch.current;
    setPendingCancelBusy(true);
    setNotice('');
    try {
      const response = await fetch('/api/paddle/checkout/cancel', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      });
      if (!isCurrentPaddleSessionAction(actionEpoch, sessionEpoch.current)) return;
      if (response.status === 204) {
        if (mountedRef.current) {
          setPendingCheckoutStatus('canceled');
          setPendingCheckoutPlan(null);
          setNotice('Незавершённая платёжная транзакция отменена. Теперь можно выбрать другой тариф.');
        }
        return;
      }
      const result = await response.json() as { error?: string };
      if (!isCurrentPaddleSessionAction(actionEpoch, sessionEpoch.current)) return;
      if (mountedRef.current && result.error === 'paddle_checkout_processing') {
        setPendingCheckoutStatus('completed');
      } else if (mountedRef.current) {
        setPendingCheckoutStatus('reconciliation_required');
      }
      throw new Error(result.error || 'paddle_checkout_cancel_failed');
    } catch {
      if (mountedRef.current && isCurrentPaddleSessionAction(actionEpoch, sessionEpoch.current)) setNotice('Не удалось безопасно отменить платёж. Повторная оплата заблокирована до сверки.');
    } finally {
      if (mountedRef.current && isCurrentPaddleSessionAction(actionEpoch, sessionEpoch.current)) setPendingCancelBusy(false);
    }
  };

  const startCheckout = async (plan: Plan) => {
    if (busyPlan || !paddleRef.current) return;
    const actionEpoch = sessionEpoch.current;
    setBusyPlan(plan.id);
    setNotice('');
    try {
      const response = await fetch('/api/paddle/checkout', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plan: plan.id })
      });
      if (!isCurrentPaddleSessionAction(actionEpoch, sessionEpoch.current)) return;
      const result = await response.json() as { transactionId?: string; environment?: string; error?: string; pendingPlan?: Plan['id'] };
      if (!isCurrentPaddleSessionAction(actionEpoch, sessionEpoch.current)) return;
      if (!response.ok || !result.transactionId || result.environment !== 'sandbox') {
        if (response.status === 409 && result.error === 'paddle_checkout_already_pending') {
          if (mountedRef.current) {
            setPendingCheckoutStatus('pending');
            setPendingCheckoutPlan(result.pendingPlan || null);
            setNotice('Уже существует незавершённая оплата другого тарифа. Продолжите её или отмените перед выбором нового.');
          }
          return;
        }
        if (response.status === 409 && result.error === 'paddle_checkout_creating') {
          if (mountedRef.current) setPendingCheckoutStatus('creating');
          setNotice('Создание платёжной сессии уже выполняется в другой вкладке. Подождите и обновите окно Premium.');
          return;
        }
        if (response.status === 409 && result.error === 'paddle_checkout_processing') {
          if (mountedRef.current) setPendingCheckoutStatus('completed');
          setNotice('Платёж уже подтверждается. Повторная оплата заблокирована.');
          return;
        }
        if (response.status === 409 && result.error === 'paddle_checkout_reconciliation_required') {
          if (mountedRef.current) setPendingCheckoutStatus('reconciliation_required');
          setNotice('Платёж требует сверки. Повторная оплата временно заблокирована.');
          return;
        }
        if (response.status === 409 && result.error === 'premium_already_active') {
          if (mountedRef.current) {
            setPremiumActive(true);
            setNotice('Premium уже активен для этого аккаунта. Повторная оплата отключена.');
          }
          return;
        }
        throw new Error(result.error || 'paddle_checkout_unavailable');
      }
      if (mountedRef.current) {
        setPendingCheckoutStatus('pending');
        setPendingCheckoutPlan(plan.id);
      }
      paddleRef.current.Checkout.open({
        transactionId: result.transactionId,
        customer: email ? { email } : undefined,
        settings: {
          displayMode: 'overlay',
          variant: 'one-page',
          successUrl: new URL('/?billing=success', window.location.origin).toString()
        }
      });
    } catch {
      if (mountedRef.current && isCurrentPaddleSessionAction(actionEpoch, sessionEpoch.current)) setNotice('Не удалось открыть тестовую оплату. Проверьте настройки Paddle Sandbox и попробуйте ещё раз.');
    } finally {
      if (mountedRef.current && isCurrentPaddleSessionAction(actionEpoch, sessionEpoch.current)) setBusyPlan(null);
    }
  };

  return (
    <section aria-busy={loading || Boolean(busyPlan) || portalBusy || pendingCancelBusy} className="rounded-xl border border-rose-500/20 bg-rose-950/20 p-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h4 className="text-sm font-semibold text-white">Vow Premium</h4>
          <p className="mt-1 text-xs leading-relaxed text-stone-300">Тестовое оформление Premium через Paddle Sandbox. Реальный платёж не выполняется.</p>
        </div>
        <span className="shrink-0 rounded-full border border-amber-400/30 px-2 py-1 text-[10px] font-semibold text-amber-200">SANDBOX</span>
      </div>
      {loading ? <p className="mt-3 text-xs text-stone-400">Подключаем тестовый checkout…</p> : premiumActive || billingNeedsAttention ? (
        <div className="mt-3">
          <p className={`text-xs leading-relaxed ${premiumActive ? "text-emerald-300" : "text-amber-200"}`}>
            {premiumActive
              ? (premiumUntil && Number.isFinite(Date.parse(premiumUntil))
                ? `Premium активен до ${new Date(premiumUntil).toLocaleDateString('ru-RU')}. Повторная покупка отключена.`
                : 'Доступ Premium активен. Повторная покупка отключена.')
              : 'У существующей подписки есть незавершённое состояние. Повторная покупка отключена до сверки.'}
          </p>
          {billingManageable ? (
            <button type="button" onClick={() => void openCustomerPortal()} disabled={portalBusy} className="mt-3 min-h-11 w-full rounded-lg border border-amber-400/30 px-3 py-2 text-xs font-semibold text-amber-100 disabled:opacity-50">
              {portalBusy ? 'Открываем управление…' : 'Управлять подпиской и платежами'}
            </button>
          ) : (
            <p className="mt-2 text-xs text-amber-200">Управление подпиской временно недоступно. Обратитесь в поддержку для сверки платежа.</p>
          )}
        </div>
      ) : pendingCheckoutStatus === 'pending' ? (
        <div className="mt-3 space-y-2">
          <p className="text-xs leading-relaxed text-amber-200">
            {pendingCheckoutPlan === 'lifetime'
              ? 'Старый бессрочный тариф больше не продаётся и не может быть продолжен. Отмените незавершённую оплату; новые покупки доступны только на ограниченный срок.'
              : `Незавершённая оплата: ${pendingCheckoutPlan ? PLAN_LABELS[pendingCheckoutPlan].title : 'тариф Premium'}. Повторное создание платёжной транзакции заблокировано.`}
          </p>
          {pendingCheckoutPlan !== 'lifetime' && (
            <button type="button" onClick={() => {
              const pendingPlan = config?.plans.find(item => item.id === pendingCheckoutPlan);
              if (pendingPlan) void startCheckout(pendingPlan);
            }} disabled={!config?.configured || !pendingCheckoutPlan || Boolean(busyPlan)} className="min-h-11 w-full rounded-lg bg-rose-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">
              {busyPlan ? 'Открываем…' : 'Продолжить текущую оплату'}
            </button>
          )}
          <button type="button" onClick={() => void cancelPendingCheckout()} disabled={pendingCancelBusy} className="min-h-11 w-full rounded-lg border border-white/15 px-3 py-2 text-xs font-semibold text-stone-200 disabled:opacity-50">
            {pendingCancelBusy ? 'Проверяем и отменяем…' : 'Отменить незавершённую оплату'}
          </button>
        </div>
      ) : ['creating', 'completed', 'reconciliation_required'].includes(pendingCheckoutStatus || '') ? (
        <div className="mt-3">
          <p className="text-xs leading-relaxed text-amber-200">
            {pendingCheckoutStatus === 'completed'
              ? 'Платёж уже принят. Ожидается подтверждение подписки от Paddle; повторная оплата заблокирована.'
              : pendingCheckoutStatus === 'creating'
                ? 'Платёжная сессия создаётся или проверяется в другой вкладке. Подождите и обновите окно Premium.'
                : 'Состояние платёжной транзакции требует проверки. Повторная оплата заблокирована, обратитесь в поддержку.'}
          </p>
          {['completed', 'reconciliation_required'].includes(pendingCheckoutStatus || '') && billingManageable && (
            <button type="button" onClick={() => void openCustomerPortal()} disabled={portalBusy} className="mt-3 min-h-11 w-full rounded-lg border border-amber-400/30 px-3 py-2 text-xs font-semibold text-amber-100 disabled:opacity-50">
              {portalBusy ? 'Открываем управление…' : 'Открыть управление в Paddle'}
            </button>
          )}
        </div>
      ) : !config?.configured ? (
        <p className="mt-3 text-xs leading-relaxed text-stone-400">Paddle Sandbox пока не настроен. Добавьте test client token и Price ID тарифов в серверное окружение.</p>
      ) : (
        <div className="mt-3 grid gap-2">
          {config.plans.map(plan => (
            <div key={plan.id} className="flex items-center justify-between gap-3 rounded-lg border border-white/10 bg-stone-950/70 p-3">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-white">{PLAN_LABELS[plan.id].title}</p>
                <p className="mt-1 text-[10px] text-stone-400">{plan.id === '12months' ? 'Разовый платёж · без автопродления · 12 месяцев' : plan.id === '3months' ? 'Подписка с оплатой каждые 3 месяца' : 'Подписка с ежемесячной оплатой'}</p>
                <p className="mt-1 text-[10px] text-stone-400">{prices[plan.id] || 'Цена будет показана в Paddle Checkout'}</p>
              </div>
              <button type="button" onClick={() => void startCheckout(plan)} disabled={Boolean(busyPlan) || premiumActive} className="min-h-11 shrink-0 rounded-lg bg-rose-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">
                {busyPlan === plan.id ? 'Открываем…' : 'Тестировать'}
              </button>
            </div>
          ))}
        </div>
      )}
      {notice && <p role="status" aria-live="polite" className="mt-2 text-xs text-amber-200">{notice}</p>}
      <p className="mt-2 text-[10px] leading-relaxed text-stone-500">Premium активируется только после подтверждения платежа webhook от Paddle. Возврат с checkout сам по себе доступ не открывает.</p>
    </section>
  );
};
