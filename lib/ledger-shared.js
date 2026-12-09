const { InputError } = require('./api-errors');
const { mergeSettlementLedger } = require('./settlement-ledger');
const { DEFAULT_PERFORMANCE_FEE_CONFIG } = require('./performance-fee-policy');
const { generateMemberId } = require('./member-id');

const MAX_REMARK_LENGTH = 500;
const MAX_MEMBER_NAME_LENGTH = 50;
const MAX_LEDGER_NAME_LENGTH = 50;
const MAX_LEDGERS = 100;
const DEFAULT_MEMBER_NAMES = ['我', '母亲', '父亲'];

function normalizeRemark(remark, fallback = '') {
  if (remark === undefined || remark === null) return fallback;
  if (typeof remark !== 'string') throw new InputError('备注必须为文本。');
  const normalized = remark.trim();
  if (normalized.length > MAX_REMARK_LENGTH) {
    throw new InputError(`备注不能超过 ${MAX_REMARK_LENGTH} 个字符。`);
  }
  return normalized;
}

function normalizeMemberName(name) {
  if (typeof name !== 'string') throw new InputError('成员姓名必须为文本。');
  const normalized = name.trim();
  if (!normalized || normalized.length > MAX_MEMBER_NAME_LENGTH) {
    throw new InputError(`成员姓名长度必须在 1 到 ${MAX_MEMBER_NAME_LENGTH} 个字符之间。`);
  }
  return normalized;
}

function normalizeLedgerName(name) {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > MAX_LEDGER_NAME_LENGTH) {
    throw new InputError(`账本名称长度必须在 1 到 ${MAX_LEDGER_NAME_LENGTH} 个字符之间。`);
  }
  return name.trim();
}

function resolveLedgerSelection(header, query) {
  if (query !== undefined && query !== null && (typeof query !== 'string' || !query)) {
    throw new InputError('账本选择无效。');
  }
  if (header !== undefined && query !== undefined && query !== null && header !== query) {
    throw new InputError('账本选择不一致。');
  }
  return header ?? query ?? 'default';
}

function stripSettlementEvents(events) {
  return (events || []).filter(event =>
    event.type !== 'performance_settlement' &&
    event.type !== 'performance_settlement_reversal'
  );
}

function buildReplayDb(coreDb, settlementLedger, extras = {}) {
  return mergeSettlementLedger({ ...coreDb, ...extras }, settlementLedger);
}

function createInitialLedgerDb(usedMemberIds) {
  return {
    benchmarkClosePolicy: 'previous',
    performanceFee: JSON.parse(JSON.stringify(DEFAULT_PERFORMANCE_FEE_CONFIG)),
    members: DEFAULT_MEMBER_NAMES.map(name => ({
      id: generateMemberId(usedMemberIds),
      name,
      roles: { lp: true, gp: false }
    })),
    events: []
  };
}

module.exports = {
  MAX_REMARK_LENGTH,
  MAX_MEMBER_NAME_LENGTH,
  MAX_LEDGER_NAME_LENGTH,
  MAX_LEDGERS,
  normalizeRemark,
  normalizeMemberName,
  normalizeLedgerName,
  resolveLedgerSelection,
  stripSettlementEvents,
  buildReplayDb,
  createInitialLedgerDb
};
