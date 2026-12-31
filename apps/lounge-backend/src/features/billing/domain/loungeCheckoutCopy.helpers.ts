import type { LoungeCurrency, LoungeLanguage, LoungeProductId } from '@rebecca/types';

/** Stripe Checkout `custom_text.submit.message` maximum character length enforced by Stripe API. */
export const STRIPE_CHECKOUT_SUBMIT_MESSAGE_MAX_LENGTH = 1200;

type PurchasableLoungeProductId = Exclude<LoungeProductId, 'WELCOME_BONUS_20'>;

/** Parameters required to render a localized Stripe Checkout final-confirmation disclosure. */
export interface BuildCheckoutSubmitMessageParams {
  readonly productId: PurchasableLoungeProductId;
  readonly language: LoungeLanguage;
  readonly validityDays: number;
  readonly currency: LoungeCurrency;
}

const MONTHLY_SUBMIT_COPY: Readonly<Record<LoungeLanguage, string>> = {
  ja: '契約期間の縛り・最低利用期間はありません。2か月目以降は同額で毎月自動更新されます。次回請求日前であればStripeカスタマーポータルからいつでも解約できます（解約手数料無料）。',
  en: 'No fixed term or minimum commitment. Automatically renews monthly at the same rate from month 2 onward. Cancel anytime before your next billing date via the Stripe Customer Portal with zero cancellation fee.',
  de: 'Keine feste Vertragslaufzeit oder Mindestlaufzeit. Verlängert sich ab dem 2. Monat automatisch monatlich zum gleichen Preis. Jederzeit vor dem nächsten Abrechnungsdatum kostenlos über das Stripe-Kundenportal kündbar.',
  pt: 'Sem prazo fixo ou fidelidade mínima. Renovação mensal automática pelo mesmo valor a partir do 2º mês. Cancele quando quiser antes da próxima data de cobrança pelo Portal do Cliente Stripe sem taxa de cancelamento.',
  es: 'Sin plazo fijo ni permanencia mínima. Se renueva automáticamente cada mes al mismo precio a partir del 2.º mes. Cancela cuando quieras antes de la próxima fecha de cobro en el Portal de Clientes de Stripe sin comisión de cancelación.',
  'zh-HK':
    '沒有固定合約期或最低使用期限。自第2個月起按相同金額每月自動續訂。你可於下次結帳日前隨時透過 Stripe 客戶入口網站免費取消訂閱。',
  vi: 'Không ràng buộc thời hạn hay cam kết tối thiểu. Tự động gia hạn hằng tháng cùng mức giá từ tháng thứ 2. Bạn có thể hủy bất kỳ lúc nào trước ngày thanh toán tiếp theo qua Cổng khách hàng Stripe mà không mất phí hủy.',
  th: 'ไม่มีระยะสัญญาผูกมัดหรือการใช้งานขั้นต่ำ ต่ออายุรายเดือนอัตโนมัติในราคาเดิมตั้งแต่เดือนที่ 2 เป็นต้นไป ยกเลิกได้ทุกเมื่อก่อนวันเรียกเก็บเงินรอบถัดไปผ่าน Stripe Customer Portal โดยไม่มีค่ายกเลิก',
  ko: '약정 기간 및 최소 이용 기간이 없습니다. 2개월 차부터 동일 금액으로 매월 자동 갱신됩니다. 다음 결제일 전이라면 Stripe 고객 포털에서 언제든지 수수료 없이 해지할 수 있습니다.',
};

const ONE_TIME_SUBMIT_COPY: Readonly<Record<LoungeLanguage, (validityDays: number) => string>> = {
  ja: (days) =>
    `都度購入です。決済確定日から${days}日間有効で、自動更新はありません。法令に基づく場合を除き返金はできません。`,
  en: (days) =>
    `One-time purchase valid for ${days} days from payment confirmation with no auto-renewal. Non-refundable except as required by law.`,
  de: (days) =>
    `Einmaliger Kauf, gültig für ${days} Tage ab Zahlungsbestätigung ohne automatische Verlängerung. Keine Rückerstattung außer in gesetzlich vorgeschriebenen Fällen.`,
  pt: (days) =>
    `Compra única válida por ${days} dias a partir da confirmação do pagamento, sem renovação automática. Não reembolsável, exceto nos casos previstos em lei.`,
  es: (days) =>
    `Compra única válida durante ${days} días desde la confirmación del pago, sin renovación automática. No reembolsable salvo en los casos exigidos por ley.`,
  'zh-HK': (days) =>
    `單次購買，自付款確認日起有效 ${days} 天，不會自動續訂。除法例另有規定外，一經購買恕不退款。`,
  vi: (days) =>
    `Mua một lần, có hiệu lực trong ${days} ngày kể từ khi xác nhận thanh toán và không tự động gia hạn. Không hoàn tiền trừ trường hợp pháp luật quy định.`,
  th: (days) =>
    `ซื้อครั้งเดียว ใช้ได้ ${days} วันนับจากยืนยันการชำระเงิน ไม่มีการต่ออายุอัตโนมัติ และไม่สามารถขอคืนเงินได้ยกเว้นกรณีที่กฎหมายกำหนด`,
  ko: (days) =>
    `일회성 구매로 결제 확정일로부터 ${days}일간 유효하며 자동 갱신되지 않습니다. 법령상 예외를 제외하고 환불되지 않습니다.`,
};

/**
 * Builds the localized Stripe Checkout `custom_text.submit.message` statutory disclosure.
 * For non-Japanese buyers paying in `JPY`, appends the Japanese Tokushoho Art. 12-6 disclosure
 * bilingually so JPY transactions always display statutory Japanese terms prior to confirmation.
 *
 * @throws Error When `validityDays` is not a positive safe integer or the resulting message exceeds Stripe's 1200-character limit.
 */
export function buildCheckoutSubmitMessage(params: BuildCheckoutSubmitMessageParams): string {
  const { productId, language, validityDays, currency } = params;
  if (!Number.isSafeInteger(validityDays) || validityDays < 1) {
    throw new Error(`validityDays must be a positive safe integer, got ${String(validityDays)}`);
  }

  const localized =
    productId === 'STANDARD_MONTHLY'
      ? MONTHLY_SUBMIT_COPY[language]
      : ONE_TIME_SUBMIT_COPY[language](validityDays);
  const japanese =
    productId === 'STANDARD_MONTHLY'
      ? MONTHLY_SUBMIT_COPY.ja
      : ONE_TIME_SUBMIT_COPY.ja(validityDays);

  let message: string;
  if (language === 'ja') {
    message = japanese;
  } else if (currency === 'JPY') {
    message = `${localized}\n${japanese}`;
  } else {
    message = localized;
  }

  if (message.length > STRIPE_CHECKOUT_SUBMIT_MESSAGE_MAX_LENGTH) {
    throw new Error(
      `Checkout submit message exceeds Stripe limit (${message.length} > ${STRIPE_CHECKOUT_SUBMIT_MESSAGE_MAX_LENGTH})`,
    );
  }
  return message;
}
