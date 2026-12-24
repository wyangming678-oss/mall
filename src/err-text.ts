// 买家端错误码 → 词条映射：后端 message 只有中文，按 code 取词才能跟随界面语言。
// 表里没有的 code 回落原始 message（与旧行为一致）。登录/注册页的 AUTH_ERR 优先级更高，此处只兜全站。
import { text } from "./i18n";

type ErrEntry = { key: string; zh: string };

export const BUYER_ERR: Record<string, ErrEntry> = { /* i18n-fallback */
  unauthenticated: { key: "err.unauthenticated", zh: "请先登录" },
  permission_denied: { key: "err.permission_denied", zh: "无权限执行该操作" },
  login_locked: { key: "auth.err_login_locked", zh: "失败次数过多，请稍后再试" },
  account_disabled: { key: "auth.err_account_disabled", zh: "账号已被禁用" },
  phone_taken: { key: "auth.err_phone_taken", zh: "该手机号已被注册" },
  claim_conflict: { key: "err.claim_conflict", zh: "操作对象状态已变化，请刷新后重试" },
  contact_required: { key: "auth.contact_required", zh: "手机号和邮箱至少填写一项" },
  invalid_request: { key: "auth.err_invalid_request", zh: "填写内容有误，请检查后重试" },
  captcha_required: { key: "auth.err_captcha_required", zh: "请先完成人机验证" },
  captcha_wrong: { key: "auth.err_captcha_wrong", zh: "数字填错了，请重新输入" },
  captcha_invalid: { key: "auth.err_captcha_invalid", zh: "验证题已失效，请点击图片换一张" },
  captcha_expired: { key: "err.captcha_expired", zh: "验证题已过期，请点击图片换一张" },
  captcha_rate_limited: { key: "err.captcha_rate_limited", zh: "验证题请求过于频繁，请稍后再试" },
  captcha_too_fast: { key: "auth.err_captcha_too_fast", zh: "操作太快了，请稍等几秒再提交" },
  service_unavailable: { key: "auth.err_service_unavailable", zh: "服务暂时不可用，请稍后重试" },
  internal_error: { key: "auth.err_server", zh: "服务器繁忙，请稍后重试" },
  not_found: { key: "err.not_found", zh: "内容不存在或已删除" },
  state_conflict: { key: "err.state_conflict", zh: "当前状态无法执行该操作，请刷新后重试" },
  rate_limited: { key: "err.rate_limited", zh: "操作过于频繁，请稍后再试" },
  insufficient_stock: { key: "err.insufficient_stock", zh: "可售库存不足，请调整数量" },
  insufficient_balance: { key: "err.insufficient_balance", zh: "余额不足" },
  insufficient_coins: { key: "err.insufficient_coins", zh: "金币不足" },
  payment_password_required: { key: "err.payment_password_required", zh: "余额支付需要输入支付密码" },
  payment_password_invalid: { key: "err.payment_password_invalid", zh: "支付密码不正确" },
  amount_mismatch: { key: "err.amount_mismatch", zh: "申报金额与应付金额不一致" },
  deadline_passed: { key: "err.deadline_passed", zh: "支付时限已过，请重新下单" },
  currency_mismatch: { key: "err.currency_mismatch", zh: "下单币种必须与账号币种一致" },
  installment_profile_required: { key: "err.installment_profile_required", zh: "分期购买需先填写姓名、手机号、邮箱与详细住址" },
  // 文档U 闸门：提现与分期下单被实名闸挡住时的全站口径（RealName 页另有 kyc.ts 的专用表）
  kyc_required: { key: "kyc.err.required", zh: "该操作需先完成实名认证" },
  refund_once: { key: "err.refund_once", zh: "该订单已申请过退款，一个订单只能退款一次" },
  refund_exists: { key: "err.refund_exists", zh: "该订单有一笔退款正在处理中，请等待处理结果" },
  quantity_exceeded: { key: "err.quantity_exceeded", zh: "退款数量超过该明细可退数量" },
  amount_exceeds_paid: { key: "err.amount_exceeds_paid", zh: "退款金额超过该订单可退余额" },
  fully_refunded: { key: "err.fully_refunded", zh: "该订单已全额退款完毕" },
  coupon_unavailable: { key: "err.coupon_unavailable", zh: "该优惠券不支持自助领取" },
  coupon_already_claimed: { key: "coupon.already_claimed", zh: "已领取（每账户限一次）" },
  quota_reached: { key: "err.quota_reached", zh: "优惠券已领完或已达个人领取上限" },
  already_checked_in: { key: "err.already_checked_in", zh: "今日已签到" },
  coins_disabled: { key: "err.coins_disabled", zh: "金币功能当前未开启" },
  item_offline: { key: "err.item_offline", zh: "该兑换项已下架或不存在" },
  item_misconfigured: { key: "err.item_misconfigured", zh: "兑换项配置有误，请联系客服" },
  item_quota_reached: { key: "err.item_quota_reached", zh: "该优惠券已兑完或达上限" },
  out_of_stock: { key: "err.out_of_stock", zh: "兑换库存不足" },
  redeem_limit_reached: { key: "err.redeem_limit_reached", zh: "已达该兑换项的每人兑换上限" },
  vip_plan_offline: { key: "err.vip_plan_offline", zh: "该会员套餐已下架" },
  invoice_exists: { key: "err.invoice_exists", zh: "该订单已有一张发票申请，如需变更请联系客服" },
  withdraw_disabled: { key: "err.withdraw_disabled", zh: "提现功能未开启" },
  below_min: { key: "err.below_min", zh: "低于最低提现额" },
  above_max: { key: "err.above_max", zh: "超过单笔提现上限" },
  daily_limit: { key: "err.daily_limit", zh: "今日提现次数已用完，请稍后再试" },
  pending_exists: { key: "err.pending_exists", zh: "已有提现申请在审核中，请先等待处理" },
  chat_closed: { key: "err.chat_closed", zh: "会话已结束，请重新发起会话" },
};

export function buyerErrText(e: { code: string; message?: string }): string {
  const hit = BUYER_ERR[e.code];
  if (hit) return text(hit.key, hit.zh);
  return e.message || text("trade.op_failed_code", "操作失败（{code}）", { code: e.code });
}
