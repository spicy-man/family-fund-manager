(function () {
  function init({ elements = {}, api, modal, submission, getMembers, getState, loadAllData, showToast, showSubmissionSuccess, escapeHtml, formatMoney }) {
    const el = (key, id) => elements[key] ?? (typeof document !== 'undefined' ? document.getElementById?.(id) : undefined);
    const btnReverseSettlement = el('btnReverseSettlement', 'btn-reverse-settlement');
    const settleGp = el('settleGp', 'settle-gp');
    const settleDate = el('settleDate', 'settle-date');
    const settleRemark = el('settleRemark', 'settle-remark');
    const settlementPreviewModal = el('settlementPreviewModal', 'settlement-preview-modal');
    const btnPreviewSettlement = el('btnPreviewSettlement', 'btn-preview-settlement');
    const settlementPreviewSubtitle = el('settlementPreviewSubtitle', 'settlement-preview-subtitle');
    const settlementPreviewSummary = el('settlementPreviewSummary', 'settlement-preview-summary');
    const settlementPreviewBody = el('settlementPreviewBody', 'settlement-preview-body');
    const settlementPreviewFeeHeading = el('settlementPreviewFeeHeading', 'settlement-preview-fee-heading');
    const btnConfirmSettlement = el('btnConfirmSettlement', 'btn-confirm-settlement');
    const formSettlement = el('formSettlement', 'form-settlement');
    const Api = api;
    const { open: openModal, close: closeModal } = modal;
    const { runOnce: submitOnce } = submission;
    let pendingSettlement = null;
    let previewVersion = 0;

    btnReverseSettlement.addEventListener('click', async () => {
      if (btnReverseSettlement.disabled) return;
      const events = getState()?.events || [];
      const reversedIds = new Set(events
        .filter(event => event.type === 'performance_settlement_reversal')
        .map(event => event.settlementId));
      const latest = events
        .filter(event => event.type === 'performance_settlement' && !reversedIds.has(event.id))
        .sort((a, b) => a.date.localeCompare(b.date) || (a.sequenceNumber || 0) - (b.sequenceNumber || 0)).at(-1);
      if (!latest) { showToast('当前没有可以撤销的有效结算，请刷新页面。', 'error'); return; }
      if (!confirm('确定撤销 ' + latest.date + ' 的业绩结算吗？系统会保留原结算并追加冲销记录，相关账期将重新开放。')) return;
      btnReverseSettlement.disabled = true;
      try {
        const result = await Api.reverseLatestSettlement(latest.id, '管理员撤销最近一次业绩结算');
        showToast(result.message, 'success');
        await loadAllData();
      } catch (error) {
        showToast(error.message, 'error');
      } finally {
        btnReverseSettlement.disabled = false;
      }
    });

    const settlementPayload = () => ({ gpMember: settleGp.value, date: settleDate.value, remark: settleRemark.value.trim() });
    const invalidateSettlementPreview = () => {
      previewVersion++;
      pendingSettlement = null;
      closeModal(settlementPreviewModal);
    };
    [settleGp, settleDate, settleRemark].forEach(element => element.addEventListener('input', invalidateSettlementPreview));
    btnPreviewSettlement.addEventListener('click', async () => {
      if (window.FundLedgerActions?.hasPending?.()) {
        try { await window.FundLedgerActions.flushPending(); }
        catch (error) { showToast(error.message, 'error'); return; }
      }
      if (settleDate?.value && window.FundDateTime?.parseCompactDate) {
        const parsed = window.FundDateTime.parseCompactDate(settleDate.value);
        if (parsed) {
          if (settleDate.type === 'text') settleDate.type = 'date';
          settleDate.value = parsed;
        }
      }
      if (settleGp.reportValidity?.() === false || settleDate.reportValidity?.() === false) return;
      invalidateSettlementPreview();
      const version = previewVersion;
      const payload = Object.freeze(settlementPayload());
      try {
        const preview = await Api.previewSettlement(payload);
        if (version !== previewVersion) return;
        const formatRate = value => window.FundUiUtils?.formatRatePercent
          ? window.FundUiUtils.formatRatePercent(value)
          : `${(Number(value) * 100).toFixed(2).replace(/\.00$/, '')}%`;
        const annualRateLabel = formatRate(preview.event.annualRate);
        const feeRateLabel = formatRate(preview.event.feeRate);
        if (settlementPreviewFeeHeading) settlementPreviewFeeHeading.textContent = `${feeRateLabel} 业绩报酬`;
        const rows = preview.breakdown.map(item => {
          const name = getMembers().find(member => member.id === item.member)?.name || item.member;
          const lotRows = (item.lots || []).map((lot, index) => {
            const sourceLabel = lot.sourceType === 'transfer_in'
              ? '转让取得'
              : lot.sourceType === 'settlement_reset'
                ? '上次结算基准'
                : '现金入金';
            return `
            <tr class="settlement-lot-row">
              <td><span class="settlement-lot-label">↳ 批次 ${index + 1} · ${sourceLabel}</span></td>
              <td>${escapeHtml(lot.startDate)}</td>
              <td class="privacy-sensitive">$${formatMoney(lot.basis)}</td>
              <td class="privacy-sensitive">${lot.entryNav.toFixed(4)}</td>
              <td class="privacy-sensitive">${lot.shares.toFixed(6)}</td>
              <td>${lot.holdingDays}天</td>
              <td class="privacy-sensitive">$${formatMoney(lot.currentValue)}</td>
              <td class="privacy-sensitive">$${formatMoney(lot.hurdle)}</td>
              <td class="privacy-sensitive ${lot.aboveHurdle >= 0 ? 'text-green' : 'text-magenta'}">${lot.aboveHurdle >= 0 ? '+' : '-'}$${formatMoney(Math.abs(lot.aboveHurdle))}</td>
              <td class="privacy-sensitive">${Number.isFinite(lot.fee) ? `$${formatMoney(lot.fee)}` : '—'}</td>
            </tr>`;
          }).join('');
          return `
            <tr class="settlement-member-row">
              <td colspan="6"><strong>${escapeHtml(name)}</strong><span class="settlement-member-meta">${item.lots?.length || 0}笔资金批次 · 结算后 ${item.sharesAfter.toFixed(6)}份</span></td>
              <td class="privacy-sensitive"><strong>$${formatMoney(item.valueBefore)}</strong></td>
              <td class="privacy-sensitive"><strong>$${formatMoney(item.hurdle)}</strong></td>
              <td class="privacy-sensitive"><strong class="${item.excess > 0 ? 'text-green' : ''}">$${formatMoney(item.excess)}</strong></td>
              <td class="privacy-sensitive"><strong>$${formatMoney(item.fee)}</strong><div class="settlement-fee-detail">扣除 ${item.feeShares.toFixed(6)}份</div></td>
            </tr>${lotRows}`;
        }).join('');
        const gpName = getMembers().find(member => member.id === payload.gpMember)?.name || '主GP';
        settlementPreviewSubtitle.textContent = `${payload.date} · 采用 ${preview.valuationDate} 估值 · ${annualRateLabel} 门槛 / ${feeRateLabel} 报酬 · GP：${gpName}`;
        settlementPreviewSummary.innerHTML = [
          ['结算单位净值', preview.navPerShare.toFixed(4)],
          ['参与LP', `${preview.breakdown.length} 人`],
          ['合计业绩报酬', `$${formatMoney(preview.totalFee)}`]
        ].map(([label, value]) => `<div class="info-alert" style="display:block;margin:0"><div style="font-size:.7rem;color:var(--color-text-muted)">${label}</div><strong class="privacy-sensitive" style="display:block;font-size:1.15rem;margin-top:4px">${value}</strong></div>`).join('');
        settlementPreviewBody.innerHTML = rows || '<tr><td colspan="10" class="settlement-empty">结算日没有持有LP份额的成员</td></tr>';
        pendingSettlement = Object.freeze({ ...payload, previewToken: preview.previewToken });
        openModal(settlementPreviewModal, btnPreviewSettlement);
      } catch (error) {
        if (version !== previewVersion) return;
        invalidateSettlementPreview();
        showToast(error.message, 'error');
      }
    });
    btnConfirmSettlement.addEventListener('click', async () => {
      if (!pendingSettlement) return;
      const payload = pendingSettlement;
      btnConfirmSettlement.disabled = true;
      await submitOnce(formSettlement, async () => {
        try {
          await Api.confirmSettlement(payload);
          closeModal(settlementPreviewModal);
          showSubmissionSuccess('业绩结算已确认并锁账');
          invalidateSettlementPreview();
          await loadAllData();
        } catch (error) {
          showToast(error.message, 'error');
        }
      });
      btnConfirmSettlement.disabled = false;
    });
  }

  window.FundSettlementController = { init };
})();
