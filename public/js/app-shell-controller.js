(function () {
  function init({ elements = {}, modal, segmentedControl, navigation, switchOperationView, formController, management, getAllocationChart, saveMemberSettings = async () => true }) {
    const el = (key, id) => elements[key] ?? document.getElementById(id);
    const backupModal = el('backupModal', 'backup-modal');
    const btnCloseModal = el('btnCloseModal', 'btn-close-modal');
    const principlesModal = el('principlesModal', 'principles-modal');
    const btnClosePrinciplesModal = el('btnClosePrinciplesModal', 'btn-close-principles-modal');
    const memberModal = el('memberModal', 'member-modal');
    const btnCloseMemberModal = el('btnCloseMemberModal', 'btn-close-member-modal');
    const btnSaveMemberSettings = el('btnSaveMemberSettings', 'btn-save-member-settings');
    const editEventModal = el('editEventModal', 'edit-event-modal');
    const btnCloseEditModal = el('btnCloseEditModal', 'btn-close-edit-modal');
    const tickerConfigModal = el('tickerConfigModal', 'ticker-config-modal');
    const btnCloseTickerConfigModal = el('btnCloseTickerConfigModal', 'btn-close-ticker-config-modal');
    const settlementPreviewModal = el('settlementPreviewModal', 'settlement-preview-modal');
    const btnCloseSettlementPreview = el('btnCloseSettlementPreview', 'btn-close-settlement-preview');
    const btnCancelSettlement = el('btnCancelSettlement', 'btn-cancel-settlement');
    const memberViewTabs = elements.memberViewTabs ?? document.querySelector('.tab-buttons');
    const membersGridContainer = el('membersGridContainer', 'members-grid-container');
    const btnTabTx = el('btnTabTx', 'tab-btn-tx');
    const btnTabVal = el('btnTabVal', 'tab-btn-val');
    const btnTabTf = el('btnTabTf', 'tab-btn-tf');
    const btnTabSettle = el('btnTabSettle', 'tab-btn-settle');
    const formTransaction = el('formTransaction', 'form-transaction');
    const formValuation = el('formValuation', 'form-valuation');
    const formTransfer = el('formTransfer', 'form-transfer');
    const formSettlement = el('formSettlement', 'form-settlement');
    const inputCnhRate = el('inputCnhRate', 'input-cnh-rate');
    const tfRate = el('tfRate', 'tf-rate');

    modal.bindAccessible(backupModal, btnCloseModal);
    modal.bindAccessible(principlesModal, btnClosePrinciplesModal);
    modal.bindAccessible(memberModal, btnCloseMemberModal);
    btnSaveMemberSettings?.addEventListener('click', async () => {
      if (btnSaveMemberSettings.disabled) return;
      btnSaveMemberSettings.disabled = true;
      try {
        if (await saveMemberSettings()) modal.close(memberModal);
      } finally { btnSaveMemberSettings.disabled = false; }
    });
    modal.bindAccessible(editEventModal, btnCloseEditModal);
    modal.bindAccessible(tickerConfigModal, btnCloseTickerConfigModal);
    modal.bindAccessible(settlementPreviewModal, btnCloseSettlementPreview);
    btnCancelSettlement?.addEventListener('click', () => modal.close(settlementPreviewModal));
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      const topmostModal = [...document.querySelectorAll('.modal-overlay.active')].at(-1);
      if (!topmostModal) return;
      if (topmostModal.dataset.modalPersistent === 'true') return;
      event.preventDefault();
      modal.close(topmostModal);
    });

    document.querySelectorAll('[data-sidebar-action]').forEach(button => {
      button.addEventListener('click', () => {
        const action = button.dataset.sidebarAction;
        if (action === 'principles') modal.open(principlesModal, button);
        if (action === 'members') management.openMembersPanel();
        if (action === 'backup') management.openBackupPanel();
      });
    });

    const memberViewsStage = document.querySelector('.member-views-stage');
    const memberAllocationSummary = document.querySelector('.member-allocation-summary');
    const memberViewTransition = window.FundOperationPanel.create({
      panel: memberViewsStage,
      tabs: memberViewTabs,
      forms: [membersGridContainer, memberAllocationSummary].filter(Boolean),
      segmentedControl
    });
    document.querySelectorAll('[data-member-view]').forEach(button => {
      button.addEventListener('click', event => {
        const showAllocation = event.currentTarget.dataset.memberView === 'allocation';
        memberViewTransition.switchTo(event.currentTarget,
          showAllocation ? memberAllocationSummary : membersGridContainer, () => {
            if (showAllocation) getAllocationChart()?.resize();
          });
      });
    });

    navigation.init();
    requestAnimationFrame(segmentedControl.syncAll);
    window.addEventListener('resize', segmentedControl.syncAll);
    btnTabTx.addEventListener('click', () => switchOperationView(btnTabTx, formTransaction));
    btnTabVal.addEventListener('click', () => switchOperationView(btnTabVal, formValuation));
    btnTabTf.addEventListener('click', () => {
      switchOperationView(btnTabTf, formTransfer, () => {
        tfRate.value = (parseFloat(inputCnhRate.value) || 7.2).toFixed(4);
        formController.updateTransferDisplay();
      });
    });
    btnTabSettle.addEventListener('click', () => switchOperationView(btnTabSettle, formSettlement));
  }

  window.FundAppShell = { init };
})();
