// 实名认证（文档U）买家侧共享件：kyc/mine 契约类型 + 状态取词 + 错误码取词。
// 页面（RealName）、"我的"入口徽标（Me）、提现卡闸门引导（Wallet）都读这里，避免三处各写一套状态字典。

export type KycStatus = "UNVERIFIED" | "PENDING" | "APPROVED" | "REJECTED";

export interface KycLatest {
  id: string;
  status: KycStatus;
  doc_type: string;
  issuing_country: string;
  name_masked: string;
  id_number_masked: string;
  birth_date: string | null;
  has_docs: boolean;
  review_note: string | null;
  reviewed_at: string | null;
  created_at: string;
}

export interface KycMine {
  enabled: boolean;
  status: KycStatus;
  latest: KycLatest | null;
  attempts_used: number;
  attempts_limit: number;
}

/** 与函数侧 kyc.mjs 的 DOC_TYPES 同表；只这三类，后台人工肉眼核对 */
export const KYC_DOC_TYPES: { value: string; key: string; zh: string }[] = [ /* i18n-fallback */
  { value: "passport", key: "kyc.doc_passport", zh: "护照" },
  { value: "national_id", key: "kyc.doc_national_id", zh: "身份证" },
  { value: "driver_license", key: "kyc.doc_driver_license", zh: "驾照" },
];

export const docTypeLabel = (value: string, t: (k: string, zh?: string) => string): string => {
  const hit = KYC_DOC_TYPES.find((d) => d.value === value);
  return hit ? t(hit.key, hit.zh) : value || "—";
};

/** 状态徽标文字（Me 行 hint 与状态卡共用） */
export function kycStatusText(status: KycStatus, t: (k: string, zh?: string) => string): string {
  const hit: Record<KycStatus, [string, string]> = { /* i18n-fallback */
    UNVERIFIED: ["kyc.status_unverified", "未认证"],
    PENDING: ["kyc.status_pending", "审核中"],
    APPROVED: ["kyc.status_approved", "已实名"],
    REJECTED: ["kyc.status_rejected", "已驳回"],
  };
  const key = hit[status] ?? hit.UNVERIFIED;
  return t(key[0], key[1]);
}

/** 函数侧 kyc 相关错误码 → 人话（口径同 withdraw.ts 的 wdErrText） */
export function kycErrText(code: string, t: (k: string, zh?: string) => string): string {
  const hit: Record<string, [string, string]> = { /* i18n-fallback */
    kyc_disabled: ["kyc.err.disabled", "实名认证暂未开放"],
    kyc_pending_exists: ["kyc.err.pending", "已有申请在审核中，请耐心等待"],
    kyc_already_approved: ["kyc.err.approved", "你已完成实名认证，如需变更证件请联系客服"],
    kyc_submit_limit: ["kyc.err.limit", "提交次数已达上限，请联系客服处理"],
    kyc_doc_invalid: ["kyc.err.doc", "证件照片无效，请重新上传"],
    kyc_required: ["kyc.err.required", "该操作需先完成实名认证"],
    confirm_required: ["kyc.err.confirm", "请确认后再提交"],
    not_found: ["kyc.err.gone", "申请不存在"],
    kyc_state_conflict: ["kyc.err.state", "该申请已处理，请刷新查看"],
  };
  const key = hit[code];
  return key ? t(key[0], key[1]) : "";
}
